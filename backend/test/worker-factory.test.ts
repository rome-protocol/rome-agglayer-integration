import { encodeAbiParameters, toFunctionSelector, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { workerAdapterAbi, workerBridgeAbi, workerFactoryAbi, workerFactoryV6Abi, workerPassThroughAbi, workerWrapperAbi } from "../src/worker/abis.js";
import { createDestination } from "../src/worker/chain.js";
import { CallReverted, type RouteReads } from "../src/routes/reader.js";
import { createRentWatch, solanaMetadataRent, solanaMintRent } from "../src/worker/rent.js";
import { factoryServesBridge, watchedFactory } from "../src/worker/factory.js";
import { BRIDGE, harness, leaf, ROME, transfer } from "./worker-helpers.js";
import { readFileSync, readdirSync } from "node:fs";

const FACTORY = "0x00000000000000000000000000000000000000f4" as Hex;
const OTHER = "0x00000000000000000000000000000000000000c2" as Hex;
const TOKEN = "0x00000000000000000000000000000000000000bb" as Hex;
const DEFAULT_ERC20 = "0x00000000000000000000000000000000000000d0" as Hex;
const ADAPTER = "0x00000000000000000000000000000000000000ad" as Hex;
const metadata = encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Wrapped Ether", "WETH", 18]);

/** A Rome chain in memory for a Solana wallet's token: the bridge's mapping, the default ERC-20, an adapter with its wrapper, and the receiver's balances. */
function romeChain() {
  const SPL_WRAPPER = "0x00000000000000000000000000000000000000a9" as Hex;
  const ADAPTER_2 = "0x00000000000000000000000000000000000000ae" as Hex;
  const SPL_WRAPPER_2 = "0x00000000000000000000000000000000000000aa" as Hex;
  const s = { mapped: DEFAULT_ERC20, claimed: false, legacy: 0n, wrapper: 0n, wrapper2: 0n };
  const word = (type: "bool" | "address" | "uint256", v: boolean | string | bigint) => encodeAbiParameters([{ type }], [v as never]);
  const reads: RouteReads = {
    async evmCall(_net, call) {
      const sel = call.data.slice(0, 10);
      const to = call.to.toLowerCase();
      if (to === BRIDGE) {
        if (sel === toFunctionSelector("isClaimed(uint32,uint32)")) return word("bool", s.claimed);
        if (sel === toFunctionSelector("computeTokenProxyAddress(uint32,address)")) return word("address", DEFAULT_ERC20);
        return word("address", s.mapped); // getTokenWrappedAddress
      }
      if (to === DEFAULT_ERC20) {
        if (sel === toFunctionSelector("balanceOf(address)")) return word("uint256", s.legacy);
        throw new CallReverted("execution reverted"); // a plain ERC-20 has no wrapper
      }
      for (const [adapter, wrapper, held] of [[ADAPTER, SPL_WRAPPER, () => s.wrapper], [ADAPTER_2, SPL_WRAPPER_2, () => s.wrapper2]] as const) {
        if (to === adapter) {
          if (sel === toFunctionSelector("wrapper()")) return word("address", wrapper);
          if (sel === toFunctionSelector("scale()")) return word("uint256", 1_000_000_000n);
        }
        if (to === wrapper && sel === toFunctionSelector("balanceOf(address)")) return word("uint256", held());
      }
      throw new Error(`unexpected read of ${to}`);
    },
    solanaAccountExists: async () => false,
  };
  return { s, ADAPTER_2, destination: createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE }) };
}

