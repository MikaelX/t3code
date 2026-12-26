import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import "~/index.css";
import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PortalContainerContext } from "../ui/portal-container";
import { AccountAutoContext } from "./accountAuto";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({
  keybindings = [],
  effortColumn,
  onPin,
}: {
  onPin?: (pinned: boolean) => void;
  keybindings?: ResolvedKeybindingsConfig;
  effortColumn?: ReactNode;
}) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        {...(effortColumn ? { effortColumn } : {})}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected, options) => {
          setModel(selected);
          onPin?.(options?.pinAccount === true);
        }}
      />
    </>
  );
}

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("locks background scroll on the owning pop-out window instead of the main window", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };

  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <PortalContainerContext value={popout.document.body}>
          <Picker />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popout.document.body,
    ),
  );

  const trigger = popout.document.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose model"]',
  );
  if (trigger === null) throw new Error("expected model picker trigger in pop-out");
  await act(() => trigger.click());
  const pickerContent = await vi.waitFor(() => {
    const node = popout.document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(node).not.toBeNull();
    return node!;
  });

  const PopoutWheelEvent = (popout as typeof window).WheelEvent;
  const wheel = (target: EventTarget, Wheel: typeof WheelEvent = PopoutWheelEvent) => {
    const event = new Wheel("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(popout.document.body)).toBe(true);
  expect(popout.document.body.style.overflow).toBe("hidden");
  expect(wheel(pickerContent)).toBe(false);
  expect(wheel(document.body, WheelEvent)).toBe(false);
  expect(document.body.style.overflow).not.toBe("hidden");

  await act(() => trigger.click());
  await vi.waitFor(() =>
    expect(popout.document.querySelector("[data-model-picker-content]")).toBeNull(),
  );
  expect(wheel(popout.document.body)).toBe(false);
  expect(popout.document.body.style.overflow).toBe("");
});

it("[0001 AC-9] offers Auto where the thread has an account router", async () => {
  const onSelect = vi.fn();
  await using _screen = await render(
    <AccountAutoContext value={{ selected: false, onSelect }}>
      <Picker />
    </AccountAutoContext>,
  );
  await page.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: /^Auto/ }).click();
  expect(onSelect).toHaveBeenCalledOnce();
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
});

it("has no Auto entry without an account router", async () => {
  await using _screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(page.getByRole("button", { name: /^Auto/ }).query()).toBeNull();
});

it.each([{ width: 1200 }, { width: 420 }])(
  "[0001 AC-9] shows Auto as a row above the columns at $width px",
  async ({ width }) => {
    await page.viewport(width, 900);
    await using _screen = await render(
      <AccountAutoContext value={{ selected: true, onSelect: () => undefined }}>
        <Picker effortColumn={<p>Reasoning</p>} />
      </AccountAutoContext>,
    );
    await page.getByRole("button", { name: "Choose model" }).click();
    await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
    const auto = page.getByRole("button", { name: /^Auto/ }).element();
    const content = document.querySelector<HTMLElement>("[data-model-picker-content]")!;
    const popup = auto.closest<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() => {
      const row = auto.getBoundingClientRect();
      const columns = content.getBoundingClientRect();
      expect(row.bottom).toBeLessThanOrEqual(columns.top);
      // The rail starts at the popup's edge.
      expect(columns.left - popup.getBoundingClientRect().left).toBeLessThan(4);
      expect(row.height).toBeLessThan(48);
    });
  },
);

it.each([
  { viaRail: true, model: /Target model/, pinned: true },
  { viaRail: true, model: /Original model/, pinned: true },
  { viaRail: false, model: /Target model/, pinned: false },
])(
  "[0001 AC-9] pins the shown account only through its rail entry (rail $viaRail, $model)",
  async ({ viaRail, model, pinned }) => {
    const onPin = vi.fn();
    await using _screen = await render(
      <AccountAutoContext value={{ selected: true, onSelect: () => undefined }}>
        <Picker onPin={onPin} />
      </AccountAutoContext>,
    );
    await page.getByRole("button", { name: "Choose model" }).click();
    await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
    if (viaRail) await page.getByRole("button", { name: /^Codex/ }).click();
    await page.getByRole("option", { name: model }).click();
    expect(onPin).toHaveBeenLastCalledWith(pinned);
  },
);
