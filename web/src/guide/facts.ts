// The files the guide shows. The costs are not here: the page writes them from the live quote (guide/costs.ts), never from a figure written into the code.
import type { ChainView } from "../app/api";
import { romeChainsOf } from "../app/rome";

/** A screenshot of a real screen, in Aurora, in web/public/guide/. Width and height are the file's own, so the page does not jump while it loads. `file` is its path under /guide/. */
export interface GuideShot { file: string; alt: string; width: number; height: number }

/** The seven screens the guide shows. */
export type GuideShotId = "bridge" | "add" | "card" | "progress" | "receive" | "claim" | "activity";

/**
 * One set of screenshots per Solana cluster the Rome chains settle on (the chain list's `solana.cluster`). The pictures, and the words that describe them, are those of that cluster's own chains,
 * so a set is never shown for another cluster. A cluster with no set shows no pictures. A new cluster's set is its own folder under web/public/guide/ and one entry here; a set is shot after its launch.
 */
export interface GuideSet { cluster: string; shots: Record<GuideShotId, GuideShot> }

export const GUIDE_SETS: GuideSet[] = [
  {
    // The testnet set: the Rome test chain, Ethereum Sepolia, the TESTNET pill and the testnet's fees.
    cluster: "devnet",
    shots: {
      "bridge": { file: "bridge.webp", alt: "The bridge form: from wETH on Solana to wETH on Ethereum Sepolia, with the AggLayer route", width: 920, height: 1037 },
      "add": { file: "add-a-token.webp", alt: "The Add a token page, with one box that takes a word, a Solana mint or an EVM address, and the list of tokens waiting to be made bridgeable to Solana", width: 920, height: 1040 },
      "card": { file: "card.webp", alt: "The Make it bridgeable to Solana card: what Solana wallets will show, an optional logo, the cost of each wallet kind with one signature, and the button", width: 772, height: 841 },
      "progress": { file: "progress.webp", alt: "The progress after the one signature: the first row is done, and Solgate does the next two rows with nothing to sign", width: 772, height: 928 },
      "receive": { file: "receive.webp", alt: "Arriving: a transfer ready for a Solana wallet, with the Claim button and its usual one approval", width: 780, height: 1266 },
      "claim": { file: "claim.webp", alt: "The Claim page on a phone, with its count: a transfer to claim on Solana and a transfer to claim on Ethereum Sepolia", width: 780, height: 1184 },
      "activity": { file: "activity.webp", alt: "The Activity page on a phone, with its count: transfers newest first, each with its status", width: 780, height: 1284 },
    },
  },
];

/** Every screenshot of every set. */
export const GUIDE_SHOTS: GuideShot[] = GUIDE_SETS.flatMap((s) => Object.values(s.shots));

/**
 * The set for the chain list: the one set of the cluster every Rome chain on the list settles on. None when the list is not read, has no Rome chain, names no cluster, names two clusters, or the cluster has
 * no set: the guide then shows no pictures (the words stand alone), never another cluster's.
 */
export function guideSetOf(chains: ChainView[] | null | undefined): GuideSet | null {
  const clusters = new Set(romeChainsOf(chains).map((c) => c.solana?.cluster?.trim() || ""));
  if (clusters.size !== 1) return null;
  const [cluster] = [...clusters];
  return GUIDE_SETS.find((s) => s.cluster === cluster) ?? null;
}
