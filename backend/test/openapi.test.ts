// The OpenAPI description of the whole public API (src/api/openapi/, served at GET /v1/openapi.json and /v1/openapi.yaml with AGGLAYER_AGENT_ACCESS on).
// Four holds: every public route is in the description and every described path is a real route; every error code the API can answer is in it, with what to do; nothing internal is in a served string or an example; and with the switch off nothing is served.
import { readdirSync, readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { makeApi } from "./api-helpers.js";
import { INTERNAL, strings } from "./internal-names.js";
import { buildSpec, type Json } from "../src/api/openapi/spec.js";
import { ERROR_CODES } from "../src/api/openapi/errors.js";
import { toYaml } from "../src/api/openapi/yaml.js";
import { buildApp } from "../src/app.js";
import { COSTS_ARE } from "../src/api/setupsteps.js";
import { REVERT_CODES } from "../src/api/reverts.js";
import { E1_REFUSALS } from "../src/routes/index.js";
import { G10_CODES } from "../src/routes/accounts.js";
import { STEP_KINDS } from "../src/routes/steps.js";
import { STATUSES } from "../src/transfers/types.js";

/** Every route the router registers, seen as it is added (the app is built by buildApp itself, so no route can be missed). */
const registered = vi.hoisted(() => [] as { method: string | string[]; url: string }[]);
vi.mock("fastify", async (original) => {
  const mod = await original<typeof import("fastify")>();
  const wrapped = ((...args: unknown[]) => {
    const app = (mod.default as unknown as (...a: unknown[]) => FastifyInstance)(...args);
    app.addHook("onRoute", (r) => { registered.push({ method: r.method, url: r.url }); });
    return app;
  }) as unknown as typeof mod.default;
  return { ...mod, default: wrapped };
});

const spec = buildSpec();
const paths = spec["paths"] as Record<string, Record<string, Json>>;
const METHODS = ["get", "post", "put", "patch", "delete"];

/** The routes every service present: the full set the app can register (each optional service is a stub; no handler runs). */
async function allRoutes(): Promise<string[]> {
  registered.length = 0;
  const { api, config } = makeApi();
  const stubbed = {
    ...api, transfers: {}, messages: { code: async () => ({}) }, mintLogos: {}, presentation: {}, requester: { canUpload: true }, setupSteps: {}, romeTokens: {}, fallbacks: {},
    addToken: { ...api.addToken, record: async () => ({}) },
  } as never;
  const on = { ...config, switches: { ...config.switches, reports: true, agentAccess: true } };
  const app = buildApp(on, { api: stubbed });
  await app.ready();
  const seen = new Set<string>();
  for (const r of registered) for (const m of ([] as string[]).concat(r.method)) if (m !== "HEAD" && m !== "OPTIONS") seen.add(`${m} ${r.url.replace(/:(\w+)/g, "{$1}")}`);
  return [...seen].sort();
}

/** Not part of the public API: the process probes (outside /v1), and the messages-only file the full description supersedes (it is served as it always was). */
const NOT_DESCRIBED = (route: string): boolean => !route.split(" ")[1]!.startsWith("/v1/") || route === "GET /v1/messages/openapi.yaml";

const described = (): string[] => Object.entries(paths).flatMap(([p, ops]) => Object.keys(ops).filter((k) => METHODS.includes(k)).map((m) => `${m.toUpperCase()} ${p}`)).sort();

describe("route equality", () => {
  it("registers one public route outside /v1 besides the process probes: GET /llms.txt, the same file as /v1/llms.txt (the description lists it there)", async () => {
    const outside = (await allRoutes()).filter((r) => !r.split(" ")[1]!.startsWith("/v1/") && !/^GET \/(healthz|readyz)$/.test(r));
    expect(outside).toEqual(["GET /llms.txt"]);
  });

  it("describes every public route the router registers, and only routes the router registers", async () => {
    const routes = (await allRoutes()).filter((r) => !NOT_DESCRIBED(r));
    expect(routes.length).toBeGreaterThan(30);
    const missing = routes.filter((r) => !described().includes(r));
    expect(missing, `routes missing from the description: ${missing.join(", ")}`).toEqual([]);
    const extra = described().filter((d) => !routes.includes(d));
    expect(extra, `described paths that are not routes: ${extra.join(", ")}`).toEqual([]);
  });

  it("is OpenAPI 3.1, with a unique operationId, a summary and a success and an error answer on every operation", () => {
    expect(spec["openapi"]).toMatch(/^3\.1\.\d+$/);
    const ids = new Set<string>();
    for (const [p, ops] of Object.entries(paths)) {
      for (const m of METHODS.filter((k) => ops[k])) {
        const op = ops[m] as Record<string, Json>;
        const where = `${m} ${p}`;
        expect(typeof op["operationId"], where).toBe("string");
        expect(ids.has(op["operationId"] as string), `${where}: operationId used twice`).toBe(false);
        ids.add(op["operationId"] as string);
        expect(typeof op["summary"], where).toBe("string");
        const codes = Object.keys(op["responses"] as object);
        expect(codes.some((c) => /^2/.test(c)), `${where}: no success answer`).toBe(true);
        expect(codes.some((c) => /^[45]/.test(c)), `${where}: no error answer`).toBe(true);
        // every {name} of the path is declared as a path parameter, and every path parameter is in the path
        const declared = ((op["parameters"] ?? []) as Json[]).map((x) => (x as Record<string, Json>)["$ref"] ? refTarget((x as Record<string, string>)["$ref"] as string) : x).filter((x) => (x as Record<string, Json>)["in"] === "path").map((x) => (x as Record<string, Json>)["name"]);
        expect(declared.sort(), where).toEqual([...p.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort());
      }
    }
  });

  it("resolves every $ref inside the description", () => {
    const refs: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (k === "$ref") refs.push(x as string); else walk(x); }
    };
    walk(spec);
    expect(refs.length).toBeGreaterThan(20);
    for (const r of refs) expect(refTarget(r), r).toBeDefined();
  });

  it("names the step kinds and the statuses the API uses, exactly", () => {
    const schemas = (spec["components"] as Record<string, Record<string, Record<string, Json>>>)["schemas"]!;
    const props = (name: string) => (schemas[name]!["properties"] ?? {}) as Record<string, Record<string, Json>>;
    expect(props("Step")["kind"]!["enum"]).toEqual([...STEP_KINDS]);
    expect(schemas["Status"]!["enum"]).toEqual([...STATUSES]);
  });
});

