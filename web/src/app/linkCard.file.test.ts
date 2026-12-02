import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CARD_PATH } from "./linkCard";

// The card is a static file in web/public: served to a crawler as it is, with no cookie, no script and no render at request time.
const file = join(import.meta.dirname, "../../public", CARD_PATH);

describe("the card image file", () => {
  it("is a PNG of 1200 x 630 pixels", () => {
    const b = readFileSync(file);
    expect([...b.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(b.readUInt32BE(16)).toBe(1200);
    expect(b.readUInt32BE(20)).toBe(630);
  });
  it("is small enough for every unfurler (chat apps fetch it as it is): under 1 MB", () => {
    expect(statSync(file).size).toBeLessThan(1_000_000);
  });
  it("has its source next to the app, so it can be made again", () => {
    expect(statSync(join(import.meta.dirname, "../../card/solgate-card.html")).isFile()).toBe(true);
  });
});
