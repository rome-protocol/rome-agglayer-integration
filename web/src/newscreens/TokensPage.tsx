import { sayRow } from "../errors/classes";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChainView, TokenEntry } from "../app/api";
import type { SolanaNetwork } from "../app/network";
import { NO_MATCH, NO_TOKEN, typedOf } from "../addtoken/boxModel";
import { romesOf } from "../addtoken/romeModel";
import { useUnlisted } from "../addtoken/useUnlisted";
import { romeChainOf, romeNameOf } from "../app/rome";
import { VerifiedMark } from "./About";
import { LEGACY_TAG } from "./AddBox";
import { AddToWallet, placesOf as walletPlacesOf } from "./AddToWallet";
import { ChevronDown, ChevronUp, OutIcon, SearchIcon, WarnIcon } from "./icons";
import { ChainMark } from "./Marks";
import { shortAddress } from "./model";
import { CopyAddress } from "./OnRome";
import { PageHead, TokenMark } from "./Parts";
import { Tip } from "./Tip";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import { TYPING_PAUSE_MS } from "./tokenSearch";
import { listOf, placesOf, routeOf, type Entry } from "./tokensModel";
import { useReveal } from "./useReveal";

export interface TokensPageProps {
  /** The page's token list, or null while it is being read (or could not be). */
  rows: Array<TokenEntry> | null;
  chains: ChainView[] | null;
  /** Token details are on: the list knows which tokens are verified, so the filter is there. */
  details: boolean;
  romeId?: number | null | undefined;
  solana: SolanaNetwork | null;
  /** The connected EVM wallet, if any: a row then offers to add the token to it. */
  wallet?: string | null | undefined;
  loadFailed: boolean;
  /** Reads the chains and tokens again. Left out, Retry reloads the page. */
  onRetry?: (() => void) | undefined;
  /** Bridge: the Bridge tab opens with this token. Left out, the rows have no Bridge button. */
  onBridge?: ((t: TokenEntry) => void) | undefined;
  /** The payer's kind the check of an unlisted address is made for. Left out: an EVM wallet. */
  lane?: "evm" | "solana" | undefined;
  /** The button into Add a token. That tab opens with this address in its box. Left out, there is no button. */
  onCheckInAdd?: ((address: string) => void) | undefined;
  /** Add a token has its Rome flow here (the foreign switch is on and a Rome chain is listed). Left out, a pasted 0x address is not checked: only a Solana mint is. */
  romeFlow?: boolean | undefined;
  /** The list is drawn a page at a time with Show more (the switches' listPaging). Left out or off: every match is drawn, as it was. */
  listPaging?: boolean | undefined;
}

const NOTHING = "No tokens yet.";