describe("a transfer to a Solana wallet claimed before its token was set up", () => {
  const amount = "3000000000"; // 3 SPL units at scale 1e9
  function over(c: ReturnType<typeof romeChain>) {
    const t = transfer({ status: "settled", toSolanaWallet: true, tokenOriginNetwork: 0, tokenAddress: TOKEN, amount });
    const h = harness([t], { destination: c.destination });
    h.reads.bridge.mockImplementation(async () => leaf({ originAddress: TOKEN, metadata }));
    const claim = h.claimer.claim.getMockImplementation()!;
    h.claimer.claim.mockImplementation(async (call) => {
      c.s.claimed = true;
      c.s.legacy += 3_000_000_000n; // the bridge's default ERC-20 is minted: the token is not set up yet
      return claim(call);
    });
    return h;
  }

  it("claimed as the default ERC-20, then set up: stays claimed, and is received only after migrate and move", async () => {
    const c = romeChain();
    const h = over(c);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed).toMatchObject({ balance: "3000000000", holder: "", scale: "1" });
    c.s.mapped = ADAPTER; // the setup lands: the wrapper holds nothing, the 3 units are still the default ERC-20
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    c.s.legacy = 0n; // Move to my wallet, step 1: migrate burns the default ERC-20 and mints the 3 SPL units
    c.s.wrapper = 3n;
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    c.s.wrapper = 0n; // step 2: the SPL units go to the wallet's own token account
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.calls.attention).toEqual([]);
  });

  it("claimed by hand before the setup: the worker reaches claimed through the default ERC-20's balance", async () => {
    const c = romeChain();
    c.s.mapped = ADAPTER; // set up since
    c.s.claimed = true;
    c.s.legacy = 3_000_000_000n; // the hand claim minted the default ERC-20
    const h = over(c);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed).toMatchObject({ balance: "3000000000", holder: ADAPTER.toLowerCase(), scale: "1000000000" });
    expect(h.sent).toHaveLength(0); // never claimed a second time
  });

  it("a token that is already set up: claimed as SPL units (counted in the token's units), then received after the move", async () => {
    const c = romeChain();
    c.s.mapped = ADAPTER;
    const h = over(c);
    h.claimer.claim.mockImplementation(async () => {
      c.s.claimed = true;
      c.s.wrapper += 3n;
      return h.hash(0xc1);
    });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed).toMatchObject({ balance: "3000000000", holder: ADAPTER.toLowerCase() });
    c.s.wrapper = 0n;
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });

  it("a replaced adapter: the old baseline does not fit, so the row waits for a drop counted from the new holder", async () => {
    const c = romeChain();
    c.s.mapped = ADAPTER;
    const h = over(c);
    h.claimer.claim.mockImplementation(async () => {
      c.s.claimed = true;
      c.s.wrapper += 3n;
      return h.hash(0xc1);
    });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    c.s.mapped = c.ADAPTER_2; // the owner remaps the token; the 3 units now sit in the new adapter's wrapper (migrated)
    c.s.wrapper = 0n;
    c.s.wrapper2 = 3n;
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed"); // not received: nothing has left the wallet's Rome account
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    c.s.wrapper2 = 0n; // Move
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });

  it("a replaced adapter with the units still in the first wrapper: the holder check keeps the row claimed (the count no longer reads that wrapper)", async () => {
    const c = romeChain();
    c.s.mapped = ADAPTER;
    const h = over(c);
    h.claimer.claim.mockImplementation(async () => {
      c.s.claimed = true;
      c.s.wrapper += 3n;
      return h.hash(0xc1);
    });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    c.s.mapped = c.ADAPTER_2; // remapped, and the 3 units stay in the first adapter's wrapper (the count no longer reads it)
    c.s.wrapper = 3n;
    c.s.wrapper2 = 0n;
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed"); // not received: the tokens are still in the wallet's Rome account
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
  });

  it("a row recorded before the holder was kept, on a token that is set up now: waits for a drop rather than comparing units it does not know", async () => {
    const c = romeChain();
    c.s.mapped = ADAPTER;
    c.s.claimed = true;
    c.s.wrapper = 3n;
    const t = transfer({ status: "claimed", toSolanaWallet: true, tokenOriginNetwork: 0, tokenAddress: TOKEN, amount, stages: { claimed: { txHash: null, at: new Date(0).toISOString(), balance: "3" } } });
    const h = harness([t], { destination: c.destination });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed"); // 3 <= 3 - 3e9 would be read in the wrong unit
    c.s.wrapper = 0n;
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
});

describe("the factory the worker watches", () => {
  it("the factory is watched only with the switch on and a factory set", () => {
    expect(watchedFactory({ enabled: false, factory: FACTORY })).toBeUndefined();
    expect(watchedFactory({ enabled: true, factory: undefined })).toBeUndefined();
    expect(watchedFactory({ enabled: true, factory: FACTORY })).toBe(FACTORY);
  });
});

describe("the foreign-token settings", () => {
  it("are off by default and read the factory as a lowercase address", async () => {
    const { testConfig } = await import("./net-env.js");
    expect(testConfig({}).foreignSpl).toEqual({ enabled: false, factory: undefined });
    expect(testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: FACTORY.toUpperCase().replace("0X", "0x"), AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "7" }).foreignSpl).toEqual({ enabled: true, factory: FACTORY, fromBlock: 7 });
    expect(() => testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY: "nope" })).toThrow(/0x address/);
    // The published switches carry the same flag (GET /v1/switches).
    expect(testConfig({}).switches.foreignSpl).toBe(false);
    expect(testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true" }).switches.foreignSpl).toBe(true);
  });
});

