// The entry the build bundles into guard.mjs.
import { readFileSync } from "node:fs";
import { runCli } from "./cli";

process.exitCode = runCli(process.argv.slice(2), { read: (p) => readFileSync(p, "utf8"), out: (l) => console.log(l) });
