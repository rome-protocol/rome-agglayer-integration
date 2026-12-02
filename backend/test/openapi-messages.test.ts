import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerApiRoutes } from "../src/api/routes.js";
import type { ApiServices } from "../src/api/services.js";
import { makeApi } from "./api-helpers.js";

// docs/openapi/messages.yaml (served by the API at GET /v1/messages/openapi.yaml, see the switch test) describes every /v1/messages route: a route registered and missing from it fails here, and so does a documented route that does not exist.
const FILE = new URL("../../docs/openapi/messages.yaml", import.meta.url);
const yaml = readFileSync(FILE, "utf8");
/** The route that serves the file itself: not a route the file describes. */
const OPENAPI_ROUTE = "/v1/messages/openapi.yaml";

/** The paths of the file and the methods under each (the file's own layout: two spaces for a path, four for a method). */
function documented(): string[] {
  const out: string[] = [];
  let path: string | null = null;
  let inPaths = false;
  for (const line of yaml.split("\n")) {
    if (/^paths:\s*$/.test(line)) inPaths = true;
    else if (/^\S/.test(line)) inPaths = false;
    if (!inPaths) continue;
    const p = /^ {2}(\/\S*):\s*$/.exec(line);
    if (p) path = p[1] as string;
    const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
    if (m && path) out.push(`${(m[1] as string).toUpperCase()} ${path}`);
  }
  return out.sort();
}

/** The /v1/messages routes the app registers with the switch on. */
async function registered(): Promise<string[]> {
  const { api } = makeApi({ env: { AGGLAYER_MESSAGES: "true" } });
  const app = Fastify();
  const seen: string[] = [];
  app.addHook("onRoute", (r) => {
    for (const method of ([] as string[]).concat(r.method)) if (r.url.startsWith("/v1/messages") && r.url !== OPENAPI_ROUTE && method !== "HEAD" && method !== "OPTIONS") seen.push(`${method} ${r.url.replace(/:(\w+)/g, "{$1}")}`);
  });
  // The messages service needs the data layer; the routes only need it to exist.
  const services = { ...api, messages: { code: async () => ({}) } } as unknown as ApiServices;
  registerApiRoutes(app, services);
  await app.ready();
  return seen.sort();
}

describe("docs/openapi/messages.yaml", () => {
  it("is OpenAPI 3.1 and describes exactly the /v1/messages routes the app registers", async () => {
    expect(yaml).toMatch(/^openapi: 3\.1\.\d+$/m);
    const routes = await registered();
    expect(routes).toEqual(["GET /v1/messages", "GET /v1/messages/code", "GET /v1/messages/{id}", "GET /v1/messages/{id}/claim", "GET /v1/messages/{id}/proof", "POST /v1/messages", "POST /v1/messages/claims", "POST /v1/messages/send"]);
    const missing = routes.filter((r) => !documented().includes(r));
    expect(missing, `routes missing from docs/openapi/messages.yaml: ${missing.join(", ")}`).toEqual([]);
    const extra = documented().filter((d) => !routes.includes(d));
    expect(extra, `documented routes the app does not register: ${extra.join(", ")}`).toEqual([]);
  });

  it("names every error code the messages code can answer", () => {
    const enumBlock = /ErrorCode:\s*\n\s*type: string\s*\n\s*enum:\n((?:\s+- \w+\n)+)/.exec(yaml);
    expect(enumBlock).not.toBeNull();
    const listed = new Set([...(enumBlock?.[1] ?? "").matchAll(/- (\w+)/g)].map((m) => m[1]));
    const used = new Set<string>();
    for (const file of ["../src/api/messages.ts", "../src/api/messagesteps.ts", "../src/api/record.ts"]) {
      for (const m of readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/new ApiError\(\d{3}, "(\w+)"/g)) used.add(m[1] as string);
    }
    // the claim checks the messages API shares with the transfers route
    for (const m of readFileSync(new URL("../src/api/claim.ts", import.meta.url), "utf8").matchAll(/new ApiError\(\d{3}, "(\w+)"/g)) used.add(m[1] as string);
    // never reachable here: the messages API exists only with the switch on; the others belong to the token claim and the transfers recorder
    const notMessages = new Set(["messages_disabled", "token_stopped", "not_in_account", "bad_amount", "bad_cursor"]);
    const undocumented = [...used].filter((c) => !listed.has(c) && !notMessages.has(c));
    expect(undocumented, `codes missing from ErrorCode: ${undocumented.join(", ")}`).toEqual([]);
  });

  // The API serves the file under the same switch as the routes it describes: on, the file itself; off, the route is not registered and answers 404 like the others.
  it("is served at GET /v1/messages/openapi.yaml with the messages switch on, and answers 404 with it off", async () => {
    const serve = async (on: boolean) => {
      const { api } = makeApi({ env: { AGGLAYER_MESSAGES: on ? "true" : "false" } });
      const app = Fastify();
      registerApiRoutes(app, (on ? { ...api, messages: { allowRead: () => true } } : api) as unknown as ApiServices);
      await app.ready();
      return app.inject({ method: "GET", url: OPENAPI_ROUTE });
    };
    const on = await serve(true);
    expect(on.statusCode).toBe(200);
    expect(on.headers["content-type"]).toMatch(/^application\/yaml/);
    expect(on.headers["cache-control"]).toBe("no-store");
    expect(on.body).toBe(yaml);
    expect((await serve(false)).statusCode).toBe(404);
  });

  it("holds no address of an environment, no key and no secret (it is served to anyone)", () => {
    expect(yaml).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(yaml).not.toMatch(/\b(secret|password|api[_-]?key|private[_ -]?key|token_?file)\b/i);
  });
});
