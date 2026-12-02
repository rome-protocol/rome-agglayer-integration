import { PublicKey } from "@solana/web3.js";
import { BaseError, bytesToHex, encodeFunctionData, keccak256, parseAbi, toHex, zeroAddress, type Abi, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { bridgeAbi, splAdapterAbi, splFactoryAbi, wrapperAbi } from "../routes/abis.js";
import type { AttestAsks } from "../db/attestasks.js";
import { declineReason, pickSplDecimals, valuesHash, type OriginValues } from "./attestrules.js";
import type { Begun, BegunEntry, EarlierBegun, EarlierEntry } from "../routes/begun.js";
import { tokenKeyOf } from "../routes/foreign.js";
import { metadataAccountOf } from "../routes/metaplex.js";
import { CallReverted, NoNode, retried } from "../routes/reader.js";
import { relayGaveUpKey } from "../db/relaygaveup.js";
import { programOf } from "../routes/steps.js";
import { ApiError, UpstreamError } from "./errors.js";
import { romeAddressOf } from "./logosig.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";

// The steps and costs of setting up a token Rome has not curated, for the requester: `begin`, `metadata` and `finish`, with no first claim (factory v8:
// the attester reads the origin chain's name, symbol and decimals, so `begin` needs no copy on Rome, and the factory's guard passes while the bridge maps nothing). Served only with the foreign-in app half on and a factory set, and only while the factory's `openSetup` reads true.
// Asked by the token's origin (`originNetwork` and `originToken`), the answer is as above. Asked by a Rome chain's network id and a token's address on it (`romeNetwork`, `romeToken`), the token is already on that Rome chain: the API finds where it was born (the bridge's
// wrappedTokenToTokenInfo), reads Rome's own name, symbol and decimals (what the factory's `finish` checks), says whether the requester can set it up, and offers a token only once it has its copy (a token pasted by its Rome address that has no copy yet is `not_claimed`). The factory's own checks stay
// the truth: this answer only saves a requester a fee that the factory would refuse or that `finish` would fail.
// Asked by a Rome chain's own network id as the origin (`originNetwork` = a Rome chain), the answer is the romeNetwork form's for that address: the factory refuses such an origin (InvalidOrigin), so a pure Rome-native token is owner_only (rome_native; the page says "Not bridgeable to Solana at this time."), never open steps.

type Wallet = "evm" | "solana";
interface Cost {
  /** The Rome gas the wallet's Rome account pays for the step, in USDC (a decimal): the proxy's estimate of the call times the gas price now. "0" where the wallet pays no Rome gas (a Solana wallet, or a step Solgate sends). Absent: the step cannot be priced yet. */
  romeGasUsdc?: string;
  /** A Solana wallet's step only: the SOL the call takes, in lamports, from the proxy's estimate of the call (Rome's gas is the lamports its signer spends). Absent: not priced yet. */
  sol?: { lamports: number; paidBy: "wallet" };
}

/** Rome's gas token has 18 places. */
const GAS_TOKEN_UNIT = 10n ** 18n;
/** Rome gas in USDC from a cost in the gas token's base units: a decimal with up to 6 places, cut (never rounded up), without trailing zeros. */
export function usdcOfWei(wei: bigint): string {
  const micro = wei / (GAS_TOKEN_UNIT / 1_000_000n);
  const text = `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, "0")}`.replace(/0+$/, "");
  return text.replace(/\.$/, "");
}

/** The steps a wallet is offered cost what the proxy says each call takes, at the gas price now: no figure is written into the code (a call that allocates storage takes more than one that does not). A step is priced as soon as its call can be estimated; until then it has no figure. */
export const COSTS_ARE = "Each cost is the proxy's estimate of that call: in USDC at the Rome chain's gas price now for an EVM wallet, in lamports for a Solana wallet. A step with no figure is priced when you reach it.";
/** A step Solgate sends costs its wallet nothing. A Solana wallet pays no Rome gas. */
const FREE: Cost = { romeGasUsdc: "0" };
/** Factory v8's `verifyOrigin` is the attester's, Solgate's: free to the wallet for either kind, and never the wallet's to sign. */
const VERIFY_BY_SOLGATE: SetupStep = { id: "verify", romeGasUsdc: "0", by: "solgate" };
/** Kept this long for every caller: a page that polls reads the chain once per window. The gas price and a finish estimate are kept as long. */
const STEPS_TTL_SECONDS = 15;
const LIMIT = { max: 60, windowMs: 60_000 };
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type StepId = "begin" | "metadata" | "finish" | "verify";
/** The reason of a Solana wallet's answer with no steps: with the setup by Solgate and the Solana setup relay off (or the relay unable to take the setup) nothing sends the iterative `finish` for it, and its own atomic Solana transaction cannot. An EVM wallet sends it (it is open to anyone). */
const SOLANA_NEEDS_EVM = "evm_wallet";
/** The steps priced from the proxy's estimate: an EVM wallet's Rome gas in USDC, or a Solana wallet's lamports. */
type Live = Partial<Record<StepId, Cost>>;
/** The wallet that would sign: its Rome address (an EVM wallet's own, or a Solana wallet's derived one) and, for a Solana wallet, its public key as 32 bytes. */
interface Requester { address: Hex; solanaKey?: Hex }
/** What `begin` takes, where it is known (the origin chain's values and the SPL decimals, factory v8; or the Rome copy's values before). */
interface BeginArgs { name: string; symbol: string; decimals: number; splDecimals?: number }
const callAbi = parseAbi([
  "function begin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, bytes32 mintSalt) payable returns (address)",
  "function begin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt) payable returns (address)",
  "function beginFromSolana(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, bytes32 mintSalt, bytes32 solanaWallet, uint64 maxFeeLamports) returns (address)",
  "function beginFromSolana(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt, bytes32 solanaWallet, uint64 maxFeeLamports) returns (address)",
  "function metadata(uint32 originNetwork, address originToken) returns (address)",
  "function metadata(uint32 originNetwork, address originToken, bytes32 metadataAccount, uint8 bump) returns (address)",
  "function finish(uint32 originNetwork, address originToken) returns (address)",
]);

const supplyAbi = parseAbi(["function totalSupply() view returns (uint256)"]);
const factoryV6Abi = parseAbi(["function minOpenSplDecimals() view returns (uint8)"]);

/** `fee`: what the wallet pays in `begin`, the amount the page shows. A Solana wallet's page passes exactly this amount as `beginFromSolana`'s `maxFeeLamports` (the caller's consent, never a cap: the factory reverts when the fee due is above it); an EVM wallet sends it as the call's value. */
export interface SetupStep extends Cost { id: StepId; fee?: { coin: "USDC" | "SOL"; amount: string }; /** Who sends the step: only ever "solgate" (its worker, with SETUP_BY_SOLGATE on, or, for a Solana wallet's finish, with the Solana setup relay on, so the wallet signs nothing and pays nothing for it). Absent: the wallet's own signature, for either wallet kind. */ by?: "solgate" }
export interface SetupMeta { name: string; symbol: string; decimals: number; /** Factory v6 (AGGLAYER_FACTORY_V6): the SPL decimals the app picks, which `begin` sends. Only on an `eligible` setup. */ splDecimals?: number }
/** Factory v6: the adapter's Metaplex metadata account (32 bytes) and its bump, which `metadata` takes. Only with the name still to do. */
export interface SetupMetadataAccount { account: Hex; bump: number }
/** What a Rome token's setup is: `eligible` (the steps are begin, metadata and finish), `pending` (a begin is in flight), `set_up`, `owner_only` (Rome's own help is needed) or `not_eligible`. */
export type RomeSetupState = "eligible" | "pending" | "set_up" | "owner_only" | "not_eligible";
/** Why a token is `owner_only` or `not_eligible`: Rome-native (the bridge did not make it), mapped by the bridge to another wrapper; Rome's ETH token; already on Solana (Rome's wrapper of an SPL mint: a token born on Solana, or the wrapper of a token already set up); no token at that address; no copy on the Rome chain yet (only for a token asked for by its Rome address); and, for a `pending` setup with no steps, one begun with a name, symbol or decimals other than the token's own (`finish` would refuse it). `not_attested` (factory v8, `owner_only`): the origin chain's name, symbol and decimals are not verified and the attester cannot or will not verify them (no attester set, the origin chain does not give them, a name that cannot be shown), or the verified values are not the origin chain's now; only the owner sets it up. */
export type RomeSetupReason = "rome_native" | "other_wrapper" | "eth" | "solana_token" | "not_a_token" | "not_claimed" | "pending_mismatch" | "route" | "not_verified" | "not_attested" | "supply" | "evm_wallet";
/** Book mode, `not_eligible` with the reason `route`: what the book says of the origin (an issuer's own route, or a refusal with the refuser's reason), with its link. */
export interface SetupRoute { reason: string; url: string | null; kind: "issuer" | "refused" }
type Open = { open: true; wallet: Wallet; /** `evm_wallet`: the setup needs an EVM wallet, so a Solana wallet's answer has no steps. */ reason?: RomeSetupReason; /** The largest logo, in bytes, the API takes (AGGLAYER_LOGO_MAX_BYTES). */ logoMaxBytes?: number; /** Whether the API takes a requester's logo (the logo store is there): false hides the page's logo field. Absent: not said. */ logoUpload?: boolean; /** Book mode, `not_eligible` with the reason `route`: what the book says of the origin. */ route?: SetupRoute; /** The factory the steps call, lower case: the page sends its calls there and the logo's signature names it. */ factory: string; adapter?: string; steps: SetupStep[]; /** Factory v6: what `metadata` takes, while the name is a step. */ metadata?: SetupMetadataAccount; costsAre: string };
export type SetupSteps =
  | { open: false; steps: [] }
  | (Open & { state: "new" | "pending" | "set_up" | "owner_only" | "not_eligible"; reason?: RomeSetupReason; route?: SetupRoute })
  | (Open & { state: RomeSetupState; /** The Rome chain asked about. */ romeNetwork: number; /** The token asked for, lower case. */ romeToken: string; reason?: RomeSetupReason; /** Where the token was born; absent for a Rome-native token. */ origin?: { network: number; token: string }; /** Rome's own name, symbol and decimals of it: what `begin` sends and `finish` checks. */ meta?: SetupMeta });

/** A token the wallet set up (begun by it), for the page: the token on the Rome chain, where it was born, its adapter, and what is left to do. `set_up` with nothing left is a finished setup; a `pending` one with nothing left carries the reason `evm_wallet` (only an EVM wallet can carry it on). */
export interface MySetup { romeNetwork: number; romeToken: string; adapter: string; origin: NonNullable<Extract<SetupSteps, { romeNetwork: number }>["origin"]>; name: string; symbol: string; decimals: number; state: "pending" | "set_up"; left: StepId[]; reason?: RomeSetupReason; /** The Rome chain has no copy of the token yet (begun from the origin): the page asks for its steps by the origin. */ noCopy?: true }
/** Where a token was born: the origin chain's id and its address there. */
type OriginRef = NonNullable<Extract<SetupSteps, { romeNetwork: number }>["origin"]>;
const originRef = ({ network, token }: OriginRef): OriginRef => ({ network, token });
/** The most setups of one wallet that are looked at: each is a read of the factory, kept for the steps' own window. */
const MINE_MAX = 10;
/** The most `after` a paged ask of `mine` may name: a position among a wallet's candidates, far past any wallet's setups. */
const MINE_AFTER_MAX = 1_000_000;
/** One entry per origin, the first (newest) of each: the begin whose adapter is the one that counts. */
const onePerOrigin = <E extends BegunEntry>(entries: E[]): E[] => {
  const seen = new Set<string>();
  return entries.filter((e) => { const k = `${e.network}:${e.token}`; return !seen.has(k) && !!seen.add(k); });
};

export function createSetupSteps(deps: {
  factory: Hex; romeChainId: number; romeNetworkId: number; cache: Cache;
  /** The Rome chain's gas price now and an estimate of a call on it, for the live quote of Finish. Left out, the measured cost is quoted. */
  gas?: { price: (networkId: number) => Promise<bigint>; estimate: (networkId: number, call: { to: string; data: Hex; from?: string; value?: Hex }) => Promise<bigint> };
  read: <T>(networkId: number, to: string, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;
  romeBridge: () => Promise<Hex>;
  /** SETUP_BY_SOLGATE: Solgate sends the name and the finish for either wallet kind. */
  bySolgate?: boolean;
  /**
 * AGGLAYER_SOLANA_SETUP_RELAY (ignored with `bySolgate`): Rome's relay sends the finish (never the verify) of a setup a Solana wallet began, so for a Solana wallet the finish is marked `by: "solgate"`. `covered` says whether the setup fee in SOL
 * covers the finish now (the setup fee watch's last check: true, false, or null when not known). Only true offers the relay, as the worker (which refuses on an unknown cost) does; else, or for a begin that takes no fee (the token's fee was paid before: the relay takes only a begin that paid it), the answer is what it is with the relay off (no steps, the reason `evm_wallet`), since the relay would send nothing. The verify is always Solgate's (the origin attester) and does not turn the relay off.
 */
  relay?: { covered(): boolean | null };
  /** Book mode: the factory is v2, which has no `pendingOverride` (an owner's setup is prepare and finish there), so no setup is ever "the owner's" and the read is not made. */
  book?: boolean;
  /** Book mode: the book's word on an origin before any step is offered (an issuer route or a refusal is `routeOf`; `admits` is false for an origin the closed list does not name). A read that fails is a 503, never an offer made unchecked. */
  route?: { routeOf(network: number, token: string): Promise<SetupRoute | null>; admits(network: number, token: string): Promise<boolean>; /** The book's canonical adapter of an origin (zero when none): a mapping that is neither the bridge's default wrapper nor this is another wrapper's (`finish` would revert AlreadyMapped). */ canonicalOf?(network: number, token: string): Promise<string> };
  /**
 * AGGLAYER_FACTORY_V6 (factory v8, book mode): the answer carries the SPL decimals the app picks (with the headroom divisor H), the adapter's metadata account, and the origin chain's name, symbol and decimals as `meta` (what `begin` must send). Until the factory holds their hash
 * (`verifiedMetadata`, set by the owner or by the factory's `originAttester`), the steps start with a `verify` marked `by: "solgate"`, and `asks` tells the worker's attester that a page waits for it. With no attester set and no hash only the owner can set the token up (`owner_only`, `not_attested`).
 */
  v6?: { headroomDivisor: bigint; asks: Pick<AttestAsks, "ask"> };
  /** AGGLAYER_LOGO_MAX_BYTES: the largest logo the API takes; carried on every open answer so the page can refuse a larger image before it signs or uploads anything. */
  logoMaxBytes?: number;
  /** Who began each setup: `mine` lists a wallet's. Left out, no wallet has a setup to resume. */
  begun?: Pick<Begun, "byCaller">;
  /** AGGLAYER_LIST_PAGING: `mine` takes `after`, a position among the wallet's candidates, and answers a page of MINE_MAX candidates with `next`. Off (left out): the newest MINE_MAX of each list, as before, and `after` is a 400. */
  paging?: boolean;
  /** Who began each setup through the registry's earlier factory versions: what they set up is the wallet's token too. */
  earlier?: Pick<EarlierBegun, "byCaller">;
  /** Whether the API takes a requester's logo (the logo store is there): carried on every open answer. */
  logoUpload?: boolean;
}) {
  const bySolgate = deps.bySolgate === true;
  /** A Solana wallet's finish is the relay's: the relay is on and the fee is known to cover it (the worker's gate; an unknown cost sends nothing there either). */
  const relayOn = (wallet: Wallet): boolean => !bySolgate && wallet === "solana" && deps.relay !== undefined && deps.relay.covered() === true;
  const limit = createRateLimiter(LIMIT);
  const mineLimit = createRateLimiter(LIMIT);
  /** One Rome chain this API serves: its network id, its factory and its bridge. */
  interface RomeChain { network: number; factory: Hex; romeChainId: number; romeBridge: () => Promise<Hex> }
  /** The Rome chains this API serves, by network id: the one its config names (AGGLAYER_ROME_NETWORK_ID, with its factory and bridge). Another Rome chain is served by an API configured for it, with no code change; everything below is made for whichever one is asked. */
  const romeChainOf = (network: number): RomeChain | undefined =>
    network === deps.romeNetworkId ? { network, factory: deps.factory, romeChainId: deps.romeChainId, romeBridge: deps.romeBridge } : undefined;
  const CLOSED: SetupSteps = { open: false, steps: [] };

  /** The reads and answers of one Rome chain's factory and bridge. */
  function on(chain: RomeChain) {
    const view = <T>(to: string, abi: Abi, fn: string, args: readonly unknown[] = []) => retried(() => deps.read<T>(chain.network, to, abi, fn, args), { tries: 2 });
    /** A read that failed: a revert is an answer (no steps), and so is a chain we have no node for (our config, not an outage: no steps, as before), anything else is the node having a bad moment, a 503 that is never cached. */
    const failed = (e: unknown): SetupSteps => {
      if (e instanceof CallReverted || e instanceof BaseError || e instanceof NoNode) return CLOSED;
      throw e instanceof ApiError ? e : new UpstreamError(e);
    };
    /** The Solana setup relay gave up on this pending adapter (the worker keeps it in Redis): Solgate will not finish it. */
    const relayGaveUp = async (wallet: Wallet, adapter: string): Promise<boolean> =>
      wallet === "solana" && deps.relay !== undefined && (await deps.cache.peek<boolean>(relayGaveUpKey(chain.network, adapter)))?.value === true;
    const isOpen = () => view<boolean>(chain.factory, splFactoryAbi, "openSetup");
    /** The factory's maps for an origin and the fee of the wallet's kind. */
    const factoryFacts = (key: Hex, wallet: Wallet) => Promise.all([
      view<Hex>(chain.factory, splFactoryAbi, "adapterOf", [key]), view<Hex>(chain.factory, splFactoryAbi, "pending", [key]), deps.book === true ? Promise.resolve(false) : view<boolean>(chain.factory, splFactoryAbi, "pendingOverride", [key]), view<boolean>(chain.factory, splFactoryAbi, "setupFeePaid", [key]),
      view<bigint>(chain.factory, splFactoryAbi, wallet === "evm" ? "setupFeeUsdc" : "setupFeeLamports"),
    ]);
    /** `live`: the Rome gas of each step in USDC when it is quoted live (an EVM payer's), else the measured one. */
    const base = (wallet: Wallet, ids: StepId[], fee: bigint, paid: boolean, adapter?: string, live?: Live, gaveUp?: boolean): Open => {
      const head = { open: true as const, wallet, factory: chain.factory.toLowerCase(), ...(adapter && { adapter: adapter.toLowerCase() }), ...(deps.logoMaxBytes !== undefined && { logoMaxBytes: deps.logoMaxBytes }), ...(deps.logoUpload !== undefined && { logoUpload: deps.logoUpload }) };
      // The relay takes a Solana wallet's begin that paid the fee (a begin of a token whose fee was paid before takes none), and sends the finish only.
      const relays = relayOn(wallet) && gaveUp !== true && !(paid && ids.includes("begin"));
      if (wallet === "solana" && !bySolgate && !relays && ids.includes("finish")) return { ...head, steps: [], reason: SOLANA_NEEDS_EVM, costsAre: COSTS_ARE };
      return {
        ...head, costsAre: COSTS_ARE,
        steps: ids.map((id): SetupStep => (id === "verify"
          ? VERIFY_BY_SOLGATE
          : (bySolgate && (id === "metadata" || id === "finish")) || (relays && id === "finish")
          ? { id, ...FREE, by: "solgate" }
          : { id, ...(wallet === "solana" && FREE), ...live?.[id], ...(id === "begin" && fee > 0n && !paid && { fee: { coin: wallet === "evm" ? "USDC" : "SOL", amount: fee.toString() } }) })),
      };
    };
    /**
 * What each step the wallet signs costs, from the proxy as it is now (a Rome call's gas is the proxy's estimate of that call, never a fixed number, because whether the call allocates storage changes it):
 * `eth_estimateGas` of the call from the requester. An EVM wallet pays that gas times the Rome chain's gas price (USDC); a Solana wallet's call takes that many lamports (Rome's gas is the lamports its signer spends). A step is priced
 * as soon as its call can be built and estimated: `begin` once the requester is known and its values are (the origin chain's, or the Rome copy's), `metadata` and `finish` once a setup is begun. An answer of 21,000 is priced like any
 * estimate (the proxy's floor of an emulation that succeeded: it saw no new account); only an error answer is no estimate, and a step with none has no figure (it is priced at its step; the page asks again every 15 seconds). A step Solgate sends is free to the wallet and is not estimated.
 * Undefined when nothing can be priced (no requester, no node for estimates, a gas price that cannot be read).
 */
    async function liveCosts(wallet: Wallet, ids: StepId[], ctx: { origin: OriginRef; who: Requester | undefined; fee: bigint; paid: boolean; begin?: BeginArgs | undefined; adapter?: Hex | undefined }): Promise<Live | undefined> {
      const gas = deps.gas;
      const who = ctx.who;
      if (!gas || !who) return undefined;
      const { origin } = ctx;
      const mine = ids.filter((id) => id !== "verify" && !(bySolgate && (id === "metadata" || id === "finish")) && !(wallet === "solana" && id === "finish"));
      if (mine.length === 0) return undefined;
      /** The call of a step, as the page sends it; null when it cannot be built yet. */
      const callOf = async (id: StepId): Promise<{ data: Hex; value?: Hex } | null> => {
        const args2 = [origin.network, origin.token as Hex] as const;
        if (id === "finish") return ctx.adapter ? { data: encodeFunctionData({ abi: callAbi, functionName: "finish", args: args2 }) } : null;
        if (id === "metadata") {
          if (!ctx.adapter) return null;
          if (!deps.v6) return { data: encodeFunctionData({ abi: callAbi, functionName: "metadata", args: args2 }) };
          const account = metadataAccountOf(programOf(await view<Hex>(ctx.adapter, splAdapterAbi, "mintId")));
          return { data: encodeFunctionData({ abi: callAbi, functionName: "metadata", args: [...args2, account.account, account.bump] }) };
        }
        if (id !== "begin" || ctx.adapter || !ctx.begin) return null;
        const { name, symbol, decimals, splDecimals } = ctx.begin;
        const salt = keccak256(toHex(`${who.address}:${origin.network}:${origin.token}`));
        const head = [...args2, name, symbol, decimals] as const;
        if (wallet === "evm") {
          const value = ctx.fee > 0n && !ctx.paid ? toHex(ctx.fee) : undefined;
          const data = splDecimals === undefined ? encodeFunctionData({ abi: callAbi, functionName: "begin", args: [...head, salt] }) : encodeFunctionData({ abi: callAbi, functionName: "begin", args: [...head, splDecimals, salt] });
          return { data, ...(value && { value }) };
        }
        if (!who.solanaKey) return null;
        const data = splDecimals === undefined
          ? encodeFunctionData({ abi: callAbi, functionName: "beginFromSolana", args: [...head, salt, who.solanaKey, ctx.fee] })
          : encodeFunctionData({ abi: callAbi, functionName: "beginFromSolana", args: [...head, splDecimals, salt, who.solanaKey, ctx.fee] });
        return { data };
      };
      try {
        const price = wallet === "evm" ? BigInt((await deps.cache.getOrLoad<string>(`setup-gas-price:${deps.romeChainId}:${chain.network}`, STEPS_TTL_SECONDS, async () => (await gas.price(chain.network)).toString()))!) : 0n;
        const out: Live = {};
        await Promise.all(mine.map(async (id) => {
          const call = await callOf(id);
          if (!call) return;
          const units = await deps.cache.getOrLoad<string>(`setup-gas:${deps.romeChainId}:${chain.network}:${id}:${origin.network}:${origin.token}:${who.address}`, STEPS_TTL_SECONDS, async () => (await gas.estimate(chain.network, { to: chain.factory, ...call, from: who.address })).toString()).then((u) => BigInt(u!), () => null);
          if (units === null) return;
          out[id] = wallet === "evm" ? { romeGasUsdc: usdcOfWei(units * price) } : { romeGasUsdc: "0", sol: { lamports: Number(units), paidBy: "wallet" } };
        }));
        return out;
      } catch {
        return undefined;
      }
    }
    /**
 * What is left for a setup pending: a setup the owner began is the owner's to finish. Otherwise `metadata` is left only until the adapter has made its metadata (a repeat reverts). In v1 the name comes first, then the finish. In book
 * mode the factory is v2, which names only an adapter the book holds as canonical (`NotMappedYet`): the finish comes first, then the name.
 */
    const leftFor = async (pending: Hex, owners: boolean): Promise<StepId[]> => {
      if (owners) return [];
      const named = await view<boolean>(pending, splAdapterAbi, "metadataCreated");
      if (deps.book === true) return named ? ["finish"] : ["finish", "metadata"];
      return named ? ["finish"] : ["metadata", "finish"];
    };
    /** Book mode: a setup that is finished (someone finished it, or the worker did) and whose adapter is not named has its name left, as the one step. A read that fails says no step: the setup is shown as done, never as a name that would revert. */
    const nameLeft = async (adapter: Hex): Promise<StepId[]> => {
      if (deps.book !== true) return [];
      try {
        return (await view<boolean>(adapter, splAdapterAbi, "metadataCreated")) ? [] : ["metadata"];
      } catch {
        return [];
      }
    };

    /**
 * Book mode: what the book says of the origin, before any step is offered gate): an origin it routes by its issuer or refuses has no Rome-copy path, and with the list closed an origin the verified list does not name has none yet.
 * Factory v2's `begin` reverts on such an origin; the page must not offer the signature. Null: open and admitted (or v1 mode, which has no book).
 */
    async function gate(network: number, born: Hex): Promise<{ reason: "route" | "not_verified"; route?: SetupRoute } | null> {
      const r = deps.book === true ? deps.route : undefined;
      if (!r) return null;
      const route = await r.routeOf(network, born);
      if (route) return { reason: "route", route };
      return (await r.admits(network, born)) ? null : { reason: "not_verified" };
    }

    /** Book mode: whether the bridge maps the origin to a wrapper that is neither its default proxy nor the book's canonical adapter; `begin` would book the fee and `finish` would revert (AlreadyMapped). */
    async function mappedElsewhere(origin: { network: number; asset: Hex }): Promise<boolean> {
      const canonicalOf = deps.route?.canonicalOf;
      if (deps.book !== true || !canonicalOf) return false;
      const bridge = await chain.romeBridge();
      const mapped = (await view<Hex>(bridge, bridgeAbi, "tokenInfoToWrappedToken", [tokenKeyOf(origin.network, origin.asset)])).toLowerCase();
      if (mapped === zeroAddress) return false;
      const [proxy, canonical] = await Promise.all([view<Hex>(bridge, bridgeAbi, "computeTokenProxyAddress", [origin.network, origin.asset]), canonicalOf(origin.network, origin.asset)]);
      return mapped !== proxy.toLowerCase() && mapped !== canonical.toLowerCase();
    }

    /** What an origin-first answer says of where the token is on this Rome chain: the Rome chain and the address the bridge computes for its copy (made or not), and the origin. */
    async function romeFacts(origin: OriginRef): Promise<{ romeNetwork: number; romeToken: string; origin: OriginRef }> {
      const proxy = await view<Hex>(await chain.romeBridge(), bridgeAbi, "computeTokenProxyAddress", [origin.network, origin.token]);
      return { romeNetwork: chain.network, romeToken: proxy.toLowerCase(), origin: originRef(origin) };
    }

    /** Factory v8: a setup begun or finished with no copy on Rome is the same card as one asked by its Rome address: the token's proxy address, its origin and the adapter's own name, symbol and decimals (what `begin` was sent). */
    async function withAdapterFacts<T extends SetupSteps>(answer: T, origin: OriginRef, adapter: Hex): Promise<SetupSteps> {
      if (!deps.v6) return { ...answer, ...(await romeFacts(origin)) } as SetupSteps;
      const [name, symbol, decimals] = await Promise.all([view<string>(adapter, splAdapterAbi, "name"), view<string>(adapter, splAdapterAbi, "symbol"), view<number>(adapter, splAdapterAbi, "decimals")]);
      return { ...answer, ...(await romeFacts(origin)), meta: { name, symbol, decimals: Number(decimals) } } as SetupSteps;
    }

    /** Every read is the factory's or the bridge's; a revert means "cannot say" (no steps), and any other failure is a 503 (UpstreamError), never cached. */
    async function load(network: number, born: Hex, wallet: Wallet, who?: Requester): Promise<SetupSteps> {
      const token: Hex = born;
      try {
        if (!(await isOpen())) return CLOSED;
        const key = tokenKeyOf(network, token);
        const [mapped, pending, owners, paid, fee] = await factoryFacts(key, wallet);
        if (mapped !== zeroAddress) {
          // Finished, with the name left (book mode): the factory takes the name now, so it is estimated and priced at its step.
          const left = await nameLeft(mapped);
          return await withAdapterFacts({ ...base(wallet, left, fee, paid, mapped, await liveCosts(wallet, left, { origin: { network, token }, who, fee, paid, adapter: mapped })), state: "set_up" as const }, { network, token }, mapped);
        }
        const shut = await gate(network, token);
        if (shut) return { ...base(wallet, [], fee, paid), state: "not_eligible", reason: shut.reason, ...(shut.route && { route: shut.route }) };
        if (await mappedElsewhere({ network, asset: token })) return { ...base(wallet, [], fee, paid), state: "owner_only", reason: "other_wrapper" };
        if (pending !== zeroAddress) {
          const left = await leftFor(pending, owners);
          return await withAdapterFacts({ ...base(wallet, left, fee, paid, pending, await liveCosts(wallet, left, { origin: { network, token }, who, fee, paid, adapter: pending }), await relayGaveUp(wallet, pending)), state: "pending" as const }, { network, token }, pending);
        }
        const all: StepId[] = ["begin", ...(deps.book === true ? (["finish", "metadata"] as const) : (["metadata", "finish"] as const))];
        let offered: { values: OriginValues; splDecimals: number } | undefined;
        if (deps.v6) {
          const offer = await offerOf({ network, asset: token });
          if ("no" in offer) return { ...base(wallet, [], fee, paid), ...refusalOf(offer.no) };
          if (offer.verify) all.unshift("verify");
          offered = offer;
        }
        const fresh = { ...base(wallet, all, fee, paid, undefined, await liveCosts(wallet, all, { origin: { network, token }, who, fee, paid, begin: offered && { ...offered.values, splDecimals: offered.splDecimals } })), state: "new" as const };
        // Factory v8: asked by the origin, the offer carries what the card and `begin` need with or without a copy on Rome: the token's proxy address, its origin and the origin chain's values with the SPL decimals.
        return offered ? ({ ...fresh, ...(await romeFacts({ network, token })), meta: { ...offered.values, splDecimals: offered.splDecimals } } as SetupSteps) : fresh;
      } catch (e) {
        return failed(e);
      }
    }

    /** Asked by the origin, every open answer names the Rome chain, the proxy address the token's copy has (made or not) and the origin, so the page can tell which token an answer is for (a refusal or a route included). With the v6 switch off only a begun or finished setup does (`withAdapterFacts`). */
    const loadWithFacts = async (...a: Parameters<typeof load>): Promise<SetupSteps> => {
      const r = await load(...a);
      if (!deps.v6 || !r.open || "romeToken" in r) return r;
      const [network, token] = a;
      try {
        return { ...r, ...(await romeFacts({ network, token })) } as SetupSteps;
      } catch (e) {
        return failed(e);
      }
    };

    /** The token's own name, symbol and decimals on this Rome chain; null when no token answers at the address. */
    async function metaOf(token: Hex): Promise<SetupMeta | null> {
      try {
        const [name, symbol, decimals] = await Promise.all([view<string>(token, wrapperAbi, "name"), view<string>(token, wrapperAbi, "symbol"), view<number>(token, wrapperAbi, "decimals")]);
        return { name, symbol, decimals: Number(decimals) };
      } catch (e) {
        // No such call, or an answer that does not decode, is no token; an outage is not an answer (as routes/index.ts factoryWrapper).
        if (e instanceof CallReverted || e instanceof BaseError) return null;
        throw e;
      }
    }

    /** Whether the token is the Rome chain's wrapper of an SPL mint (it answers `mint_id`): it is on Solana already. */
    async function wrapsMint(token: Hex): Promise<boolean> {
      try {
        return !/^0x0{64}$/.test(await view<Hex>(token, wrapperAbi, "mint_id"));
      } catch (e) {
        if (e instanceof CallReverted || e instanceof BaseError) return false;
        throw e;
      }
    }

    /** Whether a pending adapter holds the name, symbol and decimals of the default ERC-20 (what the factory's `finish` compares, byte for byte). */
    async function beganWithOwn(adapter: Hex, own: SetupMeta): Promise<boolean> {
      const [name, symbol, decimals] = await Promise.all([view<string>(adapter, splAdapterAbi, "name"), view<string>(adapter, splAdapterAbi, "symbol"), view<number>(adapter, splAdapterAbi, "decimals")]);
      return name === own.name && symbol === own.symbol && Number(decimals) === own.decimals;
    }

    /** The origin token's own name, symbol and decimals, read on its own chain (what the attester reads). Null when the token does not answer them; an outage is thrown (no steps: the answer cannot be given). */
    async function originValues(network: number, asset: Hex): Promise<OriginValues | null> {
      try {
        const [name, symbol, decimals] = await Promise.all((["name", "symbol", "decimals"] as const).map((fn) => retried(() => deps.read<string | number>(network, asset, wrapperAbi, fn, []), { tries: 2 })));
        return { name: name as string, symbol: symbol as string, decimals: Number(decimals) };
      } catch (e) {
        if (e instanceof CallReverted || e instanceof BaseError) return null;
        throw e;
      }
    }

    /** What the answer for a refused offer says: no SPL decimals fit the supply (not eligible), or the origin's values cannot be verified (only the owner sets the token up). */
    const refusalOf = (no: "supply" | "not_attested"): { state: "not_eligible" | "owner_only"; reason: RomeSetupReason } => (no === "supply" ? { state: "not_eligible", reason: "supply" } : { state: "owner_only", reason: "not_attested" });

    /**
 * Factory v8 (the v6 client): what a requester is offered for an origin. The origin chain's values are the ones `begin` must send; they must pass the attester's own rules (attestrules.ts), and the factory's `verifiedMetadata` must be unset
 * (an attester is set to verify them: the `verify` step, and the ask the worker answers) or equal their hash (a wrong or changed verification is the owner's to repair). The SPL decimals come from the origin's total supply and the factory's lowest open value.
 * A read that fails is thrown (no steps: the answer cannot be given).
 */
    async function offerOf(origin: { network: number; asset: Hex }): Promise<{ no: "supply" | "not_attested" } | { values: OriginValues; splDecimals: number; verify: boolean }> {
      const v6 = deps.v6 as NonNullable<typeof deps.v6>;
      const key = tokenKeyOf(origin.network, origin.asset);
      const [hash, attester, values] = await Promise.all([view<Hex>(chain.factory, splFactoryAbi, "verifiedMetadata", [key]), view<Hex>(chain.factory, splFactoryAbi, "originAttester"), originValues(origin.network, origin.asset)]);
      if (!values) return { no: "not_attested" };
      const [supply, minOpen] = await Promise.all([retried(() => deps.read<bigint>(origin.network, origin.asset, supplyAbi, "totalSupply", []), { tries: 2 }), view<number>(chain.factory, factoryV6Abi, "minOpenSplDecimals")]);
      const why = declineReason(values, BigInt(supply), Number(minOpen), v6.headroomDivisor);
      if (why === "supply") return { no: "supply" };
      const verified = BigInt(hash) !== 0n;
      if (why === "name" || why === "decimals" || (verified ? valuesHash(values) !== hash.toLowerCase() : attester === zeroAddress)) return { no: "not_attested" };
      if (!verified) await v6.asks.ask(origin.network, origin.asset).catch(() => undefined);
      return { values, splDecimals: pickSplDecimals(values.decimals, BigInt(supply), Number(minOpen), v6.headroomDivisor) as number, verify: !verified };
    }

    /** Factory v6: the adapter's metadata account and bump, once the adapter is known and the name is a step. */
    async function withMetadataAccount(answer: SetupSteps): Promise<SetupSteps> {
      if (!deps.v6 || !answer.open || !answer.adapter || !answer.steps.some((s) => s.id === "metadata")) return answer;
      return { ...answer, metadata: metadataAccountOf(programOf(await view<Hex>(answer.adapter, splAdapterAbi, "mintId"))) } as SetupSteps;
    }

    /** The same steps for a token named by its address on this Rome chain. */
    async function loadRome(romeToken: Hex, wallet: Wallet, who?: Requester): Promise<SetupSteps> {
      try {
        if (!(await isOpen())) return CLOSED;
        const bridge = await chain.romeBridge();
        const [info, weth, meta] = await Promise.all([
          view<readonly [number, Hex]>(bridge, bridgeAbi, "wrappedTokenToTokenInfo", [romeToken]),
          view<Hex>(bridge, bridgeAbi, "WETHToken").catch((e: unknown) => (e instanceof CallReverted ? zeroAddress : Promise.reject(e))),
          metaOf(romeToken),
        ]);
        const romeNetwork = chain.network;
        const no = (state: "owner_only" | "not_eligible", reason: RomeSetupReason, more: { origin?: { network: number; token: string }; meta?: SetupMeta | null } = {}): SetupSteps => ({
          ...base(wallet, [], 0n, false), state, reason, romeNetwork, romeToken, ...(more.origin && { origin: more.origin }), ...(more.meta && { meta: more.meta }),
        });
        // The chain's ETH token is set up by Rome itself.
        if (romeToken === weth.toLowerCase()) return no("not_eligible", "eth");
        const born = info[1].toLowerCase() as Hex;
        // The bridge made no copy at this address: the chain's wrapper of an SPL mint (on Solana already), a token born on the Rome chain (only Rome can set it up) or no token at all.
        if (born === zeroAddress) return !meta ? no("not_eligible", "not_a_token") : (await wrapsMint(romeToken)) ? no("not_eligible", "solana_token", { meta }) : no("owner_only", "rome_native", { meta });
        const origin = { network: Number(info[0]), token: born };
        const key = tokenKeyOf(origin.network, born);
        const [[adapter, pending, owners, paid, fee], mapped, proxy] = await Promise.all([
          factoryFacts(key, wallet),
          view<Hex>(bridge, bridgeAbi, "getTokenWrappedAddress", [origin.network, born]),
          view<Hex>(bridge, bridgeAbi, "computeTokenProxyAddress", [origin.network, born]),
        ]);
        const here = { origin, meta };
        const withMeta = (state: RomeSetupState, ids: StepId[], adapterAt?: string, reason?: RomeSetupReason, live?: Live, gaveUp?: boolean): SetupSteps => {
          const o = base(wallet, ids, fee, paid, adapterAt, live, gaveUp);
          return { ...o, state, ...(reason && o.reason === undefined && { reason }), romeNetwork, romeToken, origin, ...(meta && { meta }) };
        };
        if (adapter !== zeroAddress) {
          const left = await nameLeft(adapter);
          return withMeta("set_up", left, adapter, undefined, await liveCosts(wallet, left, { origin, who, fee, paid, adapter }));
        }
        const shut = await gate(origin.network, born);
        if (shut) return { ...withMeta("not_eligible", [], undefined, shut.reason), ...(shut.route && { route: shut.route }) };
        // Only the bridge's own default ERC-20 can be set up by anyone: the factory's `finish` refuses a token the bridge maps to anything else.
        if (romeToken !== proxy.toLowerCase() || (mapped !== zeroAddress && mapped !== proxy)) return no("owner_only", "other_wrapper", here);
        // A token asked for by its Rome address needs its copy to exist: with none there is nothing to set up.
        if (mapped === zeroAddress || !meta) return no("not_eligible", "not_claimed", here);
        // Factory v8 (the v6 client): the setup is offered with the origin chain's values and the SPL decimals the app picks, after a `verify` by Solgate's attester while the factory holds no hash of them. A pending setup of a non-owner always carries the verified values (`begin` checks them), so it needs no check here.
        const eligible = async (ids: StepId[]): Promise<SetupSteps> => {
          if (!deps.v6) return withMeta("eligible", ids, undefined, undefined, await liveCosts(wallet, ids, { origin, who, fee, paid, begin: { name: meta.name, symbol: meta.symbol, decimals: meta.decimals } }));
          const offer = await offerOf({ network: origin.network, asset: origin.token });
          if ("no" in offer) return withMeta(refusalOf(offer.no).state, [], undefined, refusalOf(offer.no).reason);
          const offered: StepId[] = offer.verify ? ["verify", ...ids] : ids;
          return { ...withMeta("eligible", offered, undefined, undefined, await liveCosts(wallet, offered, { origin, who, fee, paid, begin: { ...offer.values, splDecimals: offer.splDecimals } })), meta: { ...offer.values, splDecimals: offer.splDecimals } } as SetupSteps;
        };
        const all: StepId[] = deps.book === true ? ["begin", "finish", "metadata"] : ["begin", "metadata", "finish"];
        if (pending !== zeroAddress) {
          // `begin` does not check the values it was given; `finish` does (the adapter's name, symbol and decimals against the default ERC-20's), except for a setup the owner began. A requester must not be sent to spend gas on steps that cannot end. The factory v8 compares them with the verified hash instead, at `begin`.
          if (!deps.v6 && !owners && !(await beganWithOwn(pending, meta))) return withMeta("pending", [], pending, "pending_mismatch");
          const left = await leftFor(pending, owners);
          return withMeta("pending", left, pending, undefined, await liveCosts(wallet, left, { origin, who, fee, paid, adapter: pending }), await relayGaveUp(wallet, pending));
        }
        return await eligible(all);
      } catch (e) {
        return failed(e);
      }
    }

    const loadRomeWithAccount = async (...a: Parameters<typeof loadRome>) => withMetadataAccount(await loadRome(...a)).catch(failed);

    /** The wallet's tokens among its Begun events: begun with steps left, begun and only an EVM wallet can carry on, finished with the name left, or finished. One per origin (the newest begin), and only while the factory's pending or mapped adapter is the one this wallet began. A read that fails leaves that setup out. */
    async function mine(entries: BegunEntry[], wallet: Wallet, cut = true): Promise<MySetup[]> {
      const newest = cut ? onePerOrigin(entries).slice(0, MINE_MAX) : entries;
      const found = await Promise.all(newest.map(async (e): Promise<MySetup | null> => {
        try {
          const bridge = await chain.romeBridge();
          const proxy = (await view<Hex>(bridge, bridgeAbi, "computeTokenProxyAddress", [e.network, e.token])).toLowerCase() as Hex;
          // A setup begun from the origin with no copy on Rome (factory v8: no first claim) has no token at the proxy yet: it is read by its origin, and its name, symbol and decimals are the adapter's.
          const a = await loadRomeWithAccount(proxy, wallet).catch(() => null);
          const copy = a && a.open && "romeToken" in a && a.meta && a.origin ? a : null;
          const o = copy ?? (await loadWithFacts(e.network, e.token, wallet).catch(() => null));
          if (!o || !o.open || (o.state !== "pending" && o.state !== "set_up")) return null;
          if (o.adapter !== e.adapter) return null;
          // A pending setup with nothing to do and no reason (its values differ from the token's own) is no setup to show.
          const carryOn = o.state === "set_up" || o.steps.length > 0 || o.reason === SOLANA_NEEDS_EVM;
          if (!carryOn) return null;
          const shown = copy ? { romeNetwork: copy.romeNetwork, romeToken: copy.romeToken, origin: copy.origin as OriginRef, ...(copy.meta as SetupMeta) } : await (async () => {
            const [name, symbol, decimals] = await Promise.all([view<string>(e.adapter, splAdapterAbi, "name"), view<string>(e.adapter, splAdapterAbi, "symbol"), view<number>(e.adapter, splAdapterAbi, "decimals")]);
            return { romeNetwork: chain.network, romeToken: proxy, origin: originRef(e), name, symbol, decimals: Number(decimals) };
          })();
          return { romeNetwork: shown.romeNetwork, romeToken: shown.romeToken, adapter: e.adapter, origin: shown.origin, name: shown.name, symbol: shown.symbol, decimals: shown.decimals, state: o.state, left: o.steps.map((x) => x.id), ...(o.reason === SOLANA_NEEDS_EVM && { reason: o.reason }), ...(!copy && { noCopy: true as const }) };
        } catch {
          return null;
        }
      }));
      return found.filter((x): x is MySetup => x !== null);
    }

    /** The finished setups among the wallet's Begun events of the registry's earlier factories: one per origin, only while that factory still marks the adapter it was begun for as bound and, in book mode, only while Solgate still carries that adapter (the book's canonical form of the origin, or a legacy row: no canonical form and the bridge still maps the origin to it). A read that fails leaves that token out. */
    async function mineEarlier(entries: EarlierEntry[], cut = true): Promise<MySetup[]> {
      const newest = cut ? onePerOrigin(entries).slice(0, MINE_MAX) : entries;
      const found = await Promise.all(newest.map(async (e): Promise<MySetup | null> => {
        try {
          const { network, token, adapter, factory } = e;
          const [bound, mapped] = await Promise.all([view<boolean>(factory, splFactoryAbi, "isAdapter", [adapter]), view<Hex>(factory, splFactoryAbi, "adapterOf", [tokenKeyOf(network, token)])]);
          if (!bound || mapped.toLowerCase() !== adapter) return null;
          const bridge = await chain.romeBridge();
          const canonicalOf = deps.book === true ? deps.route?.canonicalOf : undefined;
          if (canonicalOf) {
            const canonical = (await canonicalOf(network, token)).toLowerCase();
            if (canonical !== adapter && (canonical !== zeroAddress || (await view<Hex>(bridge, bridgeAbi, "tokenInfoToWrappedToken", [tokenKeyOf(network, token)])).toLowerCase() !== adapter)) return null;
          }
          const proxy = (await view<Hex>(bridge, bridgeAbi, "computeTokenProxyAddress", [network, token])).toLowerCase();
          const meta = await metaOf(proxy as Hex);
          if (!meta) return null;
          return { romeNetwork: chain.network, romeToken: proxy, adapter, origin: { network, token }, name: meta.name, symbol: meta.symbol, decimals: meta.decimals, state: "set_up", left: [] };
        } catch {
          return null;
        }
      }));
      return found.filter((x): x is MySetup => x !== null);
    }

    return {
      load: async (...a: Parameters<typeof load>) => withMetadataAccount(await loadWithFacts(...a)).catch(failed),
      loadRome: loadRomeWithAccount,
      mine,
      mineEarlier,
    };
  }

  /**
 * The requester (`from`): an EVM wallet's address, or a Solana wallet's public key (its Rome address is derived). The estimates of its calls run from there. An EVM address with a Solana wallet names nobody and is left out. Refused when it is neither.
 */
  const requesterOf = (from: string | undefined, wallet: Wallet): Requester | undefined => {
    if (from === undefined) return undefined;
    if (wallet === "evm") {
      if (!EVM_ADDRESS.test(from)) throw new ApiError(400, "bad_from", "from must be the requester's address.");
      return { address: from.toLowerCase() as Hex };
    }
    if (EVM_ADDRESS.test(from)) return undefined;
    try {
      const key = new PublicKey(from).toBytes();
      return { address: romeAddressOf(key), solanaKey: bytesToHex(key) };
    } catch {
      throw new ApiError(400, "bad_from", "from must be the requester's address, or a Solana wallet's public key.");
    }
  };

  /** The wallet of a `mine` ask, an EVM address or a Solana public key, and the address its setups were begun from (a Solana wallet's Rome address). */
  const callerOf = (wallet: string | undefined): { kind: Wallet; caller: Hex } => {
    if (wallet !== undefined && EVM_ADDRESS.test(wallet)) return { kind: "evm", caller: wallet.toLowerCase() as Hex };
    try {
      const key = new PublicKey(wallet ?? "").toBytes();
      if (!wallet?.startsWith("0x")) return { kind: "solana", caller: romeAddressOf(key) };
    } catch { /* not a key */ }
    throw new ApiError(400, "bad_wallet", "wallet must be an EVM address or a Solana public key.");
  };

  return {
    /** The tokens the wallet (`?wallet=<EVM address or Solana public key>`) set up, newest first: the unfinished ones the page offers to resume, then the finished ones (an earlier factory's too). From the saved Begun events and the factory; none when the API keeps no Begun copy. */
    async mine(client: string, q: Record<string, string | undefined>): Promise<{ setups: MySetup[]; next?: number | null }> {
      if (!mineLimit(clientKey(client))) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const { kind, caller } = callerOf(q["wallet"]);
      if (q["after"] !== undefined && !deps.paging) throw new ApiError(400, "bad_request", "Paging is not on.");
      const after = q["after"] === undefined ? 0 : Number(q["after"]);
      if (!/^\d+$/.test(q["after"] ?? "0") || after > MINE_AFTER_MAX) throw new ApiError(400, "bad_after", "after must be a position, a whole number.");
      const chain = romeChainOf(q["romeNetwork"] === undefined ? deps.romeNetworkId : Number(q["romeNetwork"]));
      if (!chain) throw new ApiError(400, "unknown_chain", "That is not a Rome chain we serve.");
      const begun = deps.begun;
      if (!begun) return { setups: [] };
      if (deps.paging) {
        return (await deps.cache.getOrLoad<{ setups: MySetup[]; next: number | null }>(`setup-mine:${chain.romeChainId}:${chain.network}:${kind}:${caller}:${after}`, STEPS_TTL_SECONDS, async () => {
          const reads = on(chain);
          // The candidates by position, before any chain read: the wallet's Begun entries, one per origin, newest first, then the earlier factories'. A page is the next MINE_MAX of them and makes only their reads, so it can hold fewer (a read can leave one out).
          const own = onePerOrigin(await begun.byCaller(caller));
          const earlier = deps.earlier ? onePerOrigin(await deps.earlier.byCaller(caller).catch((): EarlierEntry[] => [])) : [];
          const end = after + MINE_MAX;
          const [mineOwn, mineOld] = await Promise.all([reads.mine(own.slice(after, end), kind, false), reads.mineEarlier(earlier.slice(Math.max(0, after - own.length), Math.max(0, end - own.length)), false)]);
          // One token per origin: the configured factory's word first. A later page's repeat of an origin is the page's to drop (the first setup it holds stays).
          const taken = new Set(mineOwn.map((s) => `${s.origin.network}:${s.origin.token}`));
          return { setups: [...mineOwn, ...mineOld.filter((s) => !taken.has(`${s.origin.network}:${s.origin.token}`))], next: end < own.length + earlier.length ? end : null };
        }))!;
      }
      return (await deps.cache.getOrLoad<{ setups: MySetup[] }>(`setup-mine:${chain.romeChainId}:${chain.network}:${kind}:${caller}`, STEPS_TTL_SECONDS, async () => {
        const reads = on(chain);
        const own = await reads.mine(await begun.byCaller(caller), kind);
        const earlier = deps.earlier ? await deps.earlier.byCaller(caller).then((e) => reads.mineEarlier(e)).catch((): MySetup[] => []) : [];
        // One token per origin: the configured factory's word first.
        const taken = new Set(own.map((s) => `${s.origin.network}:${s.origin.token}`));
        return { setups: [...own, ...earlier.filter((s) => !taken.has(`${s.origin.network}:${s.origin.token}`))] };
      }))!;
    },
    /** The steps for `?originNetwork=<id>&originToken=<0x>&wallet=evm|solana`, or for `?romeNetwork=<id>&romeToken=<0x>&wallet=evm|solana` (a Rome chain's network id and the token's address on it); with `&from=` (the requester's EVM address, or a Solana wallet's public key) each step is priced from the proxy's estimate of its call when it can be. */
    async steps(client: string, q: Record<string, string | undefined>): Promise<SetupSteps> {
      if (!limit(clientKey(client))) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      if (q["romeToken"] !== undefined || q["romeNetwork"] !== undefined) {
        if (q["originNetwork"] !== undefined || q["originToken"] !== undefined) throw new ApiError(400, "bad_request", "Ask by romeNetwork and romeToken or by originNetwork and originToken, not both.");
        const romeToken = q["romeToken"] ?? "";
        if (!EVM_ADDRESS.test(romeToken) || romeToken.toLowerCase() === zeroAddress) throw new ApiError(400, "bad_token", "romeToken must be the token's address on the Rome chain.");
        if (q["wallet"] !== "evm" && q["wallet"] !== "solana") throw new ApiError(400, "bad_wallet", "wallet must be evm or solana.");
        const kind = q["wallet"];
        const romeNetwork = Number(q["romeNetwork"]);
        if (!/^\d+$/.test(q["romeNetwork"] ?? "") || !Number.isSafeInteger(romeNetwork) || romeNetwork > 0xffffffff) throw new ApiError(400, "bad_network", "romeNetwork must be the Rome chain's network id, a whole number.");
        const chain = romeChainOf(romeNetwork);
        if (!chain) throw new ApiError(400, "unknown_chain", "That is not a Rome chain we serve.");
        const lowerRome = romeToken.toLowerCase() as Hex;
        const from = requesterOf(q["from"], kind);
        return (await deps.cache.getOrLoad<SetupSteps>(`setup-steps:${chain.romeChainId}:rome:${romeNetwork}:${lowerRome}:${kind}${from ? `:${from.address}` : ""}`, STEPS_TTL_SECONDS, () => on(chain).loadRome(lowerRome, kind, from)))!;
      }
      const network = Number(q["originNetwork"]);
      const token = q["originToken"];
      if (!/^\d+$/.test(q["originNetwork"] ?? "") || !Number.isSafeInteger(network) || network > 0xffffffff) throw new ApiError(400, "bad_network", "originNetwork must be the token's home chain id, a whole number.");
      if (!token || !EVM_ADDRESS.test(token)) throw new ApiError(400, "bad_token", "originToken must be the token's address on its home chain.");
      if (token.toLowerCase() === zeroAddress) throw new ApiError(400, "bad_token", "Rome sets ETH up itself.");
      if (q["wallet"] !== "evm" && q["wallet"] !== "solana") throw new ApiError(400, "bad_wallet", "wallet must be evm or solana.");
      const wallet = q["wallet"];
      const lower = token.toLowerCase() as Hex;
      const from = requesterOf(q["from"], wallet);
      // A token "born" on a Rome chain is on that chain already: the factory refuses it as an origin (InvalidOrigin). Answer as the romeNetwork form does (owner_only for a Rome-native token, not_eligible for the wrapper of an SPL mint) rather than steps it would refuse.
      const romeOrigin = romeChainOf(network);
      if (romeOrigin) return (await deps.cache.getOrLoad<SetupSteps>(`setup-steps:${romeOrigin.romeChainId}:rome:${network}:${lower}:${wallet}${from ? `:${from.address}` : ""}`, STEPS_TTL_SECONDS, () => on(romeOrigin).loadRome(lower, wallet, from)))!;
      return (await deps.cache.getOrLoad<SetupSteps>(`setup-steps:${deps.romeChainId}:${network}:${lower}:${wallet}${from ? `:${from.address}` : ""}`, STEPS_TTL_SECONDS, () => on(romeChainOf(deps.romeNetworkId)!).load(network, lower, wallet, from)))!;
    },
  };
}

export type SetupStepsService = ReturnType<typeof createSetupSteps>;
