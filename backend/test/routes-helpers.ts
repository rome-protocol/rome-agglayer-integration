import { decodeFunctionData, encodeErrorResult, encodeFunctionResult, encodePacked, keccak256, zeroAddress, type Abi, type Hex } from "viem";
import { deriveAuthorityPda, pubkeyToBytes32, syntheticAddress } from "@rome-protocol/sdk";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { workerAdapterAbi, workerBridgeAbi } from "../src/worker/abis.js";
import { assetBookAbi, bridgeAbi, e1Abi, erc20Abi, factoryAbi, helperAbi, tokenProbeAbi, wrapperAbi } from "../src/routes/abis.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CallReverted, type RouteReads } from "../src/routes/reader.js";
import { tokenAccountOf } from "../src/routes/steps.js";
import { BOOK, FACTORY, WSOL } from "./api-helpers.js";
import { fakeSolana, key, mintAccount, metaplexAccount, metaplexAddress, type MintSpec } from "./mint-helpers.js";

export const SOLANA_WALLET = "Vote111111111111111111111111111111111111111";
export const SOLANA_ROME_ADDRESS = syntheticAddress(SOLANA_WALLET).toLowerCase() as Hex;
export const EVM_WALLET = "0x00000000000000000000000000000000000000c1";
export const RECIPIENT = "0x00000000000000000000000000000000000000c2";
export const NEW_MINT = "Stake11111111111111111111111111111111111111";
export const PROGRAM_ID = "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf";

/** What the fake chains hold. Every field is the answer to one read behind a route. */
export interface World {
  splAllowance: bigint;
  bridgeAllowance: bigint;
  /** What the Rome address holds of the token (Rome balanceOf). */
  held: bigint;
  /** The ERC-20 allowance on the source chain (network 0 and others). */
  sourceAllowance: bigint;
  pdaExists: boolean;
  tokenAccountExists: boolean;
  /** The factory's wrapper for a mint; the zero address when none. */
  factoryWrapper: string;
  hookArmed: boolean;
  /** What Solana shows for NEW_MINT: a mint that declares its name and symbol in Metaplex, or in the mint itself; one that declares none; and the refusals. */
  newMint: "metaplex" | "token-2022-self" | "no-name" | "armed-hook" | "non-transferable" | "not-a-mint";
  /**
 * What the wrapper factory's `preview(NEW_MINT)` answers: the two strings, or one of the wrapper factory's errors by name; "down" is an outage (no answer), "unknown-revert" a revert that is none of the wrapper factory's.
 * Unset: derived from `newMint` (a mint that declares a name gives "Newcoin (Rome)" and "roNEW"; one with none gives NoName).
 */
  preview?: { name: string; symbol: string } | { error: string } | "down" | "unknown-revert";
  /** Per mint (32 bytes, lower case hex), overriding `preview`: the table the vector tests build from the wrapper factory's own fixtures. */
  previewOf?: (mint32: string) => NonNullable<World["preview"]> | undefined;
  /** The asset book's answers, when a test runs book mode (AGGLAYER_ASSET_BOOK). */
  book?: BookWorld;
  /** The wrapper factory's `wrapper_kind_by_mint` per Solana mint (0 none, 1 cached, 2 hooked); a mint not named is 0. "down" is an outage. */
  wrapperKinds?: Record<string, number> | "down";
  /** Token probes of an EVM token: the address its `identityRegistry` (ERC-3643) answers, and the one its `getDSService(uint256)` (DS Token) answers. A token not named here reverts on both. */
  probes?: Record<string, { identityRegistry?: string; dsService?: string }>;
  /** EVM tokens whose EIP-1967 implementation slot is set (an upgradeable proxy). */
  upgradeable?: string[];
  /** What a wrapper answers to name and decimals. */
  wrapperName: string;
  wrapperDecimals: number;
  /** The token program that owns the mint (base58). */
  tokenProgram: string;
  /** What the source chain's bridge answers to getTokenWrappedAddress; the zero address when it holds no wrapped token. */
  wrappedOnSource: string;
  /** What Rome's bridge answers to wrappedTokenToTokenInfo: where a token it wrapped was born; the zero address when it wrapped none. */
  romeWrapped: { network: number; token: string };
  /** What a wrapper contract answers to mint_id and symbol; "none" is a contract that has neither call. */
  wrapperMint: string | "none";
  /** What a token answers to wrapper (an adapter's wrapper); "none" is a token with no such call. Absent: none. */
  adapterWrapper?: string | "none";
  wrapperSymbol: string;
  /** What the destination bridge answers to isClaimed. */
  claimedOnChain: boolean;
  /** Chains whose bridge answers isEmergencyState with true (paused). Any other chain's bridge is not paused. */
  paused: number[];
  /** isEmergencyState alone fails like an outage (every other read answers). */
  pausedReadDown?: boolean;
  /** What each chain's bridge says its own coin is (gasTokenNetwork, gasTokenAddress) and its WETHToken. A chain not named here has ETH as its coin: (0, 0x0) and no WETH. */
  coins: Record<number, { gasNetwork: number; gasAddress: string; weth: string; /** abi.encode(name, symbol, decimals) of the gas token; empty ("0x") when the bridge stores none. */ metadata?: Hex }>;
  /** Reads that should fail like an outage. */
  down: boolean;
}

