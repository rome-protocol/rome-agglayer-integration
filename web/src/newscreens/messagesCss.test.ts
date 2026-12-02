// The CSS of the Messages redesign that jsdom cannot lay out: the Messages tab row takes the top bar's pill in the themed app, a ready row keeps the address at 390, a message's text is isolated.
// (The layout itself is checked in a browser by web/browser/messagesScreens.spec.ts.)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string): string => readFileSync(join(import.meta.dirname, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const theme = read("../app/theme.css");
const screens = read("screens.css");

describe("the Messages tab row in the themed app", () => {
  it("has the rules the top bar's .sg-tab has: muted, hover, the chosen pill, the light theme's edge", () => {
    expect(theme).toContain(':root[data-rome-theme] .sg-msg .sg-mtab { color: var(--muted); }');
    expect(theme).toContain(':root[data-rome-theme] .sg-msg .sg-mtab:hover:not([aria-selected="true"]) { background: var(--hover); color: var(--ink); }');
    expect(theme).toContain(':root[data-rome-theme] .sg-msg .sg-mtab[aria-selected="true"] { background: var(--sel-bg); color: var(--sel-ink); box-shadow: none; }');
    expect(theme).toContain(':root[data-rome-theme="light"] .sg-msg .sg-mtab[aria-selected="true"] { box-shadow: inset 0 0 0 1px var(--sel-line); }');
  });
});

describe("a ready row at 390", () => {
  it("lets the address wrap and puts the status on its own line, under .sg-mtab-page only", () => {
    const m = /@media \(max-width: 520px\) \{\s*(\.sg-msg \.sg-mtab-page \.two \.l1 \{[^}]*\}[\s\S]*?)\n\}/.exec(screens);
    expect(m).not.toBeNull();
    const block = m![1] as string;
    expect(block).toContain(".sg-msg .sg-mtab-page .two .l1 { flex-wrap: wrap; row-gap: 2px; }");
    expect(block).toContain(".sg-msg .sg-mtab-page .two .l1 .sg-amt { flex: 1 0 100%; white-space: normal; overflow: visible; }");
    expect(block).toContain(".sg-msg .sg-mtab-page .two .l1 .sg-status { margin-left: 0; }");
    expect(block.split("\n").filter((l) => /\{/.test(l)).every((l) => l.trim().startsWith(".sg-msg .sg-mtab-page "))).toBe(true);
  });
});

describe("a message's text", () => {
  it("is isolated, so a direction mark in it cannot reorder the line around it", () => {
    expect(screens).toMatch(/\.sg-msg \.sg-mtext \{[^}]*unicode-bidi: isolate/);
  });
});
