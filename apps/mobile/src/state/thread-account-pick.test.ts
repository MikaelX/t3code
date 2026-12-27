import { accountPickForDispatch } from "@t3tools/client-runtime/account-router";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { modelPickAccountSettings } from "./thread-account-pick";

const claude = ProviderInstanceId.make("claude");

it("[0001 AC-10] sends a pin of the shown account", () => {
  const sent = (pinAccount: boolean) =>
    accountPickForDispatch({
      supported: true,
      draftPick: modelPickAccountSettings({
        pickedInstanceId: claude,
        shownInstanceId: claude,
        threadAccountId: claude,
        pinAccount,
      }).accountPick,
    });
  expect(sent(false)).toBeUndefined();
  expect(sent(true)).toBe("manual");
});