/** What the fake asset book holds: the mints recorded "copied out" with their one Rome token, and the canonical adapter of each origin key (the keccak of the network and token). */
export interface BookWorld {
  copiedOut: string[];
  romeToken: Record<string, string>;
  canonical: Record<string, string>;
  /** Origin keys whose route is not open (`checkRoute` reverts). */
  closed?: string[];
  /** The bridge's bridge-manager role: the book once the role moved (the cutover). Unset: the book. */
  bridgeManager?: string;
  /** The factories the book lists as writers. Unset: the registry's factory v2. */
  writers?: string[];
  /** Solana mints the book blocks (an issuer route or a refusal names them), with the reason `mintBlockReason` answers. */
  blocked?: Record<string, string>;
  /** The route of an origin key (`routeOf`): its kind (0 open, 1 issuer, 2 not carried), reason and url. A key not named is open with no text. */
  routes?: Record<string, { kind: number; reason: string; url: string }>;
  /** The book's refusal events (OriginRefused, MintRefused), as the chain's logs: the API reads them for the url of a refused mint. Unset: the node serves no logs. */
  events?: ({ event: "MintRefused"; mint: string; reason: string; url: string } | { event: "OriginRefused"; network: number; origin: string; mint: string; reason: string; url: string } | { event: "IssuerRouteSet"; network: number; origin: string; mint: string })[];
  down?: boolean;
}
export const originKey = (network: number, origin: string): Hex => keccak256(encodePacked(["uint32", "address"], [network, origin as Hex]));

/** The selectors of the two symbol-index getters the wrapper factory drops: the wrapper factory reverts on both, as the real one does, and a test that sees one asked has found a read that must go. */
export const SYMBOL_GETTERS = ["0x02358ff8", "0x5c9dc67b"];

export const CLASSIC = TOKEN_PROGRAM_ID.toBase58();
export const TOKEN_2022 = TOKEN_2022_PROGRAM_ID.toBase58();

export const emptyWorld = (): World => ({
  splAllowance: 0n, bridgeAllowance: 0n, held: 0n, sourceAllowance: 0n, pdaExists: false, tokenAccountExists: false,
  factoryWrapper: zeroAddress, hookArmed: false, newMint: "metaplex", wrapperName: "Foo coin", wrapperDecimals: 6, tokenProgram:
    CLASSIC, wrappedOnSource: zeroAddress, romeWrapped: { network: 0, token:
      zeroAddress }, wrapperMint: WSOL, wrapperSymbol: "wFOO", claimedOnChain: false, paused: [], coins: {}, down: false,
});

