import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { SolanaAccount, SolanaReads } from "../src/routes/reader.js";

/** Fixed, made-up keys for the authorities and programs a mint names. Base58 of a repeated byte. */
export const key = (b: number): string => new PublicKey(Buffer.alloc(32, b)).toBase58();
export const METAPLEX = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";

const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const pk = (s: string) => new PublicKey(s).toBuffer();
const str = (s: string) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);

export interface MintSpec {
  program?: "token" | "token-2022";
  decimals?: number;
  supply?: bigint;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  /** Token-2022 extensions, each as the bytes the program stores. */
  permanentDelegate?: string;
  transferFee?: { bps: number; max: bigint; /** The transfer-fee config authority (who can change the fee). Unset: none. */ authority?: string; /** The fee before the newer one takes effect, when it differs. */ older?: { bps: number; max: bigint } };
  /** The hook program; PublicKey.default's base58 is an unarmed hook. */
  transferHook?: string;
  nonTransferable?: boolean;
  metadataPointer?: string;
  /** Token-2022 metadata held in the mint. */
  metadata?: { name: string; symbol: string; uri?: string; /** The mint the entry names (bytes 32 to 64 of it); unset: an entry that names no mint (zeros). */ mint?: string };
}

/** A mint account as the token programs store it (82 bytes; Token-2022 adds the account-type byte and the extensions). */
export function mintAccount(spec: MintSpec = {}): SolanaAccount {
  const program = spec.program ?? "token";
  const base = Buffer.alloc(82);
  const ma = spec.mintAuthority === undefined ? key(7) : spec.mintAuthority;
  const fa = spec.freezeAuthority ?? null;
  base.writeUInt32LE(ma ? 1 : 0, 0);
  if (ma) pk(ma).copy(base, 4);
  base.writeBigUInt64LE(spec.supply ?? 1_000_000_000n, 36);
  base[44] = spec.decimals ?? 6;
  base[45] = 1;
  base.writeUInt32LE(fa ? 1 : 0, 46);
  if (fa) pk(fa).copy(base, 50);
  if (program === "token") return { owner: TOKEN_PROGRAM_ID.toBase58(), data: base };
  const tlv: Buffer[] = [];
  const ext = (type: number, data: Buffer) => tlv.push(u16(type), u16(data.length), data);
  if (spec.transferFee) {
    const fee = Buffer.concat([u64(0n), u64(spec.transferFee.max), u16(spec.transferFee.bps)]);
    const older = spec.transferFee.older ? Buffer.concat([u64(0n), u64(spec.transferFee.older.max), u16(spec.transferFee.older.bps)]) : fee;
    ext(1, Buffer.concat([spec.transferFee.authority ? pk(spec.transferFee.authority) : Buffer.alloc(32), Buffer.alloc(32), u64(0n), older, fee]));
  }
  if (spec.nonTransferable) ext(9, Buffer.alloc(0));
  if (spec.permanentDelegate) ext(12, Buffer.concat([pk(spec.permanentDelegate)]));
  if (spec.transferHook) ext(14, Buffer.concat([Buffer.alloc(32), pk(spec.transferHook)]));
  if (spec.metadataPointer) ext(18, Buffer.concat([Buffer.alloc(32), pk(spec.metadataPointer)]));
  if (spec.metadata) ext(19, Buffer.concat([Buffer.alloc(32), spec.metadata.mint ? pk(spec.metadata.mint) : Buffer.alloc(32), str(spec.metadata.name), str(spec.metadata.symbol), str(spec.metadata.uri ?? ""), u32(0)]));
  return { owner: TOKEN_2022_PROGRAM_ID.toBase58(), data: Buffer.concat([base, Buffer.alloc(165 - 82), Buffer.from([1]), ...tlv]) };
}

export interface TokenAccountSpec {
  mint: string;
  owner: string;
  program?: "token" | "token-2022";
  amount?: bigint;
  frozen?: boolean;
  /** Token-2022 account extensions: the memo-transfer extension with incoming memos required, and the CPI guard locked. */
  memoRequired?: boolean;
  cpiGuard?: boolean;
}

/** A token account as the token programs store it (165 bytes; Token-2022 adds the account-type byte and the extensions: memo transfer is type 8, CPI guard type 11, each one byte). */
export function tokenAccount(spec: TokenAccountSpec): SolanaAccount {
  const base = Buffer.alloc(165);
  pk(spec.mint).copy(base, 0);
  pk(spec.owner).copy(base, 32);
  base.writeBigUInt64LE(spec.amount ?? 0n, 64);
  base[108] = spec.frozen ? 2 : 1;
  if ((spec.program ?? "token") === "token") return { owner: TOKEN_PROGRAM_ID.toBase58(), data: base };
  const tlv: Buffer[] = [];
  const ext = (type: number, data: Buffer) => tlv.push(u16(type), u16(data.length), data);
  if (spec.memoRequired) ext(8, Buffer.from([1]));
  if (spec.cpiGuard) ext(11, Buffer.from([1]));
  return { owner: TOKEN_2022_PROGRAM_ID.toBase58(), data: Buffer.concat([base, Buffer.from([2]), ...tlv]) };
}

/** Wormhole's WrappedMeta account of a wrapped mint (owned by the token bridge program, at the PDA of "meta" and the mint): the Wormhole chain id of the origin (u16), its token address (32 bytes), the original decimals, then the sequence. */
export function wormholeMetaAccount(program: string, chain: number, tokenAddress: Buffer, decimals = 8): SolanaAccount {
  return { owner: program, data: Buffer.concat([u16(chain), tokenAddress, Buffer.from([decimals]), u64(0n)]) };
}
export const wormholeMetaAddress = (program: string, mint: string): string =>
  PublicKey.findProgramAddressSync([Buffer.from("meta"), new PublicKey(mint).toBuffer()], new PublicKey(program))[0].toBase58();

/** A Metaplex metadata account (key 4, update authority, mint, then name, symbol, uri; name and symbol padded as Metaplex pads them). */
export function metaplexAccount(mint: string, name: string, symbol: string, uri = ""): SolanaAccount {
  const pad = (s: string, n: number) => Buffer.concat([u32(n), Buffer.from(s.padEnd(n, "\0"))]);
  return { owner: METAPLEX, data: Buffer.concat([Buffer.from([4]), Buffer.alloc(32), pk(mint), pad(name, 32), pad(symbol, 10), pad(uri, 200)]) };
}

export const metaplexAddress = (mint: string): string =>
  PublicKey.findProgramAddressSync([Buffer.from("metadata"), new PublicKey(METAPLEX).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(METAPLEX))[0].toBase58();

/** Solana as a table of accounts: asks are logged, an unknown address is no account. `down` makes the node fail like an outage. */
export function fakeSolana(accounts: Record<string, SolanaAccount> = {}) {
  const state = { calls: [] as string[], down: false, accounts };
  const reads: SolanaReads = {
    async account(address) {
      state.calls.push(address);
      if (state.down) throw new Error("the node did not answer");
      return state.accounts[address] ?? null;
    },
  };
  return { reads, state };
}