/** The chains a token is on, one line each: its address (short, to copy, and in the explorer) or why it has none. */
function Addresses({ id, e, places }: { id: string; e: Entry; places: ReturnType<typeof placesOf> }) {
  return (
    <div id={id} className="sg-tp-addrs">
      <ul role="list">
        {places.map((p) => (
          <li key={p.name} className="sg-tp-addr">
            <ChainMark chain={p.chain} size={18} />
            <span className="sg-tp-chain">{p.name}</span>
            {p.address ? (
              <span className="sg-tp-at">
                <Tip text={p.address} cue align="start" focusable><span className="mono">{shortAddress(p.address)}</span></Tip>
                <CopyAddress address={p.address} label={`Copy the ${e.symbol} address on ${p.name}`} />
                {p.href && <a href={p.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${e.symbol} on ${p.name} in the explorer`}><OutIcon size={13} /></a>}
              </span>
            ) : <span className="sg-sub">{p.held === "coin" ? "Native coin" : "Not there yet"}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The chains a token is on as a stack of small marks ("+2" for the rest); the names are in the row's open view, and read aloud here. */
const STACK_MAX = 3;
function RouteStack({ places }: { places: ReturnType<typeof placesOf> }) {
  const on = places.filter((x) => x.held !== "none");
  const more = on.length - STACK_MAX;
  return (
    <span className="sg-tp-route">
      <span className="sg-tp-stack" aria-hidden="true">
        {on.slice(0, STACK_MAX).map((x) => <ChainMark key={x.name} chain={x.chain} size={16} />)}
        {more > 0 && <span className="more">+{more}</span>}
      </span>
      <span className="sg-sr">{routeOf(places)}</span>
    </span>
  );
}

function Row({ e, p, open, onToggle }: { e: Entry; p: TokensPageProps; open: boolean; onToggle: () => void }) {
  const id = useId();
  const { t, symbol } = e;
  const places = placesOf(t, p.chains, p.romeId, p.solana);
  return (
    <li className="sg-tp-row">
      <div className="sg-tp-head">
        <button type="button" className="sg-tp-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <TokenMark symbol={symbol} logo={t.logo} />
          <span className="text">
            <b>{p.details && t.verified === true ? <span className="sym">{symbol}<VerifiedMark /></span> : symbol}{t.wormhole === true && <span className="sg-tag">Wormhole copy</span>}{t.legacy === true && <span className="sg-tag">{LEGACY_TAG}</span>}<UnverifiedTag look={e.look} /></b>
            <small>{e.name}</small>
            <RouteStack places={places} />
            <LookalikeLine look={e.look} />
          </span>
          <span className="sg-tp-chev" aria-hidden="true">{open ? <ChevronUp /> : <ChevronDown />}</span>
        </button>
        <span className="sg-tp-acts">
          <AddToWallet wallet={p.wallet ?? null} places={walletPlacesOf(t, p.chains)} logo={t.logo} />
          {p.onBridge && <button type="button" className="sg-ghost sg-small sg-tp-bridge" aria-label={`Bridge ${symbol}`} onClick={() => p.onBridge?.(t)}>Bridge <span aria-hidden="true">→</span></button>}
        </span>
      </div>
      {open ? <Addresses id={id} e={e} places={places} /> : <div id={id} hidden />}
    </li>
  );
}

/** What the page says of a pasted address that is not in the list: the token named, the Add page's own reason, and (only for a token Add a token can set up) the button that opens it there. */
function UnlistedLine({ text, p }: { text: string; p: TokensPageProps }) {
  const [again, setAgain] = useState(0);
  const romes = romesOf(p.chains);
  const lane = p.lane ?? "evm";
  // An EVM address is checked only where the Add page's Rome flow is; without it the steps are not there to ask, and the button would put a 0x address in the Solana-only box.
  const askable = p.chains !== null && (p.romeFlow === true || typedOf(text).kind !== "evm");
  const state = useUnlisted(askable ? text : null, { romes, others: (p.chains ?? []).filter((c) => c.kind !== "rome"), lane, from: p.wallet ?? null, where: romeNameOf(romeChainOf(p.chains, p.romeId)) }, again);
  if (state.kind === "idle") return <p className="sg-rt-line">{NO_MATCH}</p>;
  if (state.kind === "reading") return <p className="sg-rt-line" role="status" aria-busy="true">Checking…</p>;
  if (state.kind === "failed") return <p className="sg-rt-line bad" role="alert">{sayRow("D5")} <button type="button" className="sg-ilink" onClick={() => setAgain((n) => n + 1)}>Retry</button></p>;
  if (state.kind === "none") return <p className="sg-rt-line">{NO_TOKEN}</p>;
  // The same text and logic as before, laid out to read at a glance: the token, the reason, the address, and the button only when Add a token can set it up.
  return (
    <div className="sg-tp-notice" role="status">
      <span className="sg-tp-glyph"><WarnIcon /></span>
      <div className="sg-tp-nbody">
        {state.head && <b>{state.head}</b>}
        {state.line && <span className="sg-tp-why">{state.line}{state.href && <> <a href={state.href} target="_blank" rel="noopener noreferrer" aria-label="Open the source page">↗</a></>}</span>}
        {!state.line && state.href && <a href={state.href} target="_blank" rel="noopener noreferrer" aria-label="Open the source page">↗</a>}
        <span className="sg-tp-at sg-tp-naddr">
          <Tip text={text} cue align="start" focusable><span className="mono">{shortAddress(text)}</span></Tip>
          <CopyAddress address={text} label="Copy the address" />
        </span>
        {state.canCheck && p.onCheckInAdd && <button type="button" className="sg-act" onClick={() => p.onCheckInAdd?.(text)}>Check in Add a token</button>}
      </div>
    </div>
  );
}

/** The Tokens tab: every token Solgate carries, found by name or any address, the route each crosses, its address on each chain, and a Bridge button. Behind the tokensPage switch. */
export function NewTokens(p: TokensPageProps) {
  const [query, setQuery] = useState("");
  // The list follows the box once the person pauses (a pasted address arrives whole); clearing the box shows every token at once.
  const [settled, setSettled] = useState("");
  useEffect(() => { const t = setTimeout(() => setSettled(query.trim()), TYPING_PAUSE_MS); return () => clearTimeout(t); }, [query]);
  const text = query.trim() === "" ? "" : settled;
  const [verifiedOnly, setVerifiedOnly] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const onlyBox = useRef<HTMLInputElement>(null);
  const ready = p.rows !== null;
  const { shown: found, hidden } = useMemo(() => (p.rows ? listOf(p.rows, p.details, text, p.details && verifiedOnly) : { shown: [], hidden: 0 }), [p.rows, p.details, text, verifiedOnly]);
  // A new search, or Verified only changed, starts again at the first page; the search itself runs over the whole list.
  const { shown, more, showMore } = useReveal(found, p.listPaging === true, `${text}|${verifiedOnly}`);
  return (
    <section className="sg-card wide sg-tp" aria-label="Tokens" aria-busy={!ready && !p.loadFailed ? true : undefined}>
      <PageHead title="Tokens" lede="What Solgate carries." />
      <label className="sg-search">
        <SearchIcon />
        <span className="sg-sr">Search tokens</span>
        <input placeholder="Search a token or paste its address" autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={!ready} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {ready && p.details && (
        <label className="sg-tp-only"><input ref={onlyBox} type="checkbox" checked={verifiedOnly} onChange={(e) => setVerifiedOnly(e.target.checked)} />Verified only</label>
      )}
      {!ready ? (
        p.loadFailed
          ? <p className="sg-rt-line bad" role="alert">{sayRow("D5")} <button type="button" className="sg-ilink" onClick={() => (p.onRetry ? p.onRetry() : window.location.reload())}>Retry</button></p>
          : <p className="sg-rt-line" role="status" aria-busy="true">Loading…</p>
      ) : (
        <>
          <span className="sg-sr" role="status">{found.length === 1 ? "1 token" : `${found.length} tokens`}</span>
          {shown.length > 0 && (
            <ul className="sg-tp-list" role="list" aria-label="Tokens">
              {shown.map((e) => <Row key={e.t.mint} e={e} p={p} open={open === e.t.mint} onToggle={() => setOpen(open === e.t.mint ? null : e.t.mint)} />)}
            </ul>
          )}
          {more > 0 && <div className="sg-more"><button type="button" className="sg-ghost wide" onClick={showMore}>Show more</button></div>}
          {shown.length === 0 && text !== "" && hidden === 0 && <UnlistedLine key={text} text={text} p={p} />}
          {shown.length === 0 && text === "" && hidden === 0 && <p className="sg-rt-line">{NOTHING}</p>}
          {hidden > 0 && (
            <p className="sg-tp-more">{hidden} more unverified <button type="button" className="sg-ilink" aria-label={`Show ${hidden} unverified`} onClick={() => { setVerifiedOnly(false); onlyBox.current?.focus(); }}>Show</button></p>
          )}
        </>
      )}
    </section>
  );
}
