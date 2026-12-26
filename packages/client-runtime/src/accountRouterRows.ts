/** The account router logic both mobile clients share for their rows. */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AccountPick,
  OrchestrationV2AccountRoutePick,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { type M, mSource } from "gt-i18n";

import {
  accountAutoOption,
  accountRouteReasonLabel,
  moveProviderInOrder,
  orderByProviderOrder,
  supportsAccountRouter,
} from "./accountRouter.ts";
import { providerInstanceName } from "./providerInstanceSettings.ts";

/**
 * The order after an up (-1) or down (1) action on a listed row, or null past either end.
 * `knownIds` is every provider, so the save keeps the place of those not listed.
 */
export function moveProviderByStep(input: {
  readonly providerOrder: ReadonlyArray<ProviderInstanceId>;
  readonly knownIds: ReadonlyArray<ProviderInstanceId>;
  readonly listedIds: ReadonlyArray<ProviderInstanceId>;
  readonly id: ProviderInstanceId;
  readonly step: -1 | 1;
}): Array<ProviderInstanceId> | null {
  const listed = orderByProviderOrder(input.listedIds, input.providerOrder, (id) => id);
  const from = listed.indexOf(input.id);
  const to = from + input.step;
  if (from < 0 || to < 0 || to >= listed.length) return null;
  const known = orderByProviderOrder(
    [...new Set([...input.knownIds, ...listed])],
    input.providerOrder,
    (id) => id,
  );
  return moveProviderInOrder(known, listed, from, to);
}

/** The reason line of a notice or handoff the account router wrote. */
export function accountRouteLine(
  settings: Partial<Pick<ServerSettings, "providerInstances">> | null | undefined,
  pick: OrchestrationV2AccountRoutePick,
  resolve: M = mSource,
): string {
  const instance = settings?.providerInstances?.[pick.instanceId];
  const account = instance ? providerInstanceName(instance) : pick.instanceId;
  return accountRouteReasonLabel(pick.reason, account, resolve);
}

/** The picker's "Auto" entry, with the model it selects; null where none is offered. */
export function resolveAccountAuto<Option extends { readonly selection: ModelSelection }>(
  config: ServerConfig | null | undefined,
  options: ReadonlyArray<Option>,
  input: {
    readonly projectId: ProjectId | null;
    readonly selection: ModelSelection | null;
    /** `thread.linkOrigin` is set. */
    readonly linked: boolean;
    /** `thread.accountRoute?.pinned`. */
    readonly pinned: boolean;
    readonly draftPick: OrchestrationV2AccountPick | undefined;
  },
): { readonly selected: boolean; readonly option: Option } | null {
  if (!config?.settings || !supportsAccountRouter(config.environment.capabilities)) return null;
  const auto = accountAutoOption({
    settings: config.settings,
    projectId: input.projectId,
    instanceId: input.selection?.instanceId ?? null,
    linked: input.linked,
    pinned: input.pinned,
    draftPick: input.draftPick,
  });
  if (!auto) return null;
  const onTarget = options.filter(
    (option) => option.selection.instanceId === auto.targetInstanceId,
  );
  const option =
    onTarget.find((candidate) => candidate.selection.model === input.selection?.model) ??
    onTarget[0];
  return option ? { selected: auto.selected, option } : null;
}
