// The readback CLI: the unpause readback. The same reads as the watcher's, run once; it exits non-zero on any deviation, and a recorded stuck amount is its baseline.
import { keccak256, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { parseReadbackConfig, readbackPlaceholder, runReadback } from "../../src/placeholder-readback.ts";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const RGP = A(0x9bf3);
const BRIDGE = A(0xb1);
const WETH = A(0xfdc9);
const CODE: Hex = "0x6001600055";
const CFG = parseReadbackConfig({ romeNetworkId: 74, mode: "l1", bridge: BRIDGE, placeholder: RGP, weth: WETH, codeHash: keccak256(CODE) });

interface World { supply: bigint; code: Hex; balance: bigint; local: bigint; mapped: Address; gasNet: number; gasToken: Address; weth: Address; codeAt: Record<string, Hex>; events: { eventName: string; args: Record<string, unknown> }[]; l1Down?: boolean; romeDown?: boolean }
const fresh = (): World => ({ supply: 0n, code: CODE, balance: 0n, local: 0n, mapped: A(0), gasNet: 0, gasToken: RGP, weth: WETH, codeAt: {}, events: [] });
function clients(w: World) {
  const l1 = {
    readContract: async ({ functionName }: { functionName: string }) => { if (w.l1Down) throw new Error("down https://l1.test/KEY"); if (functionName === "totalSupply") return w.supply; throw new Error(`unexpected ${functionName}`); },
    getCode: async () => { if (w.l1Down) throw new Error("down"); return w.code; },
  };
  const rome = {
    readContract: async ({ functionName }: { functionName: string; args?: unknown[] }) => {
      if (w.romeDown) throw new Error("down https://rome.test/KEY");
      if (functionName === "localBalanceTree") return w.local;
      if (functionName === "tokenInfoToWrappedToken") return w.mapped;
      if (functionName === "gasTokenNetwork") return w.gasNet;
      if (functionName === "gasTokenAddress") return w.gasToken;
      if (functionName === "WETHToken") return w.weth;
      throw new Error(`unexpected ${functionName}`);
    },
    getBalance: async () => { if (w.romeDown) throw new Error("down"); return w.balance; },
    getCode: async ({ address }: { address: Address }) => w.codeAt[address.toLowerCase()] ?? "0x",
    getBlockNumber: async () => 50_000n,
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => { windows.push([fromBlock, toBlock]); return fromBlock === 40_000n ? w.events : []; },
  };
  return { l1: l1 as never, rome: rome as never };
}
const windows: [bigint, bigint][] = [];
const read = async (w: World, cfg = CFG, fromBlock?: bigint, logWindow = 4_000n) => { const c = clients(w); return readbackPlaceholder(c.l1, c.rome, cfg, fromBlock === undefined ? {} : { fromBlock, logWindow }); };

describe("readbackPlaceholder", () => {
  it("reports no deviation when P1 to P4 hold", async () => {
    expect(await read(fresh())).toEqual({ ok: true, deviations: [] });
  });
  it("names each deviation", async () => {
    expect((await read({ ...fresh(), supply: 1n })).deviations).toEqual([expect.stringMatching(/P1.*supply/)]);
    expect((await read({ ...fresh(), code: "0x6002" })).deviations).toEqual([expect.stringMatching(/P1.*code/)]);
    expect((await read({ ...fresh(), balance: 1n })).deviations).toEqual([expect.stringMatching(/P2.*balance/)]);
    expect((await read({ ...fresh(), local: 1n })).deviations).toEqual([expect.stringMatching(/P3.*local balance/)]);
    expect((await read({ ...fresh(), mapped: A(9) })).deviations).toEqual([expect.stringMatching(/P3.*mapping/)]);
    expect((await read({ ...fresh(), gasNet: 1 })).deviations).toEqual([expect.stringMatching(/P4/)]);
    expect((await read({ ...fresh(), weth: A(3) })).deviations).toEqual([expect.stringMatching(/P4/)]);
  });
  it("takes a recorded stuck amount as the baseline for P2 (any other amount is a deviation)", async () => {
    const stuck = parseReadbackConfig({ romeNetworkId: 74, mode: "l1", bridge: BRIDGE, placeholder: RGP, weth: WETH, codeHash: keccak256(CODE), bridgeBalanceBaseline: "5000000000000000000" });
    expect((await read({ ...fresh(), balance: 5n * 10n ** 18n }, stuck)).ok).toBe(true);
    expect((await read({ ...fresh(), balance: 5n * 10n ** 18n + 1n }, stuck)).ok).toBe(false);
    expect((await read({ ...fresh(), balance: 4n * 10n ** 18n }, stuck)).ok).toBe(false);
  });
  it("outpost mode: the slot's network is the rollup id and the token has no code", async () => {
    const outpost = parseReadbackConfig({ romeNetworkId: 74, mode: "outpost", bridge: BRIDGE, placeholder: A(0x33), weth: WETH });
    expect((await read({ ...fresh(), gasNet: 74, gasToken: A(0x33) }, outpost)).ok).toBe(true);
    expect((await read({ ...fresh(), gasNet: 74, gasToken: A(0x33), codeAt: { [A(0x33)]: "0x60" } }, outpost)).ok).toBe(false);
  });
  it("with a from-block, also reads BridgeEvent and ClaimEvent for the placeholder above zero, and ignores zero leaves and other tokens", async () => {
    const bad = { ...fresh(), events: [{ eventName: "BridgeEvent", args: { originNetwork: 0, originAddress: RGP, amount: 1n } }] };
    expect((await read(bad, CFG, 40_000n)).deviations).toEqual([expect.stringMatching(/BridgeEvent/)]);
    expect((await read(bad)).ok).toBe(true);
    const claim = { ...fresh(), events: [{ eventName: "ClaimEvent", args: { originNetwork: 0, originAddress: RGP, amount: 2n } }] };
    expect((await read(claim, CFG, 40_000n)).deviations).toEqual([expect.stringMatching(/ClaimEvent/)]);
    const fine = { ...fresh(), events: [{ eventName: "BridgeEvent", args: { originNetwork: 0, originAddress: RGP, amount: 0n } }, { eventName: "BridgeEvent", args: { originNetwork: 0, originAddress: A(8), amount: 5n } }] };
    expect((await read(fine, CFG, 40_000n)).ok).toBe(true);
  });
  it("reads the bridge's events from the from-block to the head in windows of the setting", async () => {
    windows.length = 0;
    await read(fresh(), CFG, 40_000n, 4_000n);
    expect(windows).toHaveLength(3);
    expect(windows[0]).toEqual([40_000n, 43_999n]);
    expect(windows[2]).toEqual([48_000n, 50_000n]);
  });
  it("counts a read that fails as a deviation, with no URL in the text", async () => {
    const r = await read({ ...fresh(), l1Down: true, romeDown: true });
    expect(r.ok).toBe(false);
    expect(r.deviations.join("\n")).toMatch(/could not be read/);
    expect(r.deviations.join("\n")).not.toMatch(/KEY|l1\.test|rome\.test/);
  });
});

describe("the CLI", () => {
  const cfgJson = JSON.stringify({ romeNetworkId: 74, mode: "l1", bridge: BRIDGE, placeholder: RGP, weth: WETH, codeHash: keccak256(CODE) });
  const io = (files: Record<string, string>, w: World = fresh()) => {
    const out: string[] = [];
    return { out, deps: { readFile: (p: string) => { const f = files[p]; if (f === undefined) throw new Error("no file"); return f; }, log: (l: string) => out.push(l), clients: () => clients(w) } };
  };
  it("exits 0 when nothing deviates and non-zero when something does", async () => {
    const ok = io({ "c.json": cfgJson });
    expect(await runReadback(["--config", "c.json"], { ROME_RPC_URL: "https://rome.test/KEY", L1_RPC_URL: "https://l1.test/KEY" }, ok.deps)).toBe(0);
    const bad = io({ "c.json": cfgJson }, { ...fresh(), balance: 1n });
    expect(await runReadback(["--config", "c.json"], { ROME_RPC_URL: "https://rome.test/KEY", L1_RPC_URL: "https://l1.test/KEY" }, bad.deps)).toBe(1);
    expect(bad.out.join("\n")).toMatch(/P2/);
    expect(bad.out.join("\n")).not.toMatch(/KEY/);
  });
  it("needs --log-window with --from-block (exit 2 without it), and runs with both", async () => {
    const env = { ROME_RPC_URL: "u", L1_RPC_URL: "u" };
    const x = io({ "c.json": cfgJson });
    expect(await runReadback(["--config", "c.json", "--from-block", "40000"], env, x.deps)).toBe(2);
    expect(x.out.join("\n")).toMatch(/--log-window/);
    expect(await runReadback(["--config", "c.json", "--from-block", "40000", "--log-window", "0"], env, x.deps)).toBe(2);
    expect(await runReadback(["--config", "c.json", "--from-block", "40000", "--log-window", "4000"], env, io({ "c.json": cfgJson }).deps)).toBe(0);
  });
  it("takes the RPC URLs from the environment only (they carry tokens), never from an option", async () => {
    const x = io({ "c.json": cfgJson });
    expect(await runReadback(["--config", "c.json"], {}, x.deps)).toBe(2);
    expect(x.out.join("\n")).toMatch(/ROME_RPC_URL/);
    await expect(runReadback(["--config", "c.json", "--rome-rpc-url", "https://rome.test/KEY"], {}, x.deps)).rejects.toThrow();
  });
  it("exits 2 on a config it cannot use, without printing it", async () => {
    const x = io({ "c.json": "{ not json KEYTEXT" });
    expect(await runReadback(["--config", "c.json"], { ROME_RPC_URL: "u", L1_RPC_URL: "u" }, x.deps)).toBe(2);
    expect(x.out.join("\n")).not.toMatch(/KEYTEXT/);
  });
  it("refuses a config with a placeholder address or no code hash in l1 mode", () => {
    expect(() => parseReadbackConfig({ romeNetworkId: 74, mode: "l1", bridge: "REPLACE_WITH_ADDRESS", placeholder: RGP, weth: WETH, codeHash: keccak256(CODE) })).toThrow(/bridge/);
    expect(() => parseReadbackConfig({ romeNetworkId: 74, mode: "l1", bridge: BRIDGE, placeholder: RGP, weth: WETH })).toThrow(/codeHash/);
  });
});
