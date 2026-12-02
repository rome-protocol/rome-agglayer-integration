// What a pasted 0x address is, for the one box: the Rome copy of a token (read through the steps of each Rome chain), or the token's own address on its home chain (each other chain on the list is asked what it
// holds there and where the token was born, and the Rome chains for its copy). Reads that exist, and nothing new: GET /v1/setup/steps, /v1/tokens/info, /v1/tokens/origin and /v1/rome/copy.
import type { ChainView, TokenOrigin } from "../app/api";
import { loadTokenOrigin } from "../app/api";
import { loadTokenInfo, NotAToken, type OriginToken } from "../newscreens/origin";
import { loadRomeSetupSteps, type SetupAnswer } from "../setup/api";
import { loadRomeCopies } from "./romeTokens";

/** A token on a Rome chain, as a row of the list: the chain and its address there, named as the chain names it. */
export interface RomeHit { networkId: number; address: string; symbol: string; name: string; /** Where the token was born, when the read says so (the row then says where it comes from). */ originNetwork?: number }
/** A token on its home chain that no Rome chain has a copy of: what that chain says of it, the chain, and where the API says it was born. */
export interface NotYet { found: OriginToken; chain: ChainView; origin: TokenOrigin }
export type Lookup = { kind: "none" } | { kind: "failed" } | { kind: "found"; rome: RomeHit[]; notYet: NotYet[] };

export interface LookupDeps {
  romes: readonly ChainView[];
  /** The AggLayer chains that are not Rome chains. */
  others: readonly ChainView[];
  lane: "evm" | "solana";
  /** The EVM wallet that would pay: the API estimates the finish from it when it can. */
  from: string | null;
  steps?: typeof loadRomeSetupSteps;
  info?: typeof loadTokenInfo;
  origin?: typeof loadTokenOrigin;
  copies?: typeof loadRomeCopies;
}

/** Whether the steps' answer says there is a token at the address on that Rome chain (whatever can be done with it). `open: false` is no answer, never "no token". */
const isToken = (a: SetupAnswer): a is Extract<SetupAnswer, { open: true }> => a.open && !(a.state === "not_eligible" && (a.reason === undefined || a.reason === "not_a_token"));

export async function lookupAddress(address: string, d: LookupDeps): Promise<Lookup> {
  const steps = d.steps ?? loadRomeSetupSteps;
  const info = d.info ?? loadTokenInfo;
  const origin = d.origin ?? loadTokenOrigin;
  const copies = d.copies ?? loadRomeCopies;
  // 1. The address as a token on a Rome chain.
  const asked = await Promise.allSettled(d.romes.map((r) => steps({ network: r.networkId, token: address.toLowerCase(), wallet: d.lane, from: d.lane === "evm" ? d.from : null })));
  const rome: RomeHit[] = [];
  asked.forEach((r, i) => {
    if (r.status === "fulfilled" && isToken(r.value)) rome.push({ networkId: d.romes[i]!.networkId, address: r.value.romeToken, symbol: r.value.meta?.symbol ?? "", name: r.value.meta?.name ?? "", ...(r.value.origin && { originNetwork: r.value.origin.network }) });
  });
  if (rome.length > 0) return { kind: "found", rome, notYet: [] };
  const stepsFailed = asked.length > 0 && asked.every((r) => r.status === "rejected");
  // 2. The address as the token's own on another chain.
  const seen = await Promise.allSettled(d.others.map(async (chain) => {
    const facts = await info(chain.networkId, address);
    return { chain, facts, born: await origin(chain.networkId, address) };
  }));
  let failed = stepsFailed;
  const found = seen.flatMap((r) => {
    if (r.status === "fulfilled") return [r.value];
    if (!(r.reason instanceof NotAToken)) failed = true;
    return [];
  });
  if (found.length === 0) return failed ? { kind: "failed" } : { kind: "none" };
  // Each token (by where it was born) asked once for its copies on the Rome chains.
  const born = new Map<string, TokenOrigin>(found.map((f) => [`${f.born.network}:${f.born.token.toLowerCase()}`, f.born]));
  const answers = new Map<string, Awaited<ReturnType<typeof copies>>>();
  try {
    await Promise.all([...born].map(async ([k, o]) => { answers.set(k, await copies(o)); }));
  } catch { return { kind: "failed" }; }
  const hits = new Map<string, RomeHit>();
  const notYet: NotYet[] = [];
  for (const f of found) {
    const mine = (answers.get(`${f.born.network}:${f.born.token.toLowerCase()}`)?.copies ?? []).filter((c) => d.romes.some((r) => r.networkId === c.romeNetworkId));
    if (mine.length === 0) { notYet.push({ found: { address, ...f.facts, balance: null }, chain: f.chain, origin: f.born }); continue; }
    for (const c of mine) hits.set(`${c.romeNetworkId}:${c.address.toLowerCase()}`, { networkId: c.romeNetworkId, address: c.address, symbol: f.facts.symbol, name: f.facts.name, originNetwork: f.born.network });
  }
  return { kind: "found", rome: [...hits.values()], notYet };
}
