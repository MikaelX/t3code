import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  accountRouterPool,
  deriveAccountBlocks,
  routeAccount,
  type AccountBlock,
} from "./accountRouter.ts";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const MODEL = "claude-fable-5-2";
const iso = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + minutes * 60_000));
const id = (value: string) => ProviderInstanceId.make(value);

const window = (
  windowId: string,
  usedPercent: number,
  resetsInMinutes?: number,
): ServerProviderUsageWindow => ({
  id: windowId,
  kind: windowId === "five_hour" ? "session" : "weekly",
  label: windowId,
  usedPercent,
  ...(resetsInMinutes === undefined ? {} : { resetsAt: iso(resetsInMinutes) }),
});

const account = (
  instanceId: string,
  options: {
    readonly windows?: ReadonlyArray<ServerProviderUsageWindow>;
    readonly checkedMinutesAgo?: number;
    readonly patch?: Partial<ServerProvider>;
  } = {},
): ServerProvider => ({
  instanceId: id(instanceId),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: iso(0),
  models: [{ slug: MODEL, name: "Fable", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  ...(options.windows
    ? {
        usageLimits: {
          checkedAt: iso(-(options.checkedMinutesAgo ?? 1)),
          windows: [...options.windows],
        },
      }
    : {}),
  ...options.patch,
});

const route = (input: {
  readonly pool: ReadonlyArray<ServerProvider>;
  readonly order?: ReadonlyArray<string>;
  readonly blocks?: ReadonlyArray<AccountBlock>;
  readonly current?: string;
  readonly excluded?: ReadonlyArray<string>;
}) =>
  routeAccount({
    pool: input.pool,
    model: MODEL,
    order: (input.order ?? []).map(id),
    blocks: input.blocks ?? [],
    now: NOW,
    ...(input.current ? { currentInstanceId: id(input.current) } : {}),
    ...(input.excluded ? { excluded: input.excluded.map(id) } : {}),
  });

/** Whether the router keeps a thread on an account with these windows. */
const eligible = (windows: ReadonlyArray<ServerProviderUsageWindow>) =>
  route({ pool: [account("a", { windows }), account("b")], current: "a" }) === null;

describe("0001 AC-1 eligibility", () => {
  it.each([
    ["weekly 97.9 used", [window("seven_day", 97.9, 60)], true],
    ["weekly 98 used", [window("seven_day", 98, 60)], false],
    ["weekly 98 without a reset", [window("seven_day", 98)], false],
    ["weekly 100 with a passed reset", [window("seven_day", 100, -1)], true],
    ["session 99.9 used", [window("five_hour", 99.9, 60)], true],
    ["session 100 used", [window("five_hour", 100, 60)], false],
    ["session 100 with a passed reset", [window("five_hour", 100, -1)], true],
    ["scoped window of the model", [window("seven_day_fable", 98, 60)], false],
    ["scoped window of another model", [window("seven_day_opus", 100, 60)], true],
    ["monthly spend used up", [window("monthly_spend", 100, 60)], true],
    ["overage allowed", [{ ...window("seven_day", 99, 60), overageAllowed: true }], false],
  ] as const)("%s", (_, windows, expected) => {
    expect(eligible(windows)).toBe(expected);
  });

  it.each([
    ["disabled", { enabled: false }],
    ["signed out", { auth: { status: "unauthenticated" as const } }],
    ["not installed", { installed: false }],
    ["unavailable", { availability: "unavailable" as const }],
    ["without the model", { models: [] }],
  ])("never targets an account that is %s", (_, patch) => {
    expect(route({ pool: [account("a", { patch }), account("b")] })?.instanceId).toBe("b");
  });

  it("returns null when no account can work", () => {
    const windows = [window("seven_day", 100, 60)];
    expect(
      route({ pool: [account("a", { windows }), account("b", { windows })], current: "a" }),
    ).toBeNull();
  });

  it("never targets an excluded or blocked account, and a model block covers only its model", () => {
    const pool = [account("a"), account("b")];
    expect(route({ pool, excluded: ["a"] })?.instanceId).toBe("b");
    const block = { instanceId: id("a"), model: null, until: NOW + 1 };
    expect(route({ pool, blocks: [block] })?.instanceId).toBe("b");
    expect(route({ pool, blocks: [{ ...block, until: NOW }] })?.instanceId).toBe("a");
    expect(route({ pool, blocks: [{ ...block, model: "claude-opus-5-6" }] })?.instanceId).toBe("a");
    expect(route({ pool, blocks: [{ ...block, model: MODEL }] })?.instanceId).toBe("b");
  });

  it.each([
    ["weekly_low", [window("seven_day", 99, 60)]],
    ["session_exhausted", [window("five_hour", 100, 60)]],
  ] as const)("says %s when that moves a thread", (reason, windows) => {
    expect(route({ pool: [account("a", { windows }), account("b")], current: "a" })).toEqual({
      instanceId: id("b"),
      reason,
    });
  });

  it("says usage_limit_failure when a block moves a thread", () => {
    expect(
      route({
        pool: [account("a"), account("b")],
        current: "a",
        blocks: [{ instanceId: id("a"), model: null, until: NOW + 1 }],
      }),
    ).toEqual({ instanceId: id("b"), reason: "usage_limit_failure" });
  });
});

describe("0001 AC-1 pool", () => {
  const decodeSettings = Schema.decodeSync(ServerSettings);
  const projectId = ProjectId.make("project-1");
  const claude = { driver: "claudeAgent", useInAccountRouter: true };
  const settings = decodeSettings({
    providerInstances: {
      a: claude,
      b: claude,
      off: { driver: "claudeAgent" },
      other: { driver: "codex", useInAccountRouter: true },
      hidden: claude,
    },
    projectSettingsOverrides: {
      "project-1": { providerInstances: { hidden: { enabled: false } } },
    },
  });
  const pool = (threadInstanceId: string, linked = false, from = settings) =>
    accountRouterPool({
      settings: from,
      projectId,
      threadInstanceId: id(threadInstanceId),
      linked,
    });

  it("holds the opted-in Claude accounts the project allows", () => {
    expect(pool("a")).toEqual(["a", "b"]);
  });

  it("is empty for a linked thread, another account or fewer than two accounts", () => {
    expect(pool("a", true)).toEqual([]);
    expect(pool("off")).toEqual([]);
    expect(pool("hidden")).toEqual([]);
    expect(pool("a", false, decodeSettings({ providerInstances: { a: claude } }))).toEqual([]);
  });
});

describe("0001 AC-2 ranking", () => {
  const weekly = (resetsInMinutes: number, checkedMinutesAgo?: number) => ({
    windows: [window("seven_day", 10, resetsInMinutes)],
    ...(checkedMinutesAgo === undefined ? {} : { checkedMinutesAgo }),
  });

  it.each([
    [
      "soonest weekly reset",
      [
        ["a", weekly(600)],
        ["b", weekly(60)],
      ],
      [],
      "b",
      true,
    ],
    [
      "fresh before unknown",
      [
        ["a", {}],
        ["b", weekly(600)],
      ],
      ["a", "b"],
      "b",
      true,
    ],
    [
      "fresh before stale",
      [
        ["a", weekly(60, 31)],
        ["b", weekly(600, 30)],
      ],
      [],
      "b",
      true,
    ],
    [
      "unknown by manual order",
      [
        ["a", {}],
        ["b", {}],
      ],
      ["b", "a"],
      "b",
      false,
    ],
    [
      "stale by manual order",
      [
        ["a", weekly(60, 45)],
        ["b", weekly(600, 45)],
      ],
      ["b"],
      "b",
      false,
    ],
    [
      "ties by manual order",
      [
        ["a", weekly(60)],
        ["b", weekly(60)],
      ],
      ["b", "a"],
      "b",
      true,
    ],
    [
      "a passed reset ranks as unknown",
      [
        ["a", weekly(-1)],
        ["b", weekly(600)],
      ],
      ["a"],
      "b",
      true,
    ],
  ] as const)("%s", (_, accounts, order, winner, fresh) => {
    expect(
      route({
        pool: accounts.map(([instanceId, options]) => account(instanceId, options)),
        order,
      }),
    ).toEqual({ instanceId: winner, reason: fresh ? "soonest_weekly_reset" : "manual_order" });
  });

  it("excludes stale data that shows exhaustion with a future reset", () => {
    const stale = { windows: [window("seven_day", 100, 60)], checkedMinutesAgo: 120 };
    expect(route({ pool: [account("a", stale), account("b")] })?.instanceId).toBe("b");
  });

  it("keeps an eligible current account", () => {
    expect(
      route({ pool: [account("a", weekly(600)), account("b", weekly(60))], current: "a" }),
    ).toBeNull();
  });
});

describe("0001 AC-5 blocks", () => {
  const failure = (patch: { resetAt?: string | null; failedMinutesAgo?: number } = {}) => ({
    instanceId: id("a"),
    model: MODEL,
    failedAt: iso(-(patch.failedMinutesAgo ?? 10)),
    resetAt: patch.resetAt ?? null,
  });
  const blocks = (
    input: ReturnType<typeof failure>,
    providers: ReadonlyArray<ServerProvider> = [],
  ) => deriveAccountBlocks({ failures: [input], providers, now: NOW });

  it("blocks the whole account until the reported reset", () => {
    expect(blocks(failure({ resetAt: iso(300) }))).toEqual([
      { instanceId: id("a"), model: null, until: NOW + 300 * 60_000 },
    ]);
  });

  it("blocks for 60 minutes after a failure without a reset, then expires", () => {
    expect(blocks(failure())).toEqual([
      { instanceId: id("a"), model: null, until: NOW + 50 * 60_000 },
    ]);
    expect(blocks(failure({ failedMinutesAgo: 60 }))).toEqual([]);
  });

  it("blocks only the model when its scoped window is exhausted", () => {
    const provider = account("a", { windows: [window("seven_day_fable", 100, 60)] });
    expect(blocks(failure(), [provider])[0]?.model).toBe(MODEL);
  });
});

describe("0001 NFR-2", () => {
  it.live("decides for 10 accounts in under 5 ms", () =>
    Effect.gen(function* () {
      const pool = Array.from({ length: 10 }, (_, index) =>
        account(`account-${index}`, {
          windows: [window("five_hour", 10, 60), window("seven_day", 10, 600 - index)],
        }),
      );
      const failures = pool.map((provider) => ({
        instanceId: provider.instanceId,
        model: MODEL,
        failedAt: iso(-120),
        resetAt: null,
      }));
      const runs = 100;
      const startedAt = yield* Clock.currentTimeNanos;
      for (let run = 0; run < runs; run += 1) {
        route({ pool, blocks: deriveAccountBlocks({ failures, providers: pool, now: NOW }) });
      }
      const elapsedMs = Number((yield* Clock.currentTimeNanos) - startedAt) / 1e6;
      expect(elapsedMs / runs).toBeLessThan(5);
    }),
  );
});
