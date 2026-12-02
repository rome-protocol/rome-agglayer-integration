// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { transfer } from "../status/fixtures";
import { Held } from "./AmountField";
import { NewLists } from "./Lists";
import { Tip } from "./Tip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const mount = async (node: React.ReactNode) => { await act(async () => root.render(node)); };

describe("the tooltip", () => {
  it("shows on hover, hides on leave, and the figure points at it with aria-describedby while it is open", async () => {
    await mount(<Tip text="1,234,567.123456 USDC" cue><span id="f">1,234,567.12</span></Tip>);
    const wrap = host.querySelector<HTMLElement>(".tip")!;
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { wrap.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(host.querySelector('[role="tooltip"]')?.textContent).toBe("1,234,567.123456 USDC");
    expect(host.querySelector("#f")?.getAttribute("aria-describedby")).toBe(host.querySelector('[role="tooltip"]')?.id);
    await act(async () => { wrap.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    expect(host.querySelector("#f")?.hasAttribute("aria-describedby")).toBe(false);
  });
  it("shows on keyboard focus and Escape closes it", async () => {
    await mount(<Tip text="note" focusable cue align="start"><span>1,234,567.12</span></Tip>);
    const wrap = host.querySelector<HTMLElement>(".tip")!;
    expect(wrap.tabIndex).toBe(0);
    await act(async () => { wrap.focus(); });
    expect(host.querySelector('[role="tooltip"]')?.className).toContain("tip-start");
    await act(async () => { wrap.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
  });
  it("draws no tooltip and no cue for an empty note, the children keep their wrapper", () => {
    for (const text of [undefined, null, ""]) {
      const html = renderToStaticMarkup(<Tip text={text} cue><span>25</span></Tip>);
      expect(html).toBe('<span class="tip"><span>25</span></span>');
    }
  });
});

describe("a tooltip stays on the screen (checked at 320, 360 and 390 px)", () => {
  const rectOf = (el: Element): DOMRect => {
    // A 216 px bubble on a figure whose text starts at 119 px: aligned to the start it runs to 335, aligned to the end it ends where the figure does (236).
    const c = el.className;
    const [left, right] = c.includes("tip-start") ? [119, 335] : c.includes("tip-end") ? [20, 236] : [60, 276];
    return { left, right, top: 100, bottom: 140, width: right - left, height: 40, x: left, y: 100, toJSON: () => ({}) } as DOMRect;
  };
  const withScreen = async (width: number, align: "start" | "center" | "end") => {
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return this.getAttribute("role") === "tooltip" ? rectOf(this) : ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect); });
    await mount(<Tip text="You claim on Ethereum Sepolia." align={align} focusable><span>Ready to claim</span></Tip>);
    await act(async () => { host.querySelector<HTMLElement>(".tip")!.focus(); });
    const cls = host.querySelector('[role="tooltip"]')!.className;
    spy.mockRestore();
    return cls;
  };
  it("keeps the side it was given when the bubble fits", async () => {
    expect(await withScreen(390, "start")).toContain("tip-start");
  });
  it("flips to the other side when the bubble would run off the screen (the figure sits at 119 px on a 320 px phone)", async () => {
    expect(await withScreen(320, "start")).toContain("tip-end");
  });
  it("the bubble is at most 260 px, or 80% of the screen when that is narrower", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.tip-bubble \{[^}]*max-width: min\(260px, 80vw\)/);
  });
});

describe("one tooltip", () => {
  const dir = (d: string) => readdirSync(join(import.meta.dirname, "..", d)).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f)).map((f) => ({ f: `${d}/${f}`, text: readFileSync(join(import.meta.dirname, "..", d, f), "utf8") }));
  it("no element of the new screens or the setup card carries the browser's own title balloon, and the CSS-only Cue is gone", () => {
    for (const { f, text } of [...dir("newscreens"), ...dir("setup")]) {
      expect(text, f).not.toMatch(/<(span|div|button|a|small|b|i|img)\b[^>]*\stitle=/);
      expect(text, f).not.toContain("sg-tip");
    }
    expect(readFileSync(join(import.meta.dirname, "screens.css"), "utf8")).not.toMatch(/\.sg-(cue|tip)\b/);
  });
});

describe("the dotted cue", () => {
  it("is drawn on the figure's two parts too: they are inline blocks, which the wrapper's underline does not reach", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.tip-cue > :first-child \.sg-whole, \.tip-cue > :first-child \.sg-dec \{ text-decoration: underline dotted;/);
  });
});

describe("a held figure", () => {
  it("is cut to the guide's places with the whole amount in its tooltip; a figure that says it all has none", async () => {
    await mount(<Held value="1234567.123456" className="held" />);
    expect(host.querySelector(".held")?.textContent).toBe("1,234,567.12");
    expect(host.querySelector(".tip-cue")).not.toBeNull();
    await act(async () => { host.querySelector<HTMLElement>(".tip")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(host.querySelector('[role="tooltip"]')?.textContent).toBe("1,234,567.123456");
    await mount(<Held value="25.00" className="held" />);
    expect(host.querySelector(".held")?.textContent).toBe("25");
    expect(host.querySelector(".tip-cue")).toBeNull();
  });
});

describe("a list row's amount", () => {
  const chains: ChainView[] = [{ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: null, etaSeconds: null, autoClaim: null }, { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: null, etaSeconds: null, autoClaim: null }];
  const rows = (t: ReturnType<typeof transfer>) => renderToStaticMarkup(<NewLists tab="activity" history={{ kind: "ready", transfers: [t], partial: false }} chains={chains} open activeId={null} onOpen={vi.fn()} />);
  it("carries the whole amount as a tooltip when the short figure leaves digits out", () => {
    const html = rows(transfer("sent", { token: { symbol: "USDC", decimals: 6 }, amount: "1234567123456" }));
    expect(html).toContain("tip tip-cue");
    expect(html.replace(/<[^>]*>/g, "")).toContain("1,234,567.12 USDC");
  });
  it("has none when the figure says it all", () => {
    expect(rows(transfer("sent", { token: { symbol: "USDC", decimals: 6 }, amount: "25000000" }))).not.toContain("tip-cue");
  });
});
