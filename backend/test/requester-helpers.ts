// A stub Rome chain for the factory (owner, open setup, fees, what is mapped or pending), its adapters, the bridge's first claims and the factory's Begun and SetUp events. Nothing is live.
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { parseAbi, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, zeroAddress, type Abi, type Hex } from "viem";
import { ROME_BRIDGE, fakeRegistry, makeApi } from "./api-helpers.js";
import { NEW_MINT, emptyWorld, fakeReads } from "./routes-helpers.js";
import { bridgeAbi, splAdapterAbi, splFactoryAbi } from "../src/routes/abis.js";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { CallReverted, type RouteReads } from "../src/routes/reader.js";
import type { RequesterLogoStore } from "../src/api/requester.js";
import type { Cache } from "../src/db/cache.js";

export const FACTORY = "0x00000000000000000000000000000000000000f5";
export const OWNER = "0x00000000000000000000000000000000000000a0";
export const PUBLIC_URL = "https://api.solgate.example";
export const ENV = {
  AGGLAYER_TOKEN_DETAILS: "true", AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0", AGGLAYER_PUBLIC_API_URL: PUBLIC_URL,
};

/** One origin token the factory knows. `state`: mapped (set up), pending (begun) or none. */
export interface Tok { origin: Hex; network: number; adapter: Hex; wrapper: Hex; state: "mapped" | "pending" | "none"; name: string; symbol: string; mint: string; claimed: boolean; paid: boolean; /** Begun by the owner (pendingOverride). */ override?: boolean; /** The adapter has made its metadata. */ metadataMade?: boolean; /** The bridge maps the token (state none) to a wrapper that is not its default ERC-20. */ other?: Hex; /** The decimals of the bridge's default ERC-20 (default 18). */ decimals?: number; /** What a pending adapter was begun with when it differs from the default ERC-20's own values (`begin` does not check them; `finish` does). */ begunWith?: { name?: string; symbol?: string; decimals?: number } }
export const tok = (n: number | string, over: Partial<Tok> = {}): Tok => ({
  origin: `0x00000000000000000000000000000000000000e${n}`, network: 0, adapter: `0x00000000000000000000000000000000000000d${n}`, wrapper: `0x00000000000000000000000000000000000000b${n}`,
  state: "mapped", name: `Token ${n}`, symbol: `TK${n}`, mint: NEW_MINT, claimed: true, paid: false, ...over,
});

export interface Chain {
  tokens: Tok[];
  /** Begun events: who called `begin` for an adapter (the block the event is in). */
  begun: { block: number; /** Position in the block (default: the order of the events). */ index?: number; tok: Tok; caller: Hex }[];
  head: number;
  owner: Hex;
  /** OwnershipTransferred events of the factory: the owner before and after (the current `owner` is the last one). */
  transfers: { block: number; index?: number; previous: Hex; next: Hex }[];
  open: boolean;
  feeUsdc: bigint;
  feeLamports: bigint;
  /** The factory does not answer. */
  factoryDown: boolean;
  logCalls: number;
  blockCalls: number;
  /** The node gives no block or index with its logs. */
  noPositions: boolean;
  /** The node refuses to read the logs of one event (its name). */
  failEvent?: "Begun" | "OwnershipTransferred" | undefined;
  /** Holds the read of the ownership events until it settles, and counts those reads. */
  ownershipGate?: Promise<void> | undefined;
  ownershipReads: number;
  /** Rome-side tokens the bridge did not make (born on Rome): what they answer to name, symbol and decimals. */
  natives: { address: Hex; name: string; symbol: string; decimals: number; /** The SPL mint it wraps: Rome's wrapper of an SPL mint answers mint_id; any other token reverts. */ mint?: string; /** name answers 32 raw bytes, which is not a string. */ oddName?: boolean }[];
  /** Addresses on Rome with no token behind them: name, symbol and decimals revert. */
  notTokens: Hex[];
  /** What the bridge answers to WETHToken. */
  weth: Hex;
  /** Every eth_call the stub chain answered. */
  evmCalls: number;
  /** The network id each eth_call was sent to, in order. */
  evmNetworks: number[];
}

export function chainWith(tokens: Tok[], begun: Chain["begun"], over: Partial<Chain> = {}): Chain {
  return { tokens, begun, head: 25_000, owner: OWNER, transfers: [], open: true, feeUsdc: 0n, feeLamports: 0n, factoryDown: false, logCalls: 0, blockCalls: 0, noPositions: false, ownershipReads: 0, natives: [], notTokens: [], weth: zeroAddress, evmCalls: 0, evmNetworks: [], ...over };
}

