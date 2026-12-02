import { sayRow } from "../errors/classes";
// What Add a token says and decides about a token on a Rome chain, as plain functions: the words each state of a token gets, the logo it has, and which payer is chosen.
// Nothing here is written for one Rome chain: the chain's name comes from the API's chain list (the caller passes it), and Rome when the list gives it none.
import type { ChainView, TokenEntry } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import { romeChainsOf } from "../app/rome";
import { MOVES_BY_ISSUER, refusalLine, routeLine } from "./model";
import type { SetupAnswer } from "../setup/api";

/** A token in the Rome chain's list: its copy on the chain, where it was born, what it says of itself and where its setup stands. */
export interface RomeListToken {
  /** The Rome chain the token is on, by its AggLayer network id. */
  romeNetworkId: number;
  originNetwork: number;
  originToken: string;
  /** The token's default ERC-20 on the Rome chain. */
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  state: "eligible" | "pending" | "set_up" | "remapped";
}

/** The Rome chains of a list that the second tab is for. */
export const romesOf = (chains: ChainView[] | null | undefined): ChainView[] => romeChainsOf(chains);

/** The chain's own name from the list; another chain when the list does not have it. */
export const originName = (chains: readonly ChainView[] | null | undefined, network: number): string => chains?.find((c) => c.networkId === network)?.name ?? "another chain";

/** The token's logo path when the page's token list knows it (by where it was born, or by its address on the Rome chain); null otherwise. */
export function logoFor(tokens: readonly TokenEntry[] | null | undefined, t: Pick<RomeListToken, "originNetwork" | "originToken" | "address">): string | null {
  // The token it came from: found by where it was born, or by its address on the Rome chain. When two forms of it are listed, the one with a logo is the one drawn.
  const origin = t.originToken.toLowerCase();
  const hits = (tokens ?? []).filter((e) => (origin !== "" && e.originNetwork === t.originNetwork && e.originToken?.toLowerCase() === origin) || e.address.toLowerCase() === t.address.toLowerCase());
  return hits.find((e) => e.logo)?.logo ?? null;
}

/** Who pays unless the person chooses: the EVM wallet when it is connected, else the Solana wallet; with none, the EVM side (its connect button). */
export const defaultLane = (w: Wallets): "evm" | "solana" => (w.evm ? "evm" : w.solana ? "solana" : "evm");

export const closedLine = (): string => "Making it bridgeable to Solana is not open yet.";

/**
 * The one plain line for a token this page cannot set up (or one whose setup is not the requester's to do), or null when the token can be set up: it then has the card with its steps. `rome` is the chain's name.
 * The token is named by what the chain's own copy says of it.
 */
export function answerLine(a: Extract<SetupAnswer, { open: true }>, rome: string): string | null {
  const sym = a.meta?.symbol ?? "That token";
  // A Solana wallet's answer when nothing but an EVM wallet can send the finish: the card offers it only to an EVM wallet.
  if (a.reason === "evm_wallet") return a.state === "pending" ? `The setup for ${sym} is begun. Connect an EVM wallet to finish it: a Solana wallet cannot send the last step.` : `Connect an EVM wallet to make ${sym} bridgeable to Solana: a Solana wallet cannot send the last step.`;
  switch (a.state) {
    case "eligible": return null;
    case "pending": return a.steps.length > 0 ? null : a.reason === "pending_mismatch" ? `A setup for ${sym} was begun with other details and cannot be finished. It can be begun again once that one expires.` : `Rome began the setup for ${sym}, and only Rome can finish it.`;
    // Book mode: a setup someone else finished that nobody named has its name left (factory v2's metadata is anyone's): it has the card with that one step.
    case "set_up": return a.steps.length > 0 ? null : `${sym} is already set up for Solana.`;
    case "owner_only": return a.reason === "other_wrapper" ? `${rome} holds ${sym} as another version. Only Rome can make it bridgeable to Solana.` : sayRow("E11", { sym }) ?? "";
    case "not_eligible":
      switch (a.reason) {
        case "eth": return `This is ETH on ${rome}. Rome has set it up already.`;
        case "solana_token": return `${sym} is on Solana already.`;
        case "route": { const said = a.route ? routeLine(a.route) : MOVES_BY_ISSUER; return said === MOVES_BY_ISSUER ? refusalLine("moves_by_issuer", a.meta?.symbol) : said; }
        case "not_verified": return "Making it bridgeable to Solana is not open to every token yet.";
        case "supply": return `${sym} has too large a supply to be made bridgeable to Solana.`;
        case "not_claimed": return `${sym} has not reached ${rome} yet. It can be made bridgeable to Solana once it has.`;
        default: return `No token at that address on ${rome}.`;
      }
  }
}
