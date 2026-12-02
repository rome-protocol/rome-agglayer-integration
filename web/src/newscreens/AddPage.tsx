import { ErrorNote } from "./ErrorNote";
import { sayRow } from "../errors/classes";
import { useEffect, useState, type ReactNode } from "react";
import type { ChainView, TokenEntry } from "../app/api";
import { romesOf } from "../addtoken/romeModel";
import type { Lane } from "../wallet/controller";
import type { StepSigners } from "../steps/run";
import { isSolanaAddress } from "../app/address";
import type { SolanaNetwork } from "../app/network";
import type { Wallets } from "../app/bridgeModel";
import { NOT_OPEN, COST_LINE, labelOf } from "../addtoken/model";
import { RefusalLine } from "./Notes";
import type { AddControl, AddOpen } from "../addtoken/add";
import type { AddViewProps } from "../addtoken/viewProps";
import type { MintFacts } from "../addtoken/api";
import { useMintFacts, type FactsState } from "../addtoken/useMintFacts";
import { shortAddress } from "./model";
import { PageHead, SubLine, TokenMark } from "./Parts";
import { PickRow, RowText, Rows } from "./PickRow";
import { SearchIcon } from "./icons";
import { LEDE, PLACEHOLDER } from "../addtoken/boxModel";
import { keyOf, shelve, solanaSaved, type Saved } from "./favorites";
import { GroupHeading, Star } from "./Star";
import { useFavorites, useRecents } from "./useFavorites";
import { useTakenMints } from "./useSavedChecks";
import { Answer, Facts, savedFacts, type StarProps } from "./MintParts";
import { AddBox, type AddBoxProps } from "./AddBox";
import type { HistoryState } from "../history/list";
import { signingLabel, slowNote } from "../steps/stepText";
import { useWide } from "./useWide";

const BRIDGE_FAILED = sayRow("D14") ?? "";
const NOT_A_MINT = sayRow("B29b") ?? "";
const CHECK_FAILED = "Solgate cannot check this token right now.";

/** "Bridge it" with the token's row: it opens the bridge with this token chosen. */
function BridgeIt({ symbol, what, label, failed, onBridgeIt }: { symbol: string; what: string; label: string | null; failed: boolean; onBridgeIt: () => void }) {
  return (
    <>
      <Answer role="status">
        <span><b>{symbol}</b> · {what}{label && <> · <span className="by">{label}</span></>}</span>
        <button type="button" className="sg-act" onClick={onBridgeIt}>Bridge it</button>
      </Answer>
      {failed && <Answer tone="bad" role="alert">{BRIDGE_FAILED}</Answer>}
    </>
  );
}

/** A token of the Solana tab's lists: one of the page's token list, or (a mint Solgate does not list yet, which can be added) what was saved of it. */
export type SavedRow = Pick<TokenEntry, "mint" | "symbol" | "name"> & Partial<Pick<TokenEntry, "logo" | "addedBy">>;

/** What the page knows of itself while it is not ready: the switches or the chain list are still being read ("loading"), or could not be ("failed"). */
export type AddShellState = "loading" | "failed";

/**
 * The Add a token page before the app knows what it has: its own card with the box held and one line. It stands in for the page (never the Solana-only flow, which would show a different page and throw away a mint pasted in
 * the meantime), so what comes after is the same card filled in.
 */
export function AddShell({ state }: { state: AddShellState }) {
  return (
    <div className="sg-two">
      <section className="sg-card sg-left" aria-label="Add a token" aria-busy={state === "loading" || undefined}>
        <PageHead title="Add a token" lede={LEDE} roomy />
        <label className="sg-search sg-rt-search">
          <SearchIcon />
          <input aria-label={PLACEHOLDER} placeholder={PLACEHOLDER} autoComplete="off" disabled />
        </label>
        {state === "loading"
          ? <p className="sg-rt-line" role="status" aria-busy="true">Loading…</p>
          : <p className="sg-rt-line bad" role="alert">{sayRow("D5")} <button type="button" className="sg-link" onClick={() => window.location.reload()}>Try again</button></p>}
      </section>
    </div>
  );
}

