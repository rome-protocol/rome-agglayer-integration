// The checker of the examples in llms.txt: every read-only curl example is run against a live Solgate (read-only GETs only) and its answer is held to the description of the route.
//
// An example is a curl command in a fenced bash block. `$SOLGATE` is the host, `$AGENT` the User-Agent, and a few more names are bound from the host's own answers (see `bindVariables`).
// A command that changes something (a method other than GET, a body) is listed and never run. `# expect <status> [code]` on the line before a command says it shows an error answer.
import { extractExamples, parseCurl, type Curl, type RawExample, CurlError } from "./curl.js";
import { ERROR_CODES } from "./errors.js";
import { buildSpec, type Json } from "./spec.js";
import { validate } from "./validate.js";

type Obj = { [k: string]: Json };
export type Fetcher = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; contentType: string; text: string }>;

/** A wallet that holds nothing: a well-formed address the API accepts on a quote or a list. A placeholder, never a person's. */
const PLACEHOLDER_WALLET = "0x0000000000000000000000000000000000000001";

export interface Options {
  base: string;
  agent: string;
  fetcher: Fetcher;
  /** Wait between two calls, in milliseconds (the API limits a client address; uncached quotes most). */
  pauseMs: number;
  sleep: (ms: number) => Promise<void>;
}

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

async function getJson(o: Options, path: string): Promise<unknown> {
  const r = await call(o, `${o.base}${path}`);
  if (r.status !== 200) throw new Error(`binding: GET ${path.split("?")[0]} answered ${r.status}`);
  return JSON.parse(r.text);
}

/** One GET, with the agent's name, a wait before it, and a second try after a busy or briefly unavailable answer. */
export async function call(o: Options, url: string): Promise<{ status: number; contentType: string; text: string }> {
  let last = { status: 0, contentType: "", text: "" };
  for (let attempt = 0; attempt < 3; attempt++) {
    await o.sleep(o.pauseMs);
    last = await o.fetcher(url, { headers: { "user-agent": o.agent, accept: "*/*" } });
    if (![429, 502, 503, 504].includes(last.status)) return last;
    await o.sleep(last.status === 429 ? 65_000 : 5_000);
  }
  return last;
}

/** What a transfer or message row is called in the feed and in the list (only the fields used here). */
interface Row { id: string; status: string; token?: unknown; sender?: { address?: string } }

/** The values of the variables an example may use, read from the host: the Rome chain and another chain, a token born on that other chain, an amount of one whole token, and real rows to read. */
export async function bindVariables(o: Options): Promise<Record<string, string>> {
  const chains = ((await getJson(o, "/v1/chains")) as { chains: { networkId: number; kind: string; etaInSeconds?: number | null }[] }).chains;
  const rome = chains.find((c) => c.kind === "rome");
  const other = chains.find((c) => c.kind !== "rome" && typeof c.etaInSeconds === "number") ?? chains.find((c) => c.kind !== "rome");
  if (!rome || !other) throw new Error("binding: /v1/chains has no Rome chain and another chain");
  const tokens = ((await getJson(o, "/v1/tokens")) as { tokens: { address: string; decimals: number; splDecimals?: number; originNetwork?: number; originToken?: string; evm?: Record<string, string | null> }[] }).tokens;
  const t = tokens.find((x) => x.originNetwork === other.networkId && typeof x.originToken === "string" && x.originToken.toLowerCase() === (x.evm?.[String(other.networkId)] ?? "").toLowerCase() && !/^0x0+$/.test(x.originToken) && (x.splDecimals === undefined || x.splDecimals === x.decimals));
  if (!t) throw new Error("binding: no token born on the other chain moves in whole units");
  const vars: Record<string, string> = {
    SOLGATE: o.base, AGENT: o.agent, ACCOUNT: PLACEHOLDER_WALLET, RECIPIENT: PLACEHOLDER_WALLET,
    CHAIN_ROME: String(rome.networkId), OTHER_NET: String(other.networkId), TOKEN: t.address, OTHER_TOKEN: t.originToken!, AMOUNT: `1${"0".repeat(t.decimals)}`,
  };
  // Real rows to read: a message from the feed, and what its sender's wallet has. Printed nowhere; only a name and a status show in a report.
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const feed = ((await getJson(o, `/v1/messages?since=${encodeURIComponent(since)}`)) as { items: Row[] }).items;
  const done = feed.find((r) => r.status === "received") ?? feed[0];
  if (!done) throw new Error("binding: the message feed is empty, so there is no row to read");
  vars["MESSAGE"] = done.id;
  vars["TRANSFER"] = done.id;
  const wallet = done.sender?.address;
  if (wallet) {
    const listed = ((await getJson(o, `/v1/transfers?wallet=${wallet}&limit=50`)) as { items: Row[] }).items;
    const withToken = listed.find((r) => r.token && r.status === "received");
    if (withToken) vars["TRANSFER"] = withToken.id;
  }
  return vars;
}

export interface Outcome { source: string; line: number; command: string; result: "ok" | "skipped" | "shown" | "failed"; detail: string }

/** The exit code of a run: 1 if any example failed; with `strict`, also 1 if a route was skipped because its switch is off on the host. An example that changes something is `shown`, never counted as a skip. */
export function exitCode(results: Outcome[], strict: boolean): number {
  if (results.some((r) => r.result === "failed")) return 1;
  return strict && results.some((r) => r.result === "skipped") ? 1 : 0;
}

/** The operation of the description a GET URL belongs to. */
function locate(spec: Obj, url: URL): { operation: Obj; path: string } | null {
  const paths = spec["paths"] as Record<string, Record<string, Obj>>;
  for (const [template, ops] of Object.entries(paths)) {
    const re = new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[^/]+")}$`);
    if (re.test(url.pathname) && ops["get"]) return { operation: ops["get"], path: template };
  }
  return null;
}

