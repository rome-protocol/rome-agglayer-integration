// Usage: ROME_RPC_URL=... L1_RPC_URL=... node src/placeholder-readback-cli.ts --config <json> [--from-block <n> --log-window <blocks>]
// The unpause readback: exit 0 when the four checks hold (and no gas-key leaf since --from-block), 1 on any deviation, 2 when it cannot run.
// The URLs carry tokens and come from the environment at run time; nothing prints them. Reads only.
import { realDeps, runReadback } from "./placeholder-readback.ts";

runReadback(process.argv.slice(2), process.env, realDeps())
  .then((code) => process.exit(code))
  .catch((e: unknown) => {
    console.error(e instanceof Error && !/https?:/.test(e.message) ? e.message : "failed");
    process.exit(2);
  });
