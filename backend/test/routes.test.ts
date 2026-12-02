import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { encodeAbiParameters, getAbiItem, maxUint256, toFunctionSelector, zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import { CallReverted } from "../src/routes/reader.js";
import { tokenAccountOf } from "../src/routes/steps.js";
import { HELPER_ADDRESS, MAX_U64, bridgeAbi, erc20Abi, factoryAbi, helperAbi } from "../src/routes/abis.js";
import { DEVNET_USDC, ETH_BRIDGE, FACTORY, OTHER_BRIDGE, ROME_BRIDGE, WSOL, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";
import { CLASSIC, TOKEN_2022, decode, EVM_WALLET, NEW_MINT, RECIPIENT, SOLANA_ROME_ADDRESS, SOLANA_WALLET, emptyWorld, fakeReads } from "./routes-helpers.js";

const AMOUNT = "1500000000";
const OUT = (over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "out", token: WSOL_WRAPPER, destination: "0", amount: AMOUNT, recipient: RECIPIENT, ...over });
const IN = (over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "in", token: zeroAddress, source: "0", amount: AMOUNT, recipient: RECIPIENT, account: EVM_WALLET, ...over });
/** A token as Rome's bridge knows it (R), born on a source chain as the wrapper factory: the page sends R. */
const E1 = "0x00000000000000000000000000000000000000e1";
const R = "0x00000000000000000000000000000000000000a5";
const bornOn = (network: number) => ({ romeWrapped: { network, token: E1 } });
const ROUTE = (over: Record<string, string>) => "/v1/route?" + new URLSearchParams(over);

function setup(patch: Partial<ReturnType<typeof emptyWorld>> = {}, env: Record<string, string> = {}) {
  const chain = fakeReads({ ...emptyWorld(), ...patch });
  return { ...makeApi({ reads: chain.reads, solanaReads: chain.solana.reads, env, warmRoutes: true }), chain };
}
const selectorOf = (abi: typeof helperAbi | typeof erc20Abi, name: string): string => toFunctionSelector(getAbiItem({ abi, name } as never) as never);
const ALLOWANCE_OF = selectorOf(helperAbi, "allowance_of");
const BALANCE_OF = selectorOf(erc20Abi, "balanceOf");
const ids = (steps: { id: string }[]) => steps.map((s) => s.id);

