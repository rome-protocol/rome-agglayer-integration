// Fills a line of the table: {key} becomes what the page knows, or a plain stand-in when it does not.
import type { Params } from "./table";

const STAND_IN: Record<string, string> = {
  wallet: "your wallet", walletA: "your wallet", walletB: "your wallet", chain: "the network", rome: "Rome", origin: "its origin chain", sym: "this token", listed: "a listed token",
  short: "that address", kind: "EVM", native: "gas coin", est: "some", bal: "your balance", held: "some", min: "the minimum", max: "the maximum", unit: "its unit", rounded: "a whole unit",
  due: "the new fee", time: "a later time", d: "other", fee: "the new fee", step: "This step", account: "token", n: "a few", size: "256",
};

const DETERMINER = /\b(the|this|that|your|another|no|a|an|one|any|each|valid|solana|bridge's)\s+$/i;

/** The stand-in for a key. After a word that already points at the thing ("the", "this", "your", "one"...) it is the bare noun, so no line reads "this this X" or "one the network". */
function standIn(k: string, before: string): string {
  const plain = STAND_IN[k] ?? "";
  if (k === "sym") return /\benough\s+$/i.test(before) ? NOUN_MANY : DETERMINER.test(before) ? NOUN_ONE : plain;
  if (k === "chain") return DETERMINER.test(before) ? "network" : plain;
  return plain;
}
const NOUN_ONE = "token";
const NOUN_MANY = "tokens";

/** `text` with each {key} filled from `p`; a key `p` lacks reads as its stand-in, with a capital when it opens a sentence. A value `p` gives is never changed (a symbol may start with a small letter). */
export function fill(text: string, p: Params): string {
  return text.replace(/\{(\w+)\}/g, (_m, k: string, at: number) => {
    const given = (p as Record<string, string | undefined>)[k];
    if (given !== undefined && given !== "") return given;
    const before = text.slice(0, at);
    const stand = standIn(k, before);
    return at === 0 || /[.!?]\s+$/.test(before) ? stand.charAt(0).toUpperCase() + stand.slice(1) : stand;
  });
}
