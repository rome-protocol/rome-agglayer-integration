// "Arrived on <Rome chain>": the tokens the connected wallets got through Solgate on a Rome chain, from the transfers the page already loads (the API's record of them, not what the wallet holds), that can still be
// made bridgeable to Solana. A token's copy on the Rome chain is the API's answer by where the token was born, and its steps say whether it is still to make.
import { useEffect, useState } from "react";
import type { ChainView, TransferView } from "../app/api";
import { landedOnRome } from "../newscreens/landed";
import { paced } from "../newscreens/romePacing";
import { loadRomeSetupSteps } from "../setup/api";
import { findRomeCopyShared } from "./copyCache";
import type { RomeListToken } from "./romeModel";

/** How many received tokens the shelf looks at: the newest. */
export const RECEIVED_MAX = 10;

export interface ReceivedOrigin { origin: { network: number; token: string }; symbol: string | null }

/** The tokens of the claimed or received transfers into the Rome chain, newest first (the history is), each once. */
export function receivedOrigins(transfers: readonly TransferView[] | null | undefined, chains: readonly ChainView[] | null | undefined, romeNetworkId: number): ReceivedOrigin[] {
  const out = new Map<string, ReceivedOrigin>();
  for (const t of transfers ?? []) {
    const landed = landedOnRome(t, chains);
    if (!landed || landed.chain.networkId !== romeNetworkId) continue;
    const key = `${landed.origin.network}:${landed.origin.token.toLowerCase()}`;
    if (!out.has(key)) out.set(key, { origin: landed.origin, symbol: landed.symbol });
  }
  return [...out.values()].slice(0, RECEIVED_MAX);
}

export interface ResolveDeps {
  rome: ChainView;
  lane: "evm" | "solana";
  from: string | null;
  copy?: typeof findRomeCopyShared;
  steps?: typeof loadRomeSetupSteps;
  pace?: <T>(f: () => Promise<T>) => Promise<T>;
}

/** The received tokens that can still be made bridgeable: each one's copy on the Rome chain, then its steps (paced under the API's limit); a token with no copy, one already set up and one that cannot be read are left out. */
export async function resolveReceived(list: readonly ReceivedOrigin[], d: ResolveDeps): Promise<RomeListToken[]> {
  const copy = d.copy ?? findRomeCopyShared;
  const steps = d.steps ?? loadRomeSetupSteps;
  const pace = d.pace ?? paced;
  const rows = await Promise.all(list.map(async (r): Promise<RomeListToken | null> => {
    try {
      const found = await copy(r.origin, [d.rome.networkId]);
      if (!found) return null;
      const a = await pace(() => steps({ network: d.rome.networkId, token: found.address.toLowerCase(), wallet: d.lane, from: d.lane === "evm" ? d.from : null }));
      if (!a.open || (a.state !== "eligible" && a.state !== "pending") || !a.meta || !a.origin) return null;
      return { romeNetworkId: d.rome.networkId, originNetwork: a.origin.network, originToken: a.origin.token, address: a.romeToken, name: a.meta.name, symbol: a.meta.symbol, decimals: a.meta.decimals, state: a.state };
    } catch { return null; }
  }));
  return rows.filter((t): t is RomeListToken => t !== null);
}

/** The received tokens for the Rome chain the page is on, read when the transfers or the chain change; none while they are read, and a read for another chain or payer's kind is never shown. */
export function useReceived(transfers: readonly TransferView[] | null | undefined, chains: readonly ChainView[] | null | undefined, rome: ChainView | null, lane: "evm" | "solana", from: string | null, again = 0): RomeListToken[] {
  const list = rome ? receivedOrigins(transfers, chains, rome.networkId) : [];
  const key = `${rome?.networkId ?? ""}|${lane}|${list.map((r) => `${r.origin.network}:${r.origin.token}`).join(",")}|${again}`;
  const [got, setGot] = useState<{ key: string; tokens: RomeListToken[] }>({ key: "", tokens: [] });
  useEffect(() => {
    if (!rome || list.length === 0) return;
    let live = true;
    void resolveReceived(list, { rome, lane, from }).then((tokens) => { if (live) setGot({ key, tokens }); });
    return () => { live = false; };
  }, [key]);
  return got.key === key ? got.tokens : [];
}
