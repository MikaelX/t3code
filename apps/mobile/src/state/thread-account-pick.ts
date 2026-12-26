/** The account part of the composer draft after a model pick on an existing thread. */
import { nextDraftAccountPick } from "@t3tools/client-runtime/account-router";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export function modelPickAccountSettings(
  input: Parameters<typeof nextDraftAccountPick>[0] & {
    readonly threadAccountId: ProviderInstanceId | null | undefined;
  },
) {
  const { threadAccountId, ...pick } = input;
  return {
    ...(threadAccountId ? { threadAccountId } : {}),
    accountPick: nextDraftAccountPick(pick),
  };
}
