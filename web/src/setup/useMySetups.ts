import { useEffect, useMemo, useRef, useState } from "react";
import type { Wallets } from "../app/bridgeModel";
import type { Lane } from "../wallet/controller";
import { loadMySetupsPage, type MySetup } from "./api";

/** A token a connected wallet set up (finished or not), and the kind of wallet that began it (the one to carry it on). */
export interface MineItem { lane: Lane; setup: MySetup }

/** What the list holds, and the "Show more" under it (listPaging on and a page after the last one held). */
export interface MineList { items: MineItem[]; hasMore: boolean; more: "idle" | "loading" | "failed"; showMore: () => void }

interface Held { items: MySetup[]; next: number | null }
const NONE: Held = { items: [], next: null };
const LANES: Lane[] = ["evm", "solana"];

/** One setup per origin, the first held: the pages come newest first with the configured factory's before the earlier ones, so a later page's second setup of an origin is the one to drop. */
export function firstPerOrigin(list: readonly MySetup[]): MySetup[] {
  const seen = new Set<string>();
  return list.filter((s) => { const k = `${s.origin.network}:${s.origin.token.toLowerCase()}`; return !seen.has(k) && !!seen.add(k); });
}

/**
 * The tokens set up by the wallets connected on the bridge page (the page's own wallet state, not a separate connection), finished or not, on the Rome chain `network`: read when a wallet connects or goes, and again when `again` goes up (after a setup).
 * The EVM wallet's come first. A wallet whose read fails shows none: a page that cannot read them is the page without the list.
 * With `paged` (listPaging) the API answers a page of ten candidates with the position of the next, and `showMore` reads the next page of each wallet that has one; a page that fails keeps the rows and says so.
 */
export function useMySetups(wallets: Wallets, network: number | null, again = 0, paged = false, read: typeof loadMySetupsPage = loadMySetupsPage): MineList {
  const [held, setHeld] = useState<Record<Lane, Held>>({ evm: NONE, solana: NONE });
  const [more, setMore] = useState<MineList["more"]>("idle");
  const key = `${network}:${wallets.evm?.toLowerCase() ?? ""}:${wallets.solana ?? ""}:${again}:${paged}`;
  const latest = useRef(key);
  latest.current = key;
  const here = (page: MySetup[]) => page.filter((s) => s.romeNetwork === network);
  useEffect(() => {
    setMore("idle");
    if (network === null || (!wallets.evm && !wallets.solana)) { setHeld({ evm: NONE, solana: NONE }); return; }
    let live = true;
    const ask = async (wallet: string | null): Promise<Held> => (wallet ? read(wallet).then((p) => ({ items: here(p.setups), next: paged ? p.next : null })).catch(() => NONE) : NONE);
    void Promise.all([ask(wallets.evm), ask(wallets.solana)]).then(([evm, solana]) => { if (live) setHeld({ evm, solana }); });
    return () => { live = false; };
  }, [key]);
  const showMore = () => {
    const asked = key;
    const lanes = LANES.filter((l) => held[l].next !== null && wallets[l]);
    if (lanes.length === 0 || more === "loading") return;
    setMore("loading");
    void Promise.all(lanes.map(async (l) => ({ lane: l, page: await read(wallets[l] as string, held[l].next as number).catch(() => null) }))).then((got) => {
      if (latest.current !== asked) return;
      setHeld((h) => {
        const out = { ...h };
        for (const { lane, page } of got) if (page) out[lane] = { items: firstPerOrigin([...h[lane].items, ...here(page.setups)]), next: page.next };
        return out;
      });
      setMore(got.some((g) => g.page === null) ? "failed" : "idle");
    });
  };
  const items = useMemo(() => LANES.flatMap((lane) => held[lane].items.map((setup) => ({ lane, setup }))), [held]);
  return { items, hasMore: LANES.some((l) => held[l].next !== null), more, showMore };
}
