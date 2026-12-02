"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { hasFilter, isTokenKey, SOLANA, tokenKey, type ActivityFilter } from "../app/filterUrl";
import { entryOfTransfer, isChainCoin, lookOf, NO_LOOK, type Look } from "./lookalike";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import { CheckIcon, ChevronDown, SearchIcon } from "./icons";
import { chainRefOf } from "./model";
import { ChainMark, type ChainRef } from "./Marks";
import { TokenMark } from "./Parts";
import { tokenMatches } from "./tokenSearch";

/** The words of the filter bar. */
export const FILTER_COPY = {
  from: "From", to: "To", asset: "Token", anyChain: "Any chain", anyToken: "Any token", clear: "Clear", searchToken: "Search a token", narrow: "Type to narrow",
  noMatch: "No transfers match.", noneNewer: "None in your newer transfers.",
} as const;

/** The token menu lists at most this many rows; the rest is found by typing. */
export const TOKEN_MENU_MAX = 8;

/** A chip: the chain it filters from, the chain it filters to, or the token (the filter's `asset`). */
type Part = "from" | "to" | "asset";
const PARTS: readonly Part[] = ["from", "to", "asset"];

/** What the Activity list is given to draw the bar: the filter now set, what a pick does, the rows already read (their tokens come first in the menu) and the Rome chain a Rome-born token's key names. */
export interface FilterControl { value: ActivityFilter; onChange: (f: ActivityFilter) => void; seen: readonly TransferView[]; romeId: number | null }

/** One line of the token menu: the key the API compares, and what the line says. */
export interface TokenOption { key: string; symbol: string; name: string; logo?: string | null | undefined; /** Not on the verified list, or a verified symbol's look-alike (details on). */ look: Look }

const shortKey = (key: string): string => { const a = key.split(":")[1] ?? key; return `${a.slice(0, 6)}…${a.slice(-4)}`; };

/** The key a listed token is filtered by: where it was born when that is another chain, else its wrapper on Rome. The API builds the same key (`canonicalKeyOf`). */
const keyOfEntry = (e: TokenEntry, romeId: number | null): string | null => (e.originNetwork !== undefined && e.originToken ? tokenKey(e.originNetwork, e.originToken) : romeId !== null ? tokenKey(romeId, e.address) : null);

/**
 * The tokens the menu can offer: ONE line per token, whatever keys its rows carry. The lines are the bridgeable tokens (the list's entries: for a Solana-born token the one wrapper the list holds, one entry per mint) and, from the rows already read, a token the list does not know
 * (an unlisted token, a chain's coin) under its own key. A row whose token is a listed token under another key (an earlier wrapper, its Rome copy) says so (`token.listedKey`) and adds no line; a legacy wrapper no listed token replaces (`token.legacy`) gets none.
 * Tokens of the rows come first. Two tokens are never one line because they share a symbol: the only joins are the key and the mint.
 */
export function tokenOptions(seen: readonly TransferView[], tokens: ReadonlyArray<TokenEntry> | null | undefined, romeId: number | null, details = false): TokenOption[] {
  const out = new Map<string, TokenOption>();
  const listed = new Map<string, TokenEntry>();
  const mints = new Set<string>();
  // A token the list marks legacy gets no line, under any key its rows carry (its origin key included), unless a listed token has that key.
  const legacyKeys = new Set<string>();
  for (const e of tokens ?? []) {
    if (e.legacy !== true) continue;
    const key = keyOfEntry(e, romeId);
    if (key !== null) legacyKeys.add(key);
    if (e.originNetwork !== undefined && e.originToken) legacyKeys.add(tokenKey(e.originNetwork, e.originToken));
  }
  for (const e of tokens ?? []) {
    if (e.legacy === true) continue;
    const key = keyOfEntry(e, romeId);
    if (key === null || !isTokenKey(key) || listed.has(key) || (e.mint !== "" && mints.has(e.mint))) continue;
    listed.set(key, e);
    if (e.mint !== "") mints.add(e.mint);
  }
  // A line is tagged as the rows of the same token are (a chain coin, key address 0x0, never).
  const lineOf = (key: string, e: TokenEntry | undefined, symbol: string | null | undefined): TokenOption => {
    const real = symbol ?? e?.originSymbol ?? e?.symbol;
    return { key, symbol: real ?? shortKey(key), name: e?.originName ?? e?.name ?? "", logo: e?.logo, look: isChainCoin(key.split(":")[1]) ? NO_LOOK : lookOf(tokens, details, e, real) };
  };
  for (const t of seen) {
    const n = t.token?.originNetwork;
    const a = t.token?.address;
    if (n === undefined || !a || t.message || t.token?.legacy === true) continue;
    const key = t.token?.listedKey ?? tokenKey(n, a);
    if (!isTokenKey(key) || out.has(key) || (!listed.has(key) && legacyKeys.has(key))) continue;
    const e = listed.get(key);
    // A row under the listed key names the token as before; a row under another key of it (a legacy wrapper, its Rome copy) leaves the name to the list.
    if (e) { out.set(key, lineOf(key, e, key === tokenKey(n, a) ? t.token?.symbol : null)); continue; }
    const own = t.token?.listedKey === undefined ? entryOfTransfer(tokens, t) : undefined;
    out.set(key, lineOf(key, own, t.token?.symbol));
  }
  for (const [key, e] of listed) if (!out.has(key)) out.set(key, lineOf(key, e, e.originSymbol ?? e.symbol));
  return [...out.values()];
}

