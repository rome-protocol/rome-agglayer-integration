// The wrapper factory drops the symbol index (`token_by_symbol_hash`, `mint_by_symbol_hash`) with the one-symbol rule, and Add a token takes its verdict from the wrapper factory's `preview`.
// No file under backend/src or web/src names either getter or `symbol_taken`; nothing of Solgate encodes `add_spl_token_no_metadata` either.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
function files(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name === ".next") continue;
    const full = `${dir}${e.name}`;
    if (e.isDirectory()) out.push(...files(`${full}/`));
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(full);
  }
  return out;
}

it("no source file of Solgate names the symbol-index getters, symbol_taken, the own-name call, or the old addCall's no_metadata form", () => {
  const all = ["backend/src/", "web/src/"].flatMap((d) => files(root(d)));
  expect(all.length).toBeGreaterThan(200);
  for (const needle of ["token_by_symbol_hash", "mint_by_symbol_hash", "symbol_taken", "add_spl_token_no_metadata", "no_metadata", "0x02358ff8", "0x5c9dc67b"]) {
    expect(all.filter((f) => readFileSync(f, "utf8").includes(needle)), needle).toEqual([]);
  }
});
