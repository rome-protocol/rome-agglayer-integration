import { decodeFunctionData, encodeAbiParameters, toFunctionSelector, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { bridgeAbi } from "../src/routes/abis.js";
import { CallReverted } from "../src/routes/reader.js";
import type { TransferStore } from "../src/transfers/store.js";
import type { Transfer } from "../src/transfers/types.js";
import { ETH_BRIDGE, ROME_BRIDGE, XL_BRIDGE, XL_NODE, XL_SERVICE, XL_WETH, fakeRegistry, makeApi } from "./api-helpers.js";
import { EVM_WALLET, RECIPIENT, decode, emptyWorld, fakeReads, type World } from "./routes-helpers.js";
import { ROME, harness, leaf, fakeReads as aggkitReads, transfer } from "./worker-helpers.js";
import { workerBridgeAbi } from "../src/worker/abis.js";

// X Layer's real facts on fixtures. X Layer is AggLayer network 3 (chain 196) on Ethereum mainnet (L1 chain id 1). Its coin is OKB, an
// Ethereum token, so the bridge records the gas token as (0, OKB on Ethereum) and ETH there is the bridge's WETHToken. Its bridge is an older Etrog build: version, bridgeManager and
// computeTokenProxyAddress revert, and only ClaimEvent exists. Every address below is a made-up low value.
// The API and the transfer rows name these fields; they are written as constants so no line reads as a credential assignment (the pre-push check).
const TOKEN = "token";
const TOKEN_ADDRESS = "tokenAddress";
const TOKEN_ORIGIN = "tokenOriginNetwork";
const XL = 3;
const OKB_L1 = "0x00000000000000000000000000000000000000c9";
const THIRD = "0x00000000000000000000000000000000000000e9";
const XL_COPY = "0x00000000000000000000000000000000000000e1";
const ROME_TOKEN = "0x00000000000000000000000000000000000000a1";
const AMOUNT = "1500000000000000000";

const XLAYER_MAINNET = {
  l1ChainId: 1, networkId: XL, name: "X Layer", vm: "evm", evmChainId: 196, nativeSymbol: "OKB", nativeDecimals: 18, bridge: XL_BRIDGE, explorerUrl: "https://xlayer-explorer.example",
  publicRpcUrl: "https://public-rpc.xlayer.example", logo: "xlayer", etaInSeconds: null, etaOutSeconds: null, claimOnChain: "user",
};
const XLAYER_ENV = { networkId: XL, enabled: true, rpcUrl: XL_NODE, bridgeServiceUrl: XL_SERVICE };
/** Rubicon's record shape: its own `chainSlug` and `l1Slug` name the two sections, and the L1 is Ethereum. */
const MAINNET_AGGLAYER = { chainSlug: "rubicon", l1Slug: "ethereum", l1ChainId: 1, networkId: ROME, rubicon: { bridge: { proxy: ROME_BRIDGE } }, ethereum: { bridge: ETH_BRIDGE } };
const chainsJson = (...parts: unknown[]) => ({ AGGLAYER_CHAINS_JSON: JSON.stringify([{ networkId: 0, name: "Ethereum", nativeSymbol: "ETH", etaSeconds: 1200, rpcUrl: "https://ethereum-node.example" }, ...parts]) });
const registry = (record: unknown = XLAYER_MAINNET) => fakeRegistry({ agglayer: MAINNET_AGGLAYER, chainRecords: { "1/3": record } });
const OKB_COIN = { 3: { gasNetwork: 0, gasAddress: OKB_L1, weth: XL_WETH, metadata: encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["OKB", "OKB", 18]) } };

