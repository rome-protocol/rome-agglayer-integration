// AGGLAYER_FACTORY_V6, the setup answer (factory v8): the origin chain's values and the SPL decimals the app picks, the adapter's metadata account and bump, and a `verify` step (Solgate's attester's) until the factory holds the hash of the values. Off: the answer is what it was.
import { encodeFunctionData, keccak256, parseAbi, toHex, zeroAddress, type Hex } from "viem";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { pickSplDecimals, valuesHash } from "../src/api/attestrules.js";
import { createSetupSteps } from "../src/api/setupsteps.js";
import { createCache } from "../src/db/cache.js";
import { metadataAccountOf } from "../src/routes/metaplex.js";
import { romeAddressOf } from "../src/api/logosig.js";
import { CallReverted } from "../src/routes/reader.js";
import { fakeRedis } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

const A = (n: number): Hex => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const FACT = A(0xf2);
const BRIDGE = A(0xb1);
const ORIGIN = A(0xe1);
const ROME_TOKEN = A(0xc1);
const PENDING = A(0xd1);
const ATTESTER = A(0xa7);
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const MINT = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const U64 = 2n ** 64n - 1n;
const WHOLE = 10n ** 18n;

describe("the SPL decimals the app picks", () => {
  it("is the largest m at most min(d, 9) whose supply in SPL units fits u64 max / H, and not below min(d, the factory's lowest open value)", () => {
    expect(pickSplDecimals(18, 1_000_000_000n * WHOLE, 9, 10n)).toBe(9);
    // 10^10 whole tokens at 9 places is 10^19: above u64 max / 10, so 8 places (10^18) is the largest that fits
    expect(pickSplDecimals(18, 10n ** 10n * WHOLE, 6, 10n)).toBe(8);
    expect(pickSplDecimals(18, 10n ** 10n * WHOLE, 9, 10n)).toBeNull();
    // fewer places than 9 keep their own: min(d, 9)
    expect(pickSplDecimals(6, 1_000_000n * 10n ** 6n, 9, 10n)).toBe(6);
    expect(pickSplDecimals(0, 5n, 9, 10n)).toBe(0);
    // the divisor is a setting
    expect(pickSplDecimals(18, 10n ** 10n * WHOLE, 6, 1n)).toBe(9);
    // the boundary: exactly u64 max / H fits, one more does not
    const limit = U64 / 10n;
    expect(pickSplDecimals(9, limit, 9, 10n)).toBe(9);
    expect(pickSplDecimals(9, limit + 1n, 9, 10n)).toBeNull();
    // a supply that is not whole SPL units rounds up
    expect(pickSplDecimals(18, 10n ** 9n * WHOLE + 1n, 9, 10n)).toBe(9);
  });
});

