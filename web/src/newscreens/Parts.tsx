import { useCallback, useState, type ReactNode } from "react";
import { shortChain, type RouteLabel } from "./model";
import { ChevronDown } from "./icons";
import { ChainMark, WalletMark, logoSrc, useLogo, type ChainRef } from "./Marks";
import type { Lane } from "../wallet/controller";
import { shortAddress } from "./model";
import { Tip } from "./Tip";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import type { Look } from "./lookalike";
import { markColor, markFit, markLetter } from "./tokenMark";

/** The grey line under a token's symbol in a row: the lead is the name, which a phone keeps (cut to one line), and the rest (where it comes from, its address) is drawn on a wide screen only. */
export function SubLine({ parts }: { parts: readonly string[] }) {
  return <><span className="lead">{parts[0] ?? ""}</span>{parts.length > 1 && <span className="rest"> · {parts.slice(1).join(" · ")}</span>}</>;
}

/**
 * A token's round mark: its logo from this app's own origin, drawn round and never cropped (a square image fills the circle, any other shape is drawn whole), and, until the image has
 * loaded and again if it fails, the first letter of its symbol in white on one of six palette colours: never a broken-image box. `logo` is the one path the API lists for the token (the API resolves the guide's order for
 * every screen). The letter is drawn by CSS from data-letter, so it is never part of the page text. The chain the token is on is a small badge. `size` is in pixels when the place the mark is in does not set it.
 */
export function TokenMark({ symbol, logo, badge, size }: { symbol: string; logo?: string | null | undefined; badge?: ChainRef | undefined; size?: number | undefined }) {
  const src = logoSrc(logo);
  return <Mark key={src ?? "letter"} src={src} symbol={symbol} badge={badge} size={size} />;
}

function Mark({ src, symbol, badge, size }: { src: string | null; symbol: string; badge: ChainRef | undefined; size: number | undefined }) {
  // Whether the logo has loaded: the letter stays until it has, and comes back if it fails.
  const [state, setState] = useState<"loading" | "ok" | "failed">(src ? "loading" : "failed");
  // The loaded image's own shape decides how it is drawn.
  const [fit, setFit] = useState<"fill" | "whole">("fill");
  const loaded = (el: HTMLImageElement) => { setFit(markFit(el.naturalWidth, el.naturalHeight)); setState("ok"); };
  // An image the browser already had can finish loading before React attaches onLoad.
  const ref = useCallback((el: HTMLImageElement | null) => { if (el && el.complete && el.naturalWidth > 0) loaded(el); }, []);
  const ok = state === "ok";
  return (
    <span className={`sg-av m${markColor(symbol)}${ok ? " logo" : ""}`} aria-hidden="true" data-letter={ok ? undefined : markLetter(symbol)} data-fit={ok ? fit : undefined}
      style={size === undefined ? undefined : { width: size, height: size }}>
      {src && state !== "failed" && <img ref={ref} src={src} alt="" draggable={false} hidden={!ok} onLoad={(e) => loaded(e.currentTarget)} onError={() => setState("failed")} />}
      {badge && <span className="sg-badge"><ChainMark chain={badge} /></span>}
    </span>
  );
}

/** The AggLayer route mark: the registry's logo for it, or the first letter of the bridge's name. */
function RouteMark({ route }: { route: RouteLabel }) {
  const image = useLogo(logoSrc(route.logo));
  return <span className={`mark${image.src ? " logo" : ""}`} aria-hidden="true">{image.src ? <img src={image.src} alt="" draggable={false} onError={image.failed} /> : route.mark}</span>;
}

/** The Route row: the bridge a path uses, in the words the API gives. */
export function RouteRow({ route }: { route: RouteLabel }) {
  return (
    <div className="sg-route" aria-label="Route">
      <span className="sg-mono-label">Route</span>
      <span className="what">
        <RouteMark route={route} />
        <b>{route.name}</b>
        {route.by && <small>by {route.by}</small>}
      </span>
    </div>
  );
}

/** The room of the Route row while the chain list is not in: the same row, drawn as a shimmer, so the button under it does not jump down when the list arrives. */
export function RouteWait() {
  return (
    <div className="sg-route wait" aria-hidden="true">
      <span className="sg-mono-label">Route</span>
      <span className="what"><span className="mark">&nbsp;</span><b>&nbsp;</b></span>
    </div>
  );
}

