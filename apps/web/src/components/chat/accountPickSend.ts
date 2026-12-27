import {
  accountPickForDispatch,
  isSentAccountPick,
  supportsAccountRouter,
} from "@t3tools/client-runtime/account-router";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2AccountPick } from "@t3tools/contracts/orchestrationV2";

import { useAccountPickStore } from "../../accountPickStore";
import {
  type ComposerThreadTarget,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";

/** The `accountPick` the next send on this thread carries. */
export function readAccountPick(threadRef: ScopedThreadRef) {
  return accountPickForDispatch({
    supported: supportsAccountRouter(
      appAtomRegistry.get(serverEnvironment.configValueAtom(threadRef.environmentId))?.environment
        .capabilities,
    ),
    draftPick: useAccountPickStore.getState().picks[composerTargetKey(threadRef)],
  });
}

/** A pick is spent by the send that carried it; one made since belongs to the next message. */
export function forgetSentAccountPick(
  target: ComposerThreadTarget,
  sentPick: OrchestrationV2AccountPick | undefined,
  sentInstanceId: ProviderInstanceId | undefined,
) {
  const store = useAccountPickStore.getState();
  const key = composerTargetKey(target);
  const spent = isSentAccountPick({
    sentPick,
    sentInstanceId,
    draftPick: store.picks[key],
    draftInstanceId: useComposerDraftStore.getState().getComposerDraft(target)?.activeProvider,
  });
  if (spent) store.setPick(key, undefined);
}