describe("the factory must serve the Rome bridge", () => {
  const o = (read: unknown, log = vi.fn()) => ({ read: read as never, romeNetworkId: ROME, bridge: BRIDGE, factory: FACTORY, log });

  it("watches the factory when factory.bridge() is the Rome bridge (any letter case)", async () => {
    const read = vi.fn(async () => BRIDGE.toUpperCase().replace("0X", "0x") as Hex);
    const log = vi.fn();
    expect(await factoryServesBridge(o(read, log))).toBe(true);
    expect(read).toHaveBeenCalledWith(ROME, FACTORY, expect.anything(), "bridge", []);
    expect(log).not.toHaveBeenCalled();
  });

  it("refuses a factory of another bridge and logs it as its own event", async () => {
    const log = vi.fn();
    expect(await factoryServesBridge(o(async () => OTHER, log))).toBe(false);
    expect(log).toHaveBeenCalledWith("factory refused: it serves another bridge", { factory: FACTORY, factoryBridge: OTHER, romeBridge: BRIDGE });
  });

  it("throws when the factory cannot be read (the worker restarts and retries), and neither the log nor the error carries a URL", async () => {
    const log = vi.fn();
    const err = await factoryServesBridge(o(async () => { throw new Error("fetch failed https://node.example/key123"); }, log)).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("could not be read");
    expect((err as Error).message).not.toContain("key123");
    expect(log.mock.calls[0]![0]).toBe("factory not watched");
    expect(JSON.stringify(log.mock.calls[0]![1])).not.toContain("key123");
  });

  it("a bridge that answers and differs still returns false, not a throw", async () => {
    await expect(factoryServesBridge(o(async () => OTHER))).resolves.toBe(false);
  });
});

describe("the mint rent check", () => {
  const watch = (solana: () => Promise<bigint>, factory: () => Promise<bigint>, log = vi.fn()) => ({ log, w: createRentWatch({ solanaRent: solana, factoryRent: factory, log }) });

  it("same rent: no event, gauge 0", async () => {
    const { log, w } = watch(async () => 1_461_600n, async () => 1_461_600n);
    expect(await w.check()).toBe("same");
    expect(log).not.toHaveBeenCalled();
    expect(w.metrics()).toContain("agglayer_worker_mint_rent_differs 0");
  });

  it("a difference: its own event with both values, gauge 1, nothing written; the gauge goes back to 0 once they match", async () => {
    let solana = 1_500_000n;
    const { log, w } = watch(async () => solana, async () => 1_461_600n);
    expect(await w.check()).toBe("differs");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("mint rent differs"), { solanaLamports: "1500000", factoryLamports: "1461600" });
    expect(w.metrics()).toContain("agglayer_worker_mint_rent_differs 1");
    solana = 1_461_600n;
    expect(await w.check()).toBe("same");
    expect(w.metrics()).toContain("agglayer_worker_mint_rent_differs 0");
  });

  it("a failed read is logged without the URL and leaves the gauge as it was", async () => {
    let fail = false;
    const { log, w } = watch(async () => { if (fail) throw new Error("boom https://solana.example/key9"); return 2n; }, async () => 1n);
    await w.check();
    expect(w.metrics()).toContain("differs 1");
    fail = true;
    expect(await w.check()).toBe("unknown");
    expect(log).toHaveBeenLastCalledWith("mint rent check failed", { reason: "boom [url]" });
    expect(w.metrics()).toContain("differs 1");
  });

  it("the metadata rent is watched too: its own gauge and event, and a failed read of it leaves the mint check alone", async () => {
    const log = vi.fn();
    let metadata = 13_733_800n;
    const w = createRentWatch({ solanaRent: async () => 1n, factoryRent: async () => 1n, solanaMetadataRent: async () => 13_733_800n, factoryMetadataRent: async () => metadata, log });
    expect(await w.check()).toBe("same");
    expect(w.metrics()).toContain("agglayer_worker_metadata_rent_differs 0");
    metadata = 1n;
    expect(await w.check()).toBe("differs");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("metadata rent differs"), { solanaLamports: "13733800", factoryLamports: "1" });
    expect(w.metrics()).toContain("agglayer_worker_metadata_rent_differs 1");
    expect(w.metrics()).toContain("agglayer_worker_mint_rent_differs 0");
    const old = createRentWatch({ solanaRent: async () => 1n, factoryRent: async () => 1n, solanaMetadataRent: async () => 2n, factoryMetadataRent: async () => { throw new Error("no such function"); }, log });
    expect(await old.check()).toBe("unknown");
    expect(log).toHaveBeenLastCalledWith("metadata rent check failed", { reason: "no such function" });
    expect(old.metrics()).toContain("agglayer_worker_mint_rent_differs 0");
  });

  it("without the metadata readers only the mint gauge is served", () => {
    expect(createRentWatch({ solanaRent: async () => 1n, factoryRent: async () => 1n, log: vi.fn() }).metrics()).not.toContain("metadata");
  });

  it("the metadata cost is the rent of 607 bytes plus the create fee", async () => {
    const doFetch = vi.fn(async () => new Response(JSON.stringify({ result: 5_616_720 }))) as never;
    expect(await solanaMetadataRent("https://solana.example/k", 10_000_000n, doFetch)).toBe(15_616_720n);
    expect(JSON.parse((doFetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]![1].body as string).params[0]).toBe(607);
  });

  it("checks at once and then every hour until stopped", async () => {
    const stop = new AbortController();
    const waits: number[] = [];
    const solana = vi.fn(async () => 1n);
    const { w } = watch(solana, async () => 1n);
    await w.run(stop.signal, 3_600_000, async (ms) => {
      waits.push(ms);
      if (waits.length === 3) stop.abort();
    });
    expect(waits).toEqual([3_600_000, 3_600_000, 3_600_000]);
    expect(solana).toHaveBeenCalledTimes(3);
  });

  it("reads the mint account's rent-exempt minimum (82 bytes) from the Solana node, naming the project", async () => {
    const doFetch = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1_461_600 })));
    expect(await solanaMintRent("https://solana.example/k", doFetch)).toBe(1_461_600n);
    const init = doFetch.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toMatchObject({ method: "getMinimumBalanceForRentExemption", params: [82, expect.anything()] });
    expect((init.headers as Record<string, string>)["user-agent"]).toMatch(/rome/i);
    await expect(solanaMintRent("https://solana.example/k", (async () => new Response(JSON.stringify({ error: {} }))) as never)).rejects.toThrow(/no rent/);
    await expect(solanaMintRent("https://solana.example/k", (async () => { throw new TypeError("fetch failed"); }) as never)).rejects.toThrow(/did not answer/);
  });

  it("is served with the worker's metrics", async () => {
    const h = harness([], { extraMetrics: () => "agglayer_worker_mint_rent_differs 1\n" });
    expect(h.worker.metrics()).toContain("agglayer_worker_mint_rent_differs 1");
  });
});

