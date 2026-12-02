// Where a visitor with no wallet goes: the wallets the chooser points to when it finds none in the browser. Phones open the page inside the wallet's own app browser (the wallet's documented
// deep link); a desktop gets the wallet's download page. Two wallets per kind. Plain links: no library, no wallet code is loaded for them.
// This is the one file that names wallets (copyRules.test.tsx): the chooser itself still takes the names of the wallets it finds from the wallets.
import type { Lane } from "./controller";

export interface WalletLink {
  /** The wallet's name. */
  name: string;
  /** What the link says: "Open in <name>" on a phone, "Get <name>" otherwise. */
  label: string;
  href: string;
  /** A deep link hands the page to the wallet's app on this tab; a download page opens in another. */
  deep: boolean;
}

interface WalletEntry {
  name: string;
  /** The wallet's download page. */
  get: string;
  /** Its deep link that opens `page` (a full https address) in the wallet's browser, or none. */
  open?: (page: URL) => string;
}

const ENTRIES: Record<Lane, WalletEntry[]> = {
  solana: [
    { name: "Phantom", get: "https://phantom.app/download", open: (p) => `https://phantom.app/ul/browse/${encodeURIComponent(p.href)}?ref=${encodeURIComponent(p.origin)}` },
    { name: "Solflare", get: "https://solflare.com/download", open: (p) => `https://solflare.com/ul/v1/browse/${encodeURIComponent(p.href)}?ref=${encodeURIComponent(p.origin)}` },
  ],
  evm: [
    { name: "MetaMask", get: "https://metamask.io/download/", open: (p) => `https://metamask.app.link/dapp/${p.host}${p.pathname}${p.search}` },
    { name: "Rabby", get: "https://rabby.io/" },
  ],
};

/** A phone or tablet, by what the browser says about itself (an iPad says "Macintosh" with a touch screen). */
export function isPhone(nav: { userAgent?: string; maxTouchPoints?: number } | null | undefined): boolean {
  const ua = nav?.userAgent ?? "";
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/i.test(ua) && (nav?.maxTouchPoints ?? 0) > 1);
}

/** The https address of the page to hand to a wallet's browser, or null (a page that is not on the web cannot be opened by another app). */
function webPage(page: string | null | undefined): URL | null {
  if (!page) return null;
  try { const u = new URL(page); return u.protocol === "https:" || u.protocol === "http:" ? u : null; } catch { return null; }
}

/** The links for one kind of wallet. On a phone a wallet with a deep link opens this page in its app; every other case is the wallet's download page. */
export function walletLinks(lane: Lane, phone: boolean, page?: string | null): WalletLink[] {
  const here = phone ? webPage(page) : null;
  return ENTRIES[lane].map((w) => {
    if (here && w.open) return { name: w.name, label: `Open in ${w.name}`, href: w.open(here), deep: true };
    return { name: w.name, label: `Get ${w.name}`, href: w.get, deep: false };
  });
}