/** What the page keeps in this browser for the Solana tab: the favorites and recents, and the taps on them. Absent: no stars and no lists. */
export interface SavedProps {
  starred?: ReadonlySet<string> | undefined;
  onStar?: ((t: Saved) => void) | undefined;
  favorites?: readonly SavedRow[] | undefined;
  recent?: readonly SavedRow[] | undefined;
  onPickSaved?: ((t: SavedRow) => void) | undefined;
  onClearRecent?: (() => void) | undefined;
}

/** The favorites and the tokens pasted before, under an empty mint box: a tap puts the mint in the box. */
function SavedRows({ favorites, recent, starred, selected = null, onPick, onStar, onClear }: { favorites: readonly SavedRow[]; recent: readonly SavedRow[]; starred: ReadonlySet<string>; /** The mint on the page now (a wide screen keeps these lists beside it). */ selected?: string | null; onPick: (t: SavedRow) => void; onStar: (t: Saved) => void; onClear: () => void }) {
  if (favorites.length + recent.length === 0) return null;
  const group = (head: string, list: readonly SavedRow[], onClearGroup?: () => void) => list.length > 0 && (
    <div>
      <GroupHeading onClear={onClearGroup}>{head}</GroupHeading>
      <Rows>
        {list.map((t) => (
          <PickRow key={`${head}:${t.mint}`} picked={selected === t.mint} onPick={() => onPick(t)} label={t.symbol} controls={<Star on={starred.has(keyOf("solana", t.mint))} name={t.symbol} onToggle={() => onStar(solanaSaved(t))} />}>
            <TokenMark symbol={t.symbol} logo={t.logo} />
            <RowText>
              <b>{t.symbol}</b>
              <small><SubLine parts={t.name ? [t.name, shortAddress(t.mint)] : [shortAddress(t.mint)]} /></small>
            </RowText>
          </PickRow>
        ))}
      </Rows>
    </div>
  );
  return <div className="sg-list sg-rt-list" role="group" aria-label="Saved tokens">{group("Favorites", favorites)}{group("Recent", recent, onClear)}</div>;
}

const working = (add: AddViewProps["add"]): boolean => add.kind === "preparing" || add.kind === "signing" || add.kind === "confirming";

/** What the card says once the token is known and can be added: the cost and the button. Null when adding is not open. The wrapper factory reads the name and symbol from the mint, so there is nothing to type. */
function CanAdd(p: AddViewProps & { f: MintFacts }) {
  const { f, add } = p;
  const symbol = f.symbol || "token";
  const busy = working(add);
  const connected = p.wallets.solana !== null || p.wallets.evm !== null;
  if (p.open === "closed") return null;
  const label = add.kind === "preparing" ? "Getting your step ready…" : add.kind === "signing" ? signingLabel(add) : add.kind === "confirming" ? "Adding it to the list…" : connected ? `Add ${symbol}` : "Connect a Solana wallet";
  return (
    <>
      {p.wallets.solana !== null && <p className="sg-cost">{COST_LINE}</p>}
      {add.kind === "signing" && slowNote(add) && <p className="sg-cost" role="status">{slowNote(add)}</p>}
      <button type="button" className="sg-cta add" disabled={busy || p.open === "unknown"} aria-busy={busy || undefined} onClick={() => (connected ? p.onAdd() : p.onConnect())}>{label}</button>
    </>
  );
}