export interface SideBoxProps {
  role: "from" | "to";
  label: string;
  symbol: string;
  chainName: string;
  /** The token's logo path from the API, when it has one. */
  logo?: string | undefined;
  badge: ChainRef;
  /** What the label row says on the right: the balance and, on the From box, Max; on the To box, the receiving wallet (drawn on a phone only, where the bar's wallet chips are marks). */
  top: BoxTopProps;
  onPick: () => void;
  /** The amount: an input on the From box, the figure on the To box. */
  amount: ReactNode;
  /** The 25%, 50% and Max buttons, or the problem line. */
  below?: ReactNode;
  /** Not on the verified list, or a verified symbol's look-alike: the pill carries the Unverified tag and the box the line. */
  look?: Look | undefined;
  /** The chains and tokens are still being read: the token pill is a placeholder (no "?" mark, no "on the other chain"). */
  loading?: boolean | undefined;
  /** The boxes cross-fade when the direction is switched: 1 and 2 are the same motion under two names, so each switch starts it again. 0: at rest. */
  swap?: 0 | 1 | 2 | undefined;
}

export interface BoxTopProps {
  /** What the wallet holds of the token, as the line writes it ("4.2031 SOL"), or null. */
  balance: string | null;
  /** The whole amount, when the line leaves digits out: it is the line's tooltip. */
  balanceNote?: string | null | undefined;
  /** The From box only: Max, on the label row beside the balance. Left out, no button. */
  onMax?: (() => void) | undefined;
  /** The To box only: the wallet that receives, for the label row on a phone. */
  receiver?: { lane: Lane; address: string; icon?: string | null } | null | undefined;
  /** A wallet is connected on this side. */
  connected: boolean;
}

/** One of the two boxes of the card: the label and the balance on top (the wallets are in the bar), the token pill and the amount under. */
export function SideBox(p: SideBoxProps) {
  const t = p.top;
  return (
    <section aria-label={p.label} className={`sg-box ${p.role}${t.connected ? " conn" : ""}${p.swap ? ` swap-${p.swap}` : ""}`}>
      <div className="sg-box-top">
        <span className="sg-mono-label">{p.label}</span>
        <div className="right">
          {t.receiver && <span className="sg-rcv"><WalletMark icon={t.receiver.icon} size={14} />{shortAddress(t.receiver.address)}</span>}
          {t.balance && <Tip text={t.balanceNote} cue align="end" focusable><span className="sg-bal">{t.balance}</span></Tip>}
          {t.onMax && <button type="button" className="sg-max" onClick={t.onMax}>Max</button>}
        </div>
      </div>
      <div className="sg-row">
        {p.loading ? (
          <span className="sg-pill skeleton" role="status" aria-busy="true" aria-label="Loading tokens"><span className="sg-av" /><span className="sg-names"><b>&nbsp;</b><small>&nbsp;</small></span></span>
        ) : (
          <button type="button" className="sg-pill" aria-haspopup="dialog" aria-label={`${p.symbol}${p.look?.unverified ? ", unverified" : ""} on ${p.chainName}. Change`} onClick={p.onPick}>
            <TokenMark symbol={p.symbol} logo={p.logo} badge={p.badge} />
            <span className="sg-names"><b>{p.symbol}</b>{p.look && <UnverifiedTag look={p.look} />}<small>on {shortChain(p.chainName)}</small></span>
            <ChevronDown />
          </button>
        )}
        {p.amount}
      </div>
      {p.look && <LookalikeLine look={p.look} />}
      {p.below}
    </section>
  );
}

/** The top of a page card: the title as a page name and one line of what the page is. The eyebrow ("Solana ↔ AggLayer · Enabled by Rome") is on the Bridge card only. */
export function PageHead({ title, lede, roomy = false }: { title: string; lede: string; /** The Add a token page sets its line in a looser measure, as the canvas does. */ roomy?: boolean }) {
  return (
    <div className={`sg-phead${roomy ? " roomy" : ""}`}>
      <h1 className="sg-title">{title}.</h1>
      <p className="sg-lede">{lede}</p>
    </div>
  );
}
