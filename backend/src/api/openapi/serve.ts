import type { FastifyInstance } from "fastify";
import { buildSpec } from "./spec.js";
import { buildLlmsTxt } from "./llms.js";
import { toYaml } from "./yaml.js";

/**
 * GET /v1/openapi.json, GET /v1/openapi.yaml and GET /v1/llms.txt (also GET /llms.txt): the API's own description and its short guide (AGGLAYER_AGENT_ACCESS on; the caller registers these only then, so off each answers 404 like any unknown path).
 * Independent of the messages switch. The description is a build of the code (the same for every request), made on the first call and kept. No CORS header: a page on another origin cannot read it; a server or a command line can.
 */
export function registerOpenApiRoutes(app: FastifyInstance): void {
  let served: { json: string; yaml: string } | undefined;
  let guide: string | undefined;
  const text = () => (served ??= (() => { const spec = buildSpec(); return { json: JSON.stringify(spec), yaml: toYaml(spec) }; })());
  app.get("/v1/openapi.json", async (_req, reply) => reply.header("cache-control", "public, max-age=300").type("application/json; charset=utf-8").send(text().json));
  // The short guide is at /v1/llms.txt and, where tools look for it by convention, at the site root (/llms.txt, the same text; the edge sends that one path to the API).
  for (const url of ["/v1/llms.txt", "/llms.txt"]) app.get(url, async (_req, reply) => reply.header("cache-control", "public, max-age=300").type("text/plain; charset=utf-8").send((guide ??= buildLlmsTxt())));
  app.get("/v1/openapi.yaml", async (_req, reply) => reply.header("cache-control", "public, max-age=300").type("application/yaml; charset=utf-8").send(text().yaml));
}
