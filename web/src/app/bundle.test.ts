import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The first page must not carry wallet or chain libraries. Everything reachable from the layout and the page
// through STATIC imports is in the first load; a dynamic import is split out and loaded on demand.
const HEAVY = ["@rome-protocol/sdk", "@solana/web3.js", "@solana/spl-token", "viem", "@wallet-standard/app"];
const FILE = /\.(tsx?|css)$/;

function resolveRelative(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (FILE.test(candidate) && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Static value imports only: `import type` is erased at build, `import` is a split point. */
function staticImports(source: string): string[] {
  const specs: string[] = [];
  for (const m of source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^"';]*?\sfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm)) specs.push((m[1] ?? m[2])!);
  return specs;
}

function firstLoad(entries: string[]): { files: string[]; packages: string[] } {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of staticImports(readFileSync(file, "utf8"))) {
      if (spec.startsWith(".")) {
        const next = resolveRelative(file, spec);
        if (next && /\.tsx?$/.test(next)) walk(next);
      } else packages.add(spec);
    }
  };
  entries.forEach(walk);
  return { files: [...seen], packages: [...packages] };
}

describe("first load", () => {
  const app = join(__dirname);
  const { files, packages } = firstLoad([join(app, "layout.tsx"), join(app, "page.tsx")]);

  it("reaches the screens and the shell", () => {
    const names = files.map((f) => f.split("/").pop());
    expect(names).toContain("NewScreensWired.tsx");
    expect(names).toContain("WalletProvider.tsx");
  });

  it("carries no wallet or chain library", () => {
    for (const heavy of HEAVY) expect(packages.filter((p) => p === heavy || p.startsWith(`${heavy}/`)), heavy).toEqual([]);
  });

  it("loads the wallet drivers, the chooser and the chain code only on demand", () => {
    const names = files.map((f) => f.split("/").pop());
    for (const lazy of ["evm.ts", "solana.ts", "solanaLane.ts", "signer.ts", "WalletChooser.tsx"]) expect(names, lazy).not.toContain(lazy);
  });
});
