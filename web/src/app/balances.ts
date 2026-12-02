// What the connected wallet and the receiving address hold of the selected token, read from GET /v1/balances (one request per
// selection) and shown on the form: the You send line and MAX, the You receive line and each chain in the picker.
import { loadBalances, type BalancesView, type TokenEntry } from "./api";
import { signerLane, type Side, type Wallets } from "./bridgeModel";
import { formatUnits } from "./units";


/** What an address holds on one side: an amount (0 for a chain with no copy yet), or the API could not read it. */
export type Held = { kind: "amount"; value: bigint } | { kind: "unavailable" };

/**
 * The balance of `address` on `side`, or null when there is nothing to say: no address, no answer yet, or the chain is not known.
 * Solana is the wallet's own token account; every other side is the EVM address on that chain. An entry the API left out is 0.
 */
export function heldOn(view: BalancesView | null, side: Side, address: string | null): Held | null {
  if (!view || !address) return null;
  if (side.kind !== "solana" && !side.chain) return null;
  const entry = view.balances.find((e) => (side.kind === "solana" ? e.holder === "solana" : e.holder === "evm" && e.networkId === side.chain?.networkId));
  if (!entry) return { kind: "amount", value: 0n };
  if (entry.amount === null || !/^\d+$/.test(entry.amount)) return { kind: "unavailable" };
  return { kind: "amount", value: BigInt(entry.amount) };
}

/** The amount for a line or a row: the figure, or a dash when the chain's node did not answer (never a 0). */
export const heldText = (h: Held | null, decimals: number, places = 6): string | null => (h === null ? null : h.kind === "unavailable" ? "—" : formatUnits(h.value, decimals, places));

/** The signing wallet's balance as the amount check uses it; null when not known. */
export const spendable = (h: Held | null): bigint | null => (h?.kind === "amount" ? h.value : null);

/** The wrapped-SOL mint: a Solana wallet sending it wraps its own SOL as part of the send. */
export const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";

/**
 * What the Solana wallet holds of wrapped SOL: the token account's amount plus the wallet's own SOL (less the fee reserve), which a send
 * wraps. This one figure is what the You send line, the You receive line and the Solana row of the picker all show. Until the SOL is read
 * it is not known (null); an unavailable token account stays unavailable. Without `ownSolWanted` the held amount is returned as it is.
 */
export function withOwnSol(held: Held | null, ownSolWanted: boolean, ownSol: bigint | null): Held | null {
  if (!ownSolWanted || held === null || held.kind === "unavailable") return held;
  return ownSol === null ? null : { kind: "amount", value: held.value + ownSol };
}

/** The wallet's own SOL less the bridge fee the quote names (lamports, paid in SOL too); never below 0. */
export const lessFee = (own: bigint, fee: bigint): bigint => (own > fee ? own - fee : 0n);

/** The fee a quote names, in lamports; null when it names none (an EVM-wallet send, a send in from another chain), which says nothing about the fee. */
export const feeOfQuote = (q: { fee?: { lamports: string } | null }): bigint | null => (/^\d+$/.test(q.fee?.lamports ?? "") ? BigInt(q.fee!.lamports) : null);

/** The connected Solana wallet and its own SOL, for the one wrapped-SOL figure: `wanted` is whether the selected token is wrapped SOL. */
export interface OwnSol { wallet: string | null; wanted: boolean; value: bigint | null }

/**
 * What `address` holds on `side`, for every place the page shows a balance (You send, You receive, each picker row). The connected Solana
 * wallet's wrapped SOL counts its own SOL too, so those places never disagree; any other address is the API's figure as it is.
 */
export function figureOn(view: BalancesView | null, side: Side, address: string | null, own: OwnSol): Held | null {
  const held = heldOn(view, side, address);
  return side.kind === "solana" && address !== null && address === own.wallet ? withOwnSol(held, own.wanted, own.value) : held;
}