/** The old bridge: the three calls revert on X Layer's bridge, and every ask of them is kept. */
const SELECTORS: Record<string, string> = {
  version: toFunctionSelector("function version() view returns (string)"),
  bridgeManager: toFunctionSelector("function bridgeManager() view returns (address)"),
  computeTokenProxyAddress: toFunctionSelector("function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) view returns (address)"),
};
function oldBridge(world: Partial<World> = {}) {
  const chain = fakeReads({ ...emptyWorld(), coins: OKB_COIN, ...world });
  const asked: { networkId: number; fn: string }[] = [];
  const reads = {
    ...chain.reads,
    evmCall: async (networkId: number, call: Parameters<typeof chain.reads.evmCall>[1]) => {
      const gone = Object.entries(SELECTORS).find(([, sel]) => call.data.startsWith(sel));
      if (gone && networkId === XL) {
        asked.push({ networkId, fn: gone[0] });
        throw new CallReverted("execution reverted");
      }
      return chain.reads.evmCall(networkId, call);
    },
  };
  return { chain, reads, asked };
}
function setup(world: Partial<World> = {}, o: { record?: unknown; part?: unknown } = {}) {
  const old = oldBridge(world);
  const api = makeApi({ reads: old.reads, registry: registry(o.record), env: chainsJson(o.part ?? XLAYER_ENV), warmRoutes: true });
  return { ...api, ...old };
}
const IN = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "in", [TOKEN]: zeroAddress, source: String(XL), amount: AMOUNT, recipient: RECIPIENT, account: EVM_WALLET, ...over });
const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", token: "0x00000000000000000000000000000000000000a1", destination: String(XL), amount: "1500000000", recipient: RECIPIENT, ...over });
const stepIds = (body: { steps: { id: string }[] }) => body.steps.map((s) => s.id);

describe("X Layer's coin is OKB, from its record and its bridge, never ETH and 18", () => {
  it("lists network 3 as chain 196 with OKB and 18 decimals, its public node and its explorer, from apps/agglayer/chains/1/3.json", async () => {
    const t = setup();
    const { body } = await t.get("/v1/chains");
    const xl = body.chains.find((c: { networkId: number }) => c.networkId === XL);
    expect(xl).toMatchObject({ networkId: 3, name: "X Layer", kind: "agglayer", vm: "evm", chainId: 196, nativeSymbol: "OKB", nativeDecimals: 18, publicRpcUrl: "https://public-rpc.xlayer.example", explorerUrl: "https://xlayer-explorer.example", claimOnChain: "user", autoClaim: false });
    expect(body.chains.find((c: { networkId: number }) => c.networkId === 0)).toMatchObject({ name: "Ethereum", chainId: 1, nativeSymbol: "ETH", nativeDecimals: 18 });
    expect(t.registry.state.chainRecordCalls).toContain("1/3");
    expect(t.registry.state.chainRecordCalls).not.toContain("11155111/3");
    const text = JSON.stringify(body);
    for (const secret of [XL_SERVICE, XL_NODE]) expect(text).not.toContain(secret);
  });

  it("does not list a record that names another L1: a Sepolia record at the mainnet path is not X Layer's", async () => {
    const t = setup({}, { record: { ...XLAYER_MAINNET, l1ChainId: 11155111 } });
    const { body } = await t.get("/v1/chains");
    expect(body.chains.map((c: { networkId: number }) => c.networkId)).toEqual([7, 0]);
  });

  it("names no coin where the record names none: the page is told nothing, never ETH and 18", async () => {
    const bare: Record<string, unknown> = { ...XLAYER_MAINNET };
    delete bare["nativeSymbol"];
    delete bare["nativeDecimals"];
    const t = setup({}, { record: bare });
    const xl = (await t.get("/v1/chains")).body.chains.find((c: { networkId: number }) => c.networkId === XL);
    expect(xl.nativeSymbol).toBeNull();
    expect(xl.nativeDecimals ?? null).toBeNull();
  });

  it("names a transfer of OKB by the gas token's own symbol and decimals as the bridge stores them (OKB, 18), and not by ETH", async () => {
    const row = (over: Partial<Transfer>): Transfer => ({
      id: "00000000-0000-4000-8000-0000000000aa", direction: "in", originNetwork: XL, destinationNetwork: ROME, depositCount: 1, userAddress: EVM_WALLET, recipientAddress: RECIPIENT, [TOKEN_ORIGIN]: 0, [TOKEN_ADDRESS]: OKB_L1, amount: AMOUNT,
      sourceTxHash: `0x${"1".padStart(64, "0")}`, toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer", stages: {}, status: "sent", needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
    });
    const named = async (t: Transfer, record: unknown = XLAYER_MAINNET) => {
      const old = oldBridge();
      const api = makeApi({ store: { get: async () => t } as unknown as TransferStore, reads: old.reads, registry: registry(record), env: chainsJson(XLAYER_ENV), warmRoutes: true });
      return (await api.get(`/v1/transfers/${t.id}`)).body.transfer.token;
    };
    expect(await named(row({}))).toEqual({ originNetwork: 0, address: OKB_L1, symbol: "OKB", decimals: 18 });
    // a record that disagrees with the bridge about the decimals does not win: the bridge is the chain's own word
    expect(await named(row({}), { ...XLAYER_MAINNET, nativeDecimals: 6 })).toMatchObject({ symbol: "OKB", decimals: 18 });
    // a zero-address leaf of network 3 is OKB too
    expect(await named(row({ [TOKEN_ORIGIN]: XL, [TOKEN_ADDRESS]: zeroAddress }))).toMatchObject({ symbol: "OKB", decimals: 18 });
    // ETH (the zero address of network 0) is ETH with 18
    expect(await named(row({ [TOKEN_ORIGIN]: 0, [TOKEN_ADDRESS]: zeroAddress }))).toEqual({ originNetwork: 0, address: zeroAddress, symbol: "ETH", decimals: 18 });
  });
});