/** The card's part for what the facts say, and the answers drawn under the card. */
function Result(p: AddViewProps & SavedProps): { inCard: ReactNode; under: ReactNode } {
  const state: FactsState = p.facts;
  if (state.kind === "idle") return { inCard: null, under: null };
  if (state.kind === "loading") return { inCard: <p className="sg-hint" aria-busy="true">Checking…</p>, under: null };
  if (state.kind === "failed") return { inCard: null, under: <ErrorNote view={state.view} fallback={state.message ?? CHECK_FAILED} className="sg-ans bad" onRetry={p.onRetry} /> };
  const f = state.facts;
  const { add } = p;
  const bridgeIt = () => p.onBridgeIt(f.mint);
  // The star on the token's card: the token is the Solana mint, as it is in the bridge's picker.
  const starOf = (symbol: string | null): StarProps | undefined => (p.onStar ? { on: p.starred?.has(keyOf("solana", f.mint)) === true, onToggle: () => p.onStar?.(savedFacts(f, symbol)) } : undefined);
  // The add that just landed shows even while the facts still say it can be added.
  if (add.kind === "added" && add.token.mint === f.mint) {
    return { inCard: <Facts f={{ ...f, token: add.token }} symbol={add.token.symbol} solana={p.solana} details={p.details} star={starOf(add.token.symbol)} />, under: <BridgeIt symbol={add.token.symbol} what="Added" label={labelOf(add.token.addedBy ?? "user")} failed={p.bridgeFailed} onBridgeIt={bridgeIt} /> };
  }
  const symbol = f.token?.symbol ?? f.symbol;
  if (f.status === "listed" || f.status === "added") {
    return { inCard: <Facts f={f} symbol={symbol} solana={p.solana} details={p.details} star={starOf(symbol ?? null)} />, under: <BridgeIt symbol={symbol ?? shortAddress(f.mint)} what="Already on Solgate" label={labelOf(f.addedBy)} failed={p.bridgeFailed} onBridgeIt={bridgeIt} /> };
  }
  if (f.status === "refused") return { inCard: <Facts f={f} symbol={symbol} solana={p.solana} details={p.details} />, under: <Answer tone="bad" role="alert"><RefusalLine f={f} /></Answer> };
  return {
    inCard: <><Facts f={f} symbol={f.symbol} solana={p.solana} details={p.details} star={starOf(f.symbol)} /><CanAdd {...p} f={f} /></>,
    under: add.kind === "failed" ? <ErrorNote view={add.view} fallback={add.message} className="sg-ans bad" /> : null,
  };
}

/** The Add a token page (the Solgate canvas, version 16) as a function of what it is told. The stateful wrapper below reads the facts and the wallets. */
export function NewAddTokenView(p: AddViewProps & SavedProps & { /** The tab bar (the page has a second tab), drawn under the page's name. */ tabs?: ReactNode; /** A desktop screen: two columns, the mint box and the saved tokens on the left and the token's panel on the right. */ wide?: boolean }) {
  const typed = p.text.trim();
  const invalid = typed !== "" && !isSolanaAddress(typed);
  const { inCard, under } = invalid ? { inCard: null, under: null } : Result(p);
  const wide = p.wide === true;
  const head = (
    <>
      <PageHead title="Add a token" lede="Paste a mint address to add a token." roomy />
      {p.tabs}
      <section className={`sg-mint${typed !== "" ? " on" : ""}`} aria-label="Token mint">
        <label className="sg-mono-label" htmlFor="add-token-mint">Token mint</label>
        <input id="add-token-mint" aria-label="Token mint address" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="Paste a mint address" value={p.text} readOnly={working(p.add)} aria-invalid={invalid || undefined} onChange={(e) => p.onText(e.target.value)} />
      </section>
      {(typed === "" || wide) && p.onPickSaved && p.onStar && <SavedRows favorites={p.favorites ?? []} recent={p.recent ?? []} starred={p.starred ?? new Set()} selected={wide && !invalid && typed !== "" ? typed : null} onPick={(t) => { if (!working(p.add)) p.onPickSaved?.(t); }} onStar={p.onStar} onClear={() => p.onClearRecent?.()} />}
    </>
  );
  const answers = (invalid || under || p.open === "closed") && (
    <div className="sg-answers">
      {invalid && <Answer tone="bad" loose role="alert">{NOT_A_MINT}</Answer>}
      {under}
      {p.open === "closed" && <Answer tone="quiet">{sayRow("B25c") ?? NOT_OPEN}</Answer>}
    </div>
  );
  if (wide) {
    // The token's pane is beside the page only while there is a token (or an answer) to show.
    const empty = !inCard && !answers;
    return (
      <div className={empty ? "sg-two solo" : "sg-two"}>
        <section className="sg-card sg-left" aria-label="Add a token">{head}</section>
        {!empty && (
          <section className="sg-card sg-pane" aria-label="The token">
            {inCard}
            {answers}
          </section>
        )}
      </div>
    );
  }
  return (
    <>
      <section className="sg-card" aria-label="Add a token">{head}{inCard}</section>
      {answers}
    </>
  );
}