/** What the Solana wallet's Rome address holds of the token on Rome (holder "solana-rome"): tokens already there, e.g. bridged in and not yet moved. */
export function heldAtRome(view: BalancesView | null, address: string | null): Held | null {
  if (!view || !address) return null;
  const entry = view.balances.find((e) => e.holder === "solana-rome");
  if (!entry) return { kind: "amount", value: 0n };
  if (entry.amount === null || !/^\d+$/.test(entry.amount)) return { kind: "unavailable" };
  return { kind: "amount", value: BigInt(entry.amount) };
}

/** The larger of two held amounts; never the sum. Unavailable if either read failed, not known while either is not yet known. */
function larger(a: Held | null, b: Held | null): Held | null {
  if (a?.kind === "unavailable" || b?.kind === "unavailable") return { kind: "unavailable" };
  if (a === null || b === null) return null;
  return a.value >= b.value ? a : b;
}

/**
 * What the connected wallet can send of the token on the sending chain: the signing wallet decides whose it is. An EVM wallet counts holder
 * "evm" on the sending chain, Rome's or another's. A Solana wallet counts the LARGER of (a) its Rome address on Rome (holder "solana-rome":
 * tokens already there, so the out route needs no move) and (b) its own token account (holder "solana"; for wrapped SOL also its own SOL
 * less the fee reserve, see `withOwnSol`). Never the sum: the out route moves the whole amount from the wallet when the Rome address holds less.
 */
export function sendBalance(view: BalancesView | null, send: Side, wallets: Wallets, own: OwnSol = { wallet: null, wanted: false, value: null }): Held | null {
  const address = wallets[signerLane(send)];
  const held = heldOn(view, send, address);
  if (send.kind !== "solana") return held;
  const fromWallet = address !== null && address === own.wallet ? withOwnSol(held, own.wanted, own.value) : held;
  return larger(fromWallet, heldAtRome(view, address));
}

/** The token is the sending chain's own coin (ETH on Sepolia, OKB on X Layer): its address on that chain is the zero address (the API's per-chain address when it lists the chain, else the origin token). Rome's coin is never one. */
export const isOwnCoin = (entry: TokenEntry | null, send: Side): boolean => {
  if (!entry || send.kind !== "other" || !send.chain) return false;
  const id = String(send.chain.networkId);
  const at = entry.evm && id in entry.evm ? entry.evm[id] : entry.originToken ?? entry.address;
  return typeof at === "string" && /^0x0+$/i.test(at);
};

/**
 * What MAX fills in. For a token it is the whole balance. For the chain's own coin the quote's gas for the send is left aside; with no
 * gas figure there is no MAX for that coin (null). `step` is one Solana unit in the token's units (`stepOf`): a token that moves in whole
 * Solana units rounds down to it, and the rest stays in the wallet. The default is 1: no rounding.
 */
export function maxText(balance: bigint, decimals: number, ownCoin: boolean, gasCost: string | null | undefined, step = 1n): string | null {
  const whole = (units: bigint): string => formatUnits(units - (units % step), decimals, decimals);
  if (!ownCoin) return whole(balance);
  if (!gasCost || !/^\d+$/.test(gasCost)) return null;
  const gas = BigInt(gasCost);
  return whole(balance > gas ? balance - gas : 0n);
}

/** The API keeps each balance read for 10 s; a read this long after a send or claim is past that. */
export const AFTER_CACHE_MS = 11_000;

/**
 * Asks once for the token's balances for these wallets and hands over the answer, unless cancelled first. Nothing is asked with no token or
 * no wallet connected. A failed read gives no answer: the lines and rows simply stay out. With `again` (milliseconds) one more read follows
 * after that long, for a read right after a send or claim that may have met the API's saved answer: a single timer, never a poll.
 */
export function watchBalances(token: TokenEntry | null, wallets: Wallets, set: (view: BalancesView) => void, read: typeof loadBalances = loadBalances, again = 0): () => void {
  if (!token || (!wallets.evm && !wallets.solana)) return () => {};
  let live = true;
  const go = () => { void read(token.address, wallets).then((view) => { if (live) set(view); }, () => {}); };
  go();
  const timer = again > 0 ? setTimeout(go, again) : null;
  return () => { live = false; if (timer !== null) clearTimeout(timer); };
}
