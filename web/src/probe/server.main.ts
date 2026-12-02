// The entry the build bundles into serve.mjs: `PROBE_SOLANA_RPC_URL=... PROBE_API_URL=... node serve.mjs`. Binds 127.0.0.1 only; reach it from a browser through an SSH tunnel.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createProbeServer } from "./server";

const here = dirname(fileURLToPath(import.meta.url));
const need = (name: string): string => {
  const v = process.env[name]?.trim();
  if (!v?.startsWith("https://")) { console.error(`${name} must be an https URL`); process.exit(2); }
  return v;
};
const port = Number(process.env["PROBE_PORT"] ?? "8787");
const server = createProbeServer({
  assets: {
    "/index.html": { type: "text/html; charset=utf-8", body: readFileSync(join(here, "index.html"), "utf8") },
    "/probe.js": { type: "text/javascript; charset=utf-8", body: readFileSync(join(here, "probe.js"), "utf8") },
  },
  solanaUrl: need("PROBE_SOLANA_RPC_URL"),
  apiUrl: need("PROBE_API_URL"),
  romeUrl: process.env["PROBE_ROME_PROXY_URL"]?.trim() ? need("PROBE_ROME_PROXY_URL") : undefined,
});
server.listen(port, "127.0.0.1", () => console.log(`sign-only probe on http://127.0.0.1:${port} (reads only; nothing is ever sent)`));