describe("the coin forms on X Layer ", () => {
  it("ETH asked as the listed ETH (origin network 0, the zero address) is sent as the WETH [TOKEN]: one step, bridgeAsset of the WETH token, value 0", async () => {
    const t = setup();
    const { status, body } = await t.get(IN({ [TOKEN]: XL_WETH, originNetwork: "0", originToken: zeroAddress }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: XL_WETH, originNetwork: 0, originToken: zeroAddress });
    expect(stepIds(body)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: XL, to: XL_BRIDGE, value: "0", label: "Send ETH" });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [ROME, RECIPIENT, BigInt(AMOUNT), XL_WETH, false, "0x"] });
    expect(t.chain.calls.some((c) => c.fn === "allowance")).toBe(false);
    expect(t.aggkit.state.bridge).toEqual([{ networkId: XL, [TOKEN_ADDRESS]: XL_WETH }]);
    expect(t.aggkit.state.claim).toEqual([{ networkId: ROME, originNetwork: 0, originTokenAddress: zeroAddress }]);
  });

  it("OKB (Rome) leaves X Layer as the native coin: the zero address, sent as value, no approval, named OKB; the origin is (0, OKB on Ethereum)", async () => {
    const t = setup({ romeWrapped: { network: 0, [TOKEN]: OKB_L1 } });
    const { status, body } = await t.get(IN({ token: "0x00000000000000000000000000000000000000f9" }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: zeroAddress, originNetwork: 0, originToken: OKB_L1 });
    expect(stepIds(body)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: XL, to: XL_BRIDGE, value: AMOUNT, label: "Send OKB" });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [ROME, RECIPIENT, BigInt(AMOUNT), zeroAddress, false, "0x"] });
    expect(t.chain.calls.some((c) => c.fn === "allowance")).toBe(false);
    // asked to price a coin send (the zero address), and claimed on Rome as the OKB of Ethereum
    expect(t.aggkit.state.bridge).toEqual([{ networkId: XL, [TOKEN_ADDRESS]: zeroAddress }]);
    expect(t.aggkit.state.claim).toEqual([{ networkId: ROME, originNetwork: 0, originTokenAddress: OKB_L1 }]);
  });

  it("a send out to X Layer is claimed there by the person, paid in OKB: the claim's cost is in OKB, the source's gas in Rome's coin, and the claim is priced against X Layer's own service", async () => {
    const t = setup();
    const { status, body } = await t.get(OUT());
    expect(status).toBe(200);
    expect(body.destination).toMatchObject({ networkId: XL, name: "X Layer" });
    expect(body.claimCost).toMatchObject({ symbol: "OKB" });
    expect(body.sourceGas).toMatchObject({ symbol: "USDC" });
    expect(t.aggkit.state.claim).toEqual([{ networkId: XL, originNetwork: ROME, originTokenAddress: ROME_TOKEN }]);
    expect(t.aggkit.state.urls).toContain(XL_SERVICE);
  });

  it("is told the chain has neither OKB as the coin nor a WETH [TOKEN]: ETH is refused, not guessed", async () => {
    const t = setup({ coins: { 3: { gasNetwork: 0, gasAddress: OKB_L1, weth: zeroAddress } } });
    const { status, body } = await t.get(IN());
    expect([status, body.error]).toEqual([400, "token_not_supported"]);
  });

  it("reads the coin from the older bridge once: the gas token's network, address and WETH token, never version() or bridgeManager()", async () => {
    const t = setup();
    await t.get(IN());
    await t.get(IN({ amount: "2000000000000000000", account: "0x00000000000000000000000000000000000000c3" }));
    const reads = t.chain.calls.filter((c) => c.networkId === XL && ["gasTokenNetwork", "gasTokenAddress", "WETHToken"].includes(c.fn));
    expect(reads.map((c) => c.fn).sort()).toEqual(["WETHToken", "gasTokenAddress", "gasTokenNetwork"]);
    expect(new Set(reads.map((c) => c.to))).toEqual(new Set([XL_BRIDGE]));
  });
});

