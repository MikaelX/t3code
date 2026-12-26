import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const Atom = await import("effect/reactivity/Atom");
  const config = Atom.make({ environment: { capabilities: { accountRouter: true } } });
  const settings = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => config) as never,
      settingsValueAtom: (() => settings) as never,
    },
  };
});

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
  };
});

import { render } from "../../../test/render";
import { useAccountPickStore } from "../../accountPickStore";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { AccountAutoContext } from "./accountAuto";
import { readAccountPick } from "./accountPickSend";
import { ComposerModelPicker } from "./ComposerFooterControls";
import { useAccountRouter } from "./useAccountRouter";
import {
  composerTargetKey,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

function setup() {
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  mocks.setModelSelection = setModelSelection;
  return { setModelSelection };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return { environmentId, id: ThreadId.make(id), modelSelection: stored } as EnvironmentThreadShell;
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  model?: string;
  settings?: UnifiedSettings;
  providers?: ReadonlyArray<ServerProvider>;
  draftTarget?: Parameters<typeof useComposerSelection>[0]["composerDraftTarget"];
}) {
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    composerDraftTarget: props.draftTarget ?? scopeThreadRef(environmentId, props.thread.id),
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: props.runtime,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: props.settings ?? DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: props.providers ?? providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  return (
    <button
      type="button"
      onClick={() =>
        onProviderModelSelectStable(
          props.thread.modelSelection.instanceId,
          props.model ?? stored.model,
        )
      }
    >
      Pick the model
    </button>
  );
}

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("keeps a queued edit's model pick in its own draft", async () => {
  const { setModelSelection } = setup();
  const thread = cursorThread("thread-queued-edit");
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const draftTarget = queuedRunEditDraftId(threadRef, RunId.make("queued-run"));
  await using _screen = await render(
    <Picker thread={thread} runtime={null} model="auto-smart" draftTarget={draftTarget} />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftTarget)?.modelSelectionByProvider[cursor]?.model).toBe(
    "auto-smart",
  );
  expect(store.getComposerDraft(threadRef)).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("keeps a started thread's hidden model when its checked row is picked again", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const codex = ProviderInstanceId.make("codex");
  const sol = createModelSelection(codex, "gpt-6.1-sol", [{ id: "effort", value: "xhigh" }]);
  const thread = {
    environmentId,
    id: ThreadId.make("thread-hidden-model"),
    modelSelection: sol,
  } as EnvironmentThreadShell;
  const codexProviders: ReadonlyArray<ServerProvider> = [
    {
      ...providers[0]!,
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      models: [
        { slug: "gpt-6.1-sol", name: "Sol", isCustom: false, capabilities: {} },
        { slug: "gpt-6-astra", name: "Astra", isCustom: false, isDefault: true, capabilities: {} },
      ],
    },
  ];
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: { [codex]: { hiddenModels: ["gpt-6.1-sol"], modelOrder: [] } },
  };
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="gpt-6.1-sol"
        settings={settings}
        providers={codexProviders}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(environmentId, thread.id));
  expect(draft?.modelSelectionByProvider[codex]?.model).not.toBe("gpt-6-astra");
  for (const [call] of setModelSelection.mock.calls) {
    expect(call).not.toMatchObject({ input: { modelSelection: { model: "gpt-6-astra" } } });
  }
});

function Routed(props: { threadInstanceId: ProviderInstanceId }) {
  useAccountRouter({
    environmentId,
    target: scopeThreadRef(environmentId, ThreadId.make("routed")),
    projectId: null,
    threadId: ThreadId.make("routed"),
    threadInstanceId: props.threadInstanceId,
    shownInstanceId: props.threadInstanceId,
    accountRoute: undefined,
    linked: false,
    onSelectAccount: () => {},
  });
  return null;
}

