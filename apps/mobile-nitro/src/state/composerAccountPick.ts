/** How the composer's pending account choice moves with its model pick and its sends. */
import {
  isSentAccountPick,
  isStaleDraftAccount,
  nextDraftAccountPick,
  renewedDraftThreadAccount,
} from "@t3tools/client-runtime/account-router";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2AccountPick } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

interface AccountDraft {
  readonly modelSelection?: ModelSelection;
  readonly accountPick?: OrchestrationV2AccountPick;
  /** The thread's account when the draft's account was chosen. */
  readonly threadAccountId?: ProviderInstanceId;
}

export function withModelPick<Draft extends AccountDraft>(
  draft: Draft,
  modelSelection: ModelSelection,
  account: {
    /** The account the picker showed; without it, the draft's pick or the thread's. */
    readonly shownInstanceId?: ProviderInstanceId | null | undefined;
    readonly threadInstanceId: ProviderInstanceId | null;
    /** "Auto" names its own choice. */
    readonly accountPick?: OrchestrationV2AccountPick | undefined;
  },
): Draft & AccountDraft {
  const accountPick =
    account.accountPick ??
    nextDraftAccountPick({
      pickedInstanceId: modelSelection.instanceId,
      shownInstanceId:
        account.shownInstanceId ??
        draft.modelSelection?.instanceId ??
        account.threadInstanceId ??
        null,
      previous: draft.accountPick,
    });
  return {
    ...draft,
    modelSelection,
    ...(accountPick ? { accountPick } : {}),
    ...(account.threadInstanceId ? { threadAccountId: account.threadInstanceId } : {}),
  };
}

/** A pick is spent by the send that carried it; one made since belongs to the next message. */
export function withoutSentAccountPick<Draft extends AccountDraft>(
  draft: Draft,
  sentPick: OrchestrationV2AccountPick | undefined,
  sentInstanceId: ProviderInstanceId | undefined,
): Draft {
  const spent = isSentAccountPick({
    sentPick,
    sentInstanceId,
    draftPick: draft.accountPick,
    draftInstanceId: draft.modelSelection?.instanceId,
  });
  if (!spent) return draft;
  const { accountPick: _, ...rest } = draft;
  return rest as Draft;
}

/** A thread the server moved to another account takes the draft's account with it. */
export function withoutStaleAccount<Draft extends AccountDraft>(
  draft: Draft,
  previousThreadInstanceId: ProviderInstanceId | null,
  threadInstanceId: ProviderInstanceId | null,
): Draft {
  const account = {
    draftThreadInstanceId: draft.threadAccountId,
    threadInstanceId,
    draftInstanceId: draft.modelSelection?.instanceId ?? null,
  };
  if (!isStaleDraftAccount({ ...account, previousThreadInstanceId })) {
    const renewed = renewedDraftThreadAccount(account);
    return renewed && renewed !== draft.threadAccountId
      ? { ...draft, threadAccountId: renewed }
      : draft;
  }
  const { modelSelection: _, accountPick: __, threadAccountId: ___, ...rest } = draft;
  return rest as Draft;
}