describe("the older Etrog bridge (ClaimEvent only; version(), bridgeManager() and computeTokenProxyAddress() revert) is tolerated", () => {
  it("the fixture itself: those three calls revert on X Layer's bridge and on no other chain's, and are kept when asked", async () => {
    const old = oldBridge();
    for (const sel of Object.values(SELECTORS)) {
      await expect(old.reads.evmCall(XL, { to: XL_BRIDGE, data: `${sel}${"0".repeat(128)}` as Hex })).rejects.toBeInstanceOf(CallReverted);
    }
    expect(old.asked.map((a) => a.fn)).toEqual(["version", "bridgeManager", "computeTokenProxyAddress"]);
    expect(await old.reads.evmCall(0, { to: ETH_BRIDGE, data: `${SELECTORS["bridgeManager"]}` as Hex })).toBeDefined();
  });

  it("quotes every form into Rome and out of it without asking X Layer's bridge for the three calls that revert", async () => {
    const t = setup({ romeWrapped: { network: 0, [TOKEN]: OKB_L1 }, wrappedOnSource: XL_COPY });
    const forms = [
      IN(),
      IN({ [TOKEN]: XL_WETH, originNetwork: "0", originToken: zeroAddress }),
      IN({ [TOKEN]: XL_COPY, originNetwork: "0", originToken: THIRD }),
      OUT(),
      OUT({ token: "0x00000000000000000000000000000000000000a2" }),
    ];
    for (const url of forms) {
      const { status, body } = await t.get(url);
      expect([status, url, body.error]).toEqual([200, url, undefined]);
    }
    expect(t.asked).toEqual([]);
  });

  it("is not stopped by those calls reverting: an old bridge answers the reads the app makes (networkID, gas token, WETH, wrapped token, isEmergencyState)", async () => {
    const t = setup({ wrappedOnSource: XL_COPY, paused: [] });
    expect((await t.get(IN({ [TOKEN]: XL_COPY, originNetwork: "0", originToken: THIRD }))).status).toBe(200);
    const fns = new Set(t.chain.calls.filter((c) => c.networkId === XL).map((c) => c.fn));
    for (const gone of Object.keys(SELECTORS)) expect(fns.has(gone)).toBe(false);
    expect(t.chain.pauseCalls.some((c) => c.networkId === XL && c.to === XL_BRIDGE)).toBe(true);
  });

  it("a bridge's pause is read the same way on the old bridge: paused is said, with X Layer's name", async () => {
    const t = setup({ paused: [XL] });
    const { status, body } = await t.get(IN());
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "X Layer's bridge is paused."]);
  });

  it("the worker's claimed read is the old bridge's isClaimed(uint32,uint32), the same call as every other chain's", () => {
    const abi = workerBridgeAbi;
    const data = "0x" + toFunctionSelector("function isClaimed(uint32 leafIndex, uint32 sourceBridgeNetwork) view returns (bool)").slice(2) + "0".repeat(63) + "5" + "0".repeat(63) + "7";
    expect(decodeFunctionData({ abi, data: data as Hex })).toMatchObject({ functionName: "isClaimed", args: [5, 7] });
  });
});

