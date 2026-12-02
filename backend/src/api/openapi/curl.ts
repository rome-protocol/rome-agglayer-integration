// Reads the curl examples of a guide or of llms.txt, for the checker that runs the read-only ones (check-examples.ts).
// Only what the examples use is understood: a few curl options, quotes, `$NAME` and `${NAME}`, a pipe that ends the command. Anything else is an error, so no example is ever run as something other than what it shows.

export interface RawExample {
  /** The command as written (line continuations joined). */
  command: string;
  /** The line of the file the command starts on, from 1. */
  line: number;
  /** What the example says it answers, from a `# expect <status> [code]` comment line just before it; absent: a 2xx answer. */
  expect: { status: number; code?: string } | null;
}

export interface Curl {
  method: string;
  /** The full URL with the query (`-G` and `--data-urlencode` folded in). */
  url: string;
  headers: [string, string][];
  /** The command changes something (a method other than GET, or a body): it is shown, never run. */
  write: boolean;
}

/** Every curl command in the fenced bash blocks of a text, with where it is and what it expects. */
export function extractExamples(text: string): RawExample[] {
  const lines = text.split("\n");
  const out: RawExample[] = [];
  let inBlock = false;
  let live = false;
  let pendingExpect: RawExample["expect"] = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*```(\w*)\s*$/.exec(line);
    if (fence) {
      inBlock = !inBlock;
      live = inBlock && ["bash", "sh", "shell"].includes(fence[1]!);
      pendingExpect = null;
      continue;
    }
    if (!inBlock || !live) continue;
    const expect = /^\s*#\s*expect\s+(\d{3})(?:\s+(\w+))?\s*$/.exec(line);
    if (expect) { pendingExpect = { status: Number(expect[1]), ...(expect[2] && { code: expect[2] }) }; continue; }
    if (!/^\s*curl\b/.test(line)) { if (line.trim() !== "" && !/^\s*#/.test(line)) pendingExpect = null; continue; }
    const start = i;
    let command = line.trimEnd();
    while (command.endsWith("\\") && i + 1 < lines.length) { command = `${command.slice(0, -1).trimEnd()} ${lines[++i]!.trim()}`; }
    out.push({ command: command.trim(), line: start + 1, expect: pendingExpect });
    pendingExpect = null;
  }
  return out;
}

export class CurlError extends Error {}

/** Splits a command into words as a shell would, substituting `$NAME` and `${NAME}` outside single quotes. A pipe or a redirection ends the command. */
export function words(command: string, vars: Record<string, string>): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  let i = 0;
  const sub = (): string => {
    const m = /^\$(?:\{(\w+)\}|(\w+))/.exec(command.slice(i));
    if (!m) { i++; return "$"; }
    const name = (m[1] ?? m[2])!;
    if (!(name in vars)) throw new CurlError(`unbound variable $${name}`);
    i += m[0].length;
    return vars[name]!;
  };
  while (i < command.length) {
    const c = command[i]!;
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) throw new CurlError("unterminated single quote");
      cur = (cur ?? "") + command.slice(i + 1, end);
      i = end + 1;
    } else if (c === "\"") {
      i++;
      let s = "";
      for (;;) {
        if (i >= command.length) throw new CurlError("unterminated double quote");
        const d = command[i]!;
        if (d === "\"") { i++; break; }
        if (d === "\\" && i + 1 < command.length && "\"\\$`".includes(command[i + 1]!)) { s += command[i + 1]; i += 2; }
        else if (d === "$") s += sub();
        else { s += d; i++; }
      }
      cur = (cur ?? "") + s;
    } else if (c === "\\" && i + 1 < command.length) {
      cur = (cur ?? "") + command[i + 1];
      i += 2;
    } else if (c === "$") {
      cur = (cur ?? "") + sub();
    } else if (c === " " || c === "\t") {
      if (cur !== null) { out.push(cur); cur = null; }
      i++;
    } else if (c === "|" || c === ">" || c === "<" || c === ";" || c === "&") {
      break;
    } else {
      cur = (cur ?? "") + c;
      i++;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

const SWITCHES = new Set(["-s", "-S", "-f", "-L", "--silent", "--show-error", "--fail", "--location", "--compressed"]);
const WITH_VALUE = new Set(["-m", "--max-time", "-o", "--output"]);
const BODY = new Set(["-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "-F", "--form", "-T", "--upload-file", "--json"]);

/** One curl command, with its variables filled in. */
export function parseCurl(command: string, vars: Record<string, string>): Curl {
  const w = words(command, vars);
  if (w[0] !== "curl") throw new CurlError("not a curl command");
  let method: string | null = null;
  let get = false;
  let body = false;
  const headers: [string, string][] = [];
  const query: string[] = [];
  const encoded: string[] = [];
  let url: string | null = null;
  // bundled short switches (`-sG`, `-fsS`) are the same as each one alone
  const args = w.flatMap((a, i) => (i > 0 && /^-[sSfLG]{2,}$/.test(a) ? [...a.slice(1)].map((c) => `-${c}`) : [a]));
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    const next = (): string => { const v = args[++i]; if (v === undefined) throw new CurlError(`${a} needs a value`); return v; };
    if (SWITCHES.has(a)) continue;
    if (WITH_VALUE.has(a)) { next(); continue; }
    if (a === "-G" || a === "--get") get = true;
    else if (a === "-A" || a === "--user-agent") headers.push(["user-agent", next()]);
    else if (a === "-H" || a === "--header") { const h = next(); const at = h.indexOf(":"); if (at < 1) throw new CurlError(`bad header ${h}`); headers.push([h.slice(0, at).trim().toLowerCase(), h.slice(at + 1).trim()]); }
    else if (a === "-X" || a === "--request") method = next().toUpperCase();
    else if (a === "--data-urlencode") {
      const v = next();
      const eq = v.indexOf("=");
      if (eq < 0) throw new CurlError(`--data-urlencode ${v}: only name=value is understood`);
      encoded.push(eq === 0 ? encodeURIComponent(v.slice(1)) : `${v.slice(0, eq)}=${encodeURIComponent(v.slice(eq + 1))}`);
      body = true;
    } else if (BODY.has(a)) { next(); body = true; }
    else if (a.startsWith("-")) throw new CurlError(`unsupported curl option ${a}`);
    else if (url === null) url = a;
    else throw new CurlError(`a second address: ${a}`);
  }
  if (url === null) throw new CurlError("no address");
  if (get) { query.push(...encoded); body = body && encoded.length === 0; }
  const effective = method ?? (body ? "POST" : "GET");
  const full = query.length > 0 ? `${url}${url.includes("?") ? "&" : "?"}${query.join("&")}` : url;
  return { method: effective, url: full, headers, write: effective !== "GET" || body };
}