describe("out from Rome, EVM wallet", () => {
  it("lists both grants and then the send when nothing is granted", async () => {
    const api = setup();
    const { body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(ids(body.steps)).toEqual(["grant-token", "grant-bridge", "send"]);
    const [g1, g2, send] = body.steps;
    for (const s of body.steps) expect(s).toMatchObject({ kind: "evm-tx", chain: "Rome Hadrian", networkId: 7, value: "0" });
    expect(g1).toMatchObject({ to: HELPER_ADDRESS, oneTime: true, label: "Allow your roSOL to be sent" });
    expect(decode(helperAbi, g1.data)).toMatchObject({ functionName: "approve_spl", args: [expect.any(String), MAX_U64, expect.any(String)] });
    expect(g2).toMatchObject({ to: WSOL_WRAPPER, oneTime: true, label: "Allow the bridge to use your roSOL" });
    expect(decode(erc20Abi, g2.data)).toMatchObject({ functionName: "approve", args: [ROME_BRIDGE, maxUint256] });
    expect(send).toMatchObject({ to: ROME_BRIDGE, oneTime: false, skipIf: null, label: "Send roSOL" });
    // The leaf rides the certificate on Rome: the global exit root is not forced.
    expect(decode(bridgeAbi, send.data)).toMatchObject({ functionName: "bridgeAsset", args: [0, RECIPIENT, 1_500_000_000n, WSOL_WRAPPER, false, "0x"] });
  });

  it("skips the token grant when it is already given", async () => {
    const api = setup({ splAllowance: 2_000_000_000n });
    expect(ids((await api.get(OUT({ account: EVM_WALLET }))).body.steps)).toEqual(["grant-bridge", "send"]);
  });

  it("skips the bridge grant when it is already given", async () => {
    const api = setup({ bridgeAllowance: 2_000_000_000n });
    expect(ids((await api.get(OUT({ account: EVM_WALLET }))).body.steps)).toEqual(["grant-token", "send"]);
  });

  it("is the send alone in steady state, and says what proves each skip", async () => {
    const api = setup({ splAllowance: 2_000_000_000n, bridgeAllowance: 2_000_000_000n });
    expect(ids((await api.get(OUT({ account: EVM_WALLET }))).body.steps)).toEqual(["send"]);
    // A short grant carries the read that would prove it done.
    const short = setup();
    const grant = (await short.get(OUT({ account: EVM_WALLET }))).body.steps[1];
    expect(grant.skipIf).toMatchObject({ read: "evm-call", networkId: 7, to: WSOL_WRAPPER, atLeast: AMOUNT });
    expect(decode(erc20Abi, grant.skipIf.data)).toMatchObject({ functionName: "allowance", args: [EVM_WALLET, ROME_BRIDGE] });
  });

  it("reads each allowance for the signing wallet, on Rome", async () => {
    const api = setup();
    await api.get(OUT({ account: EVM_WALLET }));
    const asked = api.chain.calls.filter((c) => c.fn === "allowance_of" || c.fn === "allowance");
    expect(asked.map((c) => [c.networkId, String(c.args[0]).toLowerCase()])).toEqual([[7, EVM_WALLET], [7, EVM_WALLET]]);
    expect(api.chain.calls.some((c) => c.fn === "balanceOf")).toBe(false);
    expect(api.chain.solanaReads).toEqual([]);
  });

  it("keeps the existing quote fields and returns null steps with no wallet", async () => {
    const api = setup();
    const { body } = await api.get(OUT());
    expect(body.steps).toBeNull();
    expect(body.sourceGas).toMatchObject({ gasUnits: 250_000 });
    expect(api.chain.calls).toEqual([]);
  });

  it("caches the steps for the quote's 30 s", async () => {
    const api = setup();
    await api.get(OUT({ account: EVM_WALLET }));
    const asked = api.chain.calls.length;
    await api.get(OUT({ account: EVM_WALLET }));
    expect(api.chain.calls.length).toBe(asked);
    const key = [...api.redis.ttls.keys()].find((k) => k.startsWith("agglayer:steps:out:"));
    expect(api.redis.ttls.get(key as string)).toBe(30);
  });

  it("refuses a token whose mint has an armed transfer hook", async () => {
    const api = setup({ hookArmed: true });
    const { status, body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(status).toBe(400);
    expect(body.error).toBe("token_not_supported");
  });

  it("says why there are no steps for a token that is not on the list", async () => {
    const api = setup();
    const { status, body } = await api.get(OUT({ account: EVM_WALLET, token: "0x00000000000000000000000000000000000000ee" }));
    expect(status).toBe(200);
    expect(body.steps).toBeNull();
    expect(body.unavailable.steps).toMatch(/not on the list/);
  });

  describe("a wrapper the list does not carry (made in the flow)", () => {
    const UNLISTED = "0x00000000000000000000000000000000000000ee";
    it("refuses an amount above 2^64-1 when the live factory made it", async () => {
      const api = setup({ wrapperMint: NEW_MINT, wrapperSymbol: "wNEW", factoryWrapper: UNLISTED });
      const res = await api.get(OUT({ account: EVM_WALLET, token: UNLISTED, amount: String(2n ** 64n) }));
      expect([res.status, res.body.error]).toEqual([400, "bad_amount"]);
      expect((await api.get(OUT({ account: EVM_WALLET, token: UNLISTED, amount: String(2n ** 64n - 1n) }))).status).toBe(200);
    });
    it("gets the grants and the send when the live factory made it, with its mint and symbol read from the wrapper", async () => {
      const api = setup({ wrapperMint: NEW_MINT, wrapperSymbol: "wNEW", factoryWrapper: UNLISTED });
      const { body } = await api.get(OUT({ account: EVM_WALLET, token: UNLISTED }));
      expect(ids(body.steps)).toEqual(["grant-token", "grant-bridge", "send"]);
      expect(body.steps[0].label).toBe("Allow your wNEW to be sent");
      expect(decode(helperAbi, body.steps[0].data)).toMatchObject({ functionName: "approve_spl", args: [UNLISTED, MAX_U64, pubkeyToBytes32(NEW_MINT)] });
      expect(decode(bridgeAbi, body.steps[2].data)).toMatchObject({ functionName: "bridgeAsset", args: [0, RECIPIENT, 1500000000n, UNLISTED, false, "0x"] });
      expect(body.steps[2].label).toBe("Send wNEW");
    });
    it("gets nothing when the factory did not make that contract", async () => {
      for (const factoryWrapper of [zeroAddress, "0x00000000000000000000000000000000000000d9"]) {
        const { body } = await setup({ wrapperMint: NEW_MINT, factoryWrapper }).get(OUT({ account: EVM_WALLET, token: UNLISTED }));
        expect(body.steps).toBeNull();
        expect(body.unavailable.steps).toMatch(/not on the list/);
      }
    });
    it("gets nothing when the contract is not a wrapper at all", async () => {
      const { body } = await setup({ wrapperMint: "none", factoryWrapper: UNLISTED }).get(OUT({ account: EVM_WALLET, token: UNLISTED }));
      expect(body.steps).toBeNull();
    });
    it("refuses USDC even when the live factory made its wrapper, and reads no allowance", async () => {
      const api = setup({ wrapperMint: DEVNET_USDC, wrapperSymbol: "wUSDC", factoryWrapper: UNLISTED });
      const { status, body } = await api.get(OUT({ account: EVM_WALLET, token: UNLISTED }));
      expect(status).toBe(400);
      expect(body.error).toBe("usdc_not_supported");
      expect(api.chain.calls.filter((c) => c.fn === "allowance_of" || c.fn === "allowance")).toEqual([]);
    });
    it("works for a Solana wallet too", async () => {
      const { body } = await setup({ wrapperMint: NEW_MINT, factoryWrapper: UNLISTED }).get(OUT({ solanaWallet: SOLANA_WALLET, token: UNLISTED }));
      expect(body.steps.map((s: { kind: string }) => s.kind)).not.toContain("evm-tx");
      expect(body.steps.at(-1).id).toBe("send");
    });
  });

  it("tries the chain reads of the steps twice: a node that fails once costs the person nothing", async () => {
    const chain = fakeReads(emptyWorld());
    let allowanceReads = 0;
    const reads = { ...chain.reads, evmCall: async (networkId: number, call: { to: string; data: `0x${string}`; from?: string }) => {
      if (networkId === 7 && call.data.startsWith(ALLOWANCE_OF)) {
        allowanceReads++;
        if (allowanceReads === 1) throw new Error("the node did not answer");
      }
      return chain.reads.evmCall(networkId, call);
    } };
    const api = makeApi({ reads, solanaReads: chain.solana.reads, warmRoutes: true, readRetryMs: 1 });
    const { status, body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(status).toBe(200);
    expect(body.steps).not.toBeNull();
    // The first read of the first try failed, so the read was asked a second time by the second try.
    expect(allowanceReads).toBeGreaterThanOrEqual(2);
  });

  it("answers 503 after two failed tries of the steps, and never keeps the failure", async () => {
    const chain = fakeReads(emptyWorld());
    let allowanceReads = 0;
    const reads = { ...chain.reads, evmCall: async (networkId: number, call: { to: string; data: `0x${string}`; from?: string }) => {
      if (networkId === 7 && call.data.startsWith(ALLOWANCE_OF)) {
        allowanceReads++;
        throw new Error("the node did not answer");
      }
      return chain.reads.evmCall(networkId, call);
    } };
    const api = makeApi({ reads, solanaReads: chain.solana.reads, warmRoutes: true, readRetryMs: 1 });
    const { status, body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
    // Two tries, one allowance read in each: never more.
    expect(allowanceReads).toBe(2);
  });

  it("does not try a revert of the steps again: it answers 503 at once", async () => {
    const chain = fakeReads(emptyWorld());
    let balanceReads = 0;
    const reads = { ...chain.reads, evmCall: async (networkId: number, call: { to: string; data: `0x${string}`; from?: string }) => {
      if (networkId === 7 && call.data.startsWith(BALANCE_OF)) {
        balanceReads++;
        throw new CallReverted("execution reverted");
      }
      return chain.reads.evmCall(networkId, call);
    } };
    const api = makeApi({ reads, solanaReads: chain.solana.reads, warmRoutes: true, readRetryMs: 1 });
    const { status, body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
    expect(balanceReads).toBe(1);
  });

  it("a require string or a panic in the steps' reads is a 503, never a 500", async () => {
    const errorString = `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["not allowed"]).slice(2)}` as const;
    const panic = `0x4e487b71${encodeAbiParameters([{ type: "uint256" }], [17n]).slice(2)}` as const;
    for (const data of [errorString, panic]) {
      const chain = fakeReads(emptyWorld());
      const reads = { ...chain.reads, evmCall: async (networkId: number, call: { to: string; data: `0x${string}`; from?: string }) => {
        if (networkId === 7 && call.data.startsWith(BALANCE_OF)) throw new CallReverted("execution reverted", data);
        return chain.reads.evmCall(networkId, call);
      } };
      const api = makeApi({ reads, solanaReads: chain.solana.reads, warmRoutes: true, readRetryMs: 1 });
      const { status, body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
      expect([status, body.error]).toEqual([503, "upstream_unavailable"]);
    }
  });

  it("a worded revert (SolanaAccountNotListed) in a quote's steps reads is a 503 for the page to retry, as on main", async () => {
    const data = toFunctionSelector("SolanaAccountNotListed()");
    const chain = fakeReads(emptyWorld());
    const reads = { ...chain.reads, evmCall: async (networkId: number, call: { to: string; data: `0x${string}`; from?: string }) => {
      if (networkId === 7 && call.data.startsWith(BALANCE_OF)) throw new CallReverted("execution reverted", data);
      return chain.reads.evmCall(networkId, call);
    } };
    const api = makeApi({ reads, solanaReads: chain.solana.reads, warmRoutes: true, readRetryMs: 1 });
    const { status, body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect([status, body.error]).toEqual([503, "upstream_unavailable"]);
  });

  it("answers 503 for the page to retry when the chain cannot be read, never a quote that says its steps are not ready", async () => {
    const api = setup({ down: true });
    const { status, body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
    expect(body.steps).toBeUndefined();
  });

  it("refuses the quote with 503 while the registry has no record of our bridge and nothing is cached, rather than serving a chain list without Ethereum's chain id", async () => {
    const registry = fakeRegistry();
    registry.source.agglayer = async () => { registry.state.agglayerCalls += 1; throw new Error("registry answered 404"); };
    const noRecord = makeApi({ reads: fakeReads().reads, registry, warmRoutes: true });
    const { status, body } = await noRecord.get(OUT({ account: EVM_WALLET }));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
    expect(body.message).toBe("We could not load this right now. Try again shortly.");
  });

  it("never asks the registry during a request: the refresh loads the route facts, and a missing record costs no fetch per request", async () => {
    const api = setup();
    await api.get(OUT({ account: EVM_WALLET }));
    const asked = { contracts: api.registry.state.contractCalls, agglayer: api.registry.state.agglayerCalls };
    // One read for the route facts and one for the chain list, both in the refresh.
    expect(asked.agglayer).toBe(2);
    // Other wallets and amounts are other steps keys, so each one builds steps again, from the cached facts.
    for (const amount of ["1", "22", "333"]) await api.get(OUT({ account: EVM_WALLET, amount }));
    await api.get(IN());
    expect({ contracts: api.registry.state.contractCalls, agglayer: api.registry.state.agglayerCalls }).toEqual(asked);
    // A registry with no AggLayer record and nothing cached: the chain list is not served (a cold read retries the registry, as for any failed chain read), and the route facts are not fetched again.
    const registry = fakeRegistry();
    registry.source.agglayer = async () => { registry.state.agglayerCalls += 1; throw new Error("registry answered 404"); };
    const missing = makeApi({ reads: fakeReads().reads, registry, warmRoutes: true });
    for (const amount of ["1", "22", "333"]) expect((await missing.get(OUT({ account: EVM_WALLET, amount }))).status).toBe(503);
    expect(registry.state.contractCalls).toBe(1);
  });

  it("serves the steps from the cached facts when the registry goes down after a refresh", async () => {
    const api = setup();
    await api.get(OUT({ account: EVM_WALLET }));
    api.registry.state.fail = true;
    expect(ids((await api.get(OUT({ account: EVM_WALLET, amount: "7" }))).body.steps)).toEqual(["grant-token", "grant-bridge", "send"]);
  });

  it("checks the recipient and the wallet", async () => {
    const api = setup();
    expect((await api.get(OUT({ account: EVM_WALLET, recipient: "nope" }))).body.error).toBe("bad_recipient");
    // The zero address is no recipient in either direction: nothing sent there reaches anyone, so nothing is built.
    expect((await api.get(OUT({ account: EVM_WALLET, recipient: `0x${"0".repeat(40)}` }))).body.error).toBe("bad_recipient");
    expect((await api.get(IN({ recipient: `0x${"0".repeat(40)}` }))).body.error).toBe("bad_recipient");
    expect((await api.get(OUT({ account: "nope" }))).body.error).toBe("bad_wallet");
    expect((await api.get(OUT({ account: EVM_WALLET, solanaWallet: SOLANA_WALLET }))).body.error).toBe("bad_wallet");
  });

  it("returns no outbound route when outbound is off, and reads nothing", async () => {
    const api = setup({}, { AGGLAYER_OUTBOUND_ENABLED: "false" });
    const { status, body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(status).toBe(403);
    expect(body.error).toBe("outbound_disabled");
    expect(api.chain.calls).toEqual([]);
    expect((await api.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET }))).status).toBe(403);
  });
});

describe("node URL overrides", () => {
  const ROME_URL = "https://rome.example/?api-key=ROMEKEY";
  const SOL_URL = "https://solana.example/?api-key=SOLKEY";
  it("are never stored in Redis: the facts copy holds only the registry's values", async () => {
    const api = setup({}, { ROME_RPC_URL: ROME_URL, SOLANA_RPC_URL: SOL_URL });
    await api.get(OUT({ account: EVM_WALLET }));
    const stored = [...api.redis.data.entries()].filter(([k]) => k.includes("route-facts"));
    expect(stored.length).toBe(1);
    for (const [, v] of api.redis.data) expect(v).not.toMatch(/ROMEKEY|SOLKEY/);
    expect(stored[0]![1]).toContain("rome-node.example");
  });
  it("are still used for the reads", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } }));
    });
    try {
      const api = makeApi({ env: { ROME_RPC_URL: ROME_URL, SOLANA_RPC_URL: SOL_URL }, warmRoutes: true });
      await api.get(OUT({ account: EVM_WALLET }));
      expect(urls.length).toBeGreaterThan(0);
      // Rome's reads go to the override; the quote also asks Ethereum's own node whether its bridge is paused.
      expect(new Set(urls)).toEqual(new Set([ROME_URL, "https://sepolia-node.example"]));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("out from Rome, Solana wallet", () => {
  const fresh = { pdaExists: false, held: 0n };
  it("moves the token in, grants, then sends, with no account step: every Solana step atomic", async () => {
    const api = setup(fresh);
    const { body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(ids(body.steps)).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    const [fund, g1, g2, send] = body.steps;
    expect(fund).toMatchObject({ kind: "solana-instructions", to: null, data: null, chain: "Solana", networkId: null });
    expect(fund.params).toEqual({ op: "fund-move", programId: expect.any(String), chainId: 200010, mint: WSOL, amount: AMOUNT, wallet: SOLANA_WALLET, romeAddress: SOLANA_ROME_ADDRESS, tokenProgram: CLASSIC, wrapSol: true });
    for (const s of [g1, g2, send]) expect(s).toMatchObject({ kind: "rome-call-from-solana", relayOnRefusal: false });
    // Grants and the send are read for the Rome address derived from the wallet.
    expect(String(api.chain.calls.find((c) => c.fn === "allowance_of")?.args[0]).toLowerCase()).toBe(SOLANA_ROME_ADDRESS);
  });

  it("gives the same steps whether or not the account exists, and never reads the account record", async () => {
    for (const pdaExists of [false, true]) {
      const api = setup({ ...fresh, pdaExists });
      expect(ids((await api.get(OUT({ solanaWallet: SOLANA_WALLET }))).body.steps)).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
      expect(api.chain.solanaReads).toEqual([]);
    }
  });

  it("skips the fund move when the token is already in the account", async () => {
    const api = setup({ ...fresh, pdaExists: true, held: 2_000_000_000n });
    expect(ids((await api.get(OUT({ solanaWallet: SOLANA_WALLET }))).body.steps)).toEqual(["grant-token", "grant-bridge", "send"]);
  });

  it("is the send alone in steady state", async () => {
    const api = setup({ pdaExists: true, held: 2_000_000_000n, splAllowance: 2_000_000_000n, bridgeAllowance: 2_000_000_000n });
    const { body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(ids(body.steps)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ kind: "rome-call-from-solana", relayOnRefusal: false });
  });

  it("never carries a gas top-up or a relay step", async () => {
    for (const world of [fresh, { pdaExists: true, held: 5_000_000_000n }, { pdaExists: true, held: 5_000_000_000n, splAllowance: 9_000_000_000n, bridgeAllowance: 9_000_000_000n }]) {
      const api = setup(world);
      const { body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
      for (const s of body.steps) {
        expect(["rome-call-from-solana", "solana-instructions"]).toContain(s.kind);
        expect(s.relayOnRefusal ?? false).toBe(false);
        expect(`${s.id} ${s.label} ${s.params?.op ?? ""}`).not.toMatch(/relay|top-?up|fundSyntheticGas|gas/i);
      }
    }
  });
});

describe("in to Rome", () => {
  it("sends ETH as value, with the exit root forced from Ethereum, and no approve", async () => {
    const api = setup();
    const { body } = await api.get(IN());
    expect(ids(body.steps)).toEqual(["send"]);
    const [send] = body.steps;
    expect(send).toMatchObject({ kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: ETH_BRIDGE, value: AMOUNT, label: "Send ETH" });
    expect(decode(bridgeAbi, send.data)).toMatchObject({ functionName: "bridgeAsset", args: [7, RECIPIENT, 1_500_000_000n, zeroAddress, true, "0x"] });
    expect(api.chain.calls).toEqual([]);
  });

  it("approves first when the allowance is short, and skips it when it is not", async () => {
    const token = E1;
    const short = setup(bornOn(0));
    const { body } = await short.get(IN({ token: R }));
    expect(ids(body.steps)).toEqual(["grant-bridge", "send"]);
    expect(body.steps[0]).toMatchObject({ to: token, chain: "Ethereum Sepolia", oneTime: true, value: "0" });
    expect(decode(erc20Abi, body.steps[0].data)).toMatchObject({ functionName: "approve", args: [ETH_BRIDGE, maxUint256] });
    expect(body.steps[1].value).toBe("0");
    const enough = setup({ ...bornOn(0), sourceAllowance: 2_000_000_000n });
    expect(ids((await enough.get(IN({ token: R }))).body.steps)).toEqual(["send"]);
    expect(enough.chain.calls.find((c) => c.fn === "allowance")).toMatchObject({ networkId: 0, to: token });
  });

  it("uses the bridge and node of another AggLayer chain, and does not force the root there", async () => {
    const api = setup(bornOn(9));
    const { body } = await api.get(IN({ token: R, source: "9" }));
    expect(body.steps.at(-1)).toMatchObject({ networkId: 9, to: OTHER_BRIDGE });
    expect(decode(bridgeAbi, body.steps.at(-1).data).args[4]).toBe(false);
  });

  it("aims a Solana recipient at the Rome address derived from the key", async () => {
    const api = setup();
    const { body } = await api.get(IN({ recipient: SOLANA_WALLET }));
    expect(decode(bridgeAbi, body.steps[0].data).args[1]).toBe(SOLANA_ROME_ADDRESS);
  });

  describe("a token coming back to Rome", () => {
    const WRAPPED = "0x00000000000000000000000000000000000000e2";
    const BACK = (over: Record<string, string> = {}) => IN({ token: WRAPPED, originNetwork: "7", originToken: WSOL_WRAPPER, ...over });

    it("is the send alone, with no allowance read, when the bridge made the token (the return trip)", async () => {
      const api = setup({ wrappedOnSource: WRAPPED, romeWrapped: { network: 7, token: WSOL_WRAPPER } });
      const { body } = await api.get(BACK());
      expect(ids(body.steps)).toEqual(["send"]);
      expect(body.steps[0]).toMatchObject({ networkId: 0, to: ETH_BRIDGE, value: "0" });
      expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [7, RECIPIENT, 1_500_000_000n, WRAPPED, true, "0x"] });
      expect(api.chain.calls.filter((c) => c.fn === "allowance")).toEqual([]);
      // The wrapped-token read is the one the proven run makes: the source bridge, for the token's origin.
      expect(api.chain.calls.find((c) => c.fn === "getTokenWrappedAddress")).toMatchObject({ networkId: 0, to: ETH_BRIDGE });
      expect(api.chain.calls.find((c) => c.fn === "getTokenWrappedAddress")?.args.map((a) => String(a).toLowerCase())).toEqual(["7", WSOL_WRAPPER]);
    });

    it("is the send alone for a token born on another AggLayer chain, sent from a third", async () => {
      const api = setup({ wrappedOnSource: WRAPPED, romeWrapped: { network: 9, token: "0x00000000000000000000000000000000000000e9" } });
      const { body } = await api.get(BACK());
      expect(ids(body.steps)).toEqual(["send"]);
      expect(api.chain.calls.find((c) => c.fn === "getTokenWrappedAddress")?.args.map((a) => String(a).toLowerCase())).toEqual(["9", "0x00000000000000000000000000000000000000e9"]);
    });

    it("compares the bridge's answer with the token in any letter case", async () => {
      const api = setup({ wrappedOnSource: WRAPPED.replace("e2", "E2"), romeWrapped: { network: 7, token: WSOL_WRAPPER } });
      expect(ids((await api.get(BACK())).body.steps)).toEqual(["send"]);
    });

    it("still asks for the approval when the bridge did not make the token, and when the origin is the source chain", async () => {
      // Claimed origin elsewhere, but the bridge's wrapped token is another one: an ordinary token.
      const other = setup({ wrappedOnSource: "0x00000000000000000000000000000000000000e3", romeWrapped: { network: 7, token: WSOL_WRAPPER } });
      expect(ids((await other.get(BACK())).body.steps)).toEqual(["grant-bridge", "send"]);
      // No wrapped token at all.
      expect(ids((await setup().get(BACK())).body.steps)).toEqual(["grant-bridge", "send"]);
      // Native to the source chain (origin network 0 given): no wrapped-token read, approve if short.
      const native = setup({ wrappedOnSource: WRAPPED });
      expect(ids((await native.get(IN({ token: WRAPPED, originNetwork: "0" }))).body.steps)).toEqual(["grant-bridge", "send"]);
      expect(native.chain.calls.some((c) => c.fn === "getTokenWrappedAddress")).toBe(false);
    });
  });

  it("with a wallet and no recipient yet, keeps the quote and says what is missing; a malformed recipient is still refused", async () => {
    for (const make of [OUT({ account: EVM_WALLET }), IN()]) {
      const api = setup();
      const url = make.replace(/&recipient=[^&]*/, "");
      const { status, body } = await api.get(url);
      expect(status).toBe(200);
      expect(body.steps).toBeNull();
      expect(body.unavailable.steps).toBe("Add the recipient to see the steps.");
      expect(body.sourceGas).not.toBeNull();
      expect(body.claimCost).not.toBeNull();
      expect(api.chain.calls).toEqual([]);
      expect((await api.get(make.replace(/recipient=[^&]*/, "recipient="))).body.unavailable.steps).toBe("Add the recipient to see the steps.");
      expect((await api.get(make.replace(/recipient=[^&]*/, "recipient=0x12"))).body.error).toBe("bad_recipient");
    }
    expect((await setup().get(OUT({ account: EVM_WALLET, recipient: SOLANA_WALLET }))).body.error).toBe("bad_recipient");
  });

  it("only checked text reaches the steps key: a bad recipient writes nothing to Redis, in either direction", async () => {
    for (const url of [OUT({ account: EVM_WALLET, recipient: "not-an-address" }), IN({ recipient: "not-an-address" })]) {
      const api = setup();
      expect((await api.get(url)).status).toBe(400);
      expect([...api.redis.data.keys()].filter((k) => k.includes("steps:"))).toEqual([]);
    }
    const api = setup();
    await api.get(IN({ recipient: SOLANA_WALLET }));
    // The key carries the Rome address, not the raw text the user sent.
    const key = [...api.redis.data.keys()].find((k) => k.includes(":steps:in:"));
    expect(key).toContain(SOLANA_ROME_ADDRESS);
    expect(key).not.toContain(SOLANA_WALLET);
  });

  it("needs an EVM wallet and a valid recipient, and says when a chain has no node", async () => {
    const api = setup();
    expect((await api.get(IN({ account: "", solanaWallet: SOLANA_WALLET }))).body.error).toBe("bad_wallet");
    expect((await api.get(IN({ recipient: "nope" }))).body.error).toBe("bad_recipient");
    const { body } = await setup(bornOn(11)).get(IN({ token: R, source: "11" }));
    expect(body.steps).toBeNull();
  });

  it("is not gated by the outbound switch", async () => {
    const api = setup({}, { AGGLAYER_OUTBOUND_ENABLED: "false" });
    expect(ids((await api.get(IN())).body.steps)).toEqual(["send"]);
  });
});

describe("a Token-2022 mint", () => {
  it("carries its token program in the fund move, so the client builds the right accounts", async () => {
    const api = setup({ tokenProgram: TOKEN_2022 });
    const { body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(body.steps.find((s: { id: string }) => s.id === "fund-move").params.tokenProgram).toBe(TOKEN_2022);
    expect((await setup().get(OUT({ solanaWallet: SOLANA_WALLET }))).body.steps.find((s: { id: string }) => s.id === "fund-move").params.tokenProgram).toBe(CLASSIC);
  });

  it("derives the wallet's token account under that program for the move to the wallet, and passes it to the account creation", async () => {
    const MOVE = ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: WSOL_WRAPPER, amount: "1000" });
    const api = setup({ held: 5_000n, tokenProgram: TOKEN_2022, tokenAccountExists: false });
    const { body } = await api.get(MOVE);
    expect(ids(body.steps)).toEqual(["create-token-account", "move-to-wallet"]);
    expect(body.steps[0].params).toEqual({ op: "create-token-account", mint: WSOL, wallet: SOLANA_WALLET, tokenProgram: TOKEN_2022 });
    expect(body.steps[0].skipIf.account).toBe(tokenAccountOf(SOLANA_WALLET, WSOL, TOKEN_2022));
    expect(body.steps[0].skipIf.account).not.toBe(tokenAccountOf(SOLANA_WALLET, WSOL, CLASSIC));
    expect(api.chain.solanaReads).toContain(tokenAccountOf(SOLANA_WALLET, WSOL, TOKEN_2022));
    // The account under that program exists: skipped.
    const there = setup({ held: 5_000n, tokenProgram: TOKEN_2022, tokenAccountExists: true });
    expect(ids((await there.get(MOVE)).body.steps)).toEqual(["move-to-wallet"]);
  });
});

describe("wrapper create", () => {
  const WC = (over: Record<string, string> = {}) => ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET, ...over });

  it("adds a mint that declares its own name and symbol through add_spl_token_with_metadata, from an EVM wallet", async () => {
    const api = setup();
    const { body } = await api.get(WC());
    expect(ids(body.steps)).toEqual(["create-token"]);
    expect(body.steps[0]).toMatchObject({ kind: "evm-tx", to: FACTORY, oneTime: true, label: "Add NEW to the bridge" });
    expect(decode(factoryAbi, body.steps[0].data)).toMatchObject({ functionName: "add_spl_token_with_metadata" });
    expect(body.steps[0].skipIf).toMatchObject({ read: "evm-call", to: FACTORY, atLeast: "1" });
  });

  it("takes the with-metadata path for a Token-2022 mint that holds its metadata itself", async () => {
    const { body } = await setup({ newMint: "token-2022-self" }).get(WC());
    expect(decode(factoryAbi, body.steps[0].data).functionName).toBe("add_spl_token_with_metadata");
  });

  // Add a token takes the wrapper factory's metadata path only, and its verdict comes from the wrapper factory's own `preview`.
  it("asks E1's preview of the mint, by eth_call on the live factory, before it builds the step, and never reads a symbol index", async () => {
    const api = setup();
    const { body } = await api.get(WC());
    expect(ids(body.steps)).toEqual(["create-token"]);
    const asked = api.chain.calls.filter((c) => c.fn === "preview");
    expect(asked).toEqual([expect.objectContaining({ to: FACTORY, args: [pubkeyToBytes32(NEW_MINT)] })]);
    expect(api.chain.calls.map((c) => c.fn)).not.toContain("symbol-index getter");
    expect(api.chain.calls.map((c) => c.fn)).not.toContain("token_by_symbol_hash");
  });

  it("a mint with no name of its own gets no wrapper step: it is not carried (no_name), and a name or symbol in the request changes nothing", async () => {
    const api = setup({ newMint: "no-name" });
    for (const over of [{}, { name: "My Coin", symbol: "MYC" }]) {
      const res = await api.get(WC(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(res.body.error).toBe("no_name");
      expect(res.body.steps).toBeUndefined();
    }
  });

  it("answers each of E1's refusals 400, by its reason, before any step", async () => {
    const reasons: [string, string][] = [["NoName", "no_name"], ["ExternalPointer", "external_pointer"], ["BadName", "bad_name"], ["BadSymbol", "bad_symbol"], ["Grandfathered", "grandfathered"]];
    for (const [error, code] of reasons) {
      const res = await setup({ preview: { error } }).get(WC());
      expect([res.status, res.body.error, res.body.steps], error).toEqual([400, code, undefined]);
    }
  });

  it("a mint E1 already holds (AlreadyRegistered) is answered from token_by_mint: no step, and the wrapper", async () => {
    const api = setup({ preview: { error: "AlreadyRegistered" }, factoryWrapper: "0x00000000000000000000000000000000000000A9" });
    expect((await api.get(WC())).body).toMatchObject({ steps: [], wrapper: "0x00000000000000000000000000000000000000a9" });
  });

  it("a failed Metaplex read (MetaplexUnreadable) is a 409 retry message with its own code, never a step and never a 503", async () => {
    const res = await setup({ preview: { error: "MetaplexUnreadable" } }).get(WC());
    expect([res.status, res.body.error, res.body.steps]).toEqual([409, "metadata_unreadable", undefined]);
    expect(res.body.message).toBe("Contract error MetaplexUnreadable.");
    expect(res.body.revert).toBe("MetaplexUnreadable");
  });

  it("any other revert, and no answer, is a 503, never a step", async () => {
    for (const preview of ["unknown-revert", "down"] as const) {
      const res = await setup({ preview }).get(WC());
      expect(res.status, preview).toBe(503);
      expect(res.body.steps).toBeUndefined();
    }
  });

  it("the step names only E1: the registry's live ERC20SPLFactory version (a legacy one has status deprecated and replacedBy), never a legacy one", async () => {
    const LEGACY = "0x00000000000000000000000000000000000000f0";
    const contracts = [{ name: "ERC20SPLFactory", versions: [{ address: LEGACY, version: "9.0.0", status: "deprecated", replacedBy: FACTORY }, { address: FACTORY, version: "10.0.0", status: "live" }] }];
    const chain = fakeReads(emptyWorld());
    const api = makeApi({ reads: chain.reads, solanaReads: chain.solana.reads, registry: fakeRegistry({ contracts }), warmRoutes: true });
    const { body } = await api.get(WC());
    expect(body.steps[0].to).toBe(FACTORY);
    // With only a deprecated factory live, no wrapper step is built at all.
    const only = [{ name: "ERC20SPLFactory", versions: [{ address: LEGACY, version: "9.0.0", status: "deprecated", replacedBy: FACTORY }] }];
    const chain2 = fakeReads(emptyWorld());
    const none = makeApi({ reads: chain2.reads, solanaReads: chain2.solana.reads, registry: fakeRegistry({ contracts: only }), warmRoutes: true });
    const res = await none.get(WC());
    expect(res.body.steps).toBeUndefined();
    expect(chain2.calls.filter((c) => c.to === LEGACY)).toEqual([]);
  });

  it("builds nothing when the mint already has a wrapper, and says which", async () => {
    const api = setup({ factoryWrapper: "0x00000000000000000000000000000000000000A9" });
    const { body } = await api.get(WC());
    expect(body).toMatchObject({ steps: [], wrapper: "0x00000000000000000000000000000000000000a9" });
  });

  it("refuses USDC, a bad mint, a missing mint, an armed transfer hook and a non-transferable mint", async () => {
    const api = setup();
    expect((await api.get(WC({ mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" }))).body.error).toBe("usdc_not_supported");
    expect((await api.get(WC({ mint: "nope" }))).body.error).toBe("invalid_mint");
    expect((await setup({ newMint: "armed-hook" }).get(WC())).body.error).toBe("token_not_supported");
    expect((await setup({ newMint: "non-transferable" }).get(WC())).body.error).toBe("token_not_supported");
    const gone = await setup({ newMint: "not-a-mint" }).get(WC());
    expect(gone.status).toBe(400);
    expect(gone.body.error).toBe("bad_mint");
  });

  it("is outbound-gated, and answers 503 when Solana does not answer", async () => {
    expect((await setup({}, { AGGLAYER_OUTBOUND_ENABLED: "false" }).get(WC())).status).toBe(403);
    const down = setup();
    down.chain.solana.state.down = true;
    expect((await down.get(WC())).status).toBe(503);
  });

  it("for a Solana wallet is the creation alone, an atomic call: no account step, whether or not the account exists", async () => {
    for (const pdaExists of [false, true]) {
      const api = setup({ pdaExists });
      const { body } = await api.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, solanaWallet: SOLANA_WALLET }));
      expect(ids(body.steps)).toEqual(["create-token"]);
      expect(body.steps[0]).toMatchObject({ kind: "rome-call-from-solana", relayOnRefusal: false, to: FACTORY, oneTime: true });
      // The account is not even read, and no create_pda call is built.
      expect(api.chain.solanaReads).toEqual([]);
      expect(api.chain.calls.some((c) => c.fn === "create_pda")).toBe(false);
    }
  });
});

describe("move to wallet", () => {
  const MOVE = (over: Record<string, string> = {}) => ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: WSOL_WRAPPER, amount: "1000", ...over });
  it("creates the wallet's own token account if missing, then moves, atomic", async () => {
    const api = setup({ held: 5_000n, tokenAccountExists: false });
    const { body } = await api.get(MOVE());
    expect(ids(body.steps)).toEqual(["create-token-account", "move-to-wallet"]);
    expect(body.steps[0]).toMatchObject({ kind: "solana-instructions", params: { op: "create-token-account", mint: WSOL, wallet: SOLANA_WALLET } });
    expect(body.steps[1]).toMatchObject({ kind: "rome-call-from-solana", to: HELPER_ADDRESS, relayOnRefusal: false, label: "Move roSOL to your wallet" });
    expect(decode(helperAbi, body.steps[1].data)).toMatchObject({ functionName: "transfer_spl_to_signer", args: [1000n, expect.any(String)] });
  });

  it("takes the largest amount a token account holds, 2^64-1", async () => {
    const api = setup({ held: 2n ** 64n - 1n, tokenAccountExists: true });
    const res = await api.get(MOVE({ amount: "18446744073709551615" }));
    expect([res.status, ids(res.body.steps)]).toEqual([200, ["move-to-wallet"]]);
  });

  it("skips the token account when it exists", async () => {
    const api = setup({ held: 5_000n, tokenAccountExists: true });
    expect(ids((await api.get(MOVE())).body.steps)).toEqual(["move-to-wallet"]);
  });

  it("moves a wrapper the list does not carry when the live factory made it", async () => {
    const NEW_WRAPPER = "0x00000000000000000000000000000000000000ee";
    const api = setup({ held: 5_000n, wrapperMint: NEW_MINT, wrapperSymbol: "wNEW", factoryWrapper: NEW_WRAPPER });
    const { body } = await api.get(MOVE({ token: NEW_WRAPPER.toUpperCase().replace("0X", "0x") }));
    expect(ids(body.steps)).toEqual(["create-token-account", "move-to-wallet"]);
    expect(body.steps[1].label).toBe("Move wNEW to your wallet");
    expect(decode(helperAbi, body.steps[1].data)).toMatchObject({ functionName: "transfer_spl_to_signer", args: [1000n, pubkeyToBytes32(NEW_MINT)] });
    expect([...api.redis.data.keys()].find((k) => k.includes("route:move-to-wallet"))).toBe(`agglayer:route:move-to-wallet:solana:${SOLANA_ROME_ADDRESS}:${NEW_WRAPPER}:1000`);
  });

  it("refuses more than the account holds, an EVM wallet and an unlisted token", async () => {
    const api = setup({ held: 10n });
    expect((await api.get(MOVE())).body.error).toBe("not_in_account");
    expect((await api.get(ROUTE({ kind: "move-to-wallet", account: EVM_WALLET, token: WSOL_WRAPPER, amount: "1" }))).body.error).toBe("bad_wallet");
    expect((await api.get(MOVE({ token: "0x00000000000000000000000000000000000000ee" }))).body.error).toBe("unknown_token");
    // A contract the factory did not make is no wrapper either.
    const stranger = setup({ held: 10n, wrapperMint: NEW_MINT, factoryWrapper: "0x00000000000000000000000000000000000000d9" });
    expect((await stranger.get(MOVE({ token: "0x00000000000000000000000000000000000000ee" }))).body.error).toBe("unknown_token");
    expect((await api.get(MOVE({ amount: "0" }))).body.error).toBe("bad_amount");
    // A token account holds at most 2^64-1.
    expect((await api.get(MOVE({ amount: "18446744073709551616" }))).body.error).toBe("bad_amount");
    expect((await api.get(MOVE({ amount: "99999999999999999999" }))).body.error).toBe("bad_amount");
    expect((await api.get(ROUTE({ kind: "nope" }))).body.error).toBe("bad_kind");
  });

  it("only checked values reach the route key: junk in a parameter the route does not read writes no key", async () => {
    const wc = setup();
    expect((await wc.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET, token: "junk-token", amount: "junk-amount" }))).status).toBe(200);
    const moved = setup({ held: 5_000n });
    expect((await moved.get(MOVE({ mint: "junk-mint" }))).status).toBe(200);
    for (const api of [wc, moved]) expect([...api.redis.data.keys()].filter((k) => k.includes("route:")).join(" ")).not.toContain("junk");
    expect([...moved.redis.data.keys()].find((k) => k.includes("route:move-to-wallet"))).toBe(`agglayer:route:move-to-wallet:solana:${SOLANA_ROME_ADDRESS}:${WSOL_WRAPPER}:1000`);
    // A bad value is refused before any key is made.
    const bad = setup();
    expect((await bad.get(MOVE({ token: "junk-token" }))).status).toBe(400);
    expect((await bad.get(ROUTE({ kind: "wrapper-create", mint: "junk-mint", account: EVM_WALLET }))).status).toBe(400);
    expect([...bad.redis.data.keys()].filter((k) => k.includes("route:"))).toEqual([]);
  });

  it("works with outbound switched off", async () => {
    const api = setup({ held: 5_000n }, { AGGLAYER_OUTBOUND_ENABLED: "false" });
    expect((await api.get(MOVE())).status).toBe(200);
  });
});

