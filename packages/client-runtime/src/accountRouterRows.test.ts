import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { accountRouteLine, moveProviderByStep } from "./accountRouterRows.ts";

const id = (value: string) => ProviderInstanceId.make(value);

describe("[0001 AC-10] moveProviderByStep", () => {
  const input = {
    providerOrder: [id("codex"), id("work")],
    knownIds: [id("home"), id("codex"), id("work")],
    listedIds: [id("codex"), id("work"), id("home")],
  };

  it("moves a listed provider one step up or down in the full order", () => {
    expect(moveProviderByStep({ ...input, id: id("work"), step: -1 })).toEqual([
      "work",
      "codex",
      "home",
    ]);
    expect(moveProviderByStep({ ...input, id: id("work"), step: 1 })).toEqual([
      "codex",
      "home",
      "work",
    ]);
  });

  it("has no move past either end", () => {
    expect(moveProviderByStep({ ...input, id: id("codex"), step: -1 })).toBeNull();
    expect(moveProviderByStep({ ...input, id: id("home"), step: 1 })).toBeNull();
  });
});

describe("[0001 AC-10] accountRouteLine", () => {
  const settings = {
    providerInstances: {
      [id("work")]: { driver: "claudeAgent" as never, displayName: "Work" },
    },
  };

  it("names the account by its display name, else its id", () => {
    expect(accountRouteLine(settings, { instanceId: id("work"), reason: "manual_order" })).toBe(
      "Using Work: next in your account order",
    );
    expect(accountRouteLine(undefined, { instanceId: id("gone"), reason: "manual_order" })).toBe(
      "Using gone: next in your account order",
    );
  });
});
