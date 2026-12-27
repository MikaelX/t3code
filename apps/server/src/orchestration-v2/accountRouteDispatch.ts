/**
 * Claude account router (Plan 0001): what one command does to a thread's account.
 * Pure. The orchestrator applies the answer and writes the events.
 */
import type {
  OrchestrationV2AccountPick,
  OrchestrationV2AccountRoute,
  OrchestrationV2AccountRoutePick,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { type AccountBlock, routeAccount } from "./accountRouter.ts";

/** Whether `accountPick` is honoured: the user's own client, not an agent, schedule or peer. */
export function isUserClientCommand(command: {
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  readonly scheduledTaskId?: unknown;
  readonly linkedSender?: unknown;
}): boolean {
  return (
    command.createdBy === "user" &&
    (command.creationSource === "web" || command.creationSource === "mobile") &&
    command.scheduledTaskId === undefined &&
    command.linkedSender === undefined
  );
}

/** The pin after a command: a user's pick decides it, and a named account pins. */
export function pinnedAfter(input: {
  readonly pinned: boolean;
  readonly pick: OrchestrationV2AccountPick | undefined;
  readonly named: boolean;
}): boolean {
  if (input.pick !== undefined) return input.pick === "manual";
  return input.named || input.pinned;
}

export interface DispatchAccountInput {
  /** `accountRouterPool` of the thread; empty means the router is not active for it. */
  readonly pool: ReadonlyArray<ProviderInstanceId>;
  readonly threadInstanceId: ProviderInstanceId;
  /** The account the command asks for, or the thread's. */
  readonly requestedInstanceId: ProviderInstanceId;
  readonly requestedIsClaude: boolean;
  readonly route: OrchestrationV2AccountRoute | undefined;
  /** A user client's `accountPick`; undefined from every other source. */
  readonly pick: OrchestrationV2AccountPick | undefined;
  readonly named: boolean;
  readonly hasRuns: boolean;
  /** A run is active or queued: never moved mid-turn. */
  readonly busy: boolean;
  readonly model: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly order: ReadonlyArray<ProviderInstanceId>;
  readonly blocks: ReadonlyArray<AccountBlock>;
  readonly now: number;
}

export interface DispatchAccount {
  readonly instanceId: ProviderInstanceId;
  /** Set when the router chose the account. */
  readonly pick: OrchestrationV2AccountRoutePick | null;
}

/** The account when no ranking is needed, so `blocks` need not be read; null when it is. */
export function unrankedDispatchAccount(
  input: Omit<DispatchAccountInput, "blocks">,
): DispatchAccount | null {
  const requested = { instanceId: input.requestedInstanceId, pick: null };
  // The user or a named source chose it, or the command leaves Claude.
  if (input.pool.length === 0 || input.pick === "manual" || input.named) return requested;
  if (!input.requestedIsClaude) return requested;
  // A client can resend an old draft, so without a pick the thread keeps its account.
  if (input.busy || (input.pick === undefined && input.route?.pinned === true)) {
    return { instanceId: input.threadInstanceId, pick: null };
  }
  return null;
}

export function decideDispatchAccount(input: DispatchAccountInput): DispatchAccount {
  const unranked = unrankedDispatchAccount(input);
  if (unranked !== null) return unranked;
  const pick = routeAccount({
    pool: input.providers.filter((provider) => input.pool.includes(provider.instanceId)),
    model: input.model,
    order: input.order,
    blocks: input.blocks,
    now: input.now,
    ...(input.hasRuns ? { currentInstanceId: input.threadInstanceId } : {}),
  });
  return { instanceId: pick?.instanceId ?? input.threadInstanceId, pick };
}