const ABIS: Abi[] = [helperAbi, erc20Abi, factoryAbi, e1Abi, assetBookAbi, bridgeAbi, wrapperAbi, workerBridgeAbi, workerAdapterAbi, tokenProbeAbi];

/** Chains as a table: decodes each eth_call, answers from the world, and logs what was asked. */
export function fakeReads(world: World = emptyWorld(), romeNetworkId = 7) {
  const calls: { networkId: number; to: string; fn: string; args: readonly unknown[]; from: string | undefined }[] = [];
  /** The pause reads (isEmergencyState) of the quote and the claim route, kept apart: `calls` is what a route reads for its steps. */
  const pauseCalls: { networkId: number; to: string }[] = [];
  const solanaReads: string[] = [];
  const reads: RouteReads = {
    async evmCall(networkId, call) {
      if (world.down) throw new Error("the node did not answer");
      if (SYMBOL_GETTERS.includes(call.data.slice(0, 10))) {
        calls.push({ networkId, to: call.to, fn: "symbol-index getter", args: [], from: call.from });
        throw new CallReverted("execution reverted");
      }
      let decoded: { functionName: string; args: readonly unknown[]; abi: Abi } | undefined;
      for (const abi of ABIS) {
        try {
          decoded = { ...decodeFunctionData({ abi, data: call.data }), abi } as never;
          break;
        } catch {
          // try the next interface
        }
      }
      if (!decoded) throw new Error(`unexpected call ${call.data.slice(0, 10)}`);
      const { functionName: fn, args = [], abi } = decoded;
      if (fn === "isEmergencyState") pauseCalls.push({ networkId, to: call.to });
      else calls.push({ networkId, to: call.to, fn, args, from: call.from });
      const answer = (value: unknown): Hex => encodeFunctionResult({ abi, functionName: fn, result: value } as never);
      const onRome = networkId === romeNetworkId;
      switch (fn) {
        case "allowance_of": return answer(world.splAllowance);
        case "allowance": return answer(onRome ? world.bridgeAllowance : world.sourceAllowance);
        case "balanceOf": return answer(world.held);
        case "mint_info": return answer([pubkeyToBytes32(world.tokenProgram), 9, world.hookArmed ? pubkeyToBytes32(WSOL) : `0x${"0".repeat(64)}`, 0, 0]);
        case "wrappedTokenToTokenInfo": return answer([world.romeWrapped.network, world.romeWrapped.token]);
        case "getTokenWrappedAddress": return answer(world.wrappedOnSource);
        case "wrapper":
          if (world.adapterWrapper === undefined || world.adapterWrapper === "none") throw new CallReverted("execution reverted");
          return answer(world.adapterWrapper);
        case "mint_id":
          if (world.wrapperMint === "none" || (world.adapterWrapper !== undefined && world.adapterWrapper !== "none" && call.to.toLowerCase() !== world.adapterWrapper.toLowerCase())) throw new CallReverted("execution reverted");
          return answer(pubkeyToBytes32(world.wrapperMint));
        case "symbol": return answer(world.wrapperSymbol);
        case "name": return answer(world.wrapperName);
        case "decimals": return answer(world.wrapperDecimals);
        case "isClaimed": return answer(world.claimedOnChain);
        case "isEmergencyState":
          if (world.pausedReadDown) throw new Error("the node did not answer");
          return answer(world.paused.includes(networkId));
        case "gasTokenNetwork": return answer(world.coins[networkId]?.gasNetwork ?? 0);
        case "gasTokenAddress": return answer(world.coins[networkId]?.gasAddress ?? zeroAddress);
        case "WETHToken": return answer(world.coins[networkId]?.weth ?? zeroAddress);
        case "gasTokenMetadata": return answer(world.coins[networkId]?.metadata ?? "0x");
        case "token_by_mint": return answer(world.factoryWrapper);
        case "wrapper_kind_by_mint": {
          if (world.wrapperKinds === "down") throw new Error("the node did not answer");
          const hit = Object.entries(world.wrapperKinds ?? {}).find(([m]) => pubkeyToBytes32(m).toLowerCase() === String(args[0]).toLowerCase());
          return answer(hit?.[1] ?? 0);
        }
        case "preview": {
          const mint32 = String(args[0]).toLowerCase();
          const p = world.previewOf?.(mint32) ?? world.preview ?? (world.newMint === "no-name" ? { error: "NoName" } : { name: "Newcoin (Rome)", symbol: "roNEW" });
          if (p === "down") throw new Error("the node did not answer");
          if (p === "unknown-revert") throw new CallReverted("execution reverted: something else");
          if ("error" in p) throw new CallReverted("execution reverted", encodeErrorResult({ abi: e1Abi, errorName: p.error as never }));
          return answer([p.name, p.symbol]);
        }
        case "bridgeManager": return answer((world.book?.bridgeManager ?? BOOK).toLowerCase());
        case "isWriter": return answer((world.book?.writers ?? [FACTORY]).some((w) => w.toLowerCase() === String(args[0]).toLowerCase()));
        case "identityRegistry": case "getDSService": {
          const hit = world.probes?.[call.to.toLowerCase()];
          const found = fn === "identityRegistry" ? hit?.identityRegistry : hit?.dsService;
          if (!found) throw new CallReverted("execution reverted");
          return answer(found);
        }
        case "mintBlocked": case "mintBlockReason": case "routeOf": {
          const b = world.book;
          if (!b) throw new Error(`unexpected read ${fn}: the world has no asset book`);
          if (b.down) throw new Error("the node did not answer");
          const arg = String(args[0]).toLowerCase();
          if (fn === "routeOf") {
            const r = b.routes?.[arg] ?? { kind: 0, reason: "", url: "" };
            return answer({ kind: r.kind, transport: 0, evidence: 0, expiry: 0n, nonce: 0n, setAt: 0n, solanaMint: `0x${"0".repeat(64)}`, gatewaysHash: `0x${"0".repeat(64)}`, evidenceHash: `0x${"0".repeat(64)}`, evmSigner: zeroAddress, solanaSigner: `0x${"0".repeat(64)}`, reason: r.reason, url: r.url });
          }
          const hit = Object.entries(b.blocked ?? {}).find(([m]) => pubkeyToBytes32(m).toLowerCase() === arg);
          return answer(fn === "mintBlocked" ? hit !== undefined : (hit?.[1] ?? ""));
        }
        case "copiedOut": case "romeToken": case "canonical": case "checkRoute": {
          const b = world.book;
          if (!b) throw new Error(`unexpected read ${fn}: the world has no asset book`);
          if (b.down) throw new Error("the node did not answer");
          const arg = String(args[0]).toLowerCase();
          if (fn === "copiedOut") return answer(b.copiedOut.some((m) => pubkeyToBytes32(m).toLowerCase() === arg));
          if (fn === "romeToken") return answer(Object.entries(b.romeToken).find(([m]) => pubkeyToBytes32(m).toLowerCase() === arg)?.[1] ?? zeroAddress);
          if (fn === "canonical") return answer(b.canonical[arg] ?? zeroAddress);
          if (b.closed?.includes(arg)) throw new CallReverted("execution reverted", encodeErrorResult({ abi: assetBookAbi, errorName: "RouteNotOpen", args: [2] }));
          return answer(undefined);
        }
        default: throw new Error(`unexpected read ${fn}`);
      }
    },
    async solanaAccountExists(address) {
      if (world.down) throw new Error("the node did not answer");
      solanaReads.push(address);
      if (address === deriveAuthorityPda(SOLANA_ROME_ADDRESS, PROGRAM_ID).toBase58()) return world.pdaExists;
      if ([WSOL, NEW_MINT].some((m) => address === tokenAccountOf(SOLANA_WALLET, m, world.tokenProgram))) return world.tokenAccountExists;
      throw new Error(`unexpected account ${address}`);
    },
  };
  reads.storageAt = async (_networkId, address) => ((world.upgradeable ?? []).some((a) => a.toLowerCase() === address.toLowerCase()) ? `0x${"0".repeat(24)}${"1".repeat(40)}` : `0x${"0".repeat(64)}`) as Hex;
  // The book's refusal events, when the world has them: the node then serves logs (one block range, whatever the window).
  if (world.book?.events) {
    reads.blockNumber = async () => 1000;
    reads.logs = async (_networkId, q) => {
      const log = (world.book?.events ?? []).map((e) => {
        if (e.event === "MintRefused") return { topics: encodeEventTopics({ abi: assetBookAbi, eventName: "MintRefused", args: { mint: pubkeyToBytes32(e.mint) } }) as Hex[], data: encodeAbiParameters([{ type: "string" }, { type: "string" }], [e.reason, e.url]) };
        if (e.event === "IssuerRouteSet") return { topics: encodeEventTopics({ abi: assetBookAbi, eventName: "IssuerRouteSet", args: { originNetwork: e.network, originToken: e.origin as Hex } }) as Hex[], data: encodeAbiParameters([{ type: "bytes32" }, { type: "uint8" }, { type: "bytes32" }], [pubkeyToBytes32(e.mint), 1, `0x${"0".repeat(64)}`]) };
        return { topics: encodeEventTopics({ abi: assetBookAbi, eventName: "OriginRefused", args: { originNetwork: e.network, originToken: e.origin as Hex } }) as Hex[], data: encodeAbiParameters([{ type: "bytes32" }, { type: "string" }, { type: "string" }], [pubkeyToBytes32(e.mint), e.reason, e.url]) };
      });
      return q.fromBlock <= 1000 && q.toBlock >= 1 ? log.map((l, i) => ({ ...l, block: 500, index: i })) : [];
    };
  }
  return { reads, world, calls, pauseCalls, solanaReads, solana: solanaFor(world) };
}

