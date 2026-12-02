import { useState } from "react";
import { config } from "../app/config";
import { chainMark } from "../app/marks";
import { walletIcon } from "../wallet/controller";
import { WalletIcon } from "./icons";

// The chain marks of the new screens. Solana, Rome and Ethereum wear the marks of the Rome Bridge page (app/marks.tsx), by the kind the API gives the chain.
// The AggLayer route mark, and the mark of any chain the API lists as an AggLayer chain, is the registry's own asset "agglayer", served by the API.
// A chain whose mark is not there shows its first letter. Nothing is drawn here that the registry or the Bridge page does not hold.

export type ChainKind = "solana" | "rome" | "ethereum" | "agglayer";

/** A chain as the marks need it: its kind, its name (for the title and the letter) and, for an AggLayer chain, where the route mark is served. */
export interface ChainRef {
  kind: ChainKind;
  name: string;
  logo?: string | null | undefined;
}

/** Where a logo the API lists is served: the API's own address in front of its path. Only the API's /v1/logos/ paths are taken (a registry asset, a stored mint logo at /v1/logos/mint/<mint>, a requester's at /v1/logos/requester/<adapter>), so a logo is never loaded from anywhere else. */
export function logoSrc(path: string | null | undefined): string | null {
  return typeof path === "string" && /^\/v1\/logos\/(?:[a-z0-9][a-z0-9_-]*|mint\/[1-9A-HJ-NP-Za-km-z]{32,44}|requester\/0x[0-9a-fA-F]{40})$/.test(path) ? `${config.apiBase}${path}` : null;
}

/** The first letter of a chain's name, for a chain with no mark. */
export const chainLetter = (name: string): string => (name.trim().slice(0, 1) || "?").toUpperCase();

/** Whether a logo image still stands: it gives way to the letters when it does not load. */
export function useLogo(src: string | null): { src: string | null; failed: () => void } {
  const [bad, setBad] = useState<string | null>(null);
  return { src: src !== null && src !== bad ? src : null, failed: () => setBad(src) };
}

/** A chain's round mark. The size comes from the stylesheet (the place it is in), or from `size` in pixels. */
export function ChainMark({ chain, size }: { chain: ChainRef; size?: number | undefined }) {
  const logo = useLogo(chain.kind === "agglayer" ? logoSrc(chain.logo) : null);
  const style = size === undefined ? undefined : { width: size, height: size };
  const mark = chain.kind === "agglayer" ? null : chainMark(chain.kind);
  if (mark) {
    return (
      <span className={`sg-cm ${chain.kind}`} style={{ ...style, background: mark.bg }} aria-hidden="true">
        <svg viewBox={mark.viewBox} width={mark.scale ?? "62%"} height={mark.scale ?? "62%"}>{mark.svg}</svg>
      </span>
    );
  }
  if (logo.src) {
    return <span className="sg-cm agglayer logo" style={style} aria-hidden="true"><img src={logo.src} alt="" draggable={false} onError={logo.failed} /></span>;
  }
  return <span className="sg-cm agglayer txt" style={style} aria-hidden="true">{chainLetter(chain.name)}</span>;
}

/** The connected wallet's own icon, never a chain mark: a generic wallet glyph when it shared none (or only one that is not an inline image) or the image does not load. */
export function WalletMark({ icon, size }: { icon: string | null | undefined; size?: number }) {
  const [bad, setBad] = useState<string | null>(null);
  const src = walletIcon(icon);
  const style = size === undefined ? undefined : { width: size, height: size };
  if (src !== null && src !== bad) return <span className="sg-wm" style={style} aria-hidden="true"><img src={src} alt="" draggable={false} onError={() => setBad(src)} /></span>;
  return <span className="sg-wm glyph" style={style} aria-hidden="true"><WalletIcon /></span>;
}