describe("labels and Solana transactions", () => {
  const BANNED = /rome account|\bpda\b|\bata\b|synthetic|lamports|wrapper|gas top/i;
  it("use plain words: no Rome mechanics in any step label, on any route", async () => {
    const labels: string[] = [];
    const worlds = [emptyWorld(), { ...emptyWorld(), newMint: "no-name" as const }];
    for (const w of worlds) {
      const api = setup(w);
      for (const url of [
        OUT({ account: EVM_WALLET }), OUT({ solanaWallet: SOLANA_WALLET }), IN(), IN({ token: "0x00000000000000000000000000000000000000e1", originNetwork: "0" }),
        ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET }), ROUTE({ kind: "wrapper-create", mint: NEW_MINT, solanaWallet: SOLANA_WALLET }),
      ]) labels.push(...((await api.get(url)).body.steps ?? []).map((s: { label: string }) => s.label)); // a mint with no name has no wrapper step (the wrapper factory refuses it)
      const held = setup({ ...w, held: 9_000n });
      labels.push(...(await held.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: WSOL_WRAPPER, amount: "1" }))).body.steps.map((s: { label: string }) => s.label));
    }
    expect(labels.length).toBeGreaterThan(15);
    // The fund-move step is the one label that names the Rome account: the person's tokens sit there after it, and a cancel must say so.
    for (const l of labels) expect(l.replace(/^Move \S+ to your Rome account$/, "Move to your account")).not.toMatch(BANNED);
    expect(labels.some((l) => /^Move \S+ to your Rome account$/.test(l))).toBe(true);
  });

  it("an out route from a Solana wallet has no EVM transaction on any chain", async () => {
    const { body } = await setup().get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(body.steps.filter((s: { kind: string }) => s.kind === "evm-tx")).toEqual([]);
  });
});