/** What the one box needs beyond the Solana flow: the chains and tokens the page holds, the wallets and signers, and the token the bridge's card sent here. Absent: the page has no Rome chain to set tokens up on, and Add a token is the Solana flow alone. */
export interface RomeAccess {
  chains: ChainView[];
  romeId: number | null | undefined;
  tokens: TokenEntry[] | null;
  walletNames: Record<Lane, string | null>;
  signers: StepSigners;
  details: boolean;
  focus: { romeNetworkId: number; address: string } | null;
  onFocusUsed: () => void;
  onSendToken: (t: TokenEntry, romeNetworkId: number) => void;
  /** My tokens is read a page at a time (the switches' listPaging). */
  listPaging?: boolean | undefined;
}

/**
 * The Add a token page with its state. Where the deployment sets tokens up on a Rome chain (the foreign switch, the page's signers, a Rome chain on the list) it is one box with no tabs: a word, a Solana mint or any 0x address
 * (AddBox.tsx). Without that it is the Solana flow alone: paste a mint, check it, add it.
 */
export function NewAddToken({ add, solana, wallets, open, details = false, onBridgeIt, rome, tokens, history, onBridgeFrom, shell, prefill, onPrefillUsed }: {
  add: AddControl; solana: SolanaNetwork | null; wallets: Wallets; open: AddOpen; details?: boolean; onBridgeIt(mint: string): Promise<boolean>; rome?: RomeAccess | undefined;
  /** The page's list of tokens: what the saved tokens of the Solana flow are checked against. */
  tokens?: readonly TokenEntry[] | null;
  /** The connected wallets' transfers (what was received on the Rome chain), and the bridge on a token that is on another chain and not on a Rome chain yet. */
  history?: HistoryState | undefined;
  onBridgeFrom?: AddBoxProps["onBridgeFrom"];
  /** The switches or the chain list are not read yet (or could not be): the page's own card says so, and nothing else is drawn. */
  shell?: AddShellState | undefined;
  /** An address the Tokens tab sent here: the box opens with it (read once). */
  prefill?: string | null | undefined;
  onPrefillUsed?: (() => void) | undefined;
}) {
  // A desktop screen: two columns. Below 1024 px the page is one column, as it was.
  const wide = useWide();
  if (shell) return <AddShell state={shell} />;
  if (rome && romesOf(rome.chains).length > 0) {
    return (
      <AddBox
        chains={rome.chains} romeId={rome.romeId} tokens={(tokens as TokenEntry[] | null | undefined) ?? rome.tokens} wallets={wallets} walletNames={rome.walletNames} signers={rome.signers} solana={solana} details={rome.details} focus={rome.focus} onFocusUsed={rome.onFocusUsed}
        onSendToken={rome.onSendToken} add={add} open={open} onBridgeIt={onBridgeIt} history={history} onBridgeFrom={onBridgeFrom} prefill={prefill} onPrefillUsed={onPrefillUsed} listPaging={rome.listPaging}
      />
    );
  }
  return <SolanaTab prefill={prefill} onPrefillUsed={onPrefillUsed} add={add} solana={solana} wallets={wallets} open={open} details={details} onBridgeIt={onBridgeIt} tabs={null} offered={tokens ?? null} wide={wide} />;
}

