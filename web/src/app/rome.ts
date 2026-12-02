// The Rome chains the page knows come from the API's chain list (the entries of kind "rome"), never from a name or an id written here.
// One chain is shown as it always was; with several the page offers the choice, and everything that reads "the Rome chain" reads the chosen one.
import type { ChainView, TransferView } from "./api";

/** Every Rome chain on the list, in the list's order. */
export const romeChainsOf = (chains: ChainView[] | null | undefined): ChainView[] => (chains ?? []).filter((c) => c.kind === "rome");

/** The chosen Rome chain, or the first one on the list while none is chosen (or the choice is not listed). Null with no Rome chain on the list. */
export function romeChainOf(chains: ChainView[] | null | undefined, romeId?: number | null): ChainView | null {
  const all = romeChainsOf(chains);
  return (romeId === undefined || romeId === null ? undefined : all.find((c) => c.networkId === romeId)) ?? all[0] ?? null;
}

/** A Rome chain's name for the page: its own, or Rome when the API gives it none (or a blank one). */
export const romeNameOf = (chain: ChainView | null | undefined): string => chain?.name.trim() || "Rome";

/** Whether the visitor has chosen a Rome chain that the list has. */
export const romeChosen = (chains: ChainView[] | null | undefined, romeId?: number | null): boolean => romeId !== undefined && romeId !== null && romeChainsOf(chains).some((c) => c.networkId === romeId);

/** How copy names "the Rome chain": the chosen chain's own name, or the one chain's when the list has just one, else just Rome (also when the chain has no name). */
export function romeLabel(chains: ChainView[] | null | undefined, romeId?: number | null): string {
  const all = romeChainsOf(chains);
  const named = romeChosen(chains, romeId) ? all.find((c) => c.networkId === romeId) : all.length === 1 ? all[0] : undefined;
  return romeNameOf(named);
}

/** The Rome chain a transfer went through: the end of it that is a Rome chain on the list, or null. */
export function romeIdOfTransfer(t: Pick<TransferView, "source" | "destination">, chains: ChainView[] | null | undefined): number | null {
  const ids = new Set(romeChainsOf(chains).map((c) => c.networkId));
  for (const end of [t.destination, t.source]) if (end && ids.has(end.networkId)) return end.networkId;
  return null;
}

/** The AggLayer chain a transfer went to or came from: the end of it that is not a Rome chain on the list, or null. */
export function otherIdOfTransfer(t: Pick<TransferView, "source" | "destination">, chains: ChainView[] | null | undefined): number | null {
  const ids = new Set(romeChainsOf(chains).map((c) => c.networkId));
  for (const end of [t.source, t.destination]) if (end && !ids.has(end.networkId) && (chains ?? []).some((c) => c.networkId === end.networkId)) return end.networkId;
  return null;
}

/** What a Rome chain is called on: its proxy (a public https node) and its Rome EVM program on Solana, both from the chain's own entry in the API's list, never from a build setting. */
export interface RomeNode { proxyUrl: string; programId: string }

/** The proxy and the program of a Rome chain, or null when the chain is not a Rome chain or its entry names no https proxy or no program: nothing is assumed. */
export function romeNodeOf(chain: ChainView | null | undefined): RomeNode | null {
  if (!chain || chain.kind !== "rome") return null;
  const proxyUrl = chain.publicRpcUrl?.trim();
  const programId = chain.romeEvmProgramId?.trim();
  return proxyUrl?.startsWith("https://") && programId ? { proxyUrl, programId } : null;
}

// The Solana wallet's lane is built outside React (wallet/solanaLane.ts); the page tells it which Rome chain the visitor chose.
let chosen: number | null = null;
export const chooseRome = (id: number | null): void => { chosen = id; };
export const chosenRomeId = (): number | null => chosen;