/** The schema of the answer the description gives a status of an operation: its own, or the shared error answer. */
function answerSchema(spec: Obj, operation: Obj, status: number): Json | null {
  const answers = operation["responses"] as Record<string, Obj>;
  let answer = answers[String(status)];
  if (!answer) return null;
  const ref = answer["$ref"];
  if (typeof ref === "string") answer = (spec["components"] as { responses: Record<string, Obj> }).responses[ref.split("/").pop()!]!;
  const content = answer["content"] as Record<string, Obj> | undefined;
  return content?.["application/json"]?.["schema"] ?? null;
}

/** Runs one parsed example. `switches` is what the host says is on; a route behind a switch that is off, or that the host does not publish (an older build), is skipped and said so. */
export async function runOne(o: Options, spec: Obj, switches: Record<string, unknown>, ex: RawExample, curl: Curl, source: string): Promise<Outcome> {
  const base = { source, line: ex.line, command: ex.command };
  const url = new URL(curl.url);
  if (url.origin !== new URL(o.base).origin) return { ...base, result: "failed", detail: `the address is not the host under test (${url.origin})` };
  const found = locate(spec, url);
  if (!found) return { ...base, result: "failed", detail: `${url.pathname} is not a route of the description` };
  const sw = found.operation["x-switch"];
  if (typeof sw === "string" && switches[sw] !== true) return { ...base, result: "skipped", detail: `the ${sw} switch is off on this host` };
  const r = await call(o, curl.url);
  const want = ex.expect;
  if (want ? r.status !== want.status : r.status < 200 || r.status > 299) return { ...base, result: "failed", detail: `answered ${r.status}, the example ${want ? `says ${want.status}` : "shows a success"}: ${r.text.slice(0, 160)}` };
  if (/json/.test(r.contentType)) {
    let body: unknown;
    try { body = JSON.parse(r.text); } catch { return { ...base, result: "failed", detail: "the answer says JSON and is not" }; }
    const schema = answerSchema(spec, found.operation, r.status);
    if (schema === null) return { ...base, result: "failed", detail: `the description gives ${found.path} no JSON answer for ${r.status}` };
    const errors = validate(schema, body, spec);
    if (errors.length > 0) return { ...base, result: "failed", detail: `the answer does not fit the description: ${errors.slice(0, 5).join("; ")}` };
    if (want?.code) {
      const code = isObj(body) ? body["error"] : undefined;
      if (code !== want.code) return { ...base, result: "failed", detail: `the error code is ${String(code)}, the example says ${want.code}` };
      const info = ERROR_CODES[want.code];
      if (!info || !info.status.includes(r.status)) return { ...base, result: "failed", detail: `the error table has no ${want.code} with status ${r.status}` };
    }
  }
  return { ...base, result: "ok", detail: `${r.status}` };
}

/** The checker over the texts given: every example, in order. Write examples are listed as shown (they are never run); a command that cannot be read fails. */
export async function checkTexts(o: Options, texts: { source: string; text: string }[], spec: Obj = buildSpec()): Promise<Outcome[]> {
  const vars = await bindVariables(o);
  const switches = (await getJson(o, "/v1/switches")) as Record<string, unknown>;
  const out: Outcome[] = [];
  for (const { source, text } of texts) {
    for (const ex of extractExamples(text)) {
      let curl: Curl;
      try { curl = parseCurl(ex.command, vars); } catch (e) {
        if (!(e instanceof CurlError)) throw e;
        out.push({ source, line: ex.line, command: ex.command, result: "failed", detail: e.message });
        continue;
      }
      if (curl.write) { out.push({ source, line: ex.line, command: ex.command, result: "shown", detail: "changes something: shown, never run" }); continue; }
      out.push(await runOne(o, spec, switches, ex, curl, source));
    }
  }
  return out;
}

export interface ChainRow { name: string; networkId: number; chainId: number; coin: string }

/** The chain facts table of a text, between `<!-- chains:begin -->` and `<!-- chains:end -->`: rows `| name | network id | chain id | coin |... |`. */
export function chainTable(text: string): ChainRow[] | null {
  const m = /<!-- chains:begin -->([\s\S]*?)<!-- chains:end -->/.exec(text);
  if (!m) return null;
  const rows: ChainRow[] = [];
  for (const line of m[1]!.split("\n")) {
    const cells = line.split("|").map((c) => c.trim()).filter((_, i, a) => i > 0 && i < a.length);
    if (cells.length < 4 || !/^\d+$/.test(cells[1]!)) continue;
    rows.push({ name: cells[0]!, networkId: Number(cells[1]), chainId: Number(cells[2]), coin: cells[3]! });
  }
  return rows;
}

/** What differs between a chain table and the host's /v1/chains; empty when they agree. */
export async function checkChainTable(o: Options, rows: ChainRow[]): Promise<string[]> {
  const live = ((await getJson(o, "/v1/chains")) as { chains: { networkId: number; name: string; chainId: number; nativeSymbol: string }[] }).chains;
  const problems: string[] = [];
  for (const c of live) {
    const r = rows.find((x) => x.networkId === c.networkId);
    if (!r) problems.push(`the host serves network ${c.networkId} (${c.name}) and the table lacks it`);
    else if (r.name !== c.name || r.chainId !== c.chainId || r.coin !== c.nativeSymbol) problems.push(`network ${c.networkId}: the table says ${r.name}, ${r.chainId}, ${r.coin}; the host says ${c.name}, ${c.chainId}, ${c.nativeSymbol}`);
  }
  for (const r of rows) if (!live.some((c) => c.networkId === r.networkId)) problems.push(`the table has network ${r.networkId} (${r.name}) and the host does not serve it`);
  return problems;
}
