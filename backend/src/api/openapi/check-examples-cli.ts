// node dist/api/openapi/check-examples-cli.js --base <host> [--llms] [--guide <file>]... [--strict]
// Runs every read-only example of llms.txt (built from code) and of the given guides against the host, read-only GETs only, and checks a guide's chain table against the host's chains.
// Exit 1 if any example fails (with --strict, also if a route was skipped because its switch is off on the host; an example that changes something is shown, never run, and is not a skip). It prints each example's place and result, and prints a value read from the host only in the detail of a failed example.
import { readFileSync } from "node:fs";
import { chainTable, checkChainTable, checkTexts, exitCode, type Fetcher, type Options } from "./check-examples.js";
import { buildLlmsTxt } from "./llms.js";

const AGENT = "solgate (rome@romeprotocol.com)";

const fetcher: Fetcher = async (url, init) => {
  const res = await fetch(url, { method: "GET", headers: init.headers, redirect: "error", signal: AbortSignal.timeout(30_000) });
  return { status: res.status, contentType: res.headers.get("content-type") ?? "", text: await res.text() };
};

async function main(argv: string[]): Promise<number> {
  let base = "";
  let llms = false;
  let strict = false;
  const guides: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--base") base = (argv[++i] ?? "").replace(/\/+$/, "");
    else if (a === "--llms") llms = true;
    else if (a === "--strict") strict = true;
    else if (a === "--guide") guides.push(argv[++i] ?? "");
    else throw new Error(`unknown argument ${a}`);
  }
  if (!/^https:\/\//.test(base)) throw new Error("--base needs the https address of a Solgate host");
  if (!llms && guides.length === 0) throw new Error("nothing to check: give --llms or --guide <file>");
  const o: Options = { base, agent: AGENT, fetcher, pauseMs: 2_000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  const texts = [...(llms ? [{ source: "llms.txt", text: buildLlmsTxt() }] : []), ...guides.map((g) => ({ source: g, text: readFileSync(g, "utf8") }))];
  const results = await checkTexts(o, texts);
  let failed = 0;
  let skipped = 0;
  let shown = 0;
  let ok = 0;
  for (const r of results) {
    if (r.result === "failed") failed++;
    if (r.result === "skipped") skipped++;
    if (r.result === "shown") shown++;
    if (r.result === "ok") ok++;
    console.log(`${r.result.toUpperCase().padEnd(7)} ${r.source}:${r.line}  ${r.command.slice(0, 110)}\n        ${r.detail}`);
  }
  for (const t of texts) {
    const rows = chainTable(t.text);
    if (rows === null) continue;
    const problems = await checkChainTable(o, rows);
    for (const p of problems) { failed++; console.log(`FAILED  ${t.source} chain table: ${p}`); }
    if (problems.length === 0) console.log(`OK      ${t.source} chain table matches /v1/chains`);
  }
  console.log(`\n${results.length} examples: ${ok} ok, ${shown} shown and not run, ${skipped} skipped for a switch that is off, ${failed} failed`);
  return failed > 0 ? 1 : exitCode(results, strict);
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; });
