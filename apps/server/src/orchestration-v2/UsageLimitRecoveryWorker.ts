import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { CommandId, type RunId } from "@t3tools/contracts/baseSchemas";
import { deriveAccountBlocks } from "./accountRouter.ts";
import { failoverCommand, limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

// Names only: a provider error's message can hold a path, an email or a token.
const errorNames = (cause: Cause.Cause<unknown>) =>
  Cause.prettyErrors(cause).map((error) => error.name);

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Optional: without provider snapshots the account router stays off.
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  // A limited thread waits for a target, so a usage refresh can give it one.
  let awaitingTarget = false;
  // Refused runs whose refusal could not be recorded: normal recovery has these threads.
  const unrecorded = new Set<RunId>();

  /**
   * Continues limited threads on another account. Returns the threads normal
   * recovery must leave alone, and when a blocked account frees up.
   */
  const failover = Effect.fnUntraced(function* (
    now: DateTime.Utc,
    preferences: ServerSettingsValue,
  ) {
    const handled = new Set<string>();
    const optedIn = (
      Object.keys(preferences.providerInstances) as Array<ProviderInstanceId>
    ).filter((id) => preferences.providerInstances[id]?.useInAccountRouter === true);
    const candidates =
      optedIn.length < 2 || Option.isNone(providerRegistry)
        ? []
        : (yield* projections.getAccountFailoverCandidates({ now })).filter(
            (candidate) => !unrecorded.has(candidate.runId),
          );
    // Set before the snapshots are read, so a refresh in between still wakes the worker.
    awaitingTarget = candidates.length > 0;
    if (candidates.length === 0 || Option.isNone(providerRegistry)) {
      return { handled, wakeAt: Infinity };
    }
    const nowMs = DateTime.toEpochMillis(now);
    const providers = yield* providerRegistry.value.getProviders;
    const failures = yield* projections.getAccountUsageFailures({ now, instanceIds: optedIn });
    const blocks = deriveAccountBlocks({ failures, providers, now: nowMs });
    // One per target and sweep, so the next one sees its updated usage and blocks.
    const targets = new Set<ProviderInstanceId>();
    let wakeAt = Infinity;
    let withoutTarget = false;
    // The end of a block or of a usage window can give a waiting thread a target.
    const nextFree = Math.min(
      ...blocks.map((block) => block.until),
      ...providers
        .filter((provider) => optedIn.includes(provider.instanceId))
        .flatMap((provider) => provider.usageLimits?.windows ?? [])
        .map((window) => Date.parse(window.resetsAt ?? ""))
        .filter((reset) => reset > nowMs),
    );
    for (const candidate of candidates) {
      const command = failoverCommand(candidate, {
        settings: preferences,
        providers,
        order: preferences.providerOrder,
        blocks,
        now: nowMs,
      });
      if (command === null) {
        withoutTarget = true;
        wakeAt = nextFree;
        continue;
      }
      handled.add(candidate.threadId);
      const target = command.modelSelection!.instanceId;
      if (targets.has(target)) continue;
      targets.add(target);
      yield* threads.dispatch(command).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.account-failover.refused", {
            threadId: candidate.threadId,
            errors: errorNames(cause),
          }).pipe(
            // One attempt per run: record it, so normal recovery takes the thread.
            Effect.andThen(
              orchestrator.dispatch({
                type: "thread.account-failover.refuse",
                commandId: CommandId.make(
                  `account-failover-refused:${candidate.threadId}:${candidate.runId}`,
                ),
                threadId: candidate.threadId,
                runId: candidate.runId,
              }),
            ),
            Effect.catchCause((refusal) =>
              Effect.logWarning("orchestration-v2.account-failover.record-failed", {
                threadId: candidate.threadId,
                errors: errorNames(refusal),
              }).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    unrecorded.add(candidate.runId);
                    handled.delete(candidate.threadId);
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    }
    awaitingTarget = withoutTarget;
    return { handled, wakeAt };
  });

  if (Option.isSome(providerRegistry)) {
    yield* forkParked(
      Stream.runForEach(providerRegistry.value.streamChanges, () =>
        awaitingTarget ? due.invalidate : Effect.void,
      ),
    );
  }
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const failedOver = yield* failover(now, preferences);
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = failedOver.handled.size > 0;
    for (const thread of candidates) {
      if (failedOver.handled.has(thread.id)) continue;
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, Math.min(wakeAt ?? Infinity, failedOver.wakeAt), nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