/** The Solana token tab: today's flow, unchanged. */
function SolanaTab({ prefill, onPrefillUsed, add, solana, wallets, open, details = false, onBridgeIt, tabs, offered, wide }: { prefill?: string | null | undefined; onPrefillUsed?: (() => void) | undefined; add: AddControl; solana: SolanaNetwork | null; wallets: Wallets; open: AddOpen; details?: boolean; onBridgeIt(mint: string): Promise<boolean>; tabs: ReactNode; offered: readonly TokenEntry[] | null; wide: boolean }) {
  const [text, setText] = useState(prefill ?? "");
  useEffect(() => { if (prefill) onPrefillUsed?.(); }, []);
  // The mint Bridge it failed on, so the line shows only under that mint.
  const [bridgeFailedFor, setBridgeFailedFor] = useState<string | null>(null);
  const typed = text.trim();
  const mint = isSolanaAddress(typed) ? typed : null;
  // After an add the facts are read afresh, so the page shows who added it.
  const added = add.state.kind === "added" ? add.state.token.mint : null;
  // "Try again" under a failed check reads the mint's facts again.
  const [again, setAgain] = useState(0);
  const facts = useMintFacts(mint, (added !== null && added === mint ? 1 : 0) + 2 * again);
  const favorites = useFavorites();
  const recents = useRecents("solana");
  // A mint that was looked up and is a token (listed, added, or one that can be added; not a refused one) is kept as a recent.
  const looked = facts.kind === "ready" && facts.facts.status !== "refused" ? facts.facts : null;
  useEffect(() => { if (looked) recents.add(savedFacts(looked, null)); }, [looked?.mint, looked?.status]);
  // The favorites and recents, each token once: a token of the page's list as the list has it, any other as it was saved.
  const onList = new Map((offered ?? []).map((t) => [t.mint, t] as const));
  const fromSaved = (s: Saved): SavedRow => onList.get(s.address) ?? { mint: s.address, symbol: s.symbol ?? shortAddress(s.address), name: s.name ?? "" };
  const mine = (list: readonly Saved[]) => list.filter((s) => s.where === "solana");
  // A saved mint the list does not hold is asked of the API (its facts) before it shows: it must still be one Solgate takes.
  const unlistedSaved = [...mine(favorites.list), ...mine(recents.list)].filter((s) => !onList.has(s.address));
  const taken = useTakenMints([...new Set(unlistedSaved.map((s) => s.address))]);
  const unlisted = new Map(unlistedSaved.filter((s) => taken.has(s.address)).map((s) => [s.address, fromSaved(s)] as const));
  const saved = shelve({ items: [], pool: [...(offered ?? []), ...unlisted.values()], keyOf: (t: SavedRow) => keyOf("solana", t.mint), favorites: favorites.keys, recents: mine(recents.list).map((r) => keyOf(r.where, r.address)), showRecent: true });
  // The mint box is read-only while an add runs, so the add state always belongs to the mint on the page.
  const change = (t: string) => { setText(t); setBridgeFailedFor(null); add.reset(); };
  const bridge = (m: string) => { setBridgeFailedFor(null); void onBridgeIt(m).then((ok) => { if (!ok) setBridgeFailedFor(m); }); };
  return (
    <NewAddTokenView
      text={text} onText={change} facts={facts} solana={solana} open={open} wallets={wallets}
      add={add.state} onAdd={() => mint && add.start({ mint })} onConnect={add.connect}
      bridgeFailed={mint !== null && bridgeFailedFor === mint} onBridgeIt={bridge} details={details} tabs={tabs} wide={wide} onRetry={() => setAgain((n) => n + 1)}
      starred={favorites.keys} onStar={favorites.toggle} favorites={saved.favorites} recent={saved.recent}
      onPickSaved={(t) => change(t.mint)} onClearRecent={() => recents.clear()}
    />
  );
}
