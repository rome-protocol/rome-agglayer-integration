// The words: an action names its destination. "Make it bridgeable" always ends "to Solana", and the row that says where a token shows names Solana wallets, never one wallet.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closedLine, answerLine } from "../addtoken/romeModel";
import { noSteps } from "../setup/fixtures";
import { romeFirst } from "./origin";

const SRC = join(import.meta.dirname, "..");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const sources = walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
/** The text a person can read in a file: the code and its strings, without the comments (a comment may talk of bridgeable as a word of the code). */
const words = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");

describe("no bare \"Make it bridgeable\" is left in the page", () => {
  it("says every bridgeable with its destination: to Solana (the progress's title, Making it bridgeable, says what is going on, not an action)", () => {
    const bare: string[] = [];
    for (const f of sources) {
      words(readFileSync(f, "utf8")).split("\n").forEach((line, i) => { if (/(?<!Making it )\bbridgeable\b(?! to Solana)/i.test(line)) bare.push(`${f.slice(SRC.length)}:${i + 1}: ${line.trim().slice(0, 140)}`); });
    }
    expect(bare).toEqual([]);
  });
  it("keeps the button, the lede and the lines under them whole", () => {
    expect(romeFirst("Rome Alpha")).toBe("Bridge it to Rome Alpha first, then make it bridgeable to Solana.");
    expect(closedLine()).toBe("Making it bridgeable to Solana is not open yet.");
    expect(answerLine(noSteps("owner_only", "rome_native"), "Rome Alpha")).toBe("USDT cannot be bridged to Solana yet.");
    expect(answerLine(noSteps("not_eligible", "not_claimed"), "Rome Alpha")).toContain("It can be made bridgeable to Solana once it has.");
  });
  it("names Solana wallets in the row that says where the token shows, whichever wallet is connected", () => {
    // The card says "In Solana wallets" (the design's short card); the picker's About row keeps "Shows in Solana wallets as".
    const card = readFileSync(join(SRC, "setup/SetupFlow.tsx"), "utf8");
    expect(card).not.toMatch(/In \{[^}]*\} wallets/);
    expect(card).toContain("<dt>In Solana wallets</dt>");
    const picker = readFileSync(join(SRC, "newscreens/TokenPicker.tsx"), "utf8");
    expect(picker).not.toMatch(/Shows in \{[^}]*\} as/);
    expect(picker).toContain("Shows in Solana wallets as");
  });
  it("names no one wallet where the token shows, in the card or in the progress", () => {
    const src = readFileSync(join(SRC, "setup/SetupFlow.tsx"), "utf8");
    expect(src).not.toContain("Names it in ${");
    expect(src).not.toMatch(/In \{[^}]*\} wallets/);
  });
  it("leaves no bare \"make it bridgeable\" even in a comment of the page or its tests", () => {
    const bare: string[] = [];
    for (const f of walk(SRC).filter((x) => /\.(ts|tsx)$/.test(x) && !x.endsWith("copyWords.test.ts"))) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => { if (/make it bridgeable(?! to Solana)/i.test(line)) bare.push(`${f.slice(SRC.length)}:${i + 1}`); });
    }
    expect(bare).toEqual([]);
  });
});
