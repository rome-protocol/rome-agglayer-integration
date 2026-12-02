// The mint's Metaplex metadata account as factory v6's `metadata(origin, token, metadataAccount, bump)` takes it: the PDA of "metadata", the Metaplex program and the mint, with its bump.
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { PublicKey } from "@solana/web3.js";
import type { Hex } from "viem";

/** Metaplex Token Metadata's public program id. */
export const METAPLEX_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

/** The account (32 bytes, as the factory takes it) and bump of a mint's metadata, the mint given as a base58 key. */
export function metadataAccountOf(mint: string): { account: Hex; bump: number } {
  const [pda, bump] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX_PROGRAM.toBuffer(), new PublicKey(mint).toBuffer()], METAPLEX_PROGRAM);
  return { account: pubkeyToBytes32(pda.toBase58()) as Hex, bump };
}
