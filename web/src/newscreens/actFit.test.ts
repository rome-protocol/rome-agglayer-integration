// "Claim on Ethereum Sepolia" ran past the Claim card's right edge at 320 px: the action button kept its label on one line (white-space: nowrap) and the card's column cannot give it 200 px there.
// The label names its destination, so it is wrapped, never cut: the button stays inside the column and breaks the label at a space (or, for a very long chain name, anywhere).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
const rule = css.split("\n").find((l) => l.startsWith(".sg-act {")) ?? "";

describe("the action button in a row fits its column at any width", () => {
  it("wraps its label instead of running past the card", () => {
    expect(rule).not.toContain("white-space: nowrap");
    expect(rule).toContain("max-width: 100%");
    expect(rule).toContain("overflow-wrap: anywhere");
  });
  it("reads left-aligned when the label takes two lines", () => {
    expect(rule).toContain("text-align: left");
  });
  it("keeps 'Bridge it' whole beside its answer line: in that row it never shrinks below its label", () => {
    expect(css.split("\n").find((l) => l.startsWith(".sg-ans .sg-act {")) ?? "").toContain("flex-shrink: 0");
  });
});