type Hash = "none" | "match" | "other";
interface World { supply: bigint; minOpen: number; pending: boolean; mismatch: boolean; mapped: boolean; named: boolean; decimals: number; hash: Hash; attester: boolean; originName: string; originSymbol: string; originReverts: boolean; noCopy?: boolean; /** The setup fee in USDC base units (an EVM wallet's) and in lamports (a Solana wallet's), and whether it was paid before. */ fee?: bigint; feeLamports?: bigint; paid?: boolean }
function api(w: World, o: { v6: boolean; bySolgate?: boolean; supplyFails?: boolean; relay?: { covered(): boolean | null }; asksFail?: boolean; gas?: { price: bigint; estimate: bigint; asked: { to: string; data: Hex; from?: string; value?: Hex }[] } }) {
  const asked: string[] = [];
  const asks: [number, string][] = [];
  const read = async <T,>(network: number, to: string, _abi: unknown, fn: string): Promise<T> => {
    asked.push(`${network}:${fn}`);
    const at = to.toLowerCase();
    if (at === FACT) {
      if (fn === "openSetup") return true as T;
      if (fn === "adapterOf") return (w.mapped ? PENDING : zeroAddress) as T;
      if (fn === "pending") return (w.pending ? PENDING : zeroAddress) as T;
      if (fn === "setupFeePaid") return (w.paid === true) as T;
      if (fn === "setupFeeUsdc") return (w.fee ?? 0n) as T;
      if (fn === "setupFeeLamports") return (w.feeLamports ?? 0n) as T;
      if (fn === "minOpenSplDecimals") return w.minOpen as T;
      if (fn === "verifiedMetadata") return (w.hash === "none" ? ZERO32 : w.hash === "match" ? valuesHash({ name: w.originName, symbol: w.originSymbol, decimals: w.decimals }) : `0x${"11".repeat(32)}`) as T;
      if (fn === "originAttester") return (w.attester ? ATTESTER : zeroAddress) as T;
      throw new CallReverted("execution reverted");
    }
    if (at === BRIDGE) {
      if (fn === "wrappedTokenToTokenInfo") return [0, ORIGIN] as T;
      if (fn === "WETHToken") return A(0xee) as T;
      if (fn === "getTokenWrappedAddress") return (w.noCopy ? zeroAddress : ROME_TOKEN) as T;
      if (fn === "computeTokenProxyAddress") return ROME_TOKEN as T;
    }
    if (at === ROME_TOKEN) {
      if (w.noCopy) throw new CallReverted("execution reverted");
      if (fn === "name") return "Token" as T;
      if (fn === "symbol") return "TKN" as T;
      if (fn === "decimals") return w.decimals as T;
    }
    if (at === ORIGIN) {
      if (fn === "totalSupply") {
        if (o.supplyFails) throw new Error("the node did not answer");
        return w.supply as T;
      }
      if (w.originReverts) throw new CallReverted("execution reverted");
      if (fn === "name") return w.originName as T;
      if (fn === "symbol") return w.originSymbol as T;
      if (fn === "decimals") return w.decimals as T;
    }
    if (at === PENDING) {
      if (fn === "name") return (w.mismatch ? "Other" : "Token") as T;
      if (fn === "symbol") return "TKN" as T;
      if (fn === "decimals") return w.decimals as T;
      if (fn === "metadataCreated") return w.named as T;
      if (fn === "mintId") return pubkeyToBytes32(MINT) as T;
    }
    throw new Error(`unexpected read ${fn} at ${at}`);
  };
  const service = createSetupSteps({
    factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => BRIDGE, book: true,
    ...(o.bySolgate && { bySolgate: true }), ...(o.relay && { relay: o.relay }),
    ...(o.gas && { gas: { price: async () => o.gas!.price, estimate: async (_n: number, call: { to: string; data: Hex; from?: string; value?: Hex }) => { o.gas!.asked.push(call); return o.gas!.estimate; } } }),
    ...(o.v6 && { v6: { headroomDivisor: 10n, asks: { ask: async (n: number, t: string) => { if (o.asksFail) throw new Error("redis is down"); asks.push([n, t]); } } } }),
  });
  const steps = (wallet: "evm" | "solana") => service.steps("203.0.113.9", { romeNetwork: "7", romeToken: ROME_TOKEN, wallet });
  const stepsByOrigin = (wallet: "evm" | "solana") => service.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet });
  return { steps, stepsByOrigin, asked, asks, service };
}
const FROM = A(0xa9);
const fresh = (over: Partial<World> = {}): World => ({ supply: 1_000_000n * WHOLE, minOpen: 9, pending: false, mismatch: false, mapped: false, named: false, decimals: 18, hash: "none", attester: true, originName: "Token", originSymbol: "TKN", originReverts: false, ...over });
const ids = (r: { steps: { id: string }[] }) => r.steps.map((s) => s.id);
const originOf = (answer: unknown) => (answer as { origin: Record<string, unknown> }).origin;

