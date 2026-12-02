// A fake network for the probe's tests: it answers the build's reads (the blockhash, the proxy's fees, nonce and account discovery) and records every request.
import { Keypair } from "@solana/web3.js";
import type { Fetch } from "./net";

export const payer = Keypair.generate().publicKey;
export const program = Keypair.generate().publicKey;
export const recipient = Keypair.generate().publicKey;
export const accountKeys = Array.from({ length: 12 }, () => Keypair.generate().publicKey.toBase58());
export const BLOCKHASH = Keypair.generate().publicKey.toBase58();
export const REAL_NONCE = 7n;

/** A network that answers the build's reads and records every request. */
export function network(o: { emulateFails?: boolean; estimateFails?: boolean } = {}) {
  const requests: { url: string; method: string; params: unknown[] }[] = [];
  const f: Fetch = (async (input: Parameters<Fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input);
    const body = JSON.parse(String(init?.body)) as { id: unknown; method: string; params: unknown[] };
    requests.push({ url, method: body.method, params: body.params });
    const result = (() => {
      switch (body.method) {
        case "getLatestBlockhash": return { context: { slot: 1 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 } };
        case "eth_getTransactionCount": return `0x${REAL_NONCE.toString(16)}`;
        case "eth_estimateGas": return "0x5208";
        case "eth_getBlockByNumber": return { baseFeePerGas: "0x1" };
        case "eth_maxPriorityFeePerGas": return "0x0";
        case "eth_gasPrice": return "0x1";
        case "rome_emulateCallAccounts": return accountKeys.map((k, i) => ({ pubkey: k, is_signer: false, is_writable: i % 2 === 0 }));
        default: return null;
      }
    })();
    if (body.method === "eth_estimateGas" && o.estimateFails) return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted: paused" } }), { status: 200 });
    if (body.method === "rome_emulateCallAccounts" && o.emulateFails) return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "execution reverted" } }), { status: 200 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { status: 200, headers: { "content-type": "application/json" } });
  }) as Fetch;
  return { requests, f };
}