function refTarget(ref: string): unknown {
  let node: unknown = spec;
  for (const part of ref.replace(/^#\//, "").split("/")) node = (node as Record<string, unknown> | undefined)?.[part];
  return node;
}

describe("error codes", () => {
  /** Every (status, code) the source can answer: the literals of `new ApiError(status, "code"`, and the tables that choose a code at run time. */
  function answered(): Map<string, Set<number>> {
    const out = new Map<string, Set<number>>();
    const add = (code: string, status: number) => out.set(code, (out.get(code) ?? new Set<number>()).add(status));
    const dirs = ["../src/api", "../src/routes"];
    for (const dir of dirs) {
      for (const f of readdirSync(new URL(`${dir}/`, import.meta.url)).filter((n) => n.endsWith(".ts"))) {
        const text = readFileSync(new URL(`${dir}/${f}`, import.meta.url), "utf8");
        for (const m of text.matchAll(/new ApiError\(\s*(\d{3}),\s*"(\w+)"/g)) add(m[2]!, Number(m[1]));
        // a reply written by hand: `.code(415).send({ error: "unsupported_media_type"`
        for (const m of text.matchAll(/\.code\((\d{3})\)\.send\(\{ error: "(\w+)"/g)) add(m[2]!, Number(m[1]));
      }
    }
    for (const w of Object.values(REVERT_CODES)) add(w.code, w.status);
    for (const c of Object.values(E1_REFUSALS)) add(c, 400);
    for (const c of G10_CODES) add(c, 409);
    add("upstream_unavailable", 503);
    return out;
  }

  it("lists every code the API can answer, with the status it comes with, and no code the API never answers", () => {
    const src = answered();
    const missing = [...src.keys()].filter((c) => !(c in ERROR_CODES));
    expect(missing, `codes the API answers and the table lacks: ${missing.join(", ")}`).toEqual([]);
    const badStatus = [...src].flatMap(([c, st]) => [...st].filter((s) => ERROR_CODES[c] && !ERROR_CODES[c]!.status.includes(s)).map((s) => `${c} ${s}`));
    expect(badStatus, `statuses the table lacks: ${badStatus.join(", ")}`).toEqual([]);
    const stale = Object.keys(ERROR_CODES).filter((c) => !src.has(c));
    expect(stale, `codes in the table the API never answers: ${stale.join(", ")}`).toEqual([]);
  });

  it("gives every code its meaning and what to do, in words", () => {
    for (const [code, info] of Object.entries(ERROR_CODES)) {
      expect(info.meaning.length, code).toBeGreaterThan(10);
      expect(info.action.length, code).toBeGreaterThan(5);
      expect(["never", "later", "after"], code).toContain(info.retry);
      expect(info.status.length, code).toBeGreaterThan(0);
    }
  });

  it("puts the whole table in the description: the code list, and each code's meaning, action and retry", () => {
    const schemas = (spec["components"] as Record<string, Record<string, Json>>)["schemas"]!;
    const codeSchema = schemas["ErrorCode"] as Record<string, Json>;
    expect([...(codeSchema["enum"] as string[])].sort()).toEqual(Object.keys(ERROR_CODES).sort());
    const table = codeSchema["x-errors"] as Record<string, Record<string, Json>>;
    for (const [code, info] of Object.entries(ERROR_CODES)) expect(table[code], code).toMatchObject({ status: info.status, meaning: info.meaning, action: info.action, retry: info.retry });
    const doc = JSON.stringify(spec);
    for (const code of Object.keys(ERROR_CODES)) expect(doc, code).toContain(code);
  });

  it("answers the same codes the messages file lists, for the message routes", () => {
    const yaml = readFileSync(new URL("../../docs/openapi/messages.yaml", import.meta.url), "utf8");
    const listed = /ErrorCode:\s*\n\s*type: string\s*\n\s*enum:\n((?:\s+- \w+\n)+)/.exec(yaml)![1]!;
    for (const m of listed.matchAll(/- (\w+)/g)) expect(ERROR_CODES[m[1]!], m[1]).toBeDefined();
  });
});

describe("no internal name is served", () => {
  it("holds no internal name in any string of the description, examples included", () => {
    const all = strings(spec);
    expect(all.length).toBeGreaterThan(300);
    const hits = all.flatMap((s) => INTERNAL.filter(([, re]) => re.test(s)).map(([what, re]) => `${what}: ${(re.exec(s) ?? [""])[0]}`));
    expect(hits).toEqual([]);
  });

  it("holds none in the words the API serves (the two cost lines, and every message of an error it answers)", () => {
    for (const s of [COSTS_ARE]) expect(INTERNAL.filter(([, re]) => re.test(s)).map(([what]) => what), s).toEqual([]);
    expect(COSTS_ARE).toMatch(/estimate of that call/);
    expect(COSTS_ARE).toMatch(/gas price now/);
    const hits: string[] = [];
    let scanned = 0;
    // A string literal in a served message: `new ApiError(status, "code", "words")`, or a table of words an answer carries.
    const served = [/new ApiError\(\s*\d{3},\s*"\w+",\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/g, /^\s+(?:\w+|"\w+"): ("(?:[^"\\]|\\.)*"),?\s*$/gm];
    for (const dir of ["../src/api", "../src/routes"]) {
      for (const f of readdirSync(new URL(`${dir}/`, import.meta.url)).filter((n) => n.endsWith(".ts"))) {
        const text = readFileSync(new URL(`${dir}/${f}`, import.meta.url), "utf8");
        for (const re of served) for (const m of text.matchAll(re)) {
          if (re === served[0]) scanned++;
          const line = text.slice(text.lastIndexOf("\n", m.index) + 1, text.indexOf("\n", m.index)); // the table form is read only for words, not for settings or paths
          if (re === served[1] && /\b(env|import|from|Error\()/.test(line)) continue;
          for (const [what, pattern] of INTERNAL) if (pattern.test(m[1]!)) hits.push(`${dir}/${f}: ${what}: ${m[1]!.slice(0, 80)}`);
        }
      }
    }
    expect(scanned).toBeGreaterThan(100);
    expect(hits).toEqual([]);
  });
});

describe("the YAML form", () => {
  it("is the same document as the JSON one (the emitter's output read back by the reader below)", () => {
    expect(readBack(toYaml(spec))).toEqual(spec);
  });
  it("reads back awkward strings (colons, quotes, leading spaces, trailing newline, hashes, keywords, unicode)", () => {
    const v = { "/v1/x/{id}": { a: "x: y", b: "it's \"q\"", c: " lead", d: "end\n", e: "# not a comment", f: "true", g: "line one\nline two\n\nline four", h: "naïve — ünï", i: "tab\there", j: "", k: ["a", { l: 1, m: null, n: [], o: {} }, [1, 2]], on: true, "200": { p: 1.5 } } };
    expect(readBack(toYaml(v))).toEqual(v);
  });
});

/** A reader for exactly the subset toYaml writes: block maps and lists, JSON-quoted scalars, `|-` blocks, `{}` and `[]`. */
function readBack(text: string): unknown {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  let i = 0;
  const indentOf = (l: string): number => l.length - l.trimStart().length;
  const scalar = (s: string): unknown => {
    if (s === "null") return null;
    if (s === "true") return true;
    if (s === "false") return false;
    if (s === "{}") return {};
    if (s === "[]") return [];
    if (s.startsWith("\"")) return JSON.parse(s);
    if (/^-?\d/.test(s)) return Number(s);
    throw new Error(`cannot read ${s}`);
  };
  const block = (pad: number): string => {
    const out: string[] = [];
    while (i < lines.length && (lines[i] === "" || indentOf(lines[i]!) >= pad)) out.push(lines[i++]!.slice(pad));
    return out.join("\n").replace(/\n+$/, "");
  };
  const node = (pad: number): unknown => {
    if (lines[i]!.trimStart().startsWith("-")) {
      const list: unknown[] = [];
      while (i < lines.length && indentOf(lines[i]!) === pad && lines[i]!.trimStart().startsWith("-")) {
        const rest = lines[i]!.trimStart().slice(1).trim();
        i++;
        list.push(rest === "" ? node(pad + 2) : scalar(rest));
      }
      return list;
    }
    const obj: Record<string, unknown> = {};
    while (i < lines.length && indentOf(lines[i]!) === pad) {
      const m = /^(?:("(?:[^"\\]|\\.)*")|([A-Za-z_][\w-]*)):(?: (.*))?$/.exec(lines[i]!.trimStart())!;
      const key = m[1] !== undefined ? (JSON.parse(m[1]) as string) : m[2]!;
      i++;
      if (m[3] === undefined) obj[key] = node(pad + 2);
      else if (m[3] === "|-") obj[key] = block(pad + 2);
      else obj[key] = scalar(m[3]);
    }
    return obj;
  };
  return node(0);
}

describe("serving", () => {
  const get = async (env: Record<string, string>, url: string, origin?: string) => {
    const { api, config } = makeApi({ env });
    const app = buildApp(config, { api });
    return app.inject({ method: "GET", url, ...(origin && { headers: { origin } }) });
  };

  it("with agentAccess on, serves the description as JSON and as YAML, whether or not messages are on, with no CORS header", async () => {
    for (const messages of ["false", "true"]) {
      const json = await get({ AGGLAYER_AGENT_ACCESS: "true", AGGLAYER_MESSAGES: messages }, "/v1/openapi.json", "https://example.org");
      expect(json.statusCode).toBe(200);
      expect(json.headers["content-type"]).toMatch(/^application\/json/);
      expect(json.headers["access-control-allow-origin"]).toBeUndefined();
      expect(json.json()).toEqual(spec);
      const yaml = await get({ AGGLAYER_AGENT_ACCESS: "true", AGGLAYER_MESSAGES: messages }, "/v1/openapi.yaml", "https://example.org");
      expect(yaml.statusCode).toBe(200);
      expect(yaml.headers["content-type"]).toMatch(/^application\/yaml/);
      expect(yaml.headers["access-control-allow-origin"]).toBeUndefined();
      expect(yaml.body).toBe(toYaml(spec));
    }
  });

  it("with agentAccess off (the default), both routes answer 404 like any unknown path", async () => {
    for (const url of ["/v1/openapi.json", "/v1/openapi.yaml"]) {
      expect((await get({}, url)).statusCode, url).toBe(404);
      expect((await get({ AGGLAYER_MESSAGES: "true" }, url)).statusCode, url).toBe(404);
    }
  });

  it("leaves the messages file as it was: served with messages on, 404 with it off, whatever agentAccess says", async () => {
    const yaml = readFileSync(new URL("../../docs/openapi/messages.yaml", import.meta.url), "utf8");
    // the messages service needs the data layer; the route only needs it to exist
    const serve = async (env: Record<string, string>) => {
      const { api, config } = makeApi({ env });
      const app = buildApp(config, { api: { ...api, ...(env["AGGLAYER_MESSAGES"] === "true" && { messages: { allowRead: () => true } }) } as never });
      return app.inject({ method: "GET", url: "/v1/messages/openapi.yaml" });
    };
    for (const agent of ["false", "true"]) {
      const on = await serve({ AGGLAYER_MESSAGES: "true", AGGLAYER_AGENT_ACCESS: agent });
      expect(on.statusCode).toBe(200);
      expect(on.body).toBe(yaml);
      expect((await serve({ AGGLAYER_MESSAGES: "false", AGGLAYER_AGENT_ACCESS: agent })).statusCode).toBe(404);
    }
  });
});

describe("the switches and statuses of two routes", () => {
  it("POST /v1/tokens/added is not marked as behind the assetBook switch (it answers with the switch off)", () => {
    const op = paths["/v1/tokens/added"]!["post"] as Record<string, Json>;
    expect(op["x-switch"]).toBeUndefined();
    expect(String(op["description"])).not.toMatch(/assetBook/);
  });

  it("GET /v1/transfers/{id}/claim lists 403 (messages_disabled for a message row)", () => {
    const op = paths["/v1/transfers/{id}/claim"]!["get"] as Record<string, Json>;
    expect(Object.keys(op["responses"] as Record<string, Json>)).toContain("403");
  });

  it("the three Solana-wallet message routes say the API builds the step whichever way messagesSolanaWallet is set, in the description and in the messages file", () => {
    const yaml = readFileSync(new URL("../../docs/openapi/messages.yaml", import.meta.url), "utf8");
    const sentence = "The API builds this step whether or not `messagesSolanaWallet` is on; the Solgate page offers a Solana wallet its message steps only while that switch is on.";
    for (const [path, method] of [["/v1/messages/{id}/claim", "get"], ["/v1/messages/claims", "post"], ["/v1/messages/send", "post"]] as const) {
      expect(String((paths[path]![method] as Record<string, Json>)["description"]), path).toContain(sentence);
    }
    expect(yaml.split(sentence).length - 1).toBe(3);
  });

  it("the Switches schema describes messagesSolanaWallet and messagesNetworks as the page's choice", () => {
    const props = ((spec["components"] as Record<string, Record<string, Record<string, Record<string, Record<string, Json>>>>>)["schemas"]!["Switches"]!["properties"]) as Record<string, Record<string, Json>>;
    expect(props["messagesSolanaWallet"]!["description"]).toBe("The Solgate page offers a Solana wallet a message send out of the Rome chain and a message claim into it. The API builds the same steps either way.");
    expect(props["messagesNetworks"]!["description"]).toBe("The networks the Solgate page's message form offers, besides the Rome chain: those where a real message test has passed. Only when set.");
  });

  it("the Switches schema names the three routes agentAccess serves, and FRAMEWORK_STATUSES is gone", () => {
    expect(JSON.stringify(spec)).toContain("/v1/llms.txt");
    expect(readFileSync(new URL("../src/api/openapi/errors.ts", import.meta.url), "utf8")).not.toContain("FRAMEWORK_STATUSES");
  });
});