const begunLog = (b: Chain["begun"][number], i: number) => ({
  block: b.block, index: b.index ?? i,
  topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "Begun", args: { originNetwork: b.tok.network, originToken: b.tok.origin } }) as Hex[],
  data: encodeAbiParameters([{ type: "address" }, { type: "address" }], [b.tok.adapter, b.caller]),
});
const transferLog = (t: Chain["transfers"][number], i: number) => ({
  block: t.block, index: t.index ?? i,
  topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "OwnershipTransferred", args: { previousOwner: t.previous, newOwner: t.next } }) as Hex[],
  data: "0x" as Hex,
});
const setUpLog = (t: Tok) => ({
  block: 90, index: 0,
  topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "SetUp", args: { originNetwork: t.network, originToken: t.origin } }) as Hex[],
  data: encodeAbiParameters([{ type: "address" }, { type: "address" }], [t.adapter, t.wrapper]),
});

/** The API over the stub chain, with the refresh already run (the token list and the Begun copy are kept before requests come). */
/** What the stub Rome chain answers to a gas price and a gas estimate (left out: the node gives neither), and what it was asked. */
export interface GasStub { price?: bigint | (() => bigint); estimate?: bigint | ((call: { to: string; data: Hex; from?: string | undefined }) => bigint); prices: number; estimates: { networkId: number; to: string; data: Hex; from?: string | undefined }[] }
export const gasStub = (g: Pick<GasStub, "price" | "estimate"> = {}): GasStub => ({ ...g, prices: 0, estimates: [] });

