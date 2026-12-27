import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import {
  withModelPick,
  withoutSentAccountPick,
  withoutStaleAccount,
} from "./composerAccountPick.ts";

const claude = ProviderInstanceId.make("claude");
const work = ProviderInstanceId.make("work");
const on = (instanceId: ProviderInstanceId, model = "opus"): ModelSelection => ({
  instanceId,
  model,
});

it("[0001 AC-10] pins another account, keeps the choice on the same one and takes Auto", () => {
  const manual = withModelPick({}, on(work), { threadInstanceId: claude });
  expect(manual.accountPick).toBe("manual");
  expect(withModelPick(manual, on(work, "haiku"), { threadInstanceId: claude }).accountPick).toBe(
    "manual",
  );
  expect(
    withModelPick(manual, on(claude), { threadInstanceId: claude, accountPick: "auto" })
      .accountPick,
  ).toBe("auto");
  expect(withModelPick({}, on(claude, "haiku"), { threadInstanceId: claude })).not.toHaveProperty(
    "accountPick",
  );
});

it("[0001 AC-10] forgets only the pick a send carried", () => {
  const draft = { accountPick: "manual" as const, modelSelection: on(work) };
  expect(withoutSentAccountPick(draft, "manual", work)).toEqual({ modelSelection: on(work) });
  expect(withoutSentAccountPick(draft, "auto", work)).toBe(draft);
  expect(withoutSentAccountPick(draft, undefined, work)).toBe(draft);
  // Another account, picked while the send was in flight.
  expect(withoutSentAccountPick(draft, "manual", claude)).toBe(draft);
});

it("[0001 AC-10] drops a draft account once the server moved the thread", () => {
  const draft = { modelSelection: on(work), accountPick: "manual" as const };
  expect(withoutStaleAccount(draft, null, claude)).toBe(draft);
  expect(withoutStaleAccount(draft, claude, ProviderInstanceId.make("other"))).toEqual({});
});

it("[0001 AC-10] drops a draft account the thread moved away from while it was off screen", () => {
  const draft = withModelPick({}, on(work), { threadInstanceId: claude });
  const third = ProviderInstanceId.make("third");
  // First sight of the thread again: no previous account, only the one the draft was made on.
  expect(withoutStaleAccount(draft, null, third)).not.toHaveProperty("modelSelection");
  expect(withoutStaleAccount(draft, null, claude)).toBe(draft);
  const old = { modelSelection: on(work), accountPick: "manual" as const };
  expect(withoutStaleAccount(old, null, third)).toBe(old);
});

it("[0001 AC-10] drops a sent draft account once the thread moves back, even after leaving it", () => {
  const draft = withModelPick({}, on(work), { threadInstanceId: claude });
  // A failed send leaves the thread where it was, and the pick with it.
  expect(withoutStaleAccount(draft, claude, claude)).toBe(draft);
  const arrived = withoutStaleAccount(draft, claude, work);
  expect(arrived.modelSelection).toEqual(on(work));
  expect(withoutStaleAccount(arrived, null, claude)).not.toHaveProperty("modelSelection");
});

it("[0001 AC-10] keeps a pin on the shown account for the next send", () => {
  const draft = withModelPick({}, on(claude), {
    shownInstanceId: claude,
    threadInstanceId: claude,
    accountPick: "manual",
  });
  expect(draft.accountPick).toBe("manual");
});
