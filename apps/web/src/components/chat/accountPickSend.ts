import {
  accountPickForDispatch,
  supportsAccountRouter,
} from "@t3tools/client-runtime/account-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2AccountPick } from "@t3tools/contracts/orchestrationV2";

import { useAccountPickStore } from "../../accountPickStore";
import { composerTargetKey } from "../../composerDraftStore";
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
  threadRef: ScopedThreadRef,
  sent: OrchestrationV2AccountPick | undefined,
) {
  const store = useAccountPickStore.getState();
  const key = composerTargetKey(threadRef);
  if (sent !== undefined && store.picks[key] === sent) store.setPick(key, undefined);
}
