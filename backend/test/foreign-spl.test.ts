// Foreign tokens as SPL, in the API: the list, the balances, the out and in routes, migrate and update. Chains are stubs; nothing is live.
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, maxUint256, zeroAddress, type Abi, type Hex } from "viem";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HELPER_ADDRESS, MAX_U64, bridgeAbi, erc20Abi, helperAbi, splAdapterAbi, splFactoryAbi, wrapperAbi } from "../src/routes/abis.js";
import type { TransferStore } from "../src/transfers/store.js";
import { CallReverted, NodeTransient, type BalanceReads, type RouteReads } from "../src/routes/reader.js";
import { LOG_WINDOW } from "../src/routes/foreign.js";
import { testConfig } from "./net-env.js";
import { ETH_BRIDGE, RECEIVE_ENV, REGISTRY_TOKENS, ROME_BRIDGE, WSOL_WRAPPER, XLAYER_ENV, XL_BRIDGE, XL_WETH, fakeRedis, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";
import { EVM_WALLET, NEW_MINT, RECIPIENT, SOLANA_ROME_ADDRESS, SOLANA_WALLET, decode, emptyWorld, fakeReads, type World } from "./routes-helpers.js";

const SPL_FACTORY = "0x00000000000000000000000000000000000000f5";
const ADAPTER = "0x00000000000000000000000000000000000000d1";
const FWRAPPER = "0x00000000000000000000000000000000000000d2";
const LEGACY = "0x00000000000000000000000000000000000000d3";
const ORIGIN = "0x00000000000000000000000000000000000000e5";
const ON = { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: SPL_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" }; // a factory needs its deploy block
/** The token is born on Ethereum with 18 decimals; its SPL mint has 9, so one SPL unit is 10^9 of the origin's. */
const SCALE = 10n ** 9n;
const AMOUNT = 1_500_000_000_000_000_000n; // 1.5 tokens, 1,500,000,000 SPL units

/** What the stub chains hold for the foreign token, on top of the usual world. */
interface Foreign {
  logs: { block: number; topics: Hex[]; data: Hex }[];
  /** The chain's latest block, and whether the node answers log reads at all. */
  head: number;
  down: boolean;
  /** The node answers the block number but refuses log reads. */
  logsDown?: boolean;
  /** Every range asked of the node. */
  ranges: [number, number][];
  /** What Rome's bridge maps the origin token to. */
  mapped: string;
  /** Rome's WETH, when the test sets ETH up as SPL. */
  weth?: string;
  ours: boolean;
  wrapperBalance: bigint;
  adapterAllowance: bigint;
  /** The bridge's default ERC-20: held by the user; "none" when never deployed. */
  legacyBalance: bigint | "none";
  originBalance: bigint;
  walletBalance: bigint;
  logCalls: number;
  asked: string[];
  /** Holds the node's block number until it settles (a rejection is a failed scan). */
  gate?: Promise<void>;
  /** The factory the stub chain knows. */
  factory: string;
  /** The bridge the factory answers it holds the role of; Rome's own unless a test sets another. */
  factoryBridge: string;
  /** What the chain's own coin balance reads. */
  native: bigint;
  /** The adapter's Solana places (default 9: the factory's min(18, 9)); an owner setup may choose fewer. */
  splDecimals?: number;
  /** What the adapter holds on chain: the origin token's own name and symbol (default "Tether" · USDT; ETH's adapter says "Ether" · ETH). */
  adapterStrings?: [string, string];
  /** What the wrapper W(R) says on chain: "<origin name> (Rome)" · ro<origin symbol> (default "Tether (Rome)" · roUSDT). */
  wrapperStrings?: [string, string];
  /** How many of the wrapper's name and symbol reads fail with what Rome's node says of an upstream failure (code 3, like a revert) before they answer; Infinity: they never do. */
  wrapperFails?: number;
  /** The same for the adapter's name and symbol. */
  adapterFails?: number;
  /** What the origin token itself says on its own chain (default "Tether" · USDT); "down": that node does not answer either. */
  originChain?: [string, string] | "down";
}

/** What Rome's node answers when its Solana node fails: the revert's own error code with another message (reader.ts reads it as NodeTransient, never as a revert). */
const UPSTREAM = () => new NodeTransient("eth_call: the node could not answer just now (upstream request failed; details are in the proxy log)");

const setUp = (originToken: string, block = 100, network = 0) => ({
  block,
  topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "SetUp", args: { originNetwork: network, originToken: originToken as Hex } }) as Hex[],
  data: encodeAbiParameters([{ type: "address" }, { type: "address" }], [ADAPTER, FWRAPPER]),
});

function setup(over: Partial<Foreign> = {}, patch: Partial<World> = {}, env: Record<string, string> = ON, extra: Parameters<typeof makeApi>[0] = {}, refreshFirst = true) {
  const f: Foreign = { logs: [setUp(ORIGIN)], head: 25_000, down: false, ranges: [], mapped: ADAPTER, ours: true, wrapperBalance: 0n, adapterAllowance: 0n, legacyBalance: 0n, originBalance: 0n, walletBalance: 0n, logCalls: 0, asked: [], factory: SPL_FACTORY, factoryBridge: ROME_BRIDGE, native: 0n, ...over };
  const base = fakeReads({ ...emptyWorld(), tokenAccountExists: true, ...patch });
  const reads: RouteReads = {
    ...base.reads,
    async blockNumber() {
      await f.gate;
      if (f.down) throw new Error("the node did not answer");
      return f.head;
    },
    // Like Rome's proxy on Hadrian since 2026-11-04: a range that names an address over 1,000,000 blocks is refused (-32005, "max 1000000").
    async logs(_networkId, q) {
      f.logCalls += 1;
      f.ranges.push([q.fromBlock, q.toBlock]);
      if (f.down || f.logsDown || q.toBlock - q.fromBlock + 1 > 1_000_000) throw new Error("eth_getLogs: the node refused the call");
      return f.logs.filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock);
    },
    async evmCall(networkId, call) {
      const to = call.to.toLowerCase();
      const on = (abi: Abi, table: Record<string, (args: readonly unknown[]) => unknown>): Hex | undefined => {
        let d: { functionName: string; args?: readonly unknown[] | undefined };
        try {
          d = decodeFunctionData({ abi, data: call.data });
        } catch {
          return undefined;
        }
        f.asked.push(`${to}:${d.functionName}`);
        const answer = table[d.functionName];
        return answer ? encodeFunctionResult({ abi, functionName: d.functionName, result: answer(d.args ?? []) } as never) : undefined;
      };
      const lower = (a: readonly unknown[]) => a.map((x) => (typeof x === "string" ? x.toLowerCase() : x));
      let out: Hex | undefined;
      if (to === f.factory) out = on(splFactoryAbi, { adapterOf: () => ADAPTER, isAdapter: () => f.ours, bridge: () => f.factoryBridge });
      else if (to === ADAPTER) {
        out = on(splAdapterAbi, { mintId: () => pubkeyToBytes32(NEW_MINT), wrapper: () => FWRAPPER, name: () => { if ((f.adapterFails ?? 0) > 0) { f.adapterFails = (f.adapterFails as number) - 1; throw UPSTREAM(); } return f.adapterStrings?.[0] ?? "Tether"; }, symbol: () => f.adapterStrings?.[1] ?? "USDT", decimals: () => 18, splDecimals: () => f.splDecimals ?? 9 });
      } else if (to === ROME_BRIDGE && networkId === 7) out = on(bridgeAbi, { computeTokenProxyAddress: () => LEGACY, getTokenWrappedAddress: () => f.mapped, ...(f.weth && { WETHToken: () => f.weth }) });
      // The held token, W(R), carries the Rome name and shows on Rome and Solana; the adapter keeps the origin's own strings ("Tether" · USDT), which the origin's chain shows.
      else if (to === FWRAPPER) out = on(erc20Abi, { balanceOf: () => f.wrapperBalance, allowance: (a) => (lower(a)[1] === ADAPTER ? f.adapterAllowance : base.world.bridgeAllowance) }) ?? on(wrapperAbi, { name: () => { if ((f.wrapperFails ?? 0) > 0) { f.wrapperFails = (f.wrapperFails as number) - 1; throw UPSTREAM(); } return f.wrapperStrings?.[0] ?? "Tether (Rome)"; }, symbol: () => f.wrapperStrings?.[1] ?? "roUSDT" });
      else if (to === LEGACY) {
        if (f.legacyBalance === "none") throw new CallReverted("execution reverted");
        out = on(erc20Abi, { balanceOf: () => f.legacyBalance });
      } else if (to === ORIGIN) out = on(erc20Abi, { balanceOf: () => f.originBalance }) ?? on(wrapperAbi, { name: () => { if (f.originChain === "down") throw UPSTREAM(); return f.originChain?.[0] ?? "Tether"; }, symbol: () => f.originChain?.[1] ?? "USDT" });
      return out ?? base.reads.evmCall(networkId, call);
    },
  };
  const balanceReads: BalanceReads = { nativeBalance: async () => f.native, solanaTokenBalance: async () => f.walletBalance };
  const made = makeApi({ reads, solanaReads: base.solana.reads, balanceReads, env, warmRoutes: true, readRetryMs: 0, ...extra });
  // The background refresh fills the token list before requests come, as the server's refresher does.
  let warm: Promise<unknown> | null = null;
  const get: typeof made.get = async (url) => {
    await made.api.routes.refresh().catch(() => undefined); // the route facts the list reads through
    warm ??= refreshFirst ? made.api.tokens.refresh().catch(() => undefined) : Promise.resolve();
    await warm;
    return made.get(url);
  };
  return { ...made, get, f, chain: base };
}

const ids = (steps: { id: string }[]) => steps.map((s) => s.id);
const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", token: FWRAPPER, destination: "0", amount: String(AMOUNT), recipient: RECIPIENT, ...over });
const IN = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "in", token: FWRAPPER, source: "0", amount: String(AMOUNT), recipient: RECIPIENT, account: EVM_WALLET, ...over });
const ROUTE = (over: Record<string, string>) => "/v1/route?" + new URLSearchParams(over);

