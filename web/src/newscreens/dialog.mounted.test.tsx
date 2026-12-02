// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { vi.restoreAllMocks(); await act(async () => root.unmount()); host.remove(); document.body.style.overflow = ""; });
const mount = async (node: React.ReactNode) => { await act(async () => root.render(node)); };
const panel = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const key = async (k: string, o: KeyboardEventInit = {}) => { await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o })); }); };

describe("the one dialog frame", () => {
  it("renders into document.body, not inside the page: a blurred card cannot trap it", async () => {
    await mount(<div id="card"><Dialog title="Send from." onClose={() => {}}><p>body</p></Dialog></div>);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(panel().parentElement?.parentElement?.parentElement).toBe(document.body);
    expect(panel().getAttribute("aria-modal")).toBe("true");
  });
  it("has the serif title on the left and a square Close button on the right", async () => {
    await mount(<Dialog title="About this token." onClose={() => {}}><p>body</p></Dialog>);
    const head = panel().querySelector(".sg-dialog-head")!;
    expect(head.firstElementChild?.tagName).toBe("H2");
    expect(head.firstElementChild?.textContent).toBe("About this token.");
    expect(head.lastElementChild?.getAttribute("aria-label")).toBe("Close");
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-close \{[^}]*border-radius: 10px/);
  });
  it("is named by `label` when the title says more than the name (a tab title 'Send from.' over 'Select token')", async () => {
    await mount(<Dialog title="Send from." label="Select token" onClose={() => {}}><p>body</p></Dialog>);
    expect(panel().getAttribute("aria-label")).toBe("Select token");
  });
  it("closes on Escape, on the Close button and on a click on the dimmed ground, never on a click inside", async () => {
    const close = vi.fn();
    await mount(<Dialog title="T." onClose={close}><button type="button" id="in">in</button></Dialog>);
    await act(async () => { panel().dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(close).not.toHaveBeenCalled();
    await act(async () => { (panel().parentElement as HTMLElement).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(close).toHaveBeenCalledTimes(1);
    await key("Escape");
    expect(close).toHaveBeenCalledTimes(2);
    await act(async () => { panel().querySelector<HTMLElement>('[aria-label="Close"]')!.click(); });
    expect(close).toHaveBeenCalledTimes(3);
  });
  it("a Review-style dialog does not close on a ground click (dismissOnGround off) but does on Escape", async () => {
    const close = vi.fn();
    await mount(<Dialog title="T." onClose={close} dismissOnGround={false}><p>x</p></Dialog>);
    await act(async () => { (panel().parentElement as HTMLElement).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(close).not.toHaveBeenCalled();
    await key("Escape");
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("keeps Tab inside: from the last control to the first, and Shift+Tab from the first to the last", async () => {
    await mount(<Dialog title="T." onClose={() => {}}><input id="a" /><button type="button" id="b">b</button></Dialog>);
    const ids = ["close", "a", "b"];
    const items = [panel().querySelector<HTMLElement>('[aria-label="Close"]')!, document.getElementById("a")!, document.getElementById("b")!];
    expect(ids.length).toBe(items.length);
    items[2]!.focus();
    await key("Tab");
    expect(document.activeElement).toBe(items[0]);
    await key("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(items[2]);
  });
  it("takes the focus (the control marked data-autofocus, else the window) and gives it back to what opened it", async () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return <><button type="button" id="opener" onClick={() => setOpen(true)}>open</button>{open && <Dialog title="T." onClose={() => setOpen(false)}><input id="q" data-autofocus /></Dialog>}</>;
    }
    await mount(<Opener />);
    const opener = host.querySelector<HTMLElement>("#opener")!;
    opener.focus();
    await act(async () => { opener.click(); });
    expect(document.activeElement?.id).toBe("q");
    await key("Escape");
    expect(document.activeElement).toBe(opener);
  });
  it("takes the focus without scrolling the veil, so a tall dialog opens with its top gap", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await mount(<Dialog title="T." onClose={() => {}}><p>x</p></Dialog>);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
  it("without a control marked, the window itself takes the focus", async () => {
    await mount(<Dialog title="T." onClose={() => {}}><p>x</p></Dialog>);
    expect(document.activeElement).toBe(panel());
  });
  it("locks the page's scroll while open and gives it back on close", async () => {
    document.body.style.overflow = "auto";
    await mount(<Dialog title="T." onClose={() => {}}><p>x</p></Dialog>);
    expect(document.body.style.overflow).toBe("hidden");
    await mount(<p>gone</p>);
    expect(document.body.style.overflow).toBe("auto");
  });
  it("two dialogs open (a wallet chooser over the token picker): only the top one takes Tab and Escape", async () => {
    const closeBelow = vi.fn(), closeTop = vi.fn();
    await mount(<><Dialog title="Below." onClose={closeBelow}><input id="b1" /><input id="b2" /></Dialog><Dialog title="Top." onClose={closeTop}><input id="t1" /><input id="t2" /><input id="t3" /></Dialog></>);
    const top = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find((d) => d.getAttribute("aria-label") === "Top.")!;
    const el = (id: string) => document.getElementById(id)!;
    // Tab walks the top dialog's controls, the middle one included: the dialog below does not pull the focus back.
    el("t1").focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    await act(async () => { document.dispatchEvent(tab); });
    expect(tab.defaultPrevented).toBe(false);
    el("t3").focus();
    await key("Tab");
    expect(document.activeElement).toBe(top.querySelector('[aria-label="Close"]'));
    // Escape closes the top one only.
    await key("Escape");
    expect(closeTop).toHaveBeenCalledTimes(1);
    expect(closeBelow).not.toHaveBeenCalled();
    // With the top one gone, the one below answers again.
    await mount(<Dialog title="Below." onClose={closeBelow}><input id="b1" /><input id="b2" /></Dialog>);
    await key("Escape");
    expect(closeBelow).toHaveBeenCalledTimes(1);
  });
  it("gives the page's scroll back only when the last of two dialogs closes, in either order", async () => {
    document.body.style.overflow = "auto";
    await mount(<><Dialog title="A." onClose={() => {}}><p>a</p></Dialog><Dialog title="B." onClose={() => {}}><p>b</p></Dialog></>);
    expect(document.body.style.overflow).toBe("hidden");
    await mount(<Dialog title="B." onClose={() => {}}><p>b</p></Dialog>);
    expect(document.body.style.overflow).toBe("hidden");
    await mount(<p>gone</p>);
    expect(document.body.style.overflow).toBe("auto");
  });
});
