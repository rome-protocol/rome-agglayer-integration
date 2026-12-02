import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "./config.js";
import type { HealthReport } from "./db/health.js";
import type { SetupFeeFacts } from "./api/setupfee.js";
import { registerApiRoutes } from "./api/routes.js";
import { registerOpenApiRoutes } from "./api/openapi/serve.js";
import type { ApiServices } from "./api/services.js";
import { parseTheme, serveTheme, type ThemeServed } from "./theme.js";

export interface AppDeps {
  /** Present when the data layer is configured; /readyz reports it. */
  health?: () => Promise<HealthReport>;
  /** Token list, chain config and quotes (src/api). Present when the API is configured. */
  api?: ApiServices;
  /** The last check of the setup fee against the cost of Finish (api/setupfee.ts): shown in /readyz's details, never part of its verdict. */
  setupFee?: () => SetupFeeFacts | null;
  /** The theme setting (AGGLAYER_THEME), read on every request. Default: the process environment. */
  themeSetting?: () => string | undefined;
}

/** How long a closing server waits for requests in flight before it exits anyway. */
export const SHUTDOWN_GRACE_MS = 8_000;

/**
 * Closes the server on SIGTERM (what a container runtime or a process manager sends to stop it: a node process that is PID 1 would otherwise ignore it until the runtime's kill) and on SIGINT: new connections are refused, requests in flight finish, then the process exits 0.
 * Past `graceMs` it exits 1. `proc` and `exit` are the process and its exit, for a test.
 */
export function closeOnSignals(app: Pick<FastifyInstance, "close" | "log">, o: { proc?: { once(signal: string, listener: () => void): unknown }; exit?: (code: number) => void; graceMs?: number } = {}): void {
  const proc = o.proc ?? process;
  const exit = o.exit ?? ((code: number) => process.exit(code));
  let closing = false;
  const stop = (signal: string): void => {
    if (closing) return;
    closing = true;
    app.log.info(`${signal}: closing`);
    const late = setTimeout(() => exit(1), o.graceMs ?? SHUTDOWN_GRACE_MS);
    late.unref();
    app.close().then(() => exit(0), (e: unknown) => { app.log.error({ err: e }, "close failed"); exit(1); });
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const) proc.once(signal, () => stop(signal));
}

/** How long the public readiness answer is kept. */
export const READY_MEMO_MS = 1500;

export function buildApp(config: Config, deps: AppDeps = {}): FastifyInstance {
  // The address list names the proxies; Fastify trusts X-Forwarded-For only from those peers.
  const app = Fastify({ logger: true, trustProxy: config.trustProxy });
  // Liveness: the process is up. Readiness: Postgres and Redis answer (503 when either does not).
  app.get("/healthz", () => ({ ok: true }));
  const { health } = deps;
  // Public readiness for an outside probe (the blackbox target): only {ok}, 200 when Postgres and Redis answer, else 503. No details (they stay on /readyz, which is not public). Without the data layer the API cannot serve, so it says no.
  // The answer is kept for a moment, so a flood of probes asks Postgres and Redis once, not once each.
  let ready: { at: number; ok: Promise<boolean> } | undefined;
  app.get("/v1/ready", async (_req, reply) => {
    if (!ready || Date.now() - ready.at >= READY_MEMO_MS) ready = { at: Date.now(), ok: health ? health().then((r) => r.ok, () => false) : Promise.resolve(false) };
    const ok = await ready.ok;
    return reply.header("cache-control", "no-store").code(ok ? 200 : 503).send({ ok });
  });
  if (health) {
    app.get("/readyz", async (_req, reply) => {
      const report = await health();
      const setupFee = deps.setupFee?.();
      // The token-account repair's counters (AGGLAYER_ATA_REPAIR on), for the monitoring scrape of /readyz; never part of its verdict.
      const ataRepair = deps.api?.ataRepairCounts?.();
      return reply.code(report.ok ? 200 : 503).send({ ...report, ...(setupFee && { setupFee }), ...(ataRepair && { ataRepair }) });
    });
  }
  // Theme is read from the environment on every request (not at start, and never at build time), so one image serves every environment and a changed setting is served at once.
  // Only the parsing and the hashing are skipped while the text is the same; a warning is logged once per value, not once per page view.
  const themeSetting = deps.themeSetting ?? (() => process.env["AGGLAYER_THEME"]);
  let theme: { raw: string | undefined; served: ThemeServed } | null = null;
  let warned: string | null = null; // null: nothing read yet, so an unset setting still logs once
  app.get("/v1/switches", (_req, reply) => {
    const raw = themeSetting();
    if (!theme || theme.raw !== raw) {
      const { state, warnings } = parseTheme(raw);
      if (warned !== (raw ?? "")) { warned = raw ?? ""; for (const w of warnings) app.log.warn(w); }
      theme = { raw, served: serveTheme(state) };
    }
    // `screens` is always "new": the screens switch is gone and AGGLAYER_SCREENS is not read, but a web build from before the one-screens cleanup still reads this field and shows the old screens without it. Drop it once no such web is served.
    return reply.header("cache-control", "no-store").send({ ...config.switches, reports: false, screens: "new", theme: theme.served, ...(config.messagesNetworks.length > 0 && { messagesNetworks: config.messagesNetworks }) });
  });
  // The API's own description (AGGLAYER_AGENT_ACCESS): static, so it needs no service; off, the routes are not registered.
  if (config.switches.agentAccess) registerOpenApiRoutes(app);
  if (deps.api) registerApiRoutes(app, deps.api);
  // Route builders land in./routes and transfer reads in./transfers.
  return app;
}
