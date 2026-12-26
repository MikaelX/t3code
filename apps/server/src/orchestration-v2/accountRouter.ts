/**
 * Claude account router (Plan 0001): which opted-in account a thread uses.
 * Pure. Callers read the settings, snapshots and failures and apply the answer.
 */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AccountRoutePick } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { windowLimitsModel } from "@t3tools/shared/usageLimits";

import { orderProviderSnapshots } from "../provider/providerStatusCache.ts";

/** A weekly allowance at or above this is too low to start on: 2% or less remains. */
const WEEKLY_LIMIT_PERCENT = 98;
const SESSION_LIMIT_PERCENT = 100;
/** Older usage data does not decide the ranking. */
const FRESH_USAGE_MS = 30 * 60_000;
/** How long a failure without a reported reset blocks its account. */
const DEFAULT_BLOCK_MS = 60 * 60_000;

/** An account that cannot work after a usage-limit failure. `model: null` covers every model. */
export interface AccountBlock {
  readonly instanceId: ProviderInstanceId;
  readonly model: string | null;
  readonly until: number;
}

/** A usage-limit failure as the projection records it. */
export interface AccountUsageFailure {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly failedAt: string;
  readonly resetAt: string | null;
}

/**
 * The accounts the router may move a thread between. Empty when the router is not
 * active for it: a linked thread, an account that is not in the pool, or fewer
 * than two accounts.
 */
export function accountRouterPool(input: {
  readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
  readonly projectId: ProjectId | null;
  readonly threadInstanceId: ProviderInstanceId;
  /** The thread has a `linkOrigin`. */
  readonly linked: boolean;
}): ReadonlyArray<ProviderInstanceId> {
  if (input.linked) return [];
  const pool = (Object.keys(input.settings.providerInstances) as Array<ProviderInstanceId>).filter(
    (instanceId) => {
      const instance = input.settings.providerInstances[instanceId];
      return (
        instance?.driver === "claudeAgent" &&
        instance.useInAccountRouter === true &&
        resolveProjectProviderInstanceEnabled(input.settings, input.projectId, instanceId)
      );
    },
  );
  return pool.length >= 2 && pool.includes(input.threadInstanceId) ? pool : [];
}

/** Whether a window still limits: a passed reset counts as unused. */
function reached(window: ServerProviderUsageWindow, percent: number, now: number): boolean {
  if (window.usedPercent < percent) return false;
  return !(window.resetsAt && Date.parse(window.resetsAt) <= now);
}

function modelWindows(provider: ServerProvider, model: string) {
  return (provider.usageLimits?.windows ?? []).filter(
    (window) =>
      (window.id === "five_hour" || window.id.startsWith("seven_day")) &&
      windowLimitsModel(window, model) &&
      (window.modelIds === undefined || window.modelIds.includes(model)),
  );
}

/** Failures that still block, shared by every thread of the server. */
export function deriveAccountBlocks(input: {
  readonly failures: ReadonlyArray<AccountUsageFailure>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
}): ReadonlyArray<AccountBlock> {
  return input.failures.flatMap((failure) => {
    const reset = Date.parse(failure.resetAt ?? "");
    const until = Number.isFinite(reset) ? reset : Date.parse(failure.failedAt) + DEFAULT_BLOCK_MS;
    if (!(until > input.now)) return [];
    const provider = input.providers.find((entry) => entry.instanceId === failure.instanceId);
    const scoped =
      provider !== undefined &&
      modelWindows(provider, failure.model).some(
        (window) =>
          window.id.startsWith("seven_day_") && reached(window, SESSION_LIMIT_PERCENT, input.now),
      );
    return [{ instanceId: failure.instanceId, model: scoped ? failure.model : null, until }];
  });
}

type Ineligibility = "unavailable" | "usage_limit_failure" | "session_exhausted" | "weekly_low";

function ineligibility(
  provider: ServerProvider,
  input: {
    readonly model: string;
    readonly blocks: ReadonlyArray<AccountBlock>;
    readonly now: number;
  },
): Ineligibility | null {
  if (
    !provider.enabled ||
    !provider.installed ||
    !isProviderAvailable(provider) ||
    provider.auth.status === "unauthenticated" ||
    !provider.models.some(
      (model) => model.slug === input.model || model.aliases?.includes(input.model),
    )
  )
    return "unavailable";
  if (
    input.blocks.some(
      (block) =>
        block.instanceId === provider.instanceId &&
        (block.model === null || block.model === input.model) &&
        block.until > input.now,
    )
  )
    return "usage_limit_failure";
  const windows = modelWindows(provider, input.model);
  if (
    windows.some(
      (window) => window.id !== "five_hour" && reached(window, WEEKLY_LIMIT_PERCENT, input.now),
    )
  )
    return "weekly_low";
  if (
    windows.some(
      (window) => window.id === "five_hour" && reached(window, SESSION_LIMIT_PERCENT, input.now),
    )
  )
    return "session_exhausted";
  return null;
}

/** The weekly reset that ranks an account; infinity when its usage is missing or stale. */
function weeklyReset(provider: ServerProvider, now: number): number {
  const usage = provider.usageLimits;
  if (!usage || !(now - Date.parse(usage.checkedAt) <= FRESH_USAGE_MS)) return Infinity;
  const reset = Date.parse(
    usage.windows.find((window) => window.id === "seven_day")?.resetsAt ?? "",
  );
  return reset > now ? reset : Infinity;
}

/**
 * The account to move to, or null to leave the thread where it is: its current
 * account is eligible, or no account is.
 */
export function routeAccount(input: {
  /** Snapshots of the accounts from `accountRouterPool`. */
  readonly pool: ReadonlyArray<ServerProvider>;
  readonly model: string;
  /** `ServerSettings.providerOrder`. */
  readonly order: ReadonlyArray<ProviderInstanceId>;
  readonly blocks: ReadonlyArray<AccountBlock>;
  readonly now: number;
  /** The account of a thread that has runs. Kept while it is eligible. */
  readonly currentInstanceId?: ProviderInstanceId;
  /** Never a target, such as the accounts a failover chain already left. */
  readonly excluded?: ReadonlyArray<ProviderInstanceId>;
}): OrchestrationV2AccountRoutePick | null {
  const current = input.pool.find((provider) => provider.instanceId === input.currentInstanceId);
  const why = current === undefined ? null : ineligibility(current, input);
  if (current !== undefined && why === null) return null;
  const ranked = orderProviderSnapshots(
    input.pool.filter(
      (provider) =>
        !input.excluded?.includes(provider.instanceId) && ineligibility(provider, input) === null,
    ),
    input.order,
  )
    .map((provider) => ({ provider, reset: weeklyReset(provider, input.now) }))
    // Stable, so ties keep the manual order. Infinity minus infinity is NaN, which counts as a tie.
    .toSorted((left, right) => left.reset - right.reset || 0);
  const winner = ranked[0];
  if (winner === undefined) return null;
  return {
    instanceId: winner.provider.instanceId,
    reason:
      why !== null && why !== "unavailable"
        ? why
        : winner.reset === Infinity
          ? "manual_order"
          : "soonest_weekly_reset",
  };
}
