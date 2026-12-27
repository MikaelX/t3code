/**
 * The client side of the Claude account router: the manual provider order, the "Auto"
 * option, which pick a send carries, and the line that says why an account was chosen.
 */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2AccountPick,
  OrchestrationV2AccountRouteReason,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { type M, mSource, msg } from "gt-i18n";

type RouterSettings = Pick<
  ServerSettings,
  "providerInstances" | "projectSettingsOverrides" | "providerOrder"
>;

/** Older servers ignore the switch and the order, so their controls stay hidden. */
export function supportsAccountRouter(
  capabilities: Partial<Pick<ExecutionEnvironmentCapabilities, "accountRouter">> | null | undefined,
): boolean {
  return capabilities?.accountRouter === true;
}

/** Stable: listed ids first in saved order, unlisted items keep their incoming order. */
export function orderByProviderOrder<T>(
  items: ReadonlyArray<T>,
  providerOrder: ReadonlyArray<string>,
  getId: (item: T) => string,
): Array<T> {
  const rank = new Map<string, number>();
  for (const id of providerOrder) if (!rank.has(id)) rank.set(id, rank.size);
  return [...items].sort(
    (left, right) => (rank.get(getId(left)) ?? rank.size) - (rank.get(getId(right)) ?? rank.size),
  );
}

/**
 * Moves one listed provider within the full order. Providers the list does not show keep
 * their slots. Up and down actions pass `fromIndex - 1` or `fromIndex + 1`.
 */
export function moveProviderInOrder<Id extends string>(
  order: ReadonlyArray<Id>,
  listedIds: ReadonlyArray<Id>,
  fromIndex: number,
  toIndex: number,
): Array<Id> {
  const inList = (index: number) => index >= 0 && index < listedIds.length;
  if (!inList(fromIndex) || !inList(toIndex)) return [...order];
  const moved = [...listedIds];
  moved.splice(toIndex, 0, ...moved.splice(fromIndex, 1));
  const listed = new Set(listedIds);
  let next = 0;
  return order.map((id) => (listed.has(id) ? moved[next++]! : id));
}

/** A reorder shown ahead of the server. `saved` turns true once its own save has succeeded. */
export interface PendingProviderOrder {
  readonly order: ReadonlyArray<ProviderInstanceId>;
  readonly saved: boolean;
}

/**
 * The order to show in place of the saved one, or null once the save has succeeded and the
 * saved order is the one it wrote.
 */
export function heldProviderOrder(
  pending: PendingProviderOrder | null,
  savedOrder: ReadonlyArray<ProviderInstanceId>,
): ReadonlyArray<ProviderInstanceId> | null {
  if (pending === null) return null;
  const landed =
    pending.saved &&
    pending.order.length === savedOrder.length &&
    pending.order.every((id, index) => id === savedOrder[index]);
  return landed ? null : pending.order;
}

/** The pending order after `mine` finished saving. A newer move owns it by then and is kept. */
export function settleProviderOrder(
  current: PendingProviderOrder | null,
  mine: PendingProviderOrder,
  succeeded: boolean,
): PendingProviderOrder | null {
  if (current !== mine) return current;
  return succeeded ? { ...mine, saved: true } : null;
}

/** The opted-in Claude accounts the project allows, in manual order. */
export function accountRouterPool(
  settings: RouterSettings,
  projectId: ProjectId | null,
): Array<ProviderInstanceId> {
  const optedIn = (Object.keys(settings.providerInstances) as Array<ProviderInstanceId>).filter(
    (instanceId) => {
      const instance = settings.providerInstances[instanceId];
      return (
        instance?.driver === "claudeAgent" &&
        instance.useInAccountRouter === true &&
        resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)
      );
    },
  );
  return orderByProviderOrder(optedIn, settings.providerOrder, (instanceId) => instanceId);
}

export interface AccountRouterThread {
  readonly settings: RouterSettings;
  readonly projectId: ProjectId | null;
  readonly instanceId: ProviderInstanceId | null;
  /** A thread from a link (`thread.linkOrigin`) is never routed. */
  readonly linked?: boolean;
}

/** Whether the server may pick the account for a thread that is on `instanceId`. */
export function isAccountRouterActive(input: AccountRouterThread): boolean {
  if (input.linked || input.instanceId === null) return false;
  const pool = accountRouterPool(input.settings, input.projectId);
  return pool.length >= 2 && pool.includes(input.instanceId);
}

/**
 * The picker's "Auto" entry, or null when it is not offered. `targetInstanceId` is the
 * account to select with it: the current one when it is in the pool, else the first.
 */
export function accountAutoOption(
  input: AccountRouterThread & {
    /** `thread.accountRoute?.pinned`. */
    readonly pinned: boolean;
    readonly draftPick?: OrchestrationV2AccountPick | null | undefined;
  },
): { readonly selected: boolean; readonly targetInstanceId: ProviderInstanceId } | null {
  if (input.linked) return null;
  const pool = accountRouterPool(input.settings, input.projectId);
  if (pool.length < 2) return null;
  const inPool = input.instanceId !== null && pool.includes(input.instanceId);
  return {
    selected: inPool && (input.draftPick ? input.draftPick === "auto" : !input.pinned),
    targetInstanceId: inPool ? input.instanceId! : pool[0]!,
  };
}