describe("with no factory set, every response is what it was", () => {
  const urls = [
    "/v1/tokens", `/v1/balances?token=${WSOL_WRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`,
    OUT({ token: WSOL_WRAPPER, solanaWallet: SOLANA_WALLET }), OUT({ token: WSOL_WRAPPER, account: EVM_WALLET }), IN({ token: zeroAddress }),
    ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: WSOL_WRAPPER, amount: "1000" }), ROUTE({ kind: "update", account: EVM_WALLET, token: WSOL_WRAPPER }),
  ];
  const run = async (env: Record<string, string>) => {
    const api = setup({ wrapperBalance: 5_000n, walletBalance: 7n }, {}, env);
    const answers = [];
    for (const u of urls) answers.push(await api.get(u));
    // The clock is the one thing that differs between two runs.
    return { answers: JSON.stringify(answers).replace(/"asOf":"[^"]*"/g, '"asOf":"-"'), api };
  };

  it("is identical for tokens, balances, quotes and routes, whether the switch is on or off", async () => {
    const plain = await run({});
    expect(plain.answers).toContain('"message":"kind must be wrapper-create or move-to-wallet."');
    expect(plain.answers).not.toContain("USDT");
    // The switch on with no factory to read is a start in v1 mode without one: refused at start, so there is no such answer to compare.
    expect(() => testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true" })).toThrow(/AGGLAYER_SPL_ADAPTER_FACTORY/);
    // With the switch off, the factory is never asked and no log is read.
    const again = await run({ AGGLAYER_FOREIGN_SPL_ENABLED: "false" });
    expect(again.answers).toBe(plain.answers);
    expect(again.api.f.logCalls).toBe(0);
    expect(again.api.f.asked.filter((a) => a.startsWith(SPL_FACTORY))).toEqual([]);
  });
});