describe("the setup answer with the factory v6 client on (factory v8: the attester verifies the origin's values)", () => {
  it("an eligible token carries the origin chain's values and the SPL decimals read from its total supply and the factory's lowest open value, with the verify first while the factory holds no hash", async () => {
    const a = api(fresh(), { v6: true });
    const r = await a.steps("evm");
    expect(r).toMatchObject({ open: true, state: "eligible", meta: { name: "Token", symbol: "TKN", decimals: 18, splDecimals: 9 } });
    expect(ids(r as never)).toEqual(["verify", "begin", "finish", "metadata"]);
    expect(a.asked).toContain("0:totalSupply");
    expect(a.asked).toContain("0:name");
    expect(a.asked).toContain("7:minOpenSplDecimals");
    const big = await api(fresh({ supply: 10n ** 10n * WHOLE, minOpen: 6 }), { v6: true }).steps("solana");
    expect(big).toMatchObject({ state: "eligible", meta: { splDecimals: 8 } });
  });

  it("begin sends what the origin chain says, not the Rome copy: a name the Rome copy reports differently is the origin's in meta", async () => {
    const r = await api(fresh({ originName: "Origin Name", originSymbol: "ORG" }), { v6: true }).steps("evm");
    expect(r).toMatchObject({ meta: { name: "Origin Name", symbol: "ORG", decimals: 18 } });
  });

  it("the verify is Solgate's attester's and free for either wallet, whatever the setup by Solgate says; the page asks the worker through the asks", async () => {
    const evm = api(fresh(), { v6: true });
    const r = (await evm.steps("evm")) as { steps: { id: string; romeGasUsdc: string; by?: string }[] };
    expect(r.steps[0]).toEqual({ id: "verify", romeGasUsdc: "0", by: "solgate" });
    expect(evm.asks).toEqual([[0, ORIGIN]]);
    for (const wallet of ["evm", "solana"] as const) {
      const s = (await api(fresh(), { v6: true, bySolgate: true }).steps(wallet)) as { steps: { id: string; romeGasUsdc: string; by?: string }[] };
      expect(s.steps.slice(0, 2).map((x) => [x.id, x.by])).toEqual([["verify", "solgate"], ["begin", undefined]]);
    }
  });

  it("a Solana wallet with nothing to send its finish is offered no setup (evm_wallet), as before; with the Solana setup relay covered it is offered the verify (Solgate's) and the begin", async () => {
    expect(await api(fresh(), { v6: true }).steps("solana")).toMatchObject({ open: true, wallet: "solana", state: "eligible", steps: [], reason: "evm_wallet" });
    const ok = (await api(fresh(), { v6: true, relay: { covered: () => true } }).steps("solana")) as { steps: { id: string; by?: string }[] };
    expect(ok.steps.map((x) => [x.id, x.by])).toEqual([["verify", "solgate"], ["begin", undefined], ["finish", "solgate"], ["metadata", undefined]]);
  });

  it("with the factory holding the hash of the origin's values there is no verify and no ask: begin goes straight", async () => {
    const a = api(fresh({ hash: "match" }), { v6: true });
    const r = await a.steps("evm");
    expect(r).toMatchObject({ state: "eligible", meta: { splDecimals: 9 } });
    expect(ids(r as never)).toEqual(["begin", "finish", "metadata"]);
    expect(a.asks).toEqual([]);
  });

  it("a hash that is not the origin's values (a wrong verification, or values that changed) is owner_only, not_attested: no steps, no ask (the owner's prepare and finish repair it)", async () => {
    const a = api(fresh({ hash: "other" }), { v6: true });
    expect(await a.steps("evm")).toMatchObject({ open: true, state: "owner_only", reason: "not_attested", steps: [] });
    expect(a.asks).toEqual([]);
  });

  it("with no attester set and no hash only the owner can verify: owner_only, not_attested, no steps, no ask; the owner's hash opens it with no attester", async () => {
    const off = api(fresh({ attester: false }), { v6: true });
    expect(await off.steps("evm")).toMatchObject({ state: "owner_only", reason: "not_attested", steps: [] });
    expect(off.asks).toEqual([]);
    const owner = await api(fresh({ attester: false, hash: "match" }), { v6: true }).steps("evm");
    expect(ids(owner as never)).toEqual(["begin", "finish", "metadata"]);
  });

  it("an origin whose decimals are above 86 is owner_only, not_attested: no steps, no ask (the attester would decline it, so the page never waits)", async () => {
    const a = api(fresh({ decimals: 300 }), { v6: true });
    expect(await a.steps("evm")).toMatchObject({ state: "owner_only", reason: "not_attested", steps: [] });
    expect(a.asks).toEqual([]);
  });

  it("an origin that does not give its name, or a name that cannot be shown, is not attested (the attester would decline it, so the page never waits)", async () => {
    const a = api(fresh({ originReverts: true }), { v6: true });
    expect(await a.steps("evm")).toMatchObject({ state: "owner_only", reason: "not_attested", steps: [] });
    expect(a.asks).toEqual([]);
    const bidi = api(fresh({ originName: "Tok\u202een" }), { v6: true });
    expect(await bidi.steps("evm")).toMatchObject({ state: "owner_only", reason: "not_attested" });
    expect(bidi.asks).toEqual([]);
  });

  it("a token whose supply leaves no room above the lowest open value is not eligible (reason supply), with no steps and no ask", async () => {
    const a = api(fresh({ supply: 10n ** 10n * WHOLE, minOpen: 9 }), { v6: true });
    const r = await a.steps("evm");
    expect(r).toMatchObject({ open: true, state: "not_eligible", reason: "supply", steps: [] });
    expect((r as { meta?: { splDecimals?: number } }).meta?.splDecimals).toBeUndefined();
    expect(a.asks).toEqual([]);
  });

  it("a supply that cannot be read is a 503 (the answer cannot be given), never a guess", async () => {
    await expect(api(fresh(), { v6: true, supplyFails: true }).steps("evm")).rejects.toMatchObject({ status: 503, code: "upstream_unavailable" });
  });

  it("an ask that cannot be kept never fails the answer", async () => {
    const r = await api(fresh(), { v6: true, asksFail: true }).steps("evm");
    expect(ids(r as never)).toEqual(["verify", "begin", "finish", "metadata"]);
  });

  it("asked by the token's origin, a token with no copy on Rome yet is offered the same steps, with no first claim (the attester reads the origin chain; the bridge is not asked for a copy); asked by its Rome address it is not_claimed", async () => {
    const noCopy = api(fresh({ noCopy: true, hash: "match" }), { v6: true });
    const r = await noCopy.stepsByOrigin("evm");
    expect(r).toMatchObject({ open: true, state: "new" });
    expect(ids(r as never)).toEqual(["begin", "finish", "metadata"]);
    expect(noCopy.asked).not.toContain("7:getTokenWrappedAddress");
    // The card needs no copy: the answer names the proxy address the copy will have, the origin and the origin chain's values with the SPL decimals.
    expect(r).toMatchObject({ romeNetwork: 7, romeToken: ROME_TOKEN.toLowerCase(), meta: { name: "Token", symbol: "TKN", decimals: 18, splDecimals: 9 } });
    expect(originOf(r).network).toBe(0);
    expect(originOf(r).token).toBe(ORIGIN.toLowerCase());
    expect(ids((await api(fresh({ noCopy: true }), { v6: true }).stepsByOrigin("evm")) as never)).toEqual(["verify", "begin", "finish", "metadata"]);
    expect(await api(fresh({ noCopy: true }), { v6: true }).steps("evm")).toMatchObject({ state: "not_eligible", reason: "not_claimed", steps: [] });
  });

  it("asked by the token's origin, a begun setup and a finished one carry the proxy address, the origin and the adapter's values too, with no copy on Rome", async () => {
    const begun = await api(fresh({ noCopy: true, pending: true, hash: "match" }), { v6: true }).stepsByOrigin("evm");
    expect(begun).toMatchObject({ state: "pending", adapter: PENDING, romeNetwork: 7, romeToken: ROME_TOKEN.toLowerCase(), meta: { name: "Token", symbol: "TKN", decimals: 18 } });
    expect(originOf(begun).token).toBe(ORIGIN.toLowerCase());
    expect(await api(fresh({ noCopy: true, mapped: true, hash: "match" }), { v6: true }).stepsByOrigin("evm")).toMatchObject({ state: "set_up", adapter: PENDING, romeToken: ROME_TOKEN.toLowerCase(), meta: { symbol: "TKN" } });
  });

  it("asked by the token's origin, every open answer names the Rome chain, the proxy address and the origin: a begun or finished setup with the v6 switch off, and a refusal with it on", async () => {
    const off = (over: Partial<World>) => api(fresh({ noCopy: true, ...over }), { v6: false }).stepsByOrigin("evm");
    for (const [name, answer] of [["pending", await off({ pending: true })], ["set_up", await off({ mapped: true })]] as const) {
      expect(answer, name).toMatchObject({ open: true, state: name, adapter: PENDING, romeNetwork: 7, romeToken: ROME_TOKEN.toLowerCase() });
      expect(originOf(answer).token).toBe(ORIGIN.toLowerCase());
    }
    const refused = await api(fresh({ noCopy: true, attester: false }), { v6: true }).stepsByOrigin("evm");
    expect(refused).toMatchObject({ open: true, state: "owner_only", reason: "not_attested", romeNetwork: 7, romeToken: ROME_TOKEN.toLowerCase() });
    expect(originOf(refused).token).toBe(ORIGIN.toLowerCase());
  });

  it("asked by the token's origin, the answer follows the same rules: the verify first, owner_only with no attester", async () => {
    const r = await api(fresh(), { v6: true }).stepsByOrigin("evm");
    expect(r).toMatchObject({ open: true, state: "new" });
    expect(ids(r as never)).toEqual(["verify", "begin", "finish", "metadata"]);
    expect(await api(fresh({ attester: false }), { v6: true }).stepsByOrigin("evm")).toMatchObject({ state: "owner_only", reason: "not_attested", steps: [] });
    expect(ids((await api(fresh({ hash: "match" }), { v6: true }).stepsByOrigin("evm")) as never)).toEqual(["begin", "finish", "metadata"]);
  });

  it("a pending setup is the requester's to finish with no check of the Rome copy's values: a non-owner's begin carried the verified values already, so no verify and no mismatch", async () => {
    const r = await api(fresh({ pending: true, mismatch: true, hash: "match" }), { v6: true }).steps("evm");
    expect(r).toMatchObject({ state: "pending", adapter: PENDING });
    expect(ids(r as never)).toEqual(["finish", "metadata"]);
    const plain = await api(fresh({ pending: true }), { v6: true }).steps("evm");
    expect(ids(plain as never)).toEqual(["finish", "metadata"]);
  });

  it("the adapter's Metaplex metadata account and bump come with the name step, only then", async () => {
    const { account, bump } = metadataAccountOf(MINT);
    const pending = await api(fresh({ pending: true }), { v6: true }).steps("evm");
    expect(pending).toMatchObject({ metadata: { account, bump } });
    const mapped = await api(fresh({ mapped: true }), { v6: true }).steps("evm");
    expect(ids(mapped as never)).toEqual(["metadata"]);
    expect(mapped).toMatchObject({ metadata: { account, bump } });
    const named = await api(fresh({ mapped: true, named: true }), { v6: true }).steps("evm");
    expect((named as { metadata?: unknown }).metadata).toBeUndefined();
  });

  it("with the switch off the answer is what it was: no SPL decimals, no metadata account, a mismatched pending has no steps, and nothing new is read", async () => {
    const a = api(fresh({ pending: true, mismatch: true }), { v6: false });
    const r = await a.steps("evm");
    expect(r).toMatchObject({ state: "pending", reason: "pending_mismatch", steps: [] });
    const eligible = api(fresh(), { v6: false });
    const e = await eligible.steps("evm");
    expect(JSON.stringify(e)).not.toContain("splDecimals");
    expect(JSON.stringify(e)).not.toContain("verify");
    expect(eligible.asked).not.toContain("0:totalSupply");
    expect(eligible.asked).not.toContain("7:minOpenSplDecimals");
    const pending = await api(fresh({ pending: true }), { v6: false }).steps("evm");
    expect((pending as { metadata?: unknown }).metadata).toBeUndefined();
  });

  it("the switch and its divisor are settings: off unless exactly true, the divisor defaults to 10 and must be above 0", () => {
    expect(testConfig({}).switches.factoryV6).toBe(false);
    expect(testConfig({ AGGLAYER_FACTORY_V6: "true" }).switches.factoryV6).toBe(true);
    expect(testConfig({ AGGLAYER_FACTORY_V6: "1" }).switches.factoryV6).toBe(false);
    expect(testConfig({}).splHeadroomDivisor).toBe(10);
    expect(testConfig({ AGGLAYER_SPL_HEADROOM_DIVISOR: "100" }).splHeadroomDivisor).toBe(100);
    expect(() => testConfig({ AGGLAYER_SPL_HEADROOM_DIVISOR: "0" })).toThrow(/above 0/);
  });
});