/** Solana as the world shows it: NEW_MINT as `newMint` says, WSOL as a plain mint. */
export function solanaFor(world: World) {
  const spec = (): MintSpec => ({ program: world.newMint === "token-2022-self" || world.newMint === "armed-hook" || world.newMint === "non-transferable" ? "token-2022" : "token" });
  const accounts: Record<string, ReturnType<typeof mintAccount>> = {};
  const on = fakeSolana(new Proxy(accounts, {
    get(_t, address: string) {
      if (address === NEW_MINT) {
        switch (world.newMint) {
          case "not-a-mint": return undefined;
          case "token-2022-self": return mintAccount({ ...spec(), metadataPointer: NEW_MINT, metadata: { name: "Newcoin", symbol: "NEW", mint: NEW_MINT } });
          case "armed-hook": return mintAccount({ ...spec(), transferHook: key(9) });
          case "non-transferable": return mintAccount({ ...spec(), nonTransferable: true });
          default: return mintAccount(spec());
        }
      }
      if (address === metaplexAddress(NEW_MINT) && world.newMint === "metaplex") return metaplexAccount(NEW_MINT, "Newcoin", "NEW");
      if (address === WSOL) return mintAccount({ decimals: 9 });
      return undefined;
    },
  }));
  return on;
}

/** A call's function and arguments, addresses lower-cased (viem returns them checksummed). */
export function decode(abi: Abi, data: Hex): { functionName: string; args: unknown[] } {
  const d = decodeFunctionData({ abi, data });
  return { functionName: d.functionName, args: [...(d.args ?? [])].map((a) => (typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : a)) };
}
