import { PublicKey } from "@solana/web3.js";
import type { Cache } from "../db/cache.js";
import { solanaProgramsFileOf, type RegistrySource } from "./registry.js";
import { isSolanaAddress } from "./solana.js";
import type { SolanaAccount, SolanaReads } from "../routes/reader.js";
import { parseMint } from "../routes/mint.js";
import type { Hex } from "viem";

/** The mint_signer account of a Wormhole token bridge program: the mint authority of every wrapped copy it makes. */
export const mintSignerOf = (program: string): string => PublicKey.findProgramAddressSync([Buffer.from("mint_signer")], new PublicKey(program))[0].toBase58();

/** The EVM chain id behind a Wormhole chain id (Wormhole's own table: Ethereum 2, Sepolia 10002, and the other EVM chains it names). A token whose origin chain is one this deployment serves is a token AggLayer reaches. */
export const WORMHOLE_EVM_CHAIN: Record<number, number> = { 2: 1, 4: 56, 5: 137, 6: 43114, 10: 250, 14: 42220, 23: 42161, 24: 10, 30: 8453, 10002: 11155111, 10003: 421614, 10004: 84532, 10005: 11155420 };

/** Wormhole's WrappedMeta account of a wrapped mint: the PDA of "meta" and the mint under the token bridge program. */
export const wormholeMetaAddress = (program: string, mint: string): string => PublicKey.findProgramAddressSync([Buffer.from("meta"), new PublicKey(mint).toBuffer()], new PublicKey(program))[0].toBase58();

/** The origin of a wrapped mint: its Wormhole chain id and its token address on that chain. */
export type WormholeMeta = Record<"chain", number> & Record<"token", Hex>;

/**
 * What the WrappedMeta account says (the origin is read from the wrapped meta, create_wrapped.rs L196-197): the origin's Wormhole chain id (u16, little endian) and its token address (32 bytes), then the original
 * decimals. Only an account the token bridge program owns counts: a meta of any other program, a short one or none is no meta.
 */
export function wormholeMetaOf(program: string, account: SolanaAccount | null): WormholeMeta | null {
  if (!account || account.owner !== program || account.data.length < 35) return null;
  return { chain: account.data.readUInt16LE(0), token: `0x${account.data.subarray(2, 34).toString("hex")}` };
}

/**
 * Where a mint's Wormhole origin is read from (book mode): the meta account of the token bridge, not only the mint authority. A mint with a meta is Wormhole's copy, and its origin is "reached" when the chain the meta names is one this
 * deployment serves (AggLayer carries that token itself: Wormhole's copy is not carried out). A mint whose authority is the bridge's mint_signer and that has no meta cannot show its origin, so it counts as reached (fails closed). Each mint is read once;
 * a read that fails is thrown, never taken as "not Wormhole's".
 */
export function createWormholeOrigins(deps: { program: () => Promise<string | undefined>; authority: () => Promise<string | undefined>; solana: SolanaReads; /** Whether this deployment serves an EVM chain with this chain id (a chain that is not a Rome chain). */ reaches: (evmChainId: number) => Promise<boolean> }) {
  const seen = new Map<string, { chain: number } | "authority" | null>();
  async function read(mint: string, program: string): Promise<{ chain: number } | "authority" | null> {
    const kept = seen.get(mint);
    if (kept !== undefined) return kept;
    const meta = wormholeMetaOf(program, await deps.solana.account(wormholeMetaAddress(program, mint)));
    let found: { chain: number } | "authority" | null = meta ? { chain: meta.chain } : null;
    if (!found) {
      const authority = await deps.authority();
      if (authority && parseMint(mint, await deps.solana.account(mint))?.mintAuthority === authority) found = "authority";
    }
    seen.set(mint, found);
    return found;
  }
  return {
    /** Null: not a Wormhole copy (or the program is not known: nothing is marked). Otherwise it is one, and `reached` says whether AggLayer reaches its origin. */
    async originOf(mint: string): Promise<{ wormhole: true; reached: boolean } | null> {
      const program = await deps.program();
      if (!program) return null;
      const found = await read(mint, program);
      if (found === null) return null;
      if (found === "authority") return { wormhole: true, reached: true };
      const evm = WORMHOLE_EVM_CHAIN[found.chain];
      return { wormhole: true, reached: evm !== undefined && (await deps.reaches(evm)) };
    },
  };
}

export type WormholeOrigins = ReturnType<typeof createWormholeOrigins>;

/**
 * Where the Wormhole token bridge program of this deployment comes from. The setting WORMHOLE_TOKEN_BRIDGE_PROGRAM, when set, wins. Otherwise it is the
 * registry's `wormholeTokenBridge` in solana/programs/<cluster>.json, the cluster being the chain config's `solana.cluster`.
 * A missing file, field or cluster, or an address that is not a Solana address, means no token is marked (logged once per reason, never a boot error).
 * The registry's answer is kept in Redis like the other registry reads: a failed read keeps the last good copy, and only a cold start with no copy waits on it.
 */
export function createWormholeProgram(deps: { override?: string | undefined; registry: RegistrySource; /** The Solana cluster the chain settles on, from the chain config (its cached copy, so the registry's chain record is not read a second time). */ cluster: () => Promise<string | undefined>; cache: Cache; romeChainId: number; log: (event: string, fields?: Record<string, unknown>) => void }) {
  const reported = new Set<string>();
  const none = (reason: string): { program: null } => {
    if (!reported.has(reason)) {
      reported.add(reason);
      deps.log("wormhole token bridge not known: no token is marked as a Wormhole copy", { reason });
    }
    return { program: null };
  };

  async function load(): Promise<{ program: string | null }> {
    const cluster = await deps.cluster();
    if (typeof cluster !== "string" || cluster === "") return none("the chain config names no Solana cluster");
    const file = solanaProgramsFileOf(cluster);
    if (!file) return none(`the registry has no Solana programs file for the cluster "${cluster}"`);
    const programs = await deps.registry.solanaPrograms(file);
    if (!programs) return none(`the registry has no solana/programs/${file}.json`);
    const program = programs.wormholeTokenBridge;
    if (typeof program !== "string" || program === "") return none(`solana/programs/${file}.json has no wormholeTokenBridge`);
    if (!isSolanaAddress(program)) return none(`wormholeTokenBridge in solana/programs/${file}.json is not a Solana address`);
    return { program };
  }

  const key = `wormhole-program:${deps.romeChainId}`;
  const signers = new Map<string, string>();
  return {
    /** The token bridge program itself (the setting, else the registry's), or undefined when it is not known. */
    async program(): Promise<string | undefined> {
      return deps.override ?? (await deps.cache.copy(key, load)).value.program ?? undefined;
    },
    /** The mint_signer account whose mints are Wormhole's copies, or undefined when the program is not known. Throws only on a cold start with the registry down. */
    async authority(): Promise<string | undefined> {
      const program = deps.override ?? (await deps.cache.copy(key, load)).value.program;
      if (!program) return undefined;
      let signer = signers.get(program);
      if (!signer) signers.set(program, (signer = mintSignerOf(program)));
      return signer;
    },
    /** Reloads the registry's answer into Redis. Called by the background refresh; with the setting set there is nothing to read. */
    async refresh(): Promise<void> {
      if (deps.override) return;
      await deps.cache.refresh(key, load);
    },
  };
}

export type WormholeProgram = ReturnType<typeof createWormholeProgram>;
