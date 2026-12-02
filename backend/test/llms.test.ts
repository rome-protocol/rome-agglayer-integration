// llms.txt (src/api/openapi/llms.ts, served at GET /v1/llms.txt with AGGLAYER_AGENT_ACCESS on): no internal name, the error table is the description's own, and it is served only when the switch is on.
import { describe, expect, it } from "vitest";
import { makeApi } from "./api-helpers.js";
import { INTERNAL } from "./internal-names.js";
import { buildApp } from "../src/app.js";
import { ERROR_CODES } from "../src/api/openapi/errors.js";
import { buildLlmsTxt, errorTableMarkdown } from "../src/api/openapi/llms.js";
import { buildSpec, type Json } from "../src/api/openapi/spec.js";

const text = buildLlmsTxt();

describe("llms.txt", () => {
  it("holds no internal name: no repository path, file name, ruling, setting, internal host, address, e-mail or URL", () => {
    expect(text.length).toBeGreaterThan(5_000);
    const hits = INTERNAL.flatMap(([what, re]) => text.split("\n").filter((l) => re.test(l)).map((l) => `${what}: ${(re.exec(l) ?? [""])[0]}`));
    expect(hits).toEqual([]);
  });

  it("takes the host from $SOLGATE and carries no host of its own", () => {
    expect(text).toContain("$SOLGATE/v1/quote");
    expect(text).not.toMatch(/https?:\/\/|romeprotocol/);
  });

  it("carries the error table of the description: every code once, with its statuses, meaning and what to do", () => {
    const table = errorTableMarkdown();
    expect(text.endsWith(`${table}\n`)).toBe(true);
    const rows = table.split("\n").slice(2);
    expect(rows).toHaveLength(Object.keys(ERROR_CODES).length);
    for (const [code, info] of Object.entries(ERROR_CODES)) {
      const row = rows.find((r) => r.startsWith(`| \`${code}\` |`));
      expect(row, code).toBeDefined();
      expect(row, code).toContain(`| ${info.status.join(", ")} |`);
      expect(row, code).toContain(info.action.replace(/\|/g, "\\|"));
    }
    expect(rows.every((r) => r.split(/(?<!\\)\|/).length === 7)).toBe(true); // an unescaped pipe in a cell would break a row
  });

  it("describes three error codes as the code answers them, and tells an agent what an answer with no code from the table is", () => {
    expect(ERROR_CODES["bad_token"]!.meaning).toMatch(/`token` of a quote.*`romeToken`.*`originToken`/);
    expect(ERROR_CODES["bad_network"]!.meaning).toMatch(/`originNetwork`.*`romeNetwork`.*same network.*neither is the Rome chain/);
    expect(ERROR_CODES["bad_amount"]!.meaning).toContain("`too_small`");
    expect(ERROR_CODES["bad_amount"]!.meaning).toContain("`min`");
    expect(ERROR_CODES["bad_amount"]!.action).toContain("`min`");
    expect(text).toContain("A path that is not a route, or a route whose switch is off, is answered 404 by the server itself");
    expect(text).toContain("or a body sent with a content type other than application/json (415)");
    expect(text).not.toContain("or has no code from the table, came from the edge");
  });

  it("names every route its examples call, and each is a route of the description", () => {
    const spec = buildSpec();
    const paths = Object.keys(spec["paths"] as Record<string, Json>);
    const called = [...text.matchAll(/\$SOLGATE(\/v1\/[\w/$-]+)/g)].map((m) => m[1]!.replace(/\$\w+/g, "{id}"));
    expect(called.length).toBeGreaterThan(8);
    for (const c of called) expect(paths.some((p) => p.replace(/\{\w+\}/g, "{id}") === c), c).toBe(true);
  });

  it("names the skipIf discriminator as the code does (`read: \"evm-call\"`), and does not call the Rome Bridge API old", () => {
    expect(text).toContain('`read: "evm-call"`');
    expect(text).not.toMatch(/\(`kind` `evm-call`/);
    expect(text).not.toMatch(/\bold Rome Bridge/i);
  });

  it("says nothing of what is not built: no skill file, no MCP, no Solana-keypair lane, no client for the token routes", () => {
    const prose = text.slice(0, text.indexOf("| Code |")); // the error table is the API's own words
    expect(prose).not.toMatch(/\bMCP\b|skill file|keypair|createSolgateClient|coming|planned|soon|not yet/i);
  });
});

describe("GET /v1/llms.txt", () => {
  const get = async (env: Record<string, string>, origin?: string, url = "/v1/llms.txt") => {
    const { api, config } = makeApi({ env });
    return buildApp(config, { api }).inject({ method: "GET", url, ...(origin && { headers: { origin } }) });
  };

  it("with agentAccess on, serves the text, kept five minutes, with no CORS header, whether or not messages are on", async () => {
    for (const messages of ["false", "true"]) {
      const res = await get({ AGGLAYER_AGENT_ACCESS: "true", AGGLAYER_MESSAGES: messages }, "https://example.org");
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^text\/plain/);
      expect(res.headers["cache-control"]).toBe("public, max-age=300");
      expect(res.headers["access-control-allow-origin"]).toBeUndefined();
      expect(res.body).toBe(text);
    }
  });

  it("with agentAccess off (the default), answers 404 like any unknown path", async () => {
    expect((await get({})).statusCode).toBe(404);
    expect((await get({ AGGLAYER_MESSAGES: "true" })).statusCode).toBe(404);
  });

  it("is a route of the description, behind the agentAccess switch", () => {
    const op = (buildSpec()["paths"] as Record<string, Record<string, Record<string, Json>>>)["/v1/llms.txt"]!["get"]!;
    expect(op["x-switch"]).toBe("agentAccess");
    expect(op["operationId"]).toBe("getLlmsTxt");
  });
});