it("[0001 AC-9] drops the draft account and its pick once the thread moves", async () => {
  const ref = scopeThreadRef(environmentId, ThreadId.make("routed"));
  const key = composerTargetKey(ref);
  const draftAccount = () =>
    useComposerDraftStore.getState().getComposerDraft(ref)?.activeProvider ?? null;
  const picked = ProviderInstanceId.make("claude_picked");
  useComposerDraftStore.getState().setModelSelection(ref, createModelSelection(picked, "opus"));
  useAccountPickStore.getState().setPick(key, "manual");

  const screen = await render(<Routed threadInstanceId={ProviderInstanceId.make("claude_a")} />);
  expect(draftAccount()).toBe(picked);
  await screen.rerender(<Routed threadInstanceId={ProviderInstanceId.make("claude_b")} />);

  await vi.waitFor(() => expect(draftAccount()).toBeNull());
  expect(useAccountPickStore.getState().picks[key]).toBeUndefined();
  await screen.unmount();
});

function ComposerPick({ thread }: { thread: EnvironmentThreadShell }) {
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    composerDraftTarget: scopeThreadRef(environmentId, thread.id),
    draftThread: null,
    activeThread: thread,
    activeRuntime: null,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  return (
    <ComposerModelPicker
      environmentId={null}
      activeInstanceId={cursor}
      model={thread.modelSelection.model}
      lockedProvider={null}
      instanceEntries={deriveProviderInstanceEntries(providers)}
      keybindings={[]}
      modelOptionsByInstance={new Map([[cursor, [{ slug: "auto-smart", name: "Smart model" }]]])}
      triggerAriaLabel="Choose model"
      multipleModelsEnabled={false}
      multipleModelSelections={null}
      onMultipleModelSelectionsChange={() => {}}
      selectedModelSelection={thread.modelSelection}
      onProviderModelSelect={onProviderModelSelectStable}
    />
  );
}

it.each([
  { picks: "another model", current: stored.model },
  { picks: "the model already shown", current: "auto-smart" },
])("[0001 AC-9] pins the shown account when its rail entry picks $picks", async ({ current }) => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const thread = {
    ...cursorThread(`thread-composer-pin-${current}`),
    modelSelection: createModelSelection(cursor, current),
  };
  const threadRef = scopeThreadRef(environmentId, thread.id);
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <AccountAutoContext value={{ selected: true, onSelect: () => undefined }}>
        <ComposerPick thread={thread} />
      </AccountAutoContext>
    </AppAtomRegistryProvider>,
  );
  expect(readAccountPick(threadRef)).toBeUndefined();
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await page.getByRole("button", { name: /^Grok Build/ }).click();
  await page.getByRole("option", { name: /Smart model/ }).click();
  await vi.waitFor(() => expect(readAccountPick(threadRef)).toBe("manual"));
});

function RoutedThread(props: { id: ThreadId; instanceId: ProviderInstanceId }) {
  useAccountRouter({
    environmentId,
    target: scopeThreadRef(environmentId, props.id),
    projectId: null,
    threadId: props.id,
    threadInstanceId: props.instanceId,
    shownInstanceId: props.instanceId,
    accountRoute: undefined,
    linked: false,
    onSelectAccount: () => {},
  });
  return null;
}

it("drops a sent account once the thread moves back, even after leaving it", async () => {
  const id = ThreadId.make("thread-sent-account");
  const threadRef = scopeThreadRef(environmentId, id);
  const key = composerTargetKey(threadRef);
  const work = ProviderInstanceId.make("work");
  useComposerDraftStore
    .getState()
    .setModelSelection(threadRef, createModelSelection(work, "opus"), { explicit: true });
  useAccountPickStore.getState().setThreadAccount(key, cursor);
  const view = (instanceId: ProviderInstanceId) => (
    <AppAtomRegistryProvider>
      <RoutedThread id={id} instanceId={instanceId} />
    </AppAtomRegistryProvider>
  );
  // The send moves the thread to the picked account.
  const screen = await render(view(cursor));
  await screen.rerender(view(work));
  await screen.unmount();
  await using _again = await render(view(cursor));
  await vi.waitFor(() =>
    expect(
      useComposerDraftStore.getState().getComposerDraft(threadRef)?.activeProvider ?? null,
    ).toBeNull(),
  );
});
