import { describe, expect, it } from "vitest";
import { MAX_RUNTIME_BYTES, loadArtifacts, sizes } from "../../src/artifacts.ts";
import { ANVIL_ARGS } from "../helpers/anvil.ts";

describe("pinned artifacts", () => {
  it("load from the submodule and fit the contract size limit", () => {
    const s = sizes(loadArtifacts());
    expect(s["bridge"]?.runtime).toBeLessThanOrEqual(MAX_RUNTIME_BYTES);
    expect(s["bridge"]?.runtime).toBeGreaterThan(20_000);
  });
});

describe("anvil arguments", () => {
  it("bind to loopback and never fork a remote chain", () => {
    expect(ANVIL_ARGS).toContain("127.0.0.1");
    expect(ANVIL_ARGS.join(" ")).not.toMatch(/--fork|0\.0\.0\.0|bootnode|peer/);
  });
});