describe("GET /llms.txt (the site root, where tools look for the file by convention)", () => {
  const get = async (env: Record<string, string>, url: string, origin?: string) => {
    const { api, config } = makeApi({ env });
    return buildApp(config, { api }).inject({ method: "GET", url, ...(origin && { headers: { origin } }) });
  };

  it("with agentAccess on, answers the same text as /v1/llms.txt, with the same headers and no CORS header, whether or not messages are on", async () => {
    for (const messages of ["false", "true"]) {
      const env = { AGGLAYER_AGENT_ACCESS: "true", AGGLAYER_MESSAGES: messages };
      const root = await get(env, "/llms.txt", "https://example.org");
      const v1 = await get(env, "/v1/llms.txt", "https://example.org");
      expect(root.statusCode).toBe(200);
      expect(root.body).toBe(text);
      expect(root.body).toBe(v1.body);
      expect(root.headers["content-type"]).toBe(v1.headers["content-type"]);
      expect(root.headers["content-type"]).toMatch(/^text\/plain/);
      expect(root.headers["cache-control"]).toBe("public, max-age=300");
      expect(root.headers["access-control-allow-origin"]).toBeUndefined();
    }
  });

  it("with agentAccess off (the default), answers 404 like any unknown path", async () => {
    expect((await get({}, "/llms.txt")).statusCode).toBe(404);
    expect((await get({ AGGLAYER_MESSAGES: "true" }, "/llms.txt")).statusCode).toBe(404);
  });

  it("serves only that one root path: no other file name and no trailing-slash or case variant", async () => {
    const env = { AGGLAYER_AGENT_ACCESS: "true" };
    for (const url of ["/llms-full.txt", "/robots.txt", "/openapi.json", "/openapi.yaml", "/llms.txt/"]) expect((await get(env, url)).statusCode, url).toBe(404);
  });

  it("is named by the description of /v1/llms.txt, which stays the route the description lists", () => {
    const op = (buildSpec()["paths"] as Record<string, Record<string, Record<string, Json>>>)["/v1/llms.txt"]!["get"]!;
    expect(String(op["description"])).toContain("`GET /llms.txt`");
    expect(Object.keys(buildSpec()["paths"] as object)).not.toContain("/llms.txt");
  });
});
