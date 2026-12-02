// The wallet-guards switch (AGGLAYER_SOLANA_WALLET_GUARDS, served as `solanaWalletGuards` in GET /v1/switches): when on, a Solana wallet may make the known-safe changes of
// mainnet wallets to our v1 transaction (walletRewrite.ts), and our own transactions carry a 1-lamport priority fee in the config so a wallet that sets its own fee when there is none keeps our compute-unit limit.
// The wallet-fixes switch (AGGLAYER_SOLANA_WALLET_FIXES, `solanaWalletFixes`) rides on it: the blockhash re-ask and the wSOL close apply only with the guards on too (they use the same send path).
// Read fresh for each wallet context, never cached: a switch can flip at any time. Anything but a served `true` (an answer that cannot be read, a missing field) is off.
import { config } from "../app/config";
import { PROXY_READ_MS, boundedFetch } from "./bounded";

/** The priority fee our transactions carry with the switch on : one lamport, so such a wallet keeps our fee and compute-unit limit. */
export const WALLET_GUARDS_PRIORITY_FEE_LAMPORTS = 1n;

/** The two Solana-wallet switches the API serves, read in one request. */
export interface WalletSwitches { guards: boolean; fixes: boolean }

export async function readWalletSwitches(f: typeof fetch = (input, init) => fetch(input, init)): Promise<WalletSwitches> {
  try {
    const res = await boundedFetch(f, PROXY_READ_MS)(`${config.apiBase}/v1/switches`, { cache: "no-store" });
    if (!res.ok) return { guards: false, fixes: false };
    const body = (await res.json()) as { solanaWalletGuards?: unknown; solanaWalletFixes?: unknown };
    return { guards: body.solanaWalletGuards === true, fixes: body.solanaWalletFixes === true };
  } catch {
    return { guards: false, fixes: false };
  }
}

export async function readWalletGuards(f: typeof fetch = (input, init) => fetch(input, init)): Promise<boolean> {
  return (await readWalletSwitches(f)).guards;
}
