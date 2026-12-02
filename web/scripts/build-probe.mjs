// Builds the sign-only probe into web/dist/probe: probe.js and index.html (the page), serve.mjs (the server) and guard.mjs (the offline guard CLI).
// Run: `pnpm --filter @solgate/web probe:build`. Nothing in dist/ is committed.
/* global console */
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(web, "dist", "probe");
mkdirSync(out, { recursive: true });
// The app's config reads process.env at module load: the probe sets nothing.
const define = { "process.env.NEXT_PUBLIC_API_BASE_URL": '""', "process.env.NODE_ENV": '"production"', global: "globalThis" };
const common = { bundle: true, sourcemap: false, logLevel: "info", legalComments: "none", define };

await build({ ...common, entryPoints: [join(web, "src/probe/page.ts")], outfile: join(out, "probe.js"), platform: "browser", format: "iife", target: "es2022" });
await build({ ...common, entryPoints: [join(web, "src/probe/cli.main.ts")], outfile: join(out, "guard.mjs"), platform: "node", format: "esm", target: "node22",
  // web3.js is CommonJS and asks for node's own modules with require: give the ES module one.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" } });
await build({ ...common, entryPoints: [join(web, "src/probe/server.main.ts")], outfile: join(out, "serve.mjs"), platform: "node", format: "esm", target: "node22", banner: { js: "#!/usr/bin/env node" } });
copyFileSync(join(web, "src/probe/index.html"), join(out, "index.html"));
console.log(`probe built in ${out}`);
