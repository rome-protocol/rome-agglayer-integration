// A token row on a wide screen: the tag beside the symbol (Wormhole copy, Setup begun) never squeezes over a long balance. The wide rules sit outside the phone block; the phone block has its own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
const src = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
const wide = css.slice(0, css.indexOf("@media (max-width: 640px) {"));
const rule = (selector: string) => wide.split("\n").find((l) => l.trim().startsWith(`${selector} {`)) ?? "";

describe("the tag beside a token's symbol", () => {
  it("is never broken across lines, and goes under the symbol as a whole when the row is short of room", () => {
    expect(rule(".sg-tag")).toContain("white-space: nowrap");
    expect(rule(".sg-tag")).toContain("flex: none");
    expect(rule(".sg-trow .text b")).toContain("flex-wrap: wrap");
    expect(rule(".sg-trow .text b .sym")).toContain("white-space: nowrap");
  });
  it("on a wide screen leaves the balance its whole width on one line, taken before the name's column gives any", () => {
    expect(rule(".sg-trow .held")).toMatch(/flex: none;.*white-space: nowrap/);
    expect(rule(".sg-trow .text")).toContain("min-width: 0");
  });
  it("the balance and the star are one item, so they wrap together: the star is never alone on a line under the logo", () => {
    expect(rule(".sg-trow .sg-end")).toMatch(/flex: none;.*display: inline-flex;.*margin-left: auto/);
    expect(src).toMatch(/<span className="sg-end">\s*(\{\/\*[^\n]*\*\/\}\s*)?\{\(holds\(balances\[t\.mint\]\) \|\| balances\[t\.mint\] === "—"\) && <Held className=\{`held[^\n]*\n\s*<Star /);
  });
  it("the pasted token's short address and its link move as one piece, never cut in the middle", () => {
    expect(rule(".sg-found-top .text small .addr")).toContain("white-space: nowrap");
    expect(src).toMatch(/<span className="addr">\{shortAddress\(found\.address\)\}/);
  });
  it("on a phone the name's column is never narrower than its tag, and a balance that does not fit beside it takes a line of its own, whole and to the right", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
    const line = (selector: string) => phone.split("\n").find((l) => l.trim().startsWith(`${selector} {`)) ?? "";
    expect(line(".sg-trow")).toContain("flex-wrap: wrap");
    expect(line(".sg-trow .text")).toMatch(/flex: 1 1 7\.5rem;.*min-width: 7\.5rem/);
    expect(line(".sg-trow .held")).not.toContain("margin-left");
    expect(phone).not.toMatch(/\.sg-trow \.text \{[^}]*min-width: 0/);
    expect(phone).not.toMatch(/\.sg-trow \.held \{[^}]*(margin-left: 0|position: absolute)/);
  });
  it("the card of a pasted token keeps its balance whole too: its own line, to the right, when it does not fit beside the token", () => {
    expect(rule(".sg-found-top")).toContain("flex-wrap: wrap");
    expect(rule(".sg-found-top .text")).toMatch(/flex: 1 1 7\.5rem;.*min-width: 7\.5rem/);
    expect(rule(".sg-found-top .held")).toMatch(/white-space: nowrap;.*margin-left: auto/);
  });
});
