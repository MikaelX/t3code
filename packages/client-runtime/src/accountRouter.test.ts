import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  accountAutoOption,
  accountPickForDispatch,
  accountRouteReasonLabel,
  accountRouterPool,
  heldProviderOrder,
  isAccountRouterActive,
  isStaleDraftAccount,
  pinsShownAccount,
  moveProviderInOrder,
  nextDraftAccountPick,
  orderByProviderOrder,
  settleProviderOrder,
  supportsAccountRouter,
} from "./accountRouter.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const projectId = ProjectId.make("project-1");
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [id("work")]: { driver: claude, useInAccountRouter: true },
    [id("home")]: { driver: claude, useInAccountRouter: true },
    [id("spare")]: { driver: claude },
    [id("codex")]: { driver: codex, useInAccountRouter: true },
  },
  providerOrder: [id("home")],
};

describe("provider order", () => {
  it("moves a listed provider while unlisted providers keep their place", () => {
    const order = [id("a"), id("b"), id("c"), id("d")];
    expect(moveProviderInOrder(order, [id("b"), id("c"), id("d")], 2, 1)).toEqual([
      "a",
      "b",
      "d",
      "c",
    ]);
    expect(moveProviderInOrder(order, [id("b"), id("d")], 1, 0)).toEqual(["a", "d", "c", "b"]);
    expect(moveProviderInOrder(order, [id("b"), id("d")], 0, -1)).toEqual(order);
  });

  it("puts listed ids first and keeps the rest in their incoming order", () => {
    expect(orderByProviderOrder(["a", "b", "c"], ["c", "c"], (value) => value)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("holds a move until its own save lands", () => {
    const saved = [id("a"), id("b")];
    const first = { order: [id("b"), id("a")], saved: false };
    const undo = { order: saved, saved: false };
    expect(heldProviderOrder(undo, saved)).toEqual(saved);
    expect(settleProviderOrder(undo, first, true)).toBe(undo);
    const landed = settleProviderOrder(undo, undo, true);
    expect(heldProviderOrder(landed, first.order)).toEqual(saved);
    expect(heldProviderOrder(landed, saved)).toBeNull();
    expect(settleProviderOrder(undo, undo, false)).toBeNull();
  });
});

describe("account router state", () => {
  it("is supported only when the server says so", () => {
    expect(supportsAccountRouter(undefined)).toBe(false);
    expect(supportsAccountRouter({})).toBe(false);
    expect(supportsAccountRouter({ accountRouter: true })).toBe(true);
  });

  it("pools opted-in Claude accounts in manual order, without project-disabled ones", () => {
    expect(accountRouterPool(settings, projectId)).toEqual(["home", "work"]);
    expect(
      accountRouterPool(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [id("home")]: { enabled: false } } },
          },
        },
        projectId,
      ),
    ).toEqual(["work"]);
  });

  it("is active for an opted-in account with another one, outside linked threads", () => {
    const active = { settings, projectId, instanceId: id("work") };
    expect(isAccountRouterActive(active)).toBe(true);
    expect(isAccountRouterActive({ ...active, instanceId: id("spare") })).toBe(false);
    expect(isAccountRouterActive({ ...active, linked: true })).toBe(false);
  });

  it("offers Auto with two accounts and shows whether it is selected", () => {
    const base = { settings, projectId, instanceId: id("work"), pinned: false };
    expect(accountAutoOption(base)).toEqual({ selected: true, targetInstanceId: "work" });
    expect(accountAutoOption({ ...base, pinned: true })?.selected).toBe(false);
    expect(accountAutoOption({ ...base, pinned: true, draftPick: "auto" })?.selected).toBe(true);
    expect(accountAutoOption({ ...base, draftPick: "manual" })?.selected).toBe(false);
    expect(accountAutoOption({ ...base, instanceId: id("spare") })).toEqual({
      selected: false,
      targetInstanceId: "home",
    });
    expect(accountAutoOption({ ...base, linked: true })).toBeNull();
    expect(accountAutoOption({ ...base, settings: DEFAULT_SERVER_SETTINGS })).toBeNull();
  });

  it("marks a change of account as manual and keeps the pick for the same account", () => {
    const shown = { shownInstanceId: id("work") };
    expect(nextDraftAccountPick({ ...shown, pickedInstanceId: id("home") })).toBe("manual");
    expect(nextDraftAccountPick({ ...shown, pickedInstanceId: id("work") })).toBeUndefined();
    expect(nextDraftAccountPick({ ...shown, pickedInstanceId: id("work"), previous: "auto" })).toBe(
      "auto",
    );
  });

  it("sends a pick only to a server that supports the router", () => {
    expect(accountPickForDispatch({ supported: true, draftPick: "auto" })).toBe("auto");
    expect(accountPickForDispatch({ supported: false, draftPick: "auto" })).toBeUndefined();
    expect(accountPickForDispatch({ supported: true, draftPick: null })).toBeUndefined();
  });

  it("drops a draft account once the thread moves to another one", () => {
    const moved = {
      previousThreadInstanceId: id("work"),
      threadInstanceId: id("home"),
      draftInstanceId: id("work"),
    };
    expect(isStaleDraftAccount(moved)).toBe(true);
    expect(isStaleDraftAccount({ ...moved, previousThreadInstanceId: id("home") })).toBe(false);
    expect(isStaleDraftAccount({ ...moved, draftInstanceId: id("home") })).toBe(false);
    expect(isStaleDraftAccount({ ...moved, draftInstanceId: null })).toBe(false);
    expect(isStaleDraftAccount({ ...moved, previousThreadInstanceId: null })).toBe(false);
  });

  it("names the account and the reason", () => {
    expect(accountRouteReasonLabel("usage_limit_failure", "Work")).toBe(
      "Using Work after a usage limit",
    );
    expect(accountRouteReasonLabel("manual_order", "Work")).toContain("Work");
  });
});

it("[0001 AC-9] judges a draft by the account it was made on, seen on screen or not", () => {
  const made = ProviderInstanceId.make("made");
  const now = ProviderInstanceId.make("now");
  const input = { previousThreadInstanceId: null, threadInstanceId: now, draftInstanceId: made };
  expect(isStaleDraftAccount({ ...input, draftThreadInstanceId: made })).toBe(true);
  expect(isStaleDraftAccount({ ...input, draftThreadInstanceId: now })).toBe(false);
  // Drafts stored without the field keep the on-screen rule.
  expect(isStaleDraftAccount(input)).toBe(false);
});

it("[0001 AC-9] pins the shown account when its own rail entry was used", () => {
  const work = ProviderInstanceId.make("work");
  const tap = { autoSelected: true, tappedRail: "work", instanceId: work, searching: false };
  expect(pinsShownAccount(tap)).toBe(true);
  expect(pinsShownAccount({ ...tap, tappedRail: undefined })).toBe(false);
  expect(pinsShownAccount({ ...tap, tappedRail: "favorites" })).toBe(false);
  expect(pinsShownAccount({ ...tap, searching: true })).toBe(false);
  expect(pinsShownAccount({ ...tap, autoSelected: false })).toBe(false);
  const same = { pickedInstanceId: work, shownInstanceId: work };
  expect(nextDraftAccountPick({ ...same, pinAccount: true })).toBe("manual");
  expect(nextDraftAccountPick(same)).toBeUndefined();
});