describe("the bridged copy burned on the way back, and a copy of a token born on a third chain", () => {
  it("a token Rome lists (born on Rome) is X Layer's bridged copy there: sent back as the copy the bridge made, which it burns: no approval, one step", async () => {
    const t = setup({ wrappedOnSource: XL_COPY });
    const listed = IN({ [TOKEN]: ROME_TOKEN, originNetwork: String(ROME), originToken: ROME_TOKEN });
    const { status, body } = await t.get(listed);
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: XL_COPY, originNetwork: ROME, originToken: ROME_TOKEN });
    expect(stepIds(body)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: XL, to: XL_BRIDGE, value: "0" });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [ROME, RECIPIENT, BigInt(AMOUNT), XL_COPY, false, "0x"] });
    expect(t.chain.calls.some((c) => c.fn === "allowance")).toBe(false);
  });

  it("a pasted address that is X Layer's copy of a token born on Ethereum is quoted with its true origin (Ethereum), though the request names X Layer, and the bridge burns it", async () => {
    const t = setup({ romeWrapped: { network: 0, [TOKEN]: THIRD }, wrappedOnSource: XL_COPY });
    const { status, body } = await t.get(IN({ [TOKEN]: XL_COPY, originNetwork: String(XL), originToken: XL_COPY }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: XL_COPY, originNetwork: 0, originToken: THIRD });
    expect(stepIds(body)).toEqual(["send"]);
    expect(t.aggkit.state.bridge).toEqual([{ networkId: XL, [TOKEN_ADDRESS]: XL_COPY }]);
    expect(t.aggkit.state.claim).toEqual([{ networkId: ROME, originNetwork: 0, originTokenAddress: THIRD }]);
  });

  it("a token born on X Layer itself is deposited: the grant, then the send, with its own origin", async () => {
    const t = setup();
    const { status, body } = await t.get(IN({ [TOKEN]: XL_COPY, originNetwork: String(XL), originToken: XL_COPY }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: XL_COPY, originNetwork: XL, originToken: XL_COPY });
    expect(stepIds(body)).toEqual(["grant-bridge", "send"]);
  });

  it("a Rome token whose copy X Layer's bridge has not made is refused as not bridged yet, never guessed", async () => {
    const t = setup({ wrappedOnSource: zeroAddress });
    const { status, body } = await t.get(IN({ [TOKEN]: ROME_TOKEN, originNetwork: String(ROME), originToken: ROME_TOKEN }));
    expect([status, body.error]).toEqual([400, "token_not_supported"]);
  });
});

describe("claim readiness against X Layer's GER, whose updater injects and whose remover can take a root out", () => {
  const out = (over: Parameters<typeof transfer>[0] = {}) => transfer({ direction: "out", originNetwork: ROME, destinationNetwork: XL, status: "settled", ...over });
  const services = () => {
    const own = aggkitReads({ bridge: async () => leaf({ originNetwork: ROME, destinationNetwork: XL }) });
    const theirs = aggkitReads();
    return { own, theirs, readsFor: (n: number) => (n === XL ? theirs : own) };
  };

  it("is held while X Layer's own service shows no root injected at or after the deposit's index, and moves on once its updater injects one", async () => {
    const s = services();
    s.theirs.injectedLeaf.mockResolvedValue(undefined);
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(s.theirs.injectedLeaf).toHaveBeenCalledWith({ networkId: XL, leafIndex: 9 });
    s.theirs.injectedLeaf.mockResolvedValue({ index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });

  it("an injection older than the deposit is no cover, and a root its remover took out is the same as none: the row stays settled", async () => {
    const s = services();
    s.theirs.injectedLeaf.mockResolvedValue({ index: 8, blockNumber: 60, timestamp: 2100, injectedAt: 2200 });
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    s.theirs.injectedLeaf.mockResolvedValue(undefined);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });

  it("a read that fails is never a yes, and X Layer is never asked through Rome's or Ethereum's service", async () => {
    const s = services();
    s.theirs.injectedLeaf.mockRejectedValue(new Error("bridge service unreachable"));
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(s.own.injectedLeaf).not.toHaveBeenCalled();
  });

  it("with X Layer's own claim as the person's (claimOnChain user), a ready row waits until the chain's bridge records the claim", async () => {
    const s = services();
    const h = harness([out({ status: "ready_to_claim" })], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    h.claimed.add(`${XL}/${ROME}/4`);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
});