/**
 * The draft's pick after the user picked a model in the picker. Choosing another account
 * pins it; another model on the same account keeps what was chosen before.
 */
export function nextDraftAccountPick(input: {
  readonly pickedInstanceId: ProviderInstanceId;
  readonly shownInstanceId: ProviderInstanceId | null;
  readonly previous?: OrchestrationV2AccountPick | null | undefined;
  /** See {@link pinsShownAccount}. */
  readonly pinAccount?: boolean | undefined;
}): OrchestrationV2AccountPick | undefined {
  return input.pickedInstanceId === input.shownInstanceId && !input.pinAccount
    ? (input.previous ?? undefined)
    : "manual";
}

/**
 * Whether a model pick also pins its account while "Auto" is selected: the user tapped that
 * account's own rail entry in this picker. Favourites, search and the account the picker
 * opened on change the model only.
 */
export function pinsShownAccount(input: {
  readonly autoSelected: boolean;
  /** The rail entry the user tapped since the picker opened. */
  readonly tappedRail: string | null | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly searching: boolean;
}): boolean {
  return input.autoSelected && !input.searching && input.tappedRail === input.instanceId;
}

/** The `accountPick` for `message.dispatch`, `provider.switch` or a thread launch. */
export function accountPickForDispatch(input: {
  readonly supported: boolean;
  readonly draftPick?: OrchestrationV2AccountPick | null | undefined;
}): OrchestrationV2AccountPick | undefined {
  return input.supported ? (input.draftPick ?? undefined) : undefined;
}

/**
 * Whether the draft still holds the pick a send carried. One made while it was sent, also of
 * another account, belongs to the next message.
 */
export function isSentAccountPick(input: {
  readonly sentPick: OrchestrationV2AccountPick | undefined;
  readonly sentInstanceId: ProviderInstanceId | null | undefined;
  readonly draftPick: OrchestrationV2AccountPick | null | undefined;
  readonly draftInstanceId: ProviderInstanceId | null | undefined;
}): boolean {
  if (input.sentPick === undefined || input.draftPick !== input.sentPick) return false;
  // A draft or a send without an account of its own has nothing to compare.
  return (
    input.draftInstanceId == null ||
    input.sentInstanceId == null ||
    input.draftInstanceId === input.sentInstanceId
  );
}

/** Whether the draft still names an account the thread has since moved away from. */
export function isStaleDraftAccount(input: {
  /** The thread's account when this client last looked; null on first sight. */
  readonly previousThreadInstanceId: ProviderInstanceId | null;
  /** The thread's account when the draft was made; outlasts leaving the thread and reloading. */
  readonly draftThreadInstanceId?: ProviderInstanceId | null | undefined;
  readonly threadInstanceId: ProviderInstanceId | null;
  readonly draftInstanceId: ProviderInstanceId | null;
}): boolean {
  const { threadInstanceId, draftInstanceId } = input;
  const previousThreadInstanceId = input.draftThreadInstanceId ?? input.previousThreadInstanceId;
  return (
    previousThreadInstanceId !== null &&
    threadInstanceId !== null &&
    previousThreadInstanceId !== threadInstanceId &&
    draftInstanceId !== null &&
    draftInstanceId !== threadInstanceId
  );
}

/**
 * The thread account to store with the draft from now on. A thread seen on the draft's account
 * renews it, so a later move away drops the draft instead of switching back. A send that fails
 * moves nothing, so the pick stays.
 */
export function renewedDraftThreadAccount(input: {
  readonly draftThreadInstanceId: ProviderInstanceId | null | undefined;
  readonly threadInstanceId: ProviderInstanceId | null;
  readonly draftInstanceId: ProviderInstanceId | null;
}): ProviderInstanceId | null | undefined {
  const { draftThreadInstanceId, threadInstanceId, draftInstanceId } = input;
  return draftThreadInstanceId && threadInstanceId !== null && draftInstanceId === threadInstanceId
    ? threadInstanceId
    : draftThreadInstanceId;
}

/** Why the router chose `account`, the account's display name. */
export function accountRouteReasonLabel(
  reason: OrchestrationV2AccountRouteReason,
  account: string,
  resolve: M = mSource,
): string {
  switch (reason) {
    case "soonest_weekly_reset":
      return resolve(msg`Using ${{ account }}: its weekly limit resets first`);
    case "manual_order":
      return resolve(msg`Using ${{ account }}: next in your account order`);
    case "weekly_low":
      return resolve(
        msg`Using ${{ account }}: the previous account's weekly limit is almost used up`,
      );
    case "session_exhausted":
      return resolve(msg`Using ${{ account }}: the previous account reached its session limit`);
    case "usage_limit_failure":
      return resolve(msg`Using ${{ account }} after a usage limit`);
  }
}
