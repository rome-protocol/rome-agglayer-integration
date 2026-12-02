import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// This is an AggLayer bridge, not the Rome Bridge: the page must not make the claims that were true only for that one.
const SRC = join(import.meta.dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? files(f) : /\.(tsx?|css|svg)$/.test(n) && !/\.test\./.test(n) ? [f] : [];
  });

describe("the page copy", () => {
  it("never carries the old bridge's claims anywhere in web/src", () => {
    for (const f of files(SRC)) {
      const src = readFileSync(f, "utf8");
      for (const old of ["TRUSTLESS", "ONLY AUTHORITY", "No Rome key", "The Via", "crossing"]) expect(src.toUpperCase(), `${f}: ${old}`).not.toContain(old.toUpperCase());
    }
  });
  it("names the page as Solgate in the tab, the title, the eyebrow and the trust note", () => {
    const card = readFileSync(join(SRC, "newscreens/BridgeCard.tsx"), "utf8");
    const parts = readFileSync(join(SRC, "newscreens/Parts.tsx"), "utf8");
    expect(readFileSync(join(SRC, "app/linkCard.ts"), "utf8")).toContain('TITLE = "Rome\'s Solgate"');
    expect(readFileSync(join(SRC, "app/linkCard.ts"), "utf8")).toContain("Solana ⇄ AggLayer. One market. Move any token both ways between Solana and the AggLayer. Enabled by Rome.");
    expect(parts).toContain("Solana ↔ AggLayer · Enabled by");
    expect(card).toContain("You sign in your own wallet. Transfers settle through the AggLayer.");
  });
});