/** The lines for the typed text: at most TOKEN_MENU_MAX of them, and whether more match. */
export function tokenLines(options: readonly TokenOption[], text: string): { lines: TokenOption[]; more: boolean } {
  const hits = options.filter((o) => tokenMatches({ symbol: o.symbol, name: o.name, mint: "", address: o.key.split(":")[1] ?? "" }, text));
  return { lines: hits.slice(0, TOKEN_MENU_MAX), more: hits.length > TOKEN_MENU_MAX };
}

/**
 * The three chips above the Activity list: From and To (a chain Solgate serves, or Solana, as a row reads it) and Token. A chip opens a small menu under it, as the More menu does: Escape or a press outside closes it,
 * the arrow keys move between its lines, and focus goes back to the chip. A pick changes the filter at once; Clear shows only while one is set.
 */
export function ActivityFilters({ control, chains, tokens, details = false }: { control: FilterControl; chains: readonly ChainView[] | null; tokens: ReadonlyArray<TokenEntry> | null | undefined; /** Token details are on: the lines carry the Unverified tag. */ details?: boolean }) {
  const { value, onChange, seen, romeId } = control;
  const [open, setOpen] = useState<Part | null>(null);
  const [text, setText] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const chips = useRef<Partial<Record<Part, HTMLButtonElement | null>>>({});
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const romeOf = romeId ?? chains?.find((c) => c.kind === "rome")?.networkId ?? null;
  const options = useMemo(() => (value.asset !== undefined || open === "asset" ? tokenOptions(seen, tokens, romeOf, details) : []), [value.asset, open, seen, tokens, romeOf, details]);

  useEffect(() => {
    if (open === null) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(null); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  useEffect(() => { if (open === "asset") search.current?.focus(); }, [open]);

  const close = (back: boolean) => { const was = open; setOpen(null); setText(""); if (back && was) chips.current[was]?.focus(); };
  const pick = (part: Part, v: string | undefined) => {
    const next: ActivityFilter = { ...value };
    if (v === undefined) delete next[part]; else next[part] = v;
    close(true);
    onChange(next);
  };
  const lines = (): HTMLElement[] => Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) { e.stopPropagation(); close(true); return; }
    if (!open || (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End")) return;
    const all = lines();
    if (all.length === 0) return;
    const inSearch = document.activeElement === search.current;
    if (inSearch && (e.key === "Home" || e.key === "End")) return;
    e.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : e.key === "ArrowDown" ? (at + 1) % all.length : (at <= 0 ? all.length : at) - 1;
    all[next]?.focus();
  };

  const chainRef = (v: string): { ref: ChainRef; name: string } => {
    if (v === SOLANA) return { ref: { kind: "solana", name: "Solana" }, name: "Solana" };
    const c = chains?.find((x) => String(x.networkId) === v);
    const ref = chainRefOf(c, v);
    return { ref, name: ref.name };
  };
  const chainChoices: { v: string; ref: ChainRef; name: string }[] = [...(chains ?? []).map((c) => ({ v: String(c.networkId), ref: chainRefOf(c), name: chainRefOf(c).name })), { v: SOLANA, ref: { kind: "solana" as const, name: "Solana" }, name: "Solana" }];
  const chosenToken = value.asset === undefined ? undefined : options.find((o) => o.key === value.asset);

  const chipValue = (part: Part) => {
    if (part === "asset") {
      if (value.asset === undefined) return <span className="v">{FILTER_COPY.anyToken}</span>;
      const symbol = chosenToken?.symbol ?? shortKey(value.asset);
      return <span className="v"><TokenMark symbol={symbol} logo={chosenToken?.logo} size={16} /><span className="t">{symbol}</span></span>;
    }
    const v = value[part];
    if (v === undefined) return <span className="v">{FILTER_COPY.anyChain}</span>;
    const c = chainRef(v);
    return <span className="v"><ChainMark chain={c.ref} /><span className="t">{c.name}</span></span>;
  };
  const chipName = (part: Part): string => {
    const v = value[part];
    if (v === undefined) return part === "asset" ? FILTER_COPY.anyToken : FILTER_COPY.anyChain;
    return part === "asset" ? chosenToken?.symbol ?? shortKey(v) : chainRef(v).name;
  };

  const menu = (part: Part) => {
    const mid = `${id}-${part}`;
    if (part === "asset") {
      const { lines: shown, more } = tokenLines(options, text);
      return (
        <div className="sg-menu sg-fmenu sg-ftoken" id={mid}>
          <label className="sg-fsearch"><SearchIcon /><input ref={search} type="text" value={text} placeholder={FILTER_COPY.searchToken} aria-label={FILTER_COPY.searchToken} autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} /></label>
          <div role="menu" aria-label={FILTER_COPY.asset}>
            {text.trim() === "" && <button type="button" role="menuitemradio" aria-checked={value.asset === undefined} className="sg-mi" onClick={() => pick("asset", undefined)}><span>{FILTER_COPY.anyToken}</span>{value.asset === undefined && <CheckIcon />}</button>}
            {shown.map((o) => (
              <button key={o.key} type="button" role="menuitemradio" aria-checked={value.asset === o.key} className="sg-mi sg-fitem" onClick={() => pick("asset", o.key)}>
                <span className="sg-mi-wallet"><TokenMark symbol={o.symbol} logo={o.logo} size={20} /><b>{o.symbol}</b><UnverifiedTag look={o.look} />{o.name !== "" && <small>{o.name}</small>}<LookalikeLine look={o.look} as="span" /></span>
                {value.asset === o.key && <CheckIcon />}
              </button>
            ))}
          </div>
          {more && <p className="sg-fnarrow">{FILTER_COPY.narrow}</p>}
        </div>
      );
    }
    const cur = value[part];
    return (
      <div className="sg-menu sg-fmenu" id={mid} role="menu" aria-label={FILTER_COPY[part]}>
        <button type="button" role="menuitemradio" aria-checked={cur === undefined} className="sg-mi" onClick={() => pick(part, undefined)}><span>{FILTER_COPY.anyChain}</span>{cur === undefined && <CheckIcon />}</button>
        {chainChoices.map((c) => (
          <button key={c.v} type="button" role="menuitemradio" aria-checked={cur === c.v} className="sg-mi" onClick={() => pick(part, c.v)}><span className="sg-mi-wallet"><ChainMark chain={c.ref} />{c.name}</span>{cur === c.v && <CheckIcon />}</button>
        ))}
      </div>
    );
  };

  return (
    <div className="sg-fbar" ref={root} role="group" aria-label="Filter transfers" onKeyDown={onKey} onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget as Node | null) && e.relatedTarget) { setOpen(null); setText(""); } }}>
      {PARTS.map((part) => (
        <div className="sg-fwrap" key={part}>
          <button ref={(el) => { chips.current[part] = el; }} type="button" className="sg-chip sg-fchip" aria-haspopup="menu" aria-expanded={open === part} aria-controls={open === part ? `${id}-${part}` : undefined}
            aria-label={`${FILTER_COPY[part]}: ${chipName(part)}`} onClick={() => { setText(""); setOpen(open === part ? null : part); }}>
            <span className="k">{FILTER_COPY[part]}</span>{chipValue(part)}<ChevronDown />
          </button>
          {open === part && menu(part)}
        </div>
      ))}
      {hasFilter(value) && <button type="button" className="sg-ilink sg-fclear" onClick={() => onChange({})}>{FILTER_COPY.clear}</button>}
    </div>
  );
}