export function setupRequester(c: Chain, o: { relayCovered?: () => boolean | null; gas?: GasStub; env?: Record<string, string>; registry?: ReturnType<typeof fakeRegistry>; requesterLogoStore?: RequesterLogoStore; now?: () => number; logoLimit?: { max: number; windowMs: number }; cache?: Cache } = {}) {
  const base = fakeReads({ ...emptyWorld(), tokenAccountExists: true });
  const reads: RouteReads = {
    ...base.reads,
    async blockNumber() { c.blockCalls += 1; return c.head; },
    ...(o.gas && {
      async gasPrice() { const g = o.gas!; g.prices += 1; if (g.price === undefined) throw new Error("eth_gasPrice: the node refused the call"); return typeof g.price === "function" ? g.price() : g.price; },
      async estimateGas(networkId: number, call: { to: string; data: Hex; from?: string }) {
        const g = o.gas!; g.estimates.push({ networkId, ...call });
        if (g.estimate === undefined) throw new CallReverted("execution reverted");
        return typeof g.estimate === "function" ? g.estimate(call) : g.estimate;
      },
    }),
    async logs(_n, q) {
      c.logCalls += 1;
      if (q.toBlock - q.fromBlock + 1 > 1_000_000) throw new Error("eth_getLogs: the node refused the call");
      const all = [...c.tokens.filter((t) => t.state === "mapped").map(setUpLog), ...c.begun.map(begunLog), ...c.transfers.map(transferLog)];
      const sig = q.topics[0];
      if (c.failEvent && sig === encodeEventTopics({ abi: splFactoryAbi, eventName: c.failEvent })[0]) throw new Error("eth_getLogs: the node refused the call");
      if (sig === encodeEventTopics({ abi: splFactoryAbi, eventName: "OwnershipTransferred" })[0]) {
        c.ownershipReads += 1;
        await c.ownershipGate;
      }
      const found = all.filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock && l.topics[0] === sig);
      return c.noPositions ? found.map(({ topics, data }) => ({ topics, data })) : found;
    },
    async evmCall(networkId, call) {
      c.evmCalls += 1;
      c.evmNetworks.push(networkId);
      const to = call.to.toLowerCase();
      const answer = (abi: Abi, table: Record<string, (args: readonly unknown[]) => unknown>): Hex | undefined => {
        let d: { functionName: string; args?: readonly unknown[] | undefined };
        try { d = decodeFunctionData({ abi, data: call.data }); } catch { return undefined; }
        const f = table[d.functionName];
        return f ? encodeFunctionResult({ abi, functionName: d.functionName, result: f(d.args ?? []) } as never) : undefined;
      };
      const byKey = (key: unknown, state: Tok["state"]) => c.tokens.find((t) => t.state === state && tokenKeyOf(t.network, t.origin) === key);
      let out: Hex | undefined;
      if (to === FACTORY) {
        if (c.factoryDown) throw new Error("the node did not answer");
        out = answer(splFactoryAbi, {
          adapterOf: (a) => byKey(a[0], "mapped")?.adapter ?? zeroAddress, pending: (a) => byKey(a[0], "pending")?.adapter ?? zeroAddress,
          // Like the factory: an adapter is marked when it is bound (at finish), so a pending or a cancelled one is not.
          isAdapter: (a) => c.tokens.some((t) => t.state === "mapped" && t.adapter === String(a[0]).toLowerCase()), pendingOverride: (a) => byKey(a[0], "pending")?.override ?? false, bridge: () => ROME_BRIDGE, owner: () => c.owner, openSetup: () => c.open,
          setupFeeUsdc: () => c.feeUsdc, setupFeeLamports: () => c.feeLamports, setupFeePaid: (a) => c.tokens.find((t) => tokenKeyOf(t.network, t.origin) === a[0])?.paid ?? false,
        });
      } else if (c.tokens.some((t) => t.adapter === to)) {
        if (c.factoryDown) throw new Error("the node did not answer");
        const t = c.tokens.find((x) => x.adapter === to) as Tok;
        out = answer(splAdapterAbi, { mintId: () => pubkeyToBytes32(t.mint), wrapper: () => t.wrapper, metadataCreated: () => t.metadataMade ?? false, name: () => t.begunWith?.name ?? t.name, symbol: () => t.begunWith?.symbol ?? t.symbol, decimals: () => t.begunWith?.decimals ?? t.decimals ?? 18, splDecimals: () => 9 });
      } else if (to === ROME_BRIDGE) {
        const byOrigin = (a: readonly unknown[]) => c.tokens.find((x) => x.network === Number(a[0]) && x.origin === String(a[1]).toLowerCase());
        out = answer(bridgeAbi, {
          getTokenWrappedAddress: (a) => { const t = byOrigin(a); return t?.other ?? (t?.claimed ? (t.state === "mapped" ? t.adapter : t.wrapper) : zeroAddress); },
          // The bridge knows the default ERC-20 a claim made, and (once set up) the adapter it was told to use; it knows no other address.
          wrappedTokenToTokenInfo: (a) => { const t = c.tokens.find((x) => x.claimed && (x.wrapper === String(a[0]).toLowerCase() || (x.state === "mapped" && x.adapter === String(a[0]).toLowerCase()))); return t ? [t.network, t.origin] : [0, zeroAddress]; },
          computeTokenProxyAddress: (a) => byOrigin(a)?.wrapper ?? zeroAddress,
          WETHToken: () => c.weth,
        });
      }
      // A token's own meta. After the bridge's answers, not instead of them: tok(1)'s wrapper is the bridge's own address in these fixtures, and the list now reads the wrapper's name and symbol.
      if (out === undefined && (c.notTokens.includes(to as Hex) || c.natives.some((n) => n.address === to) || c.tokens.some((t) => t.claimed && t.wrapper === to))) {
        // The meta of a token on Rome: a token the bridge made, a Rome-native one, or no token at all (the calls revert).
        if (c.notTokens.includes(to as Hex)) throw new CallReverted("execution reverted");
        const n = c.natives.find((x) => x.address === to);
        const t = c.tokens.find((x) => x.wrapper === to);
        if (n?.oddName && call.data === "0x06fdde03") return `0x${"ff".repeat(32)}`;
        const m = n ?? { name: t?.name ?? "", symbol: t?.symbol ?? "", decimals: t?.decimals ?? 18 };
        out = answer(parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function mint_id() view returns (bytes32)"]), { name: () => m.name, symbol: () => m.symbol, decimals: () => m.decimals, mint_id: () => { if (!n?.mint) throw new CallReverted("execution reverted"); return pubkeyToBytes32(n.mint); } });
      }
      return out ?? base.reads.evmCall(networkId, call);
    },
  };
  const made = makeApi({ env: { ...ENV, ...o.env }, reads, solanaReads: base.solana.reads, warmRoutes: true, ...(o.registry && { registry: o.registry }), ...(o.requesterLogoStore && { requesterLogoStore: o.requesterLogoStore }), ...(o.now && { now: o.now }), ...(o.logoLimit && { logoLimit: o.logoLimit }), ...(o.relayCovered && { relayCovered: o.relayCovered }), ...(o.cache && { cache: o.cache }) });
  const warm = async () => { await made.api.routes.refresh(); await made.api.refresh().catch(() => undefined); };
  return { ...made, warm };
}

/** An in-memory stand-in for the requester logos and used-up nonces tables, with the same rules. */
export function memoryRequesterLogos() {
  const logos = new Map<string, { type: string; body: Buffer; signer: string; origin: { network: number; token: Hex } }>();
  const nonces = new Set<string>();
  const store: RequesterLogoStore = {
    async adapters() { return [...logos.keys()]; },
    async originOf(adapter) { return logos.get(adapter)?.origin ?? null; },
    async typeOf(adapter) { return logos.get(adapter)?.type; },
    async get(adapter) { const l = logos.get(adapter); return l ? { type: l.type, body: l.body } : null; },
    async put(o) {
      const n = `${o.signer}:${o.nonce}`;
      if (nonces.has(n)) return "nonce_used";
      if (logos.has(o.adapter)) return "exists";
      nonces.add(n);
      logos.set(o.adapter, { ...o.logo, signer: o.signer, origin: o.origin });
      return "stored";
    },
  };
  /** A logo already stored for a token's adapter, as an upload would have left it. */
  const seed = (t: Tok, body: Uint8Array, type = "image/png") => void logos.set(t.adapter, { type, body: Buffer.from(body), signer: "0x0", origin: { network: t.network, token: t.origin } });
  return { logos, nonces, store, seed };
}
