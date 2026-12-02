import { createPublicKey, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { keccak256, recoverTypedDataAddress, type Hex } from "viem";

// What a requester signs to give its token a logo. The signature binds the chain, the factory, the token's
// adapter, the image (its keccak256), a nonce and an expiry, so it works for that image and that token only, once. An EVM wallet signs EIP-712 typed data, a Solana wallet an ed25519 message of
// plain text. Both are checked here without a chain read: who the signer is, and whether that is the caller of `begin`, is the caller's to decide.

export interface LogoClaim {
  /** The Rome chain id (the registry's chain id). */
  chainId: number;
  factory: Hex;
  adapter: Hex;
  /** keccak256 of the image's bytes. */
  imageHash: Hex;
  /** 32 random bytes the signer picks: used up when the logo is stored. */
  nonce: Hex;
  /** Unix seconds. */
  expiry: number;
}

export const LOGO_TYPES = {
  Logo: [{ name: "adapter", type: "address" }, { name: "imageHash", type: "bytes32" }, { name: "nonce", type: "bytes32" }, { name: "expiry", type: "uint256" }],
} as const;

/** The typed data an EVM wallet signs: the chain and the factory are the domain's `chainId` and `verifyingContract`. */
export const logoTypedData = (c: LogoClaim) => ({
  domain: { name: "Solgate token logo", version: "1", chainId: c.chainId, verifyingContract: c.factory },
  types: LOGO_TYPES,
  primaryType: "Logo" as const,
  message: { adapter: c.adapter, imageHash: c.imageHash, nonce: c.nonce, expiry: BigInt(c.expiry) },
});

/** The text a Solana wallet signs (signMessage, UTF-8). Addresses and hashes are lower case. */
export const logoMessage = (c: LogoClaim): string =>
  ["Solgate token logo", `chain: ${c.chainId}`, `factory: ${c.factory.toLowerCase()}`, `adapter: ${c.adapter.toLowerCase()}`, `image: ${c.imageHash.toLowerCase()}`, `nonce: ${c.nonce.toLowerCase()}`, `expiry: ${c.expiry}`].join("\n");

/** A Solana wallet's address on Rome: the last 20 bytes of keccak256 of its public key, lower case. */
export const romeAddressOf = (publicKey: Uint8Array): Hex => `0x${keccak256(publicKey).slice(-40)}`;

/** The EVM address that signed the typed data, lower case; null when the signature is not one. */
export async function evmSigner(claim: LogoClaim, signature: string): Promise<Hex | null> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  try {
    return (await recoverTypedDataAddress({ ...logoTypedData(claim), signature: signature as Hex })).toLowerCase() as Hex;
  } catch {
    return null;
  }
}

/** The Rome address of the Solana wallet when its ed25519 signature (base64) over the message is good; null otherwise. */
export function solanaSigner(claim: LogoClaim, wallet: string, signature: string): Hex | null {
  try {
    const key = new PublicKey(wallet).toBytes();
    const sig = Buffer.from(signature, "base64");
    if (sig.length !== 64) return null;
    // An ed25519 public key as DER (SubjectPublicKeyInfo): the fixed prefix, then the 32 bytes.
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key]);
    return verify(null, Buffer.from(logoMessage(claim)), createPublicKey({ key: der, format: "der", type: "spki" }), sig) ? romeAddressOf(key) : null;
  } catch {
    return null;
  }
}