describe("with the switch off and a factory set, set-up tokens stay reachable (the switch gates only the worker's setups)", () => {
  const OFF = { AGGLAYER_SPL_ADAPTER_FACTORY: SPL_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" };
  const MOVE = (over: Record<string, string> = {}) => ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: FWRAPPER, amount: String(AMOUNT), ...over });

  it("lists the token and counts its balances", async () => {
    const api = setup({ wrapperBalance: 2_000_000_000n }, {}, OFF);
    expect((await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL", "roUSDT"]);
    const { body } = await api.get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}`);
    expect(body.balances.find((b: { holder: string; networkId: number | null }) => b.holder === "evm" && b.networkId === 7).amount).toBe("2000000000000000000");
  });

  it("Move to my wallet still builds its steps, by the wrapper and by the adapter, and Update still answers", async () => {
    const api = setup({ legacyBalance: AMOUNT }, {}, OFF);
    for (const token of [FWRAPPER, ADAPTER]) {
      const { status, body } = await api.get(MOVE({ token }));
      expect(status).toBe(200);
      expect(ids(body.steps)).toEqual(["migrate-legacy", "move-to-wallet"]);
    }
    const update = await api.get(ROUTE({ kind: "update", account: EVM_WALLET, token: FWRAPPER }));
    expect([update.status, ids(update.body.steps)]).toEqual([200, ["migrate-legacy"]]);
  });

  it("the inbound quote still names what the receiver gets", async () => {
    const { body } = await setup({}, {}, OFF).get(IN());
    expect(body.receives).toEqual({ symbol: "roUSDT", name: "Tether (Rome)", mint: NEW_MINT, address: FWRAPPER });
  });
});

describe("a factory that holds the role of another bridge", () => {
  const OTHER_BRIDGE_OF_FACTORY = "0x00000000000000000000000000000000000000b9";

  it("lists and routes no foreign token, and logs the mismatch as its own event, once", async () => {
    const events: { event: string; fields?: Record<string, unknown> | undefined }[] = [];
    const api = setup({ factoryBridge: OTHER_BRIDGE_OF_FACTORY, legacyBalance: AMOUNT }, {}, ON, { log: (event, fields) => event.startsWith("wormhole") || events.push({ event, fields }) });
    expect((await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL"]);
    await api.api.tokens.refresh();
    const move = await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: FWRAPPER, amount: String(AMOUNT) }));
    expect([move.status, move.body.error]).toEqual([400, "unknown_token"]);
    expect((await api.get(IN())).body.receives).toBeUndefined();
    expect(events.map((e) => e.event)).toEqual(["foreign factory bridge mismatch"]);
    expect(events[0]?.fields).toMatchObject({ factory: SPL_FACTORY, factoryBridge: OTHER_BRIDGE_OF_FACTORY, romeBridge: ROME_BRIDGE.toLowerCase() });
    // No event log of that factory is read.
    expect(api.f.logCalls).toBe(0);
  });

  it("lists the tokens again once the factory's bridge is Rome's", async () => {
    const api = setup({ factoryBridge: OTHER_BRIDGE_OF_FACTORY }, {}, ON, {}, false);
    await api.api.routes.refresh();
    await api.api.tokens.refresh();
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(2);
    api.f.factoryBridge = ROME_BRIDGE;
    await api.api.tokens.refresh();
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(3);
  });
});

describe("the public transfer record of an inbound foreign token", () => {
  it("names the token and its amount in the origin's units", async () => {
    const row = {
      id: "00000000-0000-4000-8000-000000000001", direction: "in", originNetwork: 0, destinationNetwork: 7, depositCount: 1, userAddress: EVM_WALLET, recipientAddress: EVM_WALLET,
      tokenOriginNetwork: 0, tokenAddress: ORIGIN, amount: String(AMOUNT), sourceTxHash: `0x${"1".repeat(64)}`, toSolanaWallet: false, fromSolanaWallet: false, stages: {}, status: "sent",
      needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0),
    };
    const store = { get: async () => row } as unknown as TransferStore;
    const on = await setup({}, {}, ON, { store }).get(`/v1/transfers/${row.id}`);
    expect(on.status).toBe(200);
    expect(on.body.transfer).toMatchObject({ token: { originNetwork: 0, address: ORIGIN, symbol: "USDT", decimals: 18 }, amount: String(AMOUNT) });
    // With no factory set, the token stays unnamed, as it was.
    expect((await setup({}, {}, {}, { store }).get(`/v1/transfers/${row.id}`)).body.transfer.token).toMatchObject({ symbol: null, decimals: null });
  });
});

describe("what arrives of an inbound foreign deposit: whole Solana units", () => {
  const row = (amount: bigint, over: Record<string, unknown> = {}) => ({
    id: "00000000-0000-4000-8000-000000000002", direction: "in", originNetwork: 0, destinationNetwork: 7, depositCount: 2, userAddress: EVM_WALLET, recipientAddress: EVM_WALLET,
    tokenOriginNetwork: 0, tokenAddress: ORIGIN, amount: String(amount), sourceTxHash: `0x${"2".repeat(64)}`, toSolanaWallet: true, fromSolanaWallet: false, stages: {}, status: "ready_to_claim",
    needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
  });
  const record = async (amount: bigint, over: Partial<Foreign> = {}, env: Record<string, string> = ON, rowOver: Record<string, unknown> = {}) => {
    const r = row(amount, rowOver);
    const store = { get: async () => r } as unknown as TransferStore;
    return (await setup(over, {}, env, { store }).get(`/v1/transfers/${r.id}`)).body.transfer;
  };
  it("is the whole amount, with nothing left over, for a deposit of whole units", async () => {
    expect((await record(AMOUNT)).arrives).toEqual({ amount: String(AMOUNT), remainder: "0" });
  });
  it("cuts a deposit with dust down to the whole units and says what stays with the bridge", async () => {
    expect((await record(AMOUNT + 999_999_999n)).arrives).toEqual({ amount: String(AMOUNT), remainder: "999999999" });
  });
  it("is nothing for a deposit below one Solana unit", async () => {
    expect((await record(SCALE - 1n)).arrives).toEqual({ amount: "0", remainder: String(SCALE - 1n) });
  });
  it("follows an owner setup with fewer places: 18 of 6 steps in 10^12", async () => {
    const m6 = 10n ** 12n;
    expect((await record(2n * m6 + 5n, { splDecimals: 6 })).arrives).toEqual({ amount: String(2n * m6), remainder: "5" });
    expect((await record(m6 - 1n, { splDecimals: 6 })).arrives).toEqual({ amount: "0", remainder: String(m6 - 1n) });
  });
  it("covers ETH set up as SPL (the zero address of network 0): dust and a sub-unit deposit", async () => {
    const eth = { logs: [setUp(zeroAddress)], weth: ADAPTER };
    expect((await record(AMOUNT + 999_999_999n, eth, ON, { tokenAddress: zeroAddress })).arrives).toEqual({ amount: String(AMOUNT), remainder: "999999999" });
    expect((await record(SCALE - 1n, eth, ON, { tokenAddress: zeroAddress })).arrives).toEqual({ amount: "0", remainder: String(SCALE - 1n) });
  });
  it("is said for an EVM address only while its claim is ahead: a deposit claimed before the token was set up arrived whole, and the row cannot tell, so it says nothing once claimed", async () => {
    for (const status of ["sent", "certified", "settled", "ready_to_claim"]) {
      expect((await record(AMOUNT + 999_999_999n, {}, ON, { toSolanaWallet: false, status })).arrives, status).toEqual({ amount: String(AMOUNT), remainder: "999999999" });
    }
    for (const status of ["claimed", "in_rome_account", "received"]) {
      expect((await record(AMOUNT + 999_999_999n, {}, ON, { toSolanaWallet: false, status })).arrives, status).toBeUndefined();
      expect((await record(SCALE - 1n, {}, ON, { toSolanaWallet: false, status })).arrives, status).toBeUndefined();
    }
    // A Solana receiver's deposit is always the set-up token's: its figures stay after the claim.
    for (const status of ["claimed", "in_rome_account", "received"]) expect((await record(AMOUNT + 999_999_999n, {}, ON, { status })).arrives, status).toEqual({ amount: String(AMOUNT), remainder: "999999999" });
    // The same for ETH set up as SPL.
    const eth = { logs: [setUp(zeroAddress)], weth: ADAPTER };
    expect((await record(AMOUNT + 999_999_999n, eth, ON, { tokenAddress: zeroAddress, toSolanaWallet: false, status: "claimed" })).arrives).toBeUndefined();
    expect((await record(AMOUNT + 999_999_999n, eth, ON, { tokenAddress: zeroAddress, toSolanaWallet: false })).arrives).toEqual({ amount: String(AMOUNT), remainder: "999999999" });
  });
  it("is left out when the token keeps its places (6 of 6), for an outbound transfer and with no factory set", async () => {
    expect((await record(25_000_000n, { splDecimals: 18 })).arrives).toBeUndefined();
    expect((await record(AMOUNT + 1n, {}, ON, { direction: "out", originNetwork: 7, destinationNetwork: 0 })).arrives).toBeUndefined();
    expect((await record(AMOUNT + 1n, {}, {})).arrives).toBeUndefined();
  });
});

describe("with no factory set, the token list is not read before the amount is checked", () => {
  it("a bad amount answers bad_amount even when the registry is down and there is no token copy", async () => {
    const api = setup({}, {}, {});
    await api.api.routes.refresh();
    api.registry.state.fail = true;
    const { status, body } = await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: WSOL_WRAPPER, amount: "abc" }));
    expect([status, body.error]).toEqual([400, "bad_amount"]);
  });
});

describe("the token list", () => {
  it("carries both sets of strings (each chain shows its own): the wrapper's \"<origin name> (Rome)\" · ro<origin symbol> for Rome and Solana, and the adapter's origin strings for the origin's chain; ETH alike", async () => {
    const api = setup();
    const listed = (await api.get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === FWRAPPER);
    // The wrapper answers "Tether (Rome)" · roUSDT (what Rome and Solana show); the adapter "Tether" · USDT (what the origin's chain shows).
    expect([listed.name, listed.symbol, listed.originName, listed.originSymbol]).toEqual(["Tether (Rome)", "roUSDT", "Tether", "USDT"]);
    expect(api.f.asked).toContain(`${FWRAPPER}:name`);
    expect(api.f.asked).toContain(`${FWRAPPER}:symbol`);
    expect(api.f.asked).toContain(`${ADAPTER}:name`);
    expect(api.f.asked).toContain(`${ADAPTER}:symbol`);
    // ETH: the adapter says "Ether" · ETH on chain, so the Ethereum side shows ETH (never roETH) and Rome and Solana show roETH.
    const eth = (await setup({ logs: [setUp(zeroAddress)], weth: ADAPTER, adapterStrings: ["Ether", "ETH"], wrapperStrings: ["Ether (Rome)", "roETH"] }).get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === FWRAPPER);
    expect([eth.name, eth.symbol, eth.originName, eth.originSymbol]).toEqual(["Ether (Rome)", "roETH", "Ether", "ETH"]);
  });

  // 11-10/11-11: Rome's node answers an upstream failure of its Solana node with the revert's own error code, and the loader read that as "the token is not ours": five of six tokens vanished from the list, silently.
  describe("a read the node fails for a moment (never a silent drop)", () => {
    const said = (): { events: string[]; log: (event: string, fields?: Record<string, unknown>) => void } => {
      const events: string[] = [];
      return { events, log: (event) => void (event.startsWith("foreign list") && events.push(event)) };
    };
    const row = async (api: ReturnType<typeof setup>) => (await api.get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === FWRAPPER);

    it("tries a wrapper's name again before it believes the failure: the chain's own strings, nothing said", async () => {
      const w = said();
      const api = setup({ wrapperFails: 2, wrapperStrings: ["Tether (Rome)", "roUSDT"] }, {}, ON, { log: w.log });
      const t = await row(api);
      expect([t.name, t.symbol, t.originName, t.originSymbol]).toEqual(["Tether (Rome)", "roUSDT", "Tether", "USDT"]);
      expect(w.events).toEqual([]);
    });

    it("keeps a token listed when its wrapper's strings cannot be read: the factory's rule from the origin's strings, said once, and the chain is asked again at the next refresh", async () => {
      const w = said();
      const api = setup({ wrapperFails: Infinity, adapterStrings: ["A very long token name of Tether", "USDTUSDTUSDT"] }, {}, ON, { log: w.log });
      const t = await row(api);
      // "<name cut to 25 bytes> (Rome)" and the origin's symbol cut to 10 bytes, with no "ro" (the current factory's rule).
      expect([t.name, t.symbol, t.originName, t.originSymbol]).toEqual(["A very long token name of (Rome)", "USDTUSDTUS", "A very long token name of Tether", "USDTUSDTUSDT"]);
      expect(w.events).toEqual(["foreign list: wrapper names not read, shown by the factory rule from the origin names"]);
      // The node answers again: the next refresh reads the wrapper's own strings (the stand-in was not kept).
      api.f.wrapperFails = 0;
      api.f.wrapperStrings = ["Tether Long (Rome)", "USDTUSDTUS"];
      await api.api.tokens.refresh();
      const after = await row(api);
      expect([after.name, after.symbol]).toEqual(["Tether Long (Rome)", "USDTUSDTUS"]);
    });

    it("reads the origin's strings from the origin token's own chain when the adapter's cannot be read, said, and asks the adapter again at the next refresh", async () => {
      const w = said();
      const api = setup({ adapterFails: Infinity, originChain: ["Tether", "USDT"] }, {}, ON, { log: w.log });
      const t = await row(api);
      expect([t.name, t.symbol, t.originName, t.originSymbol]).toEqual(["Tether (Rome)", "roUSDT", "Tether", "USDT"]);
      expect(w.events).toEqual(["foreign list: origin names not read from the adapter"]);
      api.f.adapterFails = 0;
      await api.api.tokens.refresh();
      expect(api.f.asked.filter((a) => a === `${ADAPTER}:symbol`).length).toBeGreaterThan(0);
    });

    it("keeps a token listed when the origin's strings cannot be read anywhere: the wrapper's on every side, said, read again at the next refresh", async () => {
      const w = said();
      const api = setup({ adapterFails: Infinity, originChain: "down" }, {}, ON, { log: w.log });
      const t = await row(api);
      expect([t.name, t.symbol]).toEqual(["Tether (Rome)", "roUSDT"]);
      expect(t).not.toHaveProperty("originSymbol");
      expect(w.events).toEqual(["foreign list: origin names not read from the adapter", "foreign list: origin names not read from the origin chain either, shown as the wrapper names"]);
      api.f.adapterFails = 0;
      await api.api.tokens.refresh();
      const after = await row(api);
      expect([after.originName, after.originSymbol]).toEqual(["Tether", "USDT"]);
    });

    it("a refresh that failed is tried again soon (not at the next 150 s tick): the list is whole as soon as the node answers", async () => {
      const w = said();
      const api = setup({ wrapperFails: Infinity, adapterFails: Infinity, originChain: "down" }, {}, ON, { log: w.log, foreignRetryMs: 25 }, false);
      await expect(api.api.tokens.refresh()).rejects.toThrow();
      expect((await row(api))).toBeUndefined();
      api.f.wrapperFails = 0;
      api.f.adapterFails = 0;
      delete api.f.originChain;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const t = await row(api);
      expect([t.name, t.symbol, t.originName, t.originSymbol]).toEqual(["Tether (Rome)", "roUSDT", "Tether", "USDT"]);
    });

    it("ETH is Ether · ETH with no read of the adapter's strings, whatever the node does", async () => {
      const w = said();
      const api = setup({ logs: [setUp(zeroAddress)], weth: ADAPTER, adapterFails: Infinity, wrapperStrings: ["Ether (Rome)", "roETH"] }, {}, ON, { log: w.log });
      const t = await row(api);
      expect([t.name, t.symbol, t.originName, t.originSymbol]).toEqual(["Ether (Rome)", "roETH", "Ether", "ETH"]);
      expect(api.f.asked).not.toContain(`${ADAPTER}:name`);
      expect(api.f.asked).not.toContain(`${ADAPTER}:symbol`);
      expect(w.events).toEqual([]);
    });

    it("a refresh that fails says why (a warning line, never silent) and answers Rome's own tokens, marked stale: every string unread", async () => {
      const w = said();
      const api = setup({ wrapperFails: Infinity, adapterFails: Infinity, originChain: "down" }, {}, ON, { log: w.log }, false);
      await expect(api.api.tokens.refresh()).rejects.toThrow();
      expect(w.events).toContain("foreign list: the refresh failed, the last list stands");
      const { body } = await api.get("/v1/tokens");
      expect(body.stale).toBe(true);
      expect(body.tokens).toHaveLength(2);
    });
  });

  it("lists a token our factory set up, with its origin, mint, wrapper, adapter, the wrapper's name and symbol, the origin's own name and symbol, and both decimals", async () => {
    const api = setup();
    const { body } = await api.get("/v1/tokens");
    expect(body.stale).toBe(false);
    expect(body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL", "roUSDT"]);
    expect(body.tokens[2]).toEqual({
      address: FWRAPPER, mint: NEW_MINT, symbol: "roUSDT", name: "Tether (Rome)", originName: "Tether", originSymbol: "USDT", decimals: 18, addedBy: "rome", adapter: ADAPTER, originNetwork: 0, originToken: ORIGIN, splDecimals: 9,
    });
    // A token born on Solana or Rome has one set of strings: no origin strings.
    expect(body.tokens[1]).not.toHaveProperty("originSymbol");
    // The list is read once, in windows; requests do not read the factory's history.
    await api.get("/v1/tokens");
    expect(api.f.ranges).toEqual([[0, 25_000]]);
  });

  it("lists a token set up deep in the history through a node that refuses a range over 1,000,000 blocks, from the factory's first block", async () => {
    const api = setup({ logs: [setUp(ORIGIN, 1_500_000)], head: 2_500_000 }, {}, { ...ON, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "12000" });
    expect((await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL", "roUSDT"]);
    expect(api.f.ranges[0]).toEqual([12_000, 1_011_999]);
    expect(api.f.ranges).toEqual([[12_000, 1_011_999], [1_012_000, 2_011_999], [2_012_000, 2_500_000]]);
    for (const [from, to] of api.f.ranges) expect(to - from + 1).toBeLessThanOrEqual(1_000_000);
    expect(Math.max(...api.f.ranges.map(([, to]) => to))).toBe(2_500_000);
  });

  it("the window of one eth_getLogs is the proxy's cap of 1,000,000 blocks for a call that names an address, never above", () => {
    expect(LOG_WINDOW).toBe(1_000_000);
  });

  it("each refresh reads only the blocks since the last one, and the facts of a bound adapter once", async () => {
    const api = setup();
    await api.get("/v1/tokens");
    const first = api.f.ranges.length;
    api.f.head = 26_000;
    api.f.logs.push(setUp("0x00000000000000000000000000000000000000e6", 25_500));
    await api.api.tokens.refresh();
    expect(api.f.ranges.slice(first)).toEqual([[25_001, 26_000]]);
    // Both origins read the same adapter in the stub, so its six facts were read once, not once per refresh.
    expect(api.f.asked.filter((a) => a === `${ADAPTER}:mintId`)).toHaveLength(1);
    expect(api.f.asked.filter((a) => a === `${SPL_FACTORY}:isAdapter`).length).toBeGreaterThanOrEqual(3);
  });

  it("a failed load is not retried by requests: they answer Rome's own tokens, marked stale, and the node is asked only by the refresh", async () => {
    const api = setup({ down: true }, {}, ON, {}, false);
    for (let i = 0; i < 3; i++) {
      const { body } = await api.get("/v1/tokens");
      expect(body.tokens).toHaveLength(2);
      expect(body.stale).toBe(true);
    }
    expect(api.f.logCalls).toBe(0);
    await expect(api.api.tokens.refresh()).rejects.toThrow();
    await api.get("/v1/tokens");
    await api.get(OUT({ token: WSOL_WRAPPER, account: EVM_WALLET }));
    expect((await api.get("/v1/tokens")).body.stale).toBe(true);
    const asked = api.f.logCalls;
    // The node comes back: the next refresh lists the token, and the progress it made before failing was kept.
    api.f.down = false;
    await api.api.tokens.refresh();
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(3);
    expect(api.f.logCalls).toBeGreaterThan(asked);
  });

  it("a request never waits on the first scan, nor fails with it: it answers Rome's own tokens, marked stale, whether the scan succeeds or fails", async () => {
    for (const fail of [false, true]) {
      let settle!: () => void;
      const gate = new Promise<void>((resolve, reject) => (settle = fail ? () => reject(new Error("the node did not answer")) : resolve));
      const api = setup({ gate }, {}, ON, {}, false);
      await api.api.routes.refresh();
      const scan = api.api.tokens.refresh().then(() => "done", () => "failed");
      await new Promise((r) => setTimeout(r, 30));
      const answer = await Promise.race([api.get("/v1/tokens"), new Promise<"pending">((r) => setTimeout(() => r("pending"), 300))]);
      expect(answer).not.toBe("pending");
      const { status, body } = answer as Exclude<typeof answer, "pending">;
      expect([status, body.tokens.length, body.stale]).toEqual([200, 2, true]);
      expect(api.f.logCalls).toBe(0);
      settle();
      expect(await scan).toBe(fail ? "failed" : "done");
      const after = (await api.get("/v1/tokens")).body;
      expect([after.tokens.length, after.stale]).toEqual(fail ? [2, true] : [3, false]);
    }
  });

  it("keeps each factory's scan progress apart: a new factory is read from its own first block, below the old one's progress", async () => {
    const redis = fakeRedis();
    const OTHER = "0x00000000000000000000000000000000000000f6";
    const ORIGIN2 = "0x00000000000000000000000000000000000000e7";
    const first = setup({}, {}, ON, { redis });
    expect((await first.get("/v1/tokens")).body.tokens).toHaveLength(3);
    const second = setup({ factory: OTHER, logs: [setUp(ORIGIN2, 20_500)] }, {}, { ...ON, AGGLAYER_SPL_ADAPTER_FACTORY: OTHER, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "20000" }, { redis });
    const { body } = await second.get("/v1/tokens");
    expect(second.f.ranges[0]).toEqual([20_000, 25_000]);
    expect(body.tokens.some((t: { originToken?: string }) => t.originToken === ORIGIN2)).toBe(true);
  });

  it("keeps the last list when a later refresh fails, marked stale", async () => {
    const api = setup();
    await api.get("/v1/tokens");
    api.f.down = true;
    api.f.head = 30_000;
    await expect(api.api.tokens.refresh()).rejects.toThrow();
    const { body } = await api.get("/v1/tokens");
    expect(body.tokens).toHaveLength(3);
    expect(body.stale).toBe(true);
  });

  it("does not list a token the bridge maps to something else, an adapter that is not ours, or ETH", async () => {
    expect((await setup({ mapped: "0x00000000000000000000000000000000000000d9" }).get("/v1/tokens")).body.tokens).toHaveLength(2);
    expect((await setup({ ours: false }).get("/v1/tokens")).body.tokens).toHaveLength(2);
    expect((await setup({ logs: [setUp(zeroAddress)] }).get("/v1/tokens")).body.tokens).toHaveLength(2);
  });

  it("takes the place of a registry entry for the same wrapper", async () => {
    const registry = fakeRegistry({ tokens: [...REGISTRY_TOKENS, { address: FWRAPPER, mintId: NEW_MINT, symbol: "wUSDT", name: "Rome USDT", decimals: 9, kind: "spl_wrapper" }] });
    const listed = (await setup({}, {}, ON, { registry }).get("/v1/tokens")).body.tokens;
    expect(listed.filter((t: { address: string }) => t.address === FWRAPPER)).toMatchObject([{ symbol: "roUSDT", adapter: ADAPTER }]);
    // With the switch off the registry's entry stands, as before.
    expect((await setup({}, {}, {}, { registry }).get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === FWRAPPER).symbol).toBe("wUSDT");
  });

  it("still answers with Rome's own tokens, marked stale, when the factory cannot be read", async () => {
    const down = setup({ down: true });
    const { body } = await down.get("/v1/tokens");
    expect(body.tokens).toHaveLength(2);
    expect(body.stale).toBe(true);
  });

  it("lists ETH when it is set up as SPL and Rome's WETH is its adapter, and reads its balance from the wrapper", async () => {
    const api = setup({ logs: [setUp(zeroAddress)], weth: ADAPTER, wrapperBalance: 2_000_000_000n });
    const listed = (await api.get("/v1/tokens")).body.tokens.find((t: { adapter?: string }) => t.adapter === ADAPTER);
    expect(listed).toMatchObject({ address: FWRAPPER, originNetwork: 0, originToken: zeroAddress, decimals: 18, splDecimals: 9 });
    const { body } = await api.get(`/v1/balances?token=${zeroAddress}&evm=${EVM_WALLET}`);
    expect(body.balances.find((b: { networkId: number | null }) => b.networkId === 7).amount).toBe("2000000000000000000");
    // A claim of ETH names the adapter, which the list carries: Move to my wallet answers by it.
    const move = await api.get(`/v1/route?${new URLSearchParams({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: ADAPTER, amount: String(AMOUNT) })}`);
    expect(move.status).toBe(200);
    // Not Rome's WETH any more: not listed.
    expect((await setup({ logs: [setUp(zeroAddress)], weth: "0x00000000000000000000000000000000000000d9" }).get("/v1/tokens")).body.tokens).toHaveLength(2);
  });

  it("ETH set up as SPL: the inbound quote by the listed wrapper or by the zero address is the coin, names the SPL token received, and takes whole SPL units only", async () => {
    const api = setup({ logs: [setUp(zeroAddress)], weth: ADAPTER, native: 5_000_000_000_000_000_000n });
    for (const token of [FWRAPPER, zeroAddress]) {
      const { status, body } = await api.get(IN({ token }));
      expect(status).toBe(200);
      expect(body.token).toMatchObject({ address: zeroAddress, originNetwork: 0, originToken: zeroAddress });
      expect(body.receives).toMatchObject({ address: FWRAPPER, mint: NEW_MINT });
      const bad = await api.get(IN({ token, amount: String(AMOUNT + 1n) }));
      expect([bad.status, bad.body.error]).toEqual([400, "bad_amount"]);
    }
    // The listed wrapper's balance on Ethereum is the wallet's own coin.
    const { body } = await api.get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}`);
    expect(body.balances.find((b: { networkId: number | null }) => b.networkId === 0).amount).toBe("5000000000000000000");
  });
});