// `begin` is priced from the proxy's estimate of the call the page will send, from the requester, with the origin chain's values and the SPL decimals; no estimate, no figure.
describe("begin is priced from the proxy's estimate (factory v6 client)", () => {
  const asked = (): { to: string; data: Hex; from?: string; value?: Hex }[] => [];
  it("estimates the v6 begin from the requester with the origin's values and quotes it at the gas price now", async () => {
    const gas = { price: 100n * 10n ** 9n, estimate: 60_000_000n, asked: asked() };
    const a = api(fresh({ hash: "match" }), { v6: true, gas });
    const r = (await a.service.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet: "evm", from: FROM })) as { steps: { id: string; romeGasUsdc?: string }[] };
    expect(r.steps.find((s) => s.id === "begin")).toEqual({ id: "begin", romeGasUsdc: "6" });
    expect(gas.asked).toHaveLength(1);
    expect(gas.asked[0]).toMatchObject({ to: FACT, from: FROM });
    expect(gas.asked[0]!.data.slice(0, 10)).toBe(encodeFunctionData({ abi: parseAbi(["function begin(uint32,address,string,string,uint8,uint8,bytes32)"]), functionName: "begin", args: [0, ORIGIN, "Token", "TKN", 18, 9, ZERO32] }).slice(0, 10));
  });

  it("gives no figure for begin with no requester, and prices Rome's 21,000 answer like any estimate", async () => {
    const none = { price: 100n * 10n ** 9n, estimate: 60_000_000n, asked: asked() };
    const noFrom = await api(fresh({ hash: "match" }), { v6: true, gas: none }).service.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet: "evm" });
    expect((noFrom as { steps: { id: string }[] }).steps.find((s) => s.id === "begin")).toEqual({ id: "begin" });
    expect(none.asked).toEqual([]);
    const small = { price: 100n * 10n ** 9n, estimate: 21_000n, asked: asked() };
    const r = (await api(fresh({ hash: "match" }), { v6: true, gas: small }).service.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet: "evm", from: FROM })) as { steps: { id: string; romeGasUsdc?: string }[] };
    expect(r.steps.find((s) => s.id === "begin")).toEqual({ id: "begin", romeGasUsdc: "0.0021" });
  });
});

