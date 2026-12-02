import type { Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { ApiError } from "./errors.js";

/** The selector of `onMessageReceived(address,uint32,bytes)`, the handler a message receiver has (computed with `cast sig`, 2026-11-24). */
export const HANDLER_SELECTOR = "1806b5f2";
/** An answer is kept for five minutes: the code of an address seldom changes, and the card asks once a chain. */
export const CODE_FACTS_TTL_SECONDS = 300;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WHOLE = /^\d+$/;
const MAX_U32 = 4_294_967_295;

/** What the chain's own code says about an address. `null`: not known (no node for the network, or the read failed). A fact about the bytes only: a proxy hides its handler, and a selector in the code is no proof the handler works. */
export interface CodeFacts {
  hasCode: boolean | null;
  hasHandler: boolean | null;
}

/** Facts from the code `eth_getCode` gave: whether there is code, and whether the selector of the message handler is in it at a whole byte. */
export function codeFactsOf(code: string): { hasCode: boolean; hasHandler: boolean } {
  const hex = code.toLowerCase().replace(/^0x/, "");
  if (/^0*$/.test(hex)) return { hasCode: false, hasHandler: false };
  for (let at = hex.indexOf(HANDLER_SELECTOR); at !== -1; at = hex.indexOf(HANDLER_SELECTOR, at + 1)) if (at % 2 === 0) return { hasCode: true, hasHandler: true };
  return { hasCode: true, hasHandler: false };
}

export interface CodeFactsDeps {
  cache: Cache;
  /** The code at an address (eth_getCode) on a network, by AggLayer network id. Throws when there is no node for the network or the node refuses. Left out, every answer is null. */
  codeOf?: ((networkId: number, address: Hex) => Promise<string>) | undefined;
}

/** A parameter given once, as text. */
function one(q: Record<string, unknown>, name: string): string {
  const v = q[name];
  if (typeof v !== "string") throw new ApiError(400, "bad_request", `${name} must be given once.`);
  return v;
}

/**
 * GET /v1/messages/code?network=&address=: whether an address holds code on a network and whether that code carries the message handler's selector (the Look up card's tier 2). No state, no database. A network with no node and a failed read answer null
 * and are not kept; an answer is kept for CODE_FACTS_TTL_SECONDS per network and address.
 */
export function createCodeFacts(deps: CodeFactsDeps) {
  return async (q: Record<string, unknown>): Promise<CodeFacts> => {
    const network = one(q, "network");
    const address = one(q, "address");
    if (!WHOLE.test(network) || Number(network) > MAX_U32) throw new ApiError(400, "bad_request", "network must be a network id.");
    if (!ADDRESS.test(address)) throw new ApiError(400, "bad_request", "address must be a 0x address.");
    const id = Number(network);
    const lower = address.toLowerCase() as Hex;
    const { codeOf } = deps;
    if (!codeOf) return { hasCode: null, hasHandler: null };
    try {
      const found = await deps.cache.getOrLoad<CodeFacts>(`code-facts:${id}:${lower}`, CODE_FACTS_TTL_SECONDS, async () => codeFactsOf(await codeOf(id, lower)));
      return found ?? { hasCode: null, hasHandler: null };
    } catch {
      return { hasCode: null, hasHandler: null };
    }
  };
}