describe("balances", () => {
  it("counts the wrapper at the Rome address and the wallet's own token account in the origin's units", async () => {
    const api = setup({ wrapperBalance: 2_000_000_000n, walletBalance: 3_000_000_000n, originBalance: 9n });
    const { body } = await api.get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(body.token).toEqual({ symbol: "roUSDT", decimals: 18 });
    const at = (holder: string, network: number | null) => body.balances.find((b: { holder: string; networkId: number | null }) => b.holder === holder && b.networkId === network);
    expect(at("evm", 7).amount).toBe("2000000000000000000");
    expect(at("solana-rome", 7)).toMatchObject({ address: SOLANA_ROME_ADDRESS, amount: "2000000000000000000" });
    expect(at("solana", null).amount).toBe("3000000000000000000");
    // On the chain it was born on, the token is the origin itself, already in its own units.
    expect(at("evm", 0).amount).toBe("9");
  });
});

describe("a token the current factory set up shows the origin's own symbol on every side (no \"ro\", the name keeps \" (Rome)\")", () => {
  // The wrapper (the wrapper factory') answers "<origin name> (Rome)" and the origin's own symbol; the adapter answers the origin's strings.
  const NEW = { wrapperStrings: ["Tether (Rome)", "USDT"] as [string, string], wrapperBalance: 2_000_000_000n, walletBalance: 3_000_000_000n };
  const ETH_NEW = { logs: [setUp(zeroAddress)], weth: ADAPTER, adapterStrings: ["Ether", "ETH"] as [string, string], wrapperStrings: ["Ether (Rome)", "ETH"] as [string, string], wrapperBalance: 2_000_000_000n, native: 5_000_000_000_000_000_000n };
  type Held = { holder: string; networkId: number | null; symbol: string };
  const transfer = (o: { coin?: boolean; out?: boolean } = {}) => ({
    id: "00000000-0000-4000-8000-000000000004", direction: o.out ? "out" : "in", originNetwork: o.out ? 7 : 0, destinationNetwork: o.out ? 0 : 7, depositCount: 4, userAddress: EVM_WALLET, recipientAddress: EVM_WALLET,
    ...Object.fromEntries([["tokenOriginNetwork", 0], ["tokenAddress", o.coin ? zeroAddress : ORIGIN]]), amount: String(AMOUNT), sourceTxHash: `0x${"4".repeat(64)}`, toSolanaWallet: false, fromSolanaWallet: false, stages: {}, status: "sent",
    needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0),
  });
  const recordOf = async (api: ReturnType<typeof setup>, row: ReturnType<typeof transfer>) => {
    const store = { get: async () => row } as unknown as TransferStore;
    return (await setup(api.f, {}, ON, { store }).get(`/v1/transfers/${row.id}`)).body.transfer;
  };

  it("lists the name with \" (Rome)\" and the symbol the origin's, both sets equal in symbol; ETH alike", async () => {
    const listed = (await setup(NEW).get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === FWRAPPER);
    expect([listed.name, listed.symbol, listed.originName, listed.originSymbol]).toEqual(["Tether (Rome)", "USDT", "Tether", "USDT"]);
    const eth = (await setup(ETH_NEW).get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === FWRAPPER);
    expect([eth.name, eth.symbol, eth.originName, eth.originSymbol]).toEqual(["Ether (Rome)", "ETH", "Ether", "ETH"]);
  });
  it("balances say USDT (ETH) on Rome, the Solana wallet and the origin's chain", async () => {
    const { body } = await setup(NEW).get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(body.token.symbol).toBe("USDT");
    expect(new Set(body.balances.filter((b: Held) => b.networkId === 7 || b.networkId === 0 || b.networkId === null).map((b: Held) => b.symbol))).toEqual(new Set(["USDT"]));
    const eth = await setup(ETH_NEW).get(`/v1/balances?token=${zeroAddress}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(eth.body.token.symbol).toBe("ETH");
    expect(new Set(eth.body.balances.filter((b: Held) => b.networkId === 7 || b.networkId === 0).map((b: Held) => b.symbol))).toEqual(new Set(["ETH"]));
  });
  it("quotes, step labels and transfer rows say USDT (ETH) on both legs, and what arrives keeps the name with \" (Rome)\"", async () => {
    const api = setup(NEW);
    const into = (await api.get(IN())).body;
    expect([into.token.symbol, into.receives.symbol, into.receives.name]).toEqual(["USDT", "USDT", "Tether (Rome)"]);
    expect((await api.get(OUT())).body.token.symbol).toBe("USDT");
    expect((await api.get(OUT({ solanaWallet: SOLANA_WALLET }))).body.steps.map((x: { label: string }) => x.label)).toContain("Send USDT");
    expect((await recordOf(api, transfer())).token.symbol).toBe("USDT");
    expect((await recordOf(api, transfer())).receives).toEqual({ symbol: "USDT" });
    expect((await recordOf(api, transfer({ out: true }))).token.symbol).toBe("USDT");
    const eth = setup(ETH_NEW);
    expect((await recordOf(eth, transfer({ coin: true }))).token.symbol).toBe("ETH");
    expect((await recordOf(eth, transfer({ coin: true }))).receives).toEqual({ symbol: "ETH" });
    expect((await recordOf(eth, transfer({ coin: true, out: true }))).token.symbol).toBe("ETH");
  });
  it("the legacy rows keep theirs: roSOL (Rome's own, one set of strings) and an earlier factory's roUSDT read as the chain says", async () => {
    const api = setup();
    const symbols = (await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol);
    expect(symbols).toEqual(expect.arrayContaining(["roSOL", "roUSDT"]));
  });
});

describe("each chain shows its own name", () => {
  const ETH_SET = { logs: [setUp(zeroAddress)], weth: ADAPTER, adapterStrings: ["Ether", "ETH"] as [string, string], wrapperStrings: ["Ether (Rome)", "roETH"] as [string, string], wrapperBalance: 2_000_000_000n, native: 5_000_000_000_000_000_000n };
  type Held = { holder: string; networkId: number | null; symbol: string };
  const symbolsOf = (body: { balances: Held[] }) => Object.fromEntries(body.balances.map((b) => [`${b.holder}/${b.networkId}`, b.symbol]));
  /** A deposit into Rome (or, with `out`, a send out of Rome) of the ERC-20 (or, with `coin`, of ETH). */
  const transfer = (o: { coin?: boolean; out?: boolean } = {}) => ({
    id: "00000000-0000-4000-8000-000000000003", direction: o.out ? "out" : "in", originNetwork: o.out ? 7 : 0, destinationNetwork: o.out ? 0 : 7, depositCount: 3, userAddress: EVM_WALLET, recipientAddress: EVM_WALLET,
    ...Object.fromEntries([["tokenOriginNetwork", 0], ["tokenAddress", o.coin ? zeroAddress : ORIGIN]]), amount: String(AMOUNT), sourceTxHash: `0x${"3".repeat(64)}`, toSolanaWallet: false, fromSolanaWallet: false, stages: {}, status: "sent",
    needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0),
  });
  const recordOf = async (api: ReturnType<typeof setup>, row: ReturnType<typeof transfer>) => {
    const store = { get: async () => row } as unknown as TransferStore;
    return (await setup(api.f, {}, ON, { store }).get(`/v1/transfers/${row.id}`)).body.transfer;
  };

  it("balances: the origin's chain says USDT, Rome and the Solana wallet say roUSDT", async () => {
    const { body } = await setup({ wrapperBalance: 2_000_000_000n, walletBalance: 3_000_000_000n }).get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(body.token.symbol).toBe("roUSDT");
    expect(symbolsOf(body)).toMatchObject({ "evm/7": "roUSDT", "solana-rome/7": "roUSDT", "solana/null": "roUSDT", "evm/0": "USDT" });
  });
  it("balances of ETH: the chains say ETH, Rome and the Solana wallet say roETH", async () => {
    const { body } = await setup(ETH_SET).get(`/v1/balances?token=${zeroAddress}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(body.token.symbol).toBe("roETH");
    expect(symbolsOf(body)).toMatchObject({ "evm/7": "roETH", "solana-rome/7": "roETH", "evm/0": "ETH" });
    // By the listed wrapper it is the same, and the Solana wallet's token account (the SPL) says roETH.
    expect(symbolsOf((await setup(ETH_SET).get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`)).body)).toMatchObject({ "evm/7": "roETH", "solana/null": "roETH", "evm/0": "ETH" });
  });
  it("quotes: into Rome the source leg says USDT and what arrives says roUSDT; out of Rome the source leg is the held roUSDT; ETH alike", async () => {
    const api = setup();
    const into = (await api.get(IN())).body;
    expect([into.token.symbol, into.receives.symbol, into.receives.name]).toEqual(["USDT", "roUSDT", "Tether (Rome)"]);
    expect((await api.get(OUT())).body.token.symbol).toBe("roUSDT");
    const eth = setup(ETH_SET);
    const ethIn = (await eth.get(IN(Object.fromEntries([["token", zeroAddress]])))).body;
    expect([ethIn.token.symbol, ethIn.receives.symbol]).toEqual(["ETH", "roETH"]);
    expect((await eth.get(OUT())).body.token.symbol).toBe("roETH");
  });
  it("step labels: the origin's chain signs 'Send USDT'; Rome signs the roUSDT labels", async () => {
    const api = setup();
    const into = (await api.get(IN({ account: EVM_WALLET }))).body;
    expect(into.steps.map((x: { label: string }) => x.label).join(" | ")).toMatch(/USDT/);
    expect(into.steps.map((x: { label: string }) => x.label).join(" | ")).not.toMatch(/roUSDT/);
    const out = (await api.get(OUT({ solanaWallet: SOLANA_WALLET }))).body;
    expect(out.steps.map((x: { label: string }) => x.label)).toContain("Send roUSDT");
  });
  it("transfer rows: named as the source chain calls it, in the origin's units (a deposit says USDT, a send out of Rome says roUSDT, ETH in says ETH and ETH out says roETH)", async () => {
    const a = setup();
    expect((await recordOf(a, transfer())).token).toMatchObject({ symbol: "USDT", decimals: 18 });
    expect((await recordOf(a, transfer({ out: true }))).token).toMatchObject({ symbol: "roUSDT", decimals: 18 });
    const eth = setup(ETH_SET);
    expect((await recordOf(eth, transfer({ coin: true }))).token.symbol).toBe("ETH");
    expect((await recordOf(eth, transfer({ coin: true, out: true }))).token.symbol).toBe("roETH");
  });
  it("transfer rows say where the amount lands (receives): into Rome the ro name, out of Rome the origin's own; one set of strings says nothing more (ETH alike)", async () => {
    const a = setup();
    expect((await recordOf(a, transfer())).receives).toEqual({ symbol: "roUSDT" });
    expect((await recordOf(a, transfer({ out: true }))).receives).toEqual({ symbol: "USDT" });
    const eth = setup(ETH_SET);
    expect((await recordOf(eth, transfer({ coin: true }))).receives).toEqual({ symbol: "roETH" });
    expect((await recordOf(eth, transfer({ coin: true, out: true }))).receives).toEqual({ symbol: "ETH" });
    const link = setup({ adapterStrings: ["ChainLink Token", "LINK"], wrapperStrings: ["ChainLink Token", "LINK"] });
    const row = await recordOf(link, transfer());
    expect(row.receives?.symbol ?? row.token.symbol).toBe("LINK");
  });
  it("legacy LINK (its v1 wrapper's strings equal its adapter's on chain) is named LINK on every side, as it was", async () => {
    const api = setup({ adapterStrings: ["ChainLink Token", "LINK"], wrapperStrings: ["ChainLink Token", "LINK"] });
    const { body } = await api.get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(new Set(body.balances.filter((b: Held) => b.networkId === 7 || b.networkId === 0 || b.networkId === null).map((b: Held) => b.symbol))).toEqual(new Set(["LINK"]));
    expect((await api.get(IN())).body.token.symbol).toBe("LINK");
    expect((await api.get(OUT())).body.token.symbol).toBe("LINK");
  });
  it("a token with one set of strings (roSOL, born on Rome) is named the same on every side", async () => {
    const api = setup();
    const { body } = await api.get(`/v1/balances?token=${WSOL_WRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`);
    expect(new Set(body.balances.filter((b: Held) => b.networkId !== 9 && b.networkId !== 11).map((b: Held) => b.symbol))).toEqual(new Set(["roSOL"]));
    const listed = (await api.get("/v1/tokens")).body.tokens.find((t: { address: string }) => t.address === WSOL_WRAPPER);
    expect(listed).not.toHaveProperty("originSymbol");
  });
});

describe("out", () => {
  it("a Solana wallet: the fund move, the two grants (the wrapper approves the adapter), then bridgeAsset of the adapter, each one atomic call", async () => {
    const api = setup();
    const { body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(ids(body.steps)).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    const [fund, g1, g2, send] = body.steps;
    expect(fund).toMatchObject({ kind: "solana-instructions", params: { op: "fund-move", mint: NEW_MINT, amount: "1500000000" }, skipIf: { read: "evm-call", to: FWRAPPER, atLeast: "1500000000" } });
    expect(decode(helperAbi, g1.data)).toMatchObject({ functionName: "approve_spl", args: [FWRAPPER, MAX_U64, expect.any(String)] });
    expect(g2).toMatchObject({ kind: "rome-call-from-solana", to: FWRAPPER, oneTime: true, skipIf: { atLeast: "1500000000" } });
    expect(decode(erc20Abi, g2.data)).toMatchObject({ functionName: "approve", args: [ADAPTER, maxUint256] });
    expect(decode(erc20Abi, g2.skipIf.data)).toMatchObject({ functionName: "allowance", args: [SOLANA_ROME_ADDRESS, ADAPTER] });
    expect(send).toMatchObject({ kind: "rome-call-from-solana", to: ROME_BRIDGE, relayOnRefusal: false });
    expect(decode(bridgeAbi, send.data)).toMatchObject({ functionName: "bridgeAsset", args: [0, RECIPIENT, AMOUNT, ADAPTER, false, "0x"] });
  });

  it("skips what stands: the held SPL and both grants leave the send alone", async () => {
    const api = setup({ wrapperBalance: 2_000_000_000n, adapterAllowance: 2_000_000_000n }, { splAllowance: 2_000_000_000n });
    expect(ids((await api.get(OUT({ solanaWallet: SOLANA_WALLET }))).body.steps)).toEqual(["send"]);
    // The grant checks count SPL units, not the origin's.
    const short = setup({ wrapperBalance: 2_000_000_000n, adapterAllowance: 1_000_000_000n }, { splAllowance: 1_000_000_000n });
    expect(ids((await short.get(OUT({ solanaWallet: SOLANA_WALLET }))).body.steps)).toEqual(["grant-token", "grant-bridge", "send"]);
  });

  it("an EVM wallet on Rome: wrapper.approve(adapter) once, then bridgeAsset of the adapter", async () => {
    const api = setup({}, { splAllowance: 2_000_000_000n });
    const { body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(ids(body.steps)).toEqual(["grant-bridge", "send"]);
    expect(body.steps.map((s: { kind: string }) => s.kind)).toEqual(["evm-tx", "evm-tx"]);
    expect(decode(erc20Abi, body.steps[0].data)).toMatchObject({ args: [ADAPTER, maxUint256] });
    expect(decode(bridgeAbi, body.steps[1].data).args).toEqual([0, RECIPIENT, AMOUNT, ADAPTER, false, "0x"]);
  });

  it("prices the adapter, born on Ethereum, and names that origin", async () => {
    const api = setup();
    const { body } = await api.get(OUT());
    expect(body.token).toEqual({ address: FWRAPPER, symbol: "roUSDT", decimals: 18, originNetwork: 0, originToken: ORIGIN });
    expect(api.aggkit.state.bridge[0]).toMatchObject({ tokenAddress: ADAPTER });
    expect(api.aggkit.state.claim[0]).toMatchObject({ originNetwork: 0, originTokenAddress: ORIGIN });
  });

  it("refuses an amount the adapter would refuse: not a whole SPL unit, or more than a token account holds", async () => {
    const api = setup();
    for (const amount of [String(AMOUNT + 1n), String(SCALE - 1n), String((2n ** 64n) * SCALE)]) {
      const { status, body } = await api.get(OUT({ amount, account: EVM_WALLET }));
      expect([status, body.error]).toEqual([400, "bad_amount"]);
    }
    expect((await api.get(OUT({ amount: String(SCALE), account: EVM_WALLET }))).status).toBe(200);
    expect((await api.get(OUT({ amount: String(AMOUNT + 1n) }))).body.message).toBe("roUSDT can be sent in steps of 0.000000001 only.");
  });
});

describe("in", () => {
  it("is built on the source chain as before and names the SPL token the receiver gets", async () => {
    const api = setup();
    const { body } = await api.get(IN());
    expect(body.token).toMatchObject({ address: ORIGIN.toLowerCase(), originNetwork: 0, originToken: ORIGIN });
    expect(body.receives).toEqual({ symbol: "roUSDT", name: "Tether (Rome)", mint: NEW_MINT, address: FWRAPPER });
    expect(ids(body.steps)).toEqual(["grant-bridge", "send"]);
    expect(decode(bridgeAbi, body.steps[1].data).args).toEqual([7, RECIPIENT, AMOUNT, ORIGIN, true, "0x"]);
    expect(ETH_BRIDGE).toBe(body.steps[1].to);
  });

  it("answers bad_amount for an amount that is not a whole number of SPL units, as the out quote does", async () => {
    const api = setup();
    for (const amount of [String(AMOUNT + 1n), String(SCALE - 1n)]) {
      const { status, body } = await api.get(IN({ amount }));
      expect([status, body.error]).toEqual([400, "bad_amount"]);
    }
    expect((await api.get(IN({ amount: String(SCALE) }))).status).toBe(200);
  });
});

describe("the quote says what arrives", () => {
  it("in: the exact amount that arrives on Solana and nothing left over, for a whole number of Solana units", async () => {
    const { body } = await setup().get(IN());
    expect(body.arrives).toEqual({ amount: String(AMOUNT), remainder: "0" });
  });
  it("out: the exact amount that arrives on the EVM chain, the same", async () => {
    const { body } = await setup().get(OUT());
    expect(body.arrives).toEqual({ amount: String(AMOUNT), remainder: "0" });
  });
  it("keeps refusing a send that is not whole Solana units, in either direction, with the step in the line", async () => {
    const api = setup();
    // Each side its own strings: into Rome the amount is typed on the origin's chain (USDT), out of Rome it is the held token (roUSDT).
    for (const [url, symbol] of [[IN, "USDT"], [OUT, "roUSDT"]] as const) {
      const { status, body } = await api.get(url({ amount: String(AMOUNT + 1n) }));
      expect([status, body.error, body.message]).toEqual([400, "bad_amount", `${symbol} can be sent in steps of 0.000000001 only.`]);
    }
  });
  it("follows an owner setup with fewer places than min(d, 9): 18 of 6 steps in 0.000001", async () => {
    const api = setup({ splDecimals: 6 });
    const ok = (10n ** 12n) * 3n;
    expect((await api.get(IN({ amount: String(ok) }))).body.arrives).toEqual({ amount: String(ok), remainder: "0" });
    const refused = await api.get(IN({ amount: String(ok + 1n) }));
    expect([refused.status, refused.body.message]).toEqual([400, "USDT can be sent in steps of 0.000001 only."]);
  });
  it("says nothing of it for a token that keeps its places, and for a token Rome has not set up (no Solana amount is promised)", async () => {
    const six = await setup({ splDecimals: 18 }).get(IN({ amount: "25000000" }));
    expect(six.status).toBe(200);
    expect(six.body.arrives).toBeUndefined();
    const unknown = await setup().get(IN({ token: "0x00000000000000000000000000000000000000e6", amount: String(AMOUNT + 1n), originNetwork: "0", originToken: "0x00000000000000000000000000000000000000e6" }));
    expect(unknown.body.arrives).toBeUndefined();
  });
});

describe("a token claimed before it was set up", () => {
  const MOVE = (over: Record<string, string> = {}) => ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: FWRAPPER, amount: String(AMOUNT), ...over });

  it("Move to my wallet gets a migrate step first, and only when the default ERC-20 is what is held", async () => {
    const api = setup({ legacyBalance: AMOUNT });
    const { body } = await api.get(MOVE());
    expect(ids(body.steps)).toEqual(["migrate-legacy", "move-to-wallet"]);
    // A flow resumed after the migrate landed does not sign it again: it is skipped once the wrapper holds what the move needs.
    expect(body.steps[0]).toMatchObject({ kind: "rome-call-from-solana", to: ROME_BRIDGE, relayOnRefusal: false, skipIf: { read: "evm-call", to: FWRAPPER, atLeast: "1500000000" } });
    expect(decode(erc20Abi, body.steps[0].skipIf.data)).toMatchObject({ functionName: "balanceOf", args: [SOLANA_ROME_ADDRESS] });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "migrateLegacyToken", args: [LEGACY, AMOUNT, "0x"] });
    expect(decode(helperAbi, body.steps[1].data)).toMatchObject({ functionName: "transfer_spl_to_signer", args: [1_500_000_000n, expect.any(String)] });
    expect(body.steps[1].to).toBe(HELPER_ADDRESS);
    // SPL already in the wrapper: nothing to migrate. Part of it: only the rest.
    expect(ids((await setup({ wrapperBalance: 2_000_000_000n, legacyBalance: AMOUNT }).get(MOVE())).body.steps)).toEqual(["move-to-wallet"]);
    const part = (await setup({ wrapperBalance: 1_000_000_000n, legacyBalance: AMOUNT }).get(MOVE())).body.steps[0];
    expect(decode(bridgeAbi, part.data).args).toEqual([LEGACY, 500_000_000n * SCALE, "0x"]);
  });

  it("moves a claim of 100 tokens at 18 decimals, and still refuses an amount a token account cannot hold", async () => {
    const hundred = 100n * 10n ** 18n;
    const api = setup({ wrapperBalance: 100_000_000_000n });
    const { status, body } = await api.get(MOVE({ amount: String(hundred) }));
    expect(status).toBe(200);
    expect(decode(helperAbi, body.steps.at(-1).data).args[0]).toBe(100_000_000_000n);
    expect((await api.get(MOVE({ amount: String(2n ** 64n * SCALE) }))).body.error).toBe("bad_amount");
    expect((await api.get(MOVE({ amount: "9".repeat(79) }))).body.error).toBe("bad_amount");
    // Any other token keeps the 20-digit limit.
    expect((await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: WSOL_WRAPPER, amount: "9".repeat(21) }))).body.error).toBe("bad_amount");
  });

  it("answers by the adapter's address too, creates the wallet's token account before the move, and refuses what is not held", async () => {
    const api = setup({ legacyBalance: AMOUNT }, { tokenAccountExists: false });
    expect(ids((await api.get(MOVE({ token: ADAPTER }))).body.steps)).toEqual(["migrate-legacy", "create-token-account", "move-to-wallet"]);
    for (const held of [{ legacyBalance: "none" as const }, { legacyBalance: AMOUNT - SCALE }]) {
      const { status, body } = await setup(held).get(MOVE());
      expect([status, body.error]).toEqual([409, "not_in_account"]);
    }
  });

  it("says what is in the account in the token's units, and never 'Only 0'", async () => {
    // Nothing held at all: a plain statement, no zero.
    const none = await setup({ legacyBalance: "none" }).get(MOVE());
    expect([none.status, none.body.error, none.body.message]).toEqual([409, "not_in_account", "There is nothing in your account to move."]);
    // Part of it: the amount as the person knows it, 1.499999999 USDT, not 1499999999000000000.
    const part = await setup({ legacyBalance: AMOUNT - SCALE }).get(MOVE());
    expect([part.status, part.body.error, part.body.message]).toEqual([409, "not_in_account", "Only 1.499999999 roUSDT is in your account to move."]);
    // The page words it from the fields: the symbol, the amount in base units and the places.
    expect(part.body).toMatchObject({ sym: "roUSDT", held: (AMOUNT - SCALE).toString(), decimals: expect.any(Number) });
    expect(none.body).toMatchObject({ sym: "roUSDT" });
  });

  it("a deposit claimed on Rome while the record is still ready_to_claim offers no Move (the account may hold other tokens of the same kind); a row the worker has recorded as claimed is offered the Move, or is already in the wallet", async () => {
    const row = {
      id: "00000000-0000-4000-8000-000000000003", direction: "in", originNetwork: 0, destinationNetwork: 7, depositCount: 3, userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS,
      tokenOriginNetwork: 0, tokenAddress: ORIGIN, amount: String(AMOUNT), sourceTxHash: `0x${"3".repeat(64)}`, toSolanaWallet: true, fromSolanaWallet: false, stages: {}, status: "ready_to_claim",
      needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0),
    };
    const storeOf = (status: string) => ({ get: async () => ({ ...row, status }) }) as unknown as TransferStore;
    const url = `/v1/transfers/${row.id}/claim?solanaWallet=${SOLANA_WALLET}`;
    // Receive on and Receive off: the chain shows the claim, the record does not yet. The account holds the amount (or more) of the token, whatever the claim did: no Move, from any page.
    for (const env of [{ ...ON, ...RECEIVE_ENV }, { ...ON }]) {
      for (const wrapperBalance of [0n, 1_500_000_000n, 9_000_000_000n]) {
        const r = await setup({ wrapperBalance }, { claimedOnChain: true }, env, { store: storeOf("ready_to_claim") }).get(url);
        expect([r.status, r.body.steps, r.body.state, r.body.message]).toEqual([200, [], "recording", "In your wallet."]);
      }
    }
    // Recorded as claimed: nothing left in the account means it is already in the wallet; tokens still in the account (the claim went through, the move did not): the move is what is left.
    const landed = await setup({}, { claimedOnChain: true }, { ...ON, ...RECEIVE_ENV }, { store: storeOf("claimed") }).get(url);
    expect([landed.status, landed.body.steps, landed.body.message]).toEqual([200, [], "This transfer is already in your wallet."]);
    const waiting = await setup({ wrapperBalance: 1_500_000_000n }, { claimedOnChain: true }, { ...ON, ...RECEIVE_ENV }, { store: storeOf("claimed") }).get(url);
    expect([waiting.status, waiting.body.steps.map((s: { id: string }) => s.id)]).toEqual([200, ["move-to-wallet"]]);
  });

  it("moves the whole SPL units of an amount a claim cut down, and refuses one below a unit", async () => {
    const api = setup({ wrapperBalance: 1_500_000_000n });
    expect(decode(helperAbi, (await api.get(MOVE({ amount: String(AMOUNT + 5n) }))).body.steps.at(-1).data).args[0]).toBe(1_500_000_000n);
    expect((await api.get(MOVE({ amount: "5" }))).body.error).toBe("bad_amount");
  });

  it("an EVM wallet gets an update route: migrate alone, in whole units, and nothing to sign when none is held", async () => {
    const UPDATE = (over: Record<string, string> = {}) => ROUTE({ kind: "update", account: EVM_WALLET, token: FWRAPPER, ...over });
    const held = await setup({ legacyBalance: AMOUNT + 5n }).get(UPDATE());
    expect(held.body).toMatchObject({ kind: "update", steps: [{ id: "migrate-legacy", kind: "evm-tx", to: ROME_BRIDGE, label: "Update your roUSDT" }] });
    expect(decode(bridgeAbi, held.body.steps[0].data).args).toEqual([LEGACY, AMOUNT, "0x"]);
    expect((await setup({ legacyBalance: 5n }).get(UPDATE())).body.steps).toEqual([]);
    expect((await setup({ legacyBalance: "none" }).get(UPDATE())).body.steps).toEqual([]);
    expect((await setup().get(UPDATE({ account: "", solanaWallet: SOLANA_WALLET }))).body.error).toBe("bad_wallet");
    expect((await setup().get(UPDATE({ token: WSOL_WRAPPER }))).body.error).toBe("unknown_token");
  });
});

describe("a token set up after the last refresh", () => {
  afterEach(() => vi.useRealTimers());
  const MOVE = (over: Record<string, string> = {}) => ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, token: FWRAPPER, amount: String(AMOUNT), ...over });
  const UPDATE = (over: Record<string, string> = {}) => ROUTE({ kind: "update", account: EVM_WALLET, token: FWRAPPER, ...over });
  const BALANCES = `/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}`;
  /** The list was refreshed with nothing set up; then the worker sets the token up (a SetUp event past the saved scan position). */
  async function beforeAndAfter(over: Partial<Foreign> = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_800_000_000_000);
    const api = setup({ logs: [], ...over });
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(2);
    api.f.head = 26_000;
    api.f.logs.push(setUp(ORIGIN, 25_500));
    const ranges = api.f.ranges.length;
    return { ...api, ranges, next: () => api.f.ranges.slice(ranges) };
  }

  it("is found by the very next balances request, reading only the blocks since the last refresh", async () => {
    const api = await beforeAndAfter({ wrapperBalance: 2_000_000_000n });
    const { status, body } = await api.get(BALANCES);
    expect(status).toBe(200);
    expect(body.token).toEqual({ symbol: "roUSDT", decimals: 18 });
    expect(body.balances.find((b: { holder: string; networkId: number | null }) => b.holder === "evm" && b.networkId === 7).amount).toBe("2000000000000000000");
    expect(api.next()).toEqual([[25_001, 26_000]]);
    expect((await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL", "roUSDT"]);
  });

  it("is found by the very next Update request", async () => {
    const api = await beforeAndAfter({ legacyBalance: AMOUNT });
    const { status, body } = await api.get(UPDATE());
    expect([status, ids(body.steps)]).toEqual([200, ["migrate-legacy"]]);
    expect(api.next()).toEqual([[25_001, 26_000]]);
  });

  it("is found by the very next Move request, as the adapter's token (migrate first)", async () => {
    const api = await beforeAndAfter({ legacyBalance: AMOUNT });
    const { status, body } = await api.get(MOVE());
    expect([status, ids(body.steps)]).toEqual([200, ["migrate-legacy", "move-to-wallet"]]);
    expect(api.next()).toEqual([[25_001, 26_000]]);
  });

  it("repeated unknown tokens read the chain once per 10 seconds, however many ask at once", async () => {
    const api = await beforeAndAfter();
    const UNKNOWN = "0x00000000000000000000000000000000000000c9";
    const ask = () => api.get(`/v1/balances?token=${UNKNOWN}&evm=${EVM_WALLET}`);
    expect((await Promise.all(Array.from({ length: 8 }, ask))).map((r) => r.body.error)).toEqual(Array(8).fill("unknown_token"));
    const calls = api.f.logCalls;
    expect(api.next()).toEqual([[25_001, 26_000]]);
    for (let i = 0; i < 5; i++) expect((await ask()).body.error).toBe("unknown_token");
    expect(api.f.logCalls).toBe(calls);
    // Ten seconds on, one more look: the chain has moved, so it reads the new blocks only, once.
    vi.setSystemTime(1_800_000_000_000 + 10_000);
    api.f.head = 26_500;
    await Promise.all(Array.from({ length: 4 }, ask));
    expect(api.next()).toEqual([[25_001, 26_000], [26_001, 26_500]]);
  });

  it("a token that is not set up is still unknown after the catch-up, for Move and Update too", async () => {
    const api = await beforeAndAfter({ mapped: "0x00000000000000000000000000000000000000d9" });
    expect((await api.get(BALANCES)).body.error).toBe("unknown_token");
    expect(api.next()).toEqual([[25_001, 26_000]]);
  });

  it("keeps the last good list when the catch-up fails, and the request answers unknown_token", async () => {
    const api = await beforeAndAfter();
    api.f.logsDown = true;
    expect((await api.get(BALANCES)).body.error).toBe("unknown_token");
    const list = (await api.get("/v1/tokens")).body;
    expect([list.tokens.length, list.stale]).toEqual([2, true]);
    // The background refresh brings it back, from the position the failed read left.
    api.f.logsDown = false;
    await api.api.tokens.refresh();
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(3);
  });

  it("a node that does not answer the block number refuses the catch-up before it touches the list", async () => {
    const api = await beforeAndAfter();
    api.f.down = true;
    expect((await api.get(BALANCES)).body.error).toBe("unknown_token");
    expect((await api.get("/v1/tokens")).body).toMatchObject({ stale: false });
  });

  it("never runs a full history scan for a request: with no copy yet, or no saved scan position, the catch-up does not read the chain", async () => {
    // No copy yet (the first scan has not finished): the request answers at once, and the node is not asked.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_800_000_000_000);
    const cold = setup({}, {}, ON, {}, false);
    expect((await cold.get(BALANCES)).body.error).toBe("unknown_token");
    expect(cold.f.logCalls).toBe(0);
    // A copy but no saved position (the scan key is gone): the loader refuses rather than scan from the factory's first block.
    const redis = fakeRedis();
    const warm = setup({ logs: [] }, {}, ON, { redis });
    await warm.get("/v1/tokens");
    for (const k of [...redis.data.keys()]) if (k.includes("foreign-scan")) redis.data.delete(k);
    const asked = warm.f.logCalls;
    vi.setSystemTime(1_800_000_000_000 + 60_000);
    const reads = warm.f.asked.length;
    expect((await warm.get(BALANCES)).body.error).toBe("unknown_token");
    expect(warm.f.logCalls).toBe(asked);
    // Refused, so nothing is read of the factory or the bridge, and the list is not marked stale.
    expect(warm.f.asked.length).toBe(reads);
    expect((await warm.get("/v1/tokens")).body.stale).toBe(false);
  });

  it("a gap of more than one batch of windows is left to the background refresh: nothing is read but the block number, and the list is not marked stale", async () => {
    const api = await beforeAndAfter();
    api.f.head = 25_000 + 6 * LOG_WINDOW + 5; // more than the six windows of one batch
    const reads = api.f.asked.length;
    expect((await api.get(BALANCES)).body.error).toBe("unknown_token");
    expect(api.next()).toEqual([]);
    expect(api.f.asked.length).toBe(reads);
    expect((await api.get("/v1/tokens")).body.stale).toBe(false);
  });

  /** Holds the chain's block number until `release`. */
  const hold = (f: Foreign) => {
    let release = () => undefined as void;
    f.gate = new Promise<void>((resolve) => (release = resolve));
    return release;
  };

  it("a request never joins the background refresh: while it runs (a full scan, say) the request answers at once from the copy", async () => {
    const api = await beforeAndAfter();
    const release = hold(api.f);
    const background = api.api.tokens.refresh();
    let done = false;
    const answer = api.get(BALANCES).then((r) => ((done = true), r));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(done).toBe(true);
    expect((await answer).body.error).toBe("unknown_token");
    release();
    await background;
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(3);
  });

  it("a request waits for a catch-up only a moment: a slow chain does not hold it, and the catch-up finishes for the next one", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_800_000_000_000);
    const api = setup({ logs: [] });
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(2);
    api.f.head = 26_000;
    api.f.logs.push(setUp(ORIGIN, 25_500));
    const release = hold(api.f);
    let answer: { body: { error?: string } } | null = null;
    const first = api.get(BALANCES).then((r) => (answer = r));
    for (let i = 0; i < 6 && !answer; i++) await vi.advanceTimersByTimeAsync(500);
    expect((answer as { body: { error?: string } } | null)?.body.error).toBe("unknown_token");
    await first;
    release();
    await vi.advanceTimersByTimeAsync(100);
    // The catch-up finished on its own: the token is on the list now, found by the next request without another read.
    const calls = api.f.logCalls;
    expect((await api.get(BALANCES)).body.token).toEqual({ symbol: "roUSDT", decimals: 18 });
    expect(api.f.logCalls).toBe(calls);
  });

  it("the 10 seconds count from the end of a catch-up, not its start", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_800_000_000_000);
    const api = setup({ logs: [] });
    await api.get("/v1/tokens");
    api.f.head = 26_000;
    const UNKNOWN = "0x00000000000000000000000000000000000000c9";
    const ask = () => api.get(`/v1/balances?token=${UNKNOWN}&evm=${EVM_WALLET}`);
    const release = hold(api.f);
    const first = ask();
    await vi.advanceTimersByTimeAsync(2_000);
    await first;
    // The catch-up takes 12 seconds on a slow chain, then ends.
    await vi.advanceTimersByTimeAsync(12_000);
    release();
    await vi.advanceTimersByTimeAsync(100);
    const ranges = api.f.ranges.length;
    api.f.head = 27_000;
    expect((await ask()).body.error).toBe("unknown_token");
    expect(api.f.ranges.length).toBe(ranges);
    // Ten seconds after it ended, the next one runs.
    await vi.advanceTimersByTimeAsync(10_000);
    await ask();
    expect(api.f.ranges.length).toBe(ranges + 1);
  });

  it("with no factory set, an unknown token answers at once and the chain is never read", async () => {
    const api = setup({}, {}, {});
    expect((await api.get(BALANCES)).body.error).toBe("unknown_token");
    expect(api.f.logCalls).toBe(0);
  });
});

// Receive of a foreign token: the deposit's amount is in the origin's units, the move is in SPL units.
describe("Receive of a foreign token set up as SPL", () => {
  const CLAIM = `0x${"ab".repeat(100)}` as Hex;
  const receive = async (api: ReturnType<typeof setup>, over: { amount?: bigint; originToken?: string } = {}) => {
    await api.get("/v1/tokens"); // the route facts and the token list are warm
    return api.api.routes.receive({ originNetwork: 0, originToken: over.originToken ?? ORIGIN, claim: CLAIM, amount: over.amount ?? AMOUNT, solanaWallet: SOLANA_WALLET });
  };
  const RECEIVE_ON = { ...ON, ...RECEIVE_ENV };
  const move = (plan: Awaited<ReturnType<typeof receive>>) => plan.steps[0]!.receive!.parts.find((p) => p.op === "rome-call" && p.role === "move") as { data: Hex; accounts: { pubkey: string }[] };

  it("moves the SPL units of the origin's amount (1.5 tokens of 18 decimals are 1,500,000,000 units of 9), of the adapter's mint", async () => {
    const plan = await receive(setup({}, { tokenAccountExists: false }, RECEIVE_ON));
    expect(plan.steps.map((s) => s.id)).toEqual(["receive"]);
    expect(plan.steps[0]!.label).toBe("Claim roUSDT on Solana");
    expect(plan.steps[0]!.receive!.parts.map((p) => (p.op === "rome-call" ? p.role : p.op))).toEqual(["create-token-account", "claim", "move"]);
    const m = move(plan);
    expect(decode(helperAbi, m.data)).toMatchObject({ functionName: "transfer_spl_to_signer", args: [1_500_000_000n, pubkeyToBytes32(NEW_MINT)] });
    expect(m.accounts.map((a) => a.pubkey)).toContain(NEW_MINT);
    // The fallback's move is the same amount, in SPL units.
    expect(decode(helperAbi, plan.fallback.at(-1)!.data as Hex).args[0]).toBe(1_500_000_000n);
  });

  it("moves only the whole SPL units of an amount the claim cut down, and refuses one below a unit", async () => {
    const api = setup({}, {}, RECEIVE_ON);
    expect(decode(helperAbi, move(await receive(api, { amount: AMOUNT + 999_999_999n })).data).args[0]).toBe(1_500_000_000n);
    await expect(receive(api, { amount: SCALE - 1n })).rejects.toMatchObject({ status: 400, code: "bad_amount", message: "This amount is too small to arrive on Solana." });
  });

  it("a token Rome has not set up (a different origin token) is 409 token_not_set_up", async () => {
    await expect(receive(setup({}, {}, RECEIVE_ON), { originToken: "0x00000000000000000000000000000000000000e6" })).rejects.toMatchObject({ status: 409, code: "token_not_set_up" });
  });
});

// A token set up as SPL whose origin is the source chain's own coin is that coin there. OKB is X Layer's coin and is born on Ethereum, so a Solana user's "OKB (Rome)" is
// the coin on X Layer: the zero address, sent as value. ETH set up as SPL is X Layer's WETH token, which the bridge burns.
describe("a set-up token whose origin is the source chain's own coin", () => {
  const OKB_L1 = "0x00000000000000000000000000000000000000c9";
  const xlayer = (over: Partial<Foreign>, gas: string = OKB_L1) =>
    setup(over, { coins: { 39: { gasNetwork: 0, gasAddress: gas, weth: XL_WETH } } }, { ...ON, ...multiChainEnv(XLAYER_ENV) }, { registry: fakeRegistry() });

  it("OKB from X Layer is the coin: the zero address, value = the amount, no approval, named by its origin; the SPL token received is named", async () => {
    const api = xlayer({ logs: [setUp(OKB_L1)], native: 5n * AMOUNT });
    const { status, body } = await api.get(IN({ token: FWRAPPER, source: "39" }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: zeroAddress, originNetwork: 0, originToken: OKB_L1 });
    expect(body.receives).toMatchObject({ address: FWRAPPER, mint: NEW_MINT });
    expect(ids(body.steps)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: 39, to: XL_BRIDGE, value: String(AMOUNT), label: "Send OKB" });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [7, RECIPIENT, AMOUNT, zeroAddress, false, "0x"] });
    // The claim is priced for the origin; the token is never looked up as a bridge copy on X Layer, which would answer zero for a gas token.
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 0, originTokenAddress: OKB_L1 }]);
    expect(api.chain.calls.some((c) => c.fn === "getTokenWrappedAddress" && c.networkId === 39)).toBe(false);
  });

  it("OKB's balance on X Layer is the wallet's own coin, and on Ethereum the OKB token itself", async () => {
    const api = xlayer({ logs: [setUp(ORIGIN)], native: 7n * AMOUNT, originBalance: 3n }, ORIGIN);
    const { body } = await api.get(`/v1/balances?token=${FWRAPPER}&evm=${EVM_WALLET}`);
    expect(body.balances.find((b: { networkId: number | null }) => b.networkId === 39).amount).toBe(String(7n * AMOUNT));
    expect(body.balances.find((b: { networkId: number | null }) => b.networkId === 0).amount).toBe("3");
  });

  it("ETH set up as SPL from X Layer is its WETH token: burned, nothing to approve", async () => {
    const api = xlayer({ logs: [setUp(zeroAddress)], weth: ADAPTER });
    const { status, body } = await api.get(IN({ token: FWRAPPER, source: "39" }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: XL_WETH, originNetwork: 0, originToken: zeroAddress });
    expect(ids(body.steps)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: 39, value: "0" });
    expect(decode(bridgeAbi, body.steps[0].data).args).toEqual([7, RECIPIENT, AMOUNT, XL_WETH, false, "0x"]);
    // Listed on X Layer at its WETH token, and its balance is read there.
    expect(api.chain.calls.some((c) => c.fn === "allowance" && c.networkId === 39)).toBe(false);
  });

  it("a token born on Ethereum that is not the coin is still the bridge's copy on X Layer, as before", async () => {
    const api = xlayer({ logs: [setUp(ORIGIN)] });
    const copy = "0x00000000000000000000000000000000000000c8";
    api.chain.world.wrappedOnSource = copy;
    const { body } = await api.get(IN({ token: FWRAPPER, source: "39" }));
    expect(body.token).toMatchObject({ address: copy, originNetwork: 0, originToken: ORIGIN });
    expect(ids(body.steps)).toEqual(["send"]);
  });
});
