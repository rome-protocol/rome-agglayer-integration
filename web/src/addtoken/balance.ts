// What the paying wallet holds, for the card's one short-balance line: an EVM wallet's USDC on the Rome chain (its gas coin, from the chain's own node), a Solana wallet's SOL (through the page's Solana endpoint).
import { useEffect, useState } from "react";
import type { ChainView } from "../app/api";

/** The node to ask for a balance on the Rome chain: the one the chain list gives for that chain. None when the list gives none. */
export function romeRpcOf(chain: ChainView): string | null {
  return chain.publicRpcUrl?.trim() || null;
}

/** `address`'s balance of the chain's gas coin (wei), from its node. Throws when the node does not give one. */
export async function readRomeBalance(rpcUrl: string, address: string, f: typeof fetch = fetch): Promise<bigint> {
  const res = await f(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }) });
  if (!res.ok) throw new Error(`The node answered ${res.status}.`);
  const body = (await res.json()) as { result?: unknown } | null;
  if (typeof body?.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.result)) throw new Error("The node gave no balance.");
  return BigInt(body.result);
}

/** The size in bytes of the code at `address` on the chain's node (0 for an address with no contract), from eth_getCode. Throws when the node does not give an answer. */
export async function readCodeSize(rpcUrl: string, address: string, f: typeof fetch = fetch): Promise<bigint> {
  const res = await f(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [address, "latest"] }) });
  if (!res.ok) throw new Error(`The node answered ${res.status}.`);
  const body = (await res.json()) as { result?: unknown } | null;
  if (typeof body?.result !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(body.result)) throw new Error("The node gave no code.");
  return BigInt((body.result.length - 2) / 2);
}

/** What `read` gives for `key`, read once for each key (again when `again` goes up); null while it is read, when it cannot be read, and for no key. An answer for another key is never shown. */
function useRead(key: string | null, read: () => Promise<bigint>, again: number): bigint | null {
  const [got, setGot] = useState<{ key: string; value: bigint } | null>(null);
  const k = key === null ? null : `${key}|${again}`;
  useEffect(() => {
    if (k === null) return;
    let live = true;
    void read().then((value) => { if (live) setGot({ key: k, value }); }, () => undefined);
    return () => { live = false; };
  }, [k]);
  return k !== null && got?.key === k ? got.value : null;
}

/** The EVM wallet's balance on the Rome chain. */
export const useRomeBalance = (chain: ChainView | null, address: string | null, again = 0): bigint | null => {
  const rpc = chain ? romeRpcOf(chain) : null;
  return useRead(rpc && address ? `${rpc}|${address.toLowerCase()}` : null, () => readRomeBalance(rpc!, address!), again);
};

/** The Solana wallet's SOL (lamports). */
export const useSolBalance = (address: string | null, again = 0): bigint | null =>
  useRead(address, async () => { const lane = await import("../wallet/solanaLane"); return lane.readSolBalance(await lane.buildLaneCtx()); }, again);

/** The code size at an address on the Rome chain: null while it is read, when it cannot be read, and for no address. */
export const useRomeCodeSize = (chain: ChainView | null, address: string | null): bigint | null => {
  const rpc = chain ? romeRpcOf(chain) : null;
  return useRead(rpc && address ? `code|${rpc}|${address.toLowerCase()}` : null, () => readCodeSize(rpc!, address!), 0);
};