// What the page sends is what is estimated: the whole call (every argument and the value), from the requester. A mutation that estimates another call prices the wrong step.
describe("the setup card estimates the exact call the page will send", () => {
  const CALLS = parseAbi([
    "function begin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt) payable returns (address)",
    "function beginFromSolana(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt, bytes32 solanaWallet, uint64 maxFeeLamports) returns (address)",
    "function metadata(uint32 originNetwork, address originToken, bytes32 metadataAccount, uint8 bump) returns (address)",
  ]);
  const gasFor = () => ({ price: 100n * 10n ** 9n, estimate: 60_000_000n, asked: [] as { to: string; data: Hex; from?: string; value?: Hex }[] });
  const SOLANA = new PublicKey(new Uint8Array(32).fill(7));
  const KEY32 = pubkeyToBytes32(SOLANA.toBase58());
  const FEE = 10_000_000_000_000_000n;
  const saltOf = (from: string) => keccak256(toHex(`${from}:0:${ORIGIN}`));
  const askedBy = (w: World, wallet: "evm" | "solana", from: string) => {
    const gas = gasFor();
    // A Solana wallet signs only the begin when Solgate sends the rest (SETUP_BY_SOLGATE): the finish is not its to send.
    return { gas, run: () => api(w, { v6: true, gas, ...(wallet === "solana" && { bySolgate: true }) }).service.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet, from }) as Promise<{ steps: { id: string; romeGasUsdc?: string; sol?: unknown; fee?: unknown }[] }> };
  };

  it("an EVM wallet's begin: the call with the origin's values, the SPL decimals and the salt of the requester and the token, and the setup fee as the call's value", async () => {
    const { gas, run } = askedBy(fresh({ hash: "match", fee: FEE }), "evm", FROM);
    await run();
    expect(gas.asked).toEqual([{ to: FACT, from: FROM, value: toHex(FEE), data: encodeFunctionData({ abi: CALLS, functionName: "begin", args: [0, ORIGIN, "Token", "TKN", 18, 9, saltOf(FROM)] }) }]);
  });

  it("sends no value when the fee was paid before, or there is none", async () => {
    for (const w of [fresh({ hash: "match", fee: FEE, paid: true }), fresh({ hash: "match" })]) {
      const { gas, run } = askedBy(w, "evm", FROM);
      await run();
      expect(gas.asked).toHaveLength(1);
      expect(gas.asked[0]).not.toHaveProperty("value");
    }
  });

  it("a Solana wallet's begin is beginFromSolana, not the EVM begin: from its derived Rome address, with its key and the fee as maxFeeLamports, priced in lamports", async () => {
    const from = romeAddressOf(SOLANA.toBytes());
    const { gas, run } = askedBy(fresh({ hash: "match", feeLamports: 5_000_000_000n }), "solana", SOLANA.toBase58());
    const r = await run();
    expect(gas.asked).toEqual([{ to: FACT, from, data: encodeFunctionData({ abi: CALLS, functionName: "beginFromSolana", args: [0, ORIGIN, "Token", "TKN", 18, 9, saltOf(from), KEY32, 5_000_000_000n] }) }]);
    expect(r.steps.find((s) => s.id === "begin")).toMatchObject({ romeGasUsdc: "0", sol: { lamports: 60_000_000, paidBy: "wallet" }, fee: { coin: "SOL", amount: "5000000000" } });
  });

  it("the name after a finish is the four-argument metadata with the adapter's metadata account and bump", async () => {
    const { gas, run } = askedBy(fresh({ mapped: true, named: false }), "evm", FROM);
    await run();
    const { account, bump } = metadataAccountOf(MINT);
    expect(gas.asked).toEqual([{ to: FACT, from: FROM, data: encodeFunctionData({ abi: CALLS, functionName: "metadata", args: [0, ORIGIN, account, bump] }) }]);
  });
});
