// Asks a Wallet Standard wallet to sign ONE transaction with solana:signTransaction and gives back exactly the bytes it returned. It is the only wallet feature the probe uses:
// never solana:signAndSendTransaction, never a message. Nothing is sent; what the wallet returns is not checked here (that is guard.ts, offline).
import type { StandardAccount, StandardWalletLike } from "../wallet/signer";

interface SignTransactionFeature {
  signTransaction(...inputs: { account?: StandardAccount | undefined; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]>;
}

export async function signOnly(wallet: StandardWalletLike, address: string, chain: string, sentWire: Uint8Array): Promise<Uint8Array> {
  const feature = wallet.features["solana:signTransaction"] as SignTransactionFeature | undefined;
  if (!feature?.signTransaction) throw new Error("This wallet has no solana:signTransaction, so it cannot be probed.");
  const account = wallet.accounts?.find((a) => a.address === address) ?? wallet.accounts?.[0];
  if (account && account.address !== address) throw new Error("The wallet's account is not the connected address.");
  const [answer] = await feature.signTransaction({ account, transaction: sentWire.slice(), chain });
  const got: unknown = answer?.signedTransaction;
  // Any typed-array view (a wallet may answer from another realm): copied to a plain Uint8Array of the same bytes.
  if (!ArrayBuffer.isView(got)) throw new Error("The wallet did not return signed bytes.");
  return new Uint8Array(got.buffer.slice(got.byteOffset, got.byteOffset + got.byteLength));
}
