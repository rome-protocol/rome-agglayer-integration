// @vitest-environment jsdom
// A long amount in the From box breaks at the same place in the box as in the figure drawn over it (at the decimal point), so a tap or a selection inside the number lands on the digit that is drawn.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AmountInput, BREAK, shownIndex, typedIndex, withBreak, withoutBreak } from "./AmountField";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const LONG = "12345678.123456789";
const SHOWN = `12345678${BREAK}.123456789`;

describe("the break the box is given at the decimal point", () => {
  it("puts an invisible break before the point of a long figure with decimals, and nowhere else", () => {
    expect(withBreak(LONG)).toBe(SHOWN);
    expect(withBreak("1234567890123456789012345")).toBe("1234567890123456789012345");
    expect(withBreak("12345678901.")).toBe("12345678901.");
    expect(withBreak("")).toBe("");
  });
  it("leaves a short figure as it is: it never wraps", () => {
    for (const short of ["2.5", "0.123456789", "1234567.5", "12345"]) expect(withBreak(short)).toBe(short);
  });
  it("takes the break out again, wherever it came back from (typing, a paste, a copy)", () => {
    expect(withoutBreak(SHOWN)).toBe(LONG);
    expect(withoutBreak(LONG)).toBe(LONG);
    expect(withoutBreak(`${BREAK}1${BREAK}`)).toBe("1");
  });
  it("maps a place in the box to the place in the plain figure and back: the point's two sides are one place", () => {
    expect(typedIndex(SHOWN, 3)).toBe(3);
    expect(typedIndex(SHOWN, 8)).toBe(8);
    expect(typedIndex(SHOWN, 9)).toBe(8);
    expect(typedIndex(SHOWN, 10)).toBe(9);
    expect(typedIndex(LONG, 10)).toBe(10);
    expect(shownIndex(LONG, 3)).toBe(3);
    expect(shownIndex(LONG, 8)).toBe(8);
    expect(shownIndex(LONG, 9)).toBe(10);
    expect(shownIndex("12345", 4)).toBe(4);
  });
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const box = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
const mirror = () => host.querySelector<HTMLElement>(".sg-amount.mirror")!;
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
/** Types into the box as a person does: the whole text and the caret after the edit. */
const edit = async (text: string, caret: number) => { await act(async () => { setter.call(box(), text); box().setSelectionRange(caret, caret); box().dispatchEvent(new Event("input", { bubbles: true })); }); };

function Held({ start, seen }: { start: string; seen?: (t: string) => void }) {
  const [value, setValue] = useState(start);
  return <AmountInput value={value} invalid={false} onPaste={() => {}} onChange={(t) => { seen?.(t); setValue(t); }} />;
}
const mount = async (start: string, seen?: (t: string) => void) => { await act(async () => root.render(<Held start={start} {...(seen && { seen })} />)); };

describe("the From box with a long amount", () => {
  it("breaks where the figure drawn over it breaks: the box holds the break before the point, the figure is the same two parts", async () => {
    await mount(LONG);
    expect(box().value).toBe(SHOWN);
    expect(mirror().innerHTML).toBe('<span class="sg-whole">12345678</span><span class="sg-dec">.123456789</span>');
    expect(mirror().textContent).toBe(LONG);
  });
  it("keeps a short amount exactly as typed", async () => {
    await mount("2.5");
    expect(box().value).toBe("2.5");
  });
  it("gives the page the plain figure when the person types, never the break", async () => {
    const seen = vi.fn();
    await mount(LONG, seen);
    await edit(`12345678${BREAK}.1234567891`, 20);
    expect(seen).toHaveBeenLastCalledWith("12345678.1234567891");
    expect(box().value).toBe(`12345678${BREAK}.1234567891`);
  });
  it("gives the page the plain figure for a paste that carries the break too", async () => {
    const seen = vi.fn();
    await mount("", seen);
    await edit(SHOWN, SHOWN.length);
    expect(seen).toHaveBeenLastCalledWith(LONG);
  });
  it("keeps the caret on the digit it was at when the break is added or taken away by an edit", async () => {
    await mount("12345678.1234");
    box().focus();
    // Typing a digit before the point: the caret stays after it.
    await edit(`123456708${BREAK}.1234`, 8);
    expect(box().value).toBe(`123456708${BREAK}.1234`);
    expect(box().selectionStart).toBe(8);
    // Deleting the point takes the break away: the caret stays where the point was, not at the end.
    await mount("12345678.1234");
    box().focus();
    await edit(`12345678${BREAK}1234`, 9);
    expect(box().value).toBe("123456781234");
    expect(box().selectionStart).toBe(8);
    expect(box().selectionEnd).toBe(8);
  });
  it("keeps the caret on the digit it was at when the first decimal digit brings the break in", async () => {
    await mount("12345678901");
    box().focus();
    await edit("12345678901.", 12);
    await edit("12345678901.5", 13);
    expect(box().value).toBe(`12345678901${BREAK}.5`);
    expect(box().selectionStart).toBe(14);
  });
  it("does not move the caret later when the page refused a keystroke: the place kept for it is used only for the figure it was kept for", async () => {
    function Picky({ n }: { n: number }) {
      const [value, setValue] = useState(LONG);
      return <><i data-n={n} /><AmountInput value={value} invalid={false} onPaste={() => {}} onChange={(t) => { if (!t.includes("x")) setValue(t); }} /></>;
    }
    await act(async () => root.render(<Picky n={0} />));
    box().focus();
    await edit(`12345678${BREAK}.123456789x`, 21);
    expect(box().value).toBe(SHOWN);
    box().setSelectionRange(3, 3);
    await act(async () => root.render(<Picky n={1} />));
    expect(box().selectionStart).toBe(3);
  });
  it("copies and cuts the plain figure, never the break", async () => {
    const seen = vi.fn();
    await mount(LONG, seen);
    box().focus();
    box().setSelectionRange(2, 12);
    const data: Record<string, string> = {};
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData: (k: string, v: string) => { data[k] = v; } } });
    await act(async () => { box().dispatchEvent(copy); });
    expect(data["text/plain"]).toBe("345678.12");
    expect(copy.defaultPrevented).toBe(true);
    const cut = new Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(cut, "clipboardData", { value: { setData: (k: string, v: string) => { data[k] = v; } } });
    await act(async () => { box().dispatchEvent(cut); });
    expect(data["text/plain"]).toBe("345678.12");
    expect(seen).toHaveBeenLastCalledWith("12" + "3456789");
    expect(box().value).toBe("123456789");
  });
  it("lets an ordinary copy of a short selection go through", async () => {
    await mount("2.5");
    box().focus();
    box().setSelectionRange(0, 3);
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData: () => { throw new Error("not needed"); } } });
    await act(async () => { box().dispatchEvent(copy); });
    expect(copy.defaultPrevented).toBe(false);
  });
});
