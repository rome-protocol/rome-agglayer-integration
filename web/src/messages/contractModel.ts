// What the Look up card says of an address, from the two reads the lookup already makes and the code answer. Facts only, never "safe", "trusted", "verified" or "risky". Pure: no fetch, no React.
import { agoOf } from "../status/model";
import type { CodeFacts, MessageView } from "./api";

/** A chain the address was seen on. */
export interface SeenChain { networkId: number; name: string }

/** The most chains the code answer is asked about when the address was seen on none: the chains the form offers. */
export const ASK_MAX = 4;

/** The chains where the address was seen: the source network of its sent rows and the destination network of the rows sent to it, each once, in the order met. */
export function chainsSeen(from: readonly MessageView[], to: readonly MessageView[]): SeenChain[] {
  const seen = new Map<number, SeenChain>();
  for (const e of [...from.map((m) => m.source), ...to.map((m) => m.destination)]) if (!seen.has(e.networkId)) seen.set(e.networkId, { networkId: e.networkId, name: e.name });
  return [...seen.values()];
}

/** How many of the rows sent to the address are ready to claim. */
export const readyCount = (to: readonly MessageView[]): number => to.filter((m) => m.status === "ready_to_claim").length;

/** The time of the newest row of both lists; null when there is none. */
export function newestOf(from: readonly MessageView[], to: readonly MessageView[]): string | null {
  let best: string | null = null;
  for (const m of [...from, ...to]) if (Date.parse(m.createdAt) > (best === null ? -Infinity : Date.parse(best))) best = m.createdAt;
  return best;
}

/** "now", "3 min ago", then the app's own "2 h ago", "yesterday", "3 d ago". Empty when the time cannot be read. */
export function lastSeen(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "now";
  return minutes < 60 ? `${minutes} min ago` : agoOf(iso, now);
}

/** The two lines the chain's own code gives a row: whether there is a contract, and whether it carries a message handler. A fact about the bytes: a proxy hides its handler. Null for a line that is not known. */
export function codeLines(f: CodeFacts | null | undefined): { contract: string | null; handler: string | null } {
  if (!f || f.hasCode === null) return { contract: null, handler: null };
  if (!f.hasCode) return { contract: "No contract", handler: null };
  return { contract: "Contract", handler: f.hasHandler === null ? null : f.hasHandler ? "Has a message handler" : "No message handler in its code" };
}

/** The networks the code answer is asked about: where the address was seen, or, when it was seen on none, the chains the form offers (at most ASK_MAX reads). */
export const toAsk = (seen: readonly SeenChain[], offered: readonly number[]): number[] => (seen.length > 0 ? seen.map((c) => c.networkId) : offered.slice(0, ASK_MAX));
