import { useAtomValue } from "@effect/atom-react";
import {
  accountAutoOption,
  isStaleDraftAccount,
  renewedDraftThreadAccount,
  supportsAccountRouter,
} from "@t3tools/client-runtime/account-router";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AccountRoute } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useEffect, useRef } from "react";

import { useAccountPickStore } from "../../accountPickStore";
import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { composerTargetKey } from "../../composerDraftStore";
import { serverEnvironment } from "../../state/server";

/** The "Auto" entry for a thread, and the reset of a draft account the thread moved away from. */
export function useAccountRouter(input: {
  readonly environmentId: EnvironmentId;
  readonly target: ComposerThreadTarget;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  /** The server thread's account; null for a thread that has not started. */
  readonly threadInstanceId: ProviderInstanceId | null;
  /** The account the composer shows. */
  readonly shownInstanceId: ProviderInstanceId | null;
  readonly accountRoute: OrchestrationV2AccountRoute | undefined;
  readonly linked: boolean;
  readonly onSelectAccount: (instanceId: ProviderInstanceId) => void;
}) {
  const { target, threadId, threadInstanceId, onSelectAccount } = input;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(input.environmentId));
  const supported = useAtomValue(serverEnvironment.configValueAtom(input.environmentId), (config) =>
    supportsAccountRouter(config?.environment.capabilities),
  );
  const key = composerTargetKey(target);
  const draftPick = useAccountPickStore((store) => store.picks[key]);

  const seen = useRef<{ threadId: ThreadId | null; instanceId: ProviderInstanceId | null }>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the stored composer draft in step with a move the server made to the thread.
  useEffect(() => {
    const previous = seen.current?.threadId === threadId ? seen.current.instanceId : null;
    seen.current = { threadId, instanceId: threadInstanceId };
    const store = useComposerDraftStore.getState();
    const draftInstanceId = store.getComposerDraft(target)?.activeProvider ?? null;
    const draftThreadInstanceId = useAccountPickStore.getState().threadAccounts[key];
    const stale = isStaleDraftAccount({
      previousThreadInstanceId: previous,
      draftThreadInstanceId,
      threadInstanceId,
      draftInstanceId,
    });
    if (!supported) return;
    if (!stale) {
      const renewed = renewedDraftThreadAccount({
        draftThreadInstanceId,
        threadInstanceId,
        draftInstanceId,
      });
      if (renewed) useAccountPickStore.getState().setThreadAccount(key, renewed);
      return;
    }
    store.dropDraftAccount(target);
    useAccountPickStore.getState().setPick(key, undefined);
    useAccountPickStore.getState().setThreadAccount(key, null);
  }, [supported, threadId, threadInstanceId, target, key]);

  const option =
    supported && settings
      ? accountAutoOption({
          settings,
          projectId: input.projectId,
          instanceId: input.shownInstanceId,
          linked: input.linked,
          pinned: input.accountRoute?.pinned === true,
          draftPick,
        })
      : null;
  const selected = option?.selected;
  const targetInstanceId = option?.targetInstanceId;
  return targetInstanceId === undefined
    ? null
    : {
        selected: selected === true,
        onSelect: () => {
          onSelectAccount(targetInstanceId);
          useAccountPickStore.getState().setPick(key, "auto");
        },
      };
}
