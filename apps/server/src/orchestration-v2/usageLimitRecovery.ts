import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { type AccountBlock, accountRouterPool, routeAccount } from "./accountRouter.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <=
      DateTime.toEpochMillis(
        thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt,
      )
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    // A per-thread resume of the run a refused continuation retries still applies.
    const resumes =
      autoResume ||
      (recovery?.autoResume === true && recovery.runId === thread.refusedContinuationOfRunId);
    if (!resumes && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: resumes,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

/**
 * The continuation of a limited run on another account (Plan 0001), or null to
 * leave the thread to normal recovery.
 */
export function failoverCommand(
  candidate: ProjectionStore.ProjectionAccountFailoverCandidate,
  input: {
    readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly order: ReadonlyArray<ProviderInstanceId>;
    readonly blocks: ReadonlyArray<AccountBlock>;
    readonly now: number;
  },
): Extract<OrchestrationV2ServerCommand, { readonly type: "message.dispatch" }> | null {
  const pool = accountRouterPool({
    settings: input.settings,
    projectId: candidate.projectId,
    threadInstanceId: candidate.instanceId,
    linked: false,
  });
  const pick = routeAccount({
    pool: input.providers.filter((provider) => pool.includes(provider.instanceId)),
    model: candidate.modelSelection.model,
    order: input.order,
    blocks: input.blocks,
    now: input.now,
    excluded: [candidate.instanceId, ...candidate.failoverTried],
  });
  if (pick === null) return null;
  const identity = `account-failover:${candidate.threadId}:${candidate.runId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId: candidate.threadId,
    text: "Continue where you left off.",
    attachments: [],
    modelSelection: { ...candidate.modelSelection, instanceId: pick.instanceId },
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
    accountFailoverOfRunId: candidate.runId,
  };
}