describe("the factory needs its deploy block", () => {
  it("refuses a factory without the block, naming the variable, and takes it with one (0 too)", async () => {
    const { testConfig } = await import("./net-env.js");
    expect(() => testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY: FACTORY })).toThrow(/AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK/);
    expect(() => testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "  " })).toThrow(/AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK/);
    expect(testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY: FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" }).foreignSpl.fromBlock).toBe(0);
    // No factory: no block needed.
    expect(testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true" }).foreignSpl).toMatchObject({ enabled: true, factory: undefined });
  });
});

describe("every function the worker reads or sends is in the ABI it names", () => {
  const abis = { workerBridgeAbi, workerAdapterAbi, workerFactoryAbi, workerFactoryV6Abi, workerPassThroughAbi, workerWrapperAbi } as const;
  const dirs = ["src/worker", "src/api"];
  const source = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts")).map((f) => ({ file: `${d}/${f}`, text: readFileSync(`${d}/${f}`, "utf8") })));
  // Both shapes the code uses: read(net, to, workerXAbi, "fn",...) / view(to, workerXAbi, "fn") and { abi: workerXAbi, functionName: "fn" }.
  const uses = source.flatMap(({ file, text }) =>
    [...text.matchAll(/\b(worker\w+Abi)\s*,\s*"(\w+)"/g), ...text.matchAll(/abi:\s*(worker\w+Abi)\s*,\s*functionName:\s*"(\w+)"/g)].map((m) => ({ file, abi: m[1]!, fn: m[2]! })),
  );

  it("finds the calls (so the scan cannot pass by matching nothing)", () => {
    const names = new Set(uses.map((u) => u.fn));
    for (const fn of ["bridge", "mintRentLamports", "wrapper", "scale", "isClaimed", "WETHToken", "getTokenWrappedAddress", "computeTokenProxyAddress", "gasTokenNetwork", "gasTokenAddress"]) expect(names).toContain(fn);
  });

  it("finds each used function name in the ABI it is read or sent with (the lookup viem's encodeFunctionData does)", () => {
    for (const u of uses) {
      const abi = abis[u.abi as keyof typeof abis];
      expect(abi, `${u.file}: unknown ABI ${u.abi}`).toBeDefined();
      const item = (abi as readonly { type: string; name?: string; inputs: readonly unknown[] }[]).find((i) => i.type === "function" && i.name === u.fn);
      expect(item, `${u.file}: ${u.abi} has no function ${u.fn}`).toBeDefined();
    }
  });

  it("the claim call proof.ts picks by leaf type is in the bridge ABI", () => {
    for (const fn of ["claimAsset", "claimMessage"]) expect(workerBridgeAbi.some((i) => i.type === "function" && i.name === fn)).toBe(true);
  });
});
