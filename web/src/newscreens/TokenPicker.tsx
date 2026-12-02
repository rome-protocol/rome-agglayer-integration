import { sayRow } from "../errors/classes";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isSolanaAddress } from "../app/address";
import { loadBalances, loadTokenOrigin, type BalancesView, type ChainView, type TokenEntry, type TokenOrigin } from "../app/api";
import { figureOn, heldText, NATIVE_SOL_MINT } from "../app/balances";
import { badgeOf, bornOn, chainRefOf, explorerOf, nameOn, shortAddress, symbolOn, tokenLink } from "./model";
import { laneOf, type RomeSide, type Side, type Wallets } from "../app/bridgeModel";
import { romeName, romeSymbol } from "../app/walletNames";
import type { SolanaNetwork } from "../app/network";
import { formatUnits } from "../app/units";
import type { Lane, WalletOption } from "../wallet/controller";
import { AboutPanel, VerifiedMark } from "./About";
import { chainLink, detailRows, heldFirst, holds, shownTokens, subParts, type Group } from "./details";
import { OriginNotes } from "./Notes";
import { CloseIcon, InfoIcon, SearchIcon } from "./icons";
import { listedOrigin, loadTokenInfo, lookupPasted, pasteTarget, readHolderBalance, readToken, romeFirst, type Lookup, type OriginToken } from "./origin";
import { romeChainOf, romeChainsOf, romeLabel, romeNameOf } from "../app/rome";
import { ChainMark } from "./Marks";
import { Dialog } from "./Dialog";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { Held } from "./AmountField";
import { SubLine, TokenMark } from "./Parts";
import { PickRow, RowText, Rows } from "./PickRow";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import { lookOf, lookOfPasted, NO_LOOK, type Look } from "./lookalike";
import { keyOf, RECENT_MAX, solanaSaved } from "./favorites";
import { tokenMatches, TYPING_PAUSE_MS } from "./tokenSearch";
import { GroupHeading, Star } from "./Star";
import { useFavorites, useRecents } from "./useFavorites";
import { useHolderBalance } from "./useHolderBalance";
import { useReveal } from "./useReveal";

export interface TokenPickerProps {
  /** "Send from." or "Send to.". */
  title: string;
  /** The Messages redesign's switch (messagesScreens): the About card reads a chain's own coin as Native coin. */
  screens?: boolean | undefined;
  /** The side being chosen: the home side (Solana or Rome) or the AggLayer chain. */
  side: Side;
  romeSide: RomeSide;
  onRomeSide: (s: RomeSide) => void;
  /** The Rome chain chosen (the first on the list while none is), and what a tile of a Rome chain does: the page goes to Rome on that chain. Without it a Rome tile only says Rome. */
  romeId?: number | null | undefined;
  onRomeChain?: ((networkId: number) => void) | undefined;
  /** The picker was opened to choose the Rome chain (from "Bridge to Rome"): choosing one closes it. */
  closeOnRome?: boolean | undefined;
  chains: ChainView[] | null;
  onOther: (networkId: number) => void;
  tokens: TokenEntry[] | null;
  mint: string | null;
  onMint: (mint: string) => void;
  solana: SolanaNetwork | null;
  wallets: Wallets;
  walletNames: Record<Lane, string | null>;
  ownSol: bigint | null;
  ethereumChainId: number | null;
  /** The network the connected EVM wallet is on now (null: no wallet, or not read yet). The page reads it again whenever the wallet switches network or account, and the pasted token's balance follows it. */
  walletChainId?: number | null | undefined;
  /** The wallets this browser has, by name, for the two tiles of "Your side". */
  listWallets?: (() => Promise<WalletOption[]>) | undefined;
  /** A token Solgate has not seen yet was chosen from the pasted address; `origin` is where the API says it was born. */
  onUseNew: (found: OriginToken, chain: ChainView, origin?: TokenOrigin) => void;
  /** A pasted Solana mint that is not on the list: the Add a token page takes it. */
  onAddToken: () => void;
  onClose: () => void;
  readBalances?: typeof loadBalances;
  readOrigin?: typeof loadTokenOrigin;
  /** What a pasted token says of itself, asked of the API. */
  readInfo?: typeof loadTokenInfo;
  /** The holder's balance of a pasted token, read through the wallet while it is on the token's chain. */
  readHolder?: (address: string, holder: string) => Promise<bigint>;
  /** Token details are on (the switches' tokenDetails): the verified mark, the way in to About, a link on each chain, and only the verified tokens and the wallet's holdings listed. Off: the picker as it was. */
  details?: boolean;
  /** The list is closed (details.ts listingClosed): a token it does not hold has no "Use", no "bridge to Rome first" and no "Add it", because none of those paths is open. */
  listingClosed?: boolean;
  /** The bounded layout is on (the switches' pickerLayout): the card is bounded to the window and the token list is its one scrolling part. Off: the picker as it was. */
  pickerLayout?: boolean;
  /** The list is drawn a page at a time with Show more, and the balance reads with details on are capped (the switches' listPaging). Off: the picker as it was. */
  listPaging?: boolean;
}

/** Up to this many AggLayer chains are shown as the design's tiles; more are a search box over a scrolling list of rows. */
export const CHAIN_TILES_MAX = 6;

/** The chains a search names: the name contains the words typed, whatever the case. */
export const matchChains = <T extends { name: string }>(chains: T[], query: string): T[] => {
  const q = query.trim().toLowerCase();
  return q === "" ? chains : chains.filter((c) => c.name.toLowerCase().includes(q));
};

const SIDE_NAMES: Record<Lane, string> = { solana: "Solana wallets", evm: "EVM wallets" };

/** With details on and listPaging on, the most balances one open of the picker reads: two opens a minute stay under the API's 120 a minute. A held token past it is found by pasting its address. */
export const PICKER_READS = 60;

/**
 * The tokens whose balance the picker reads: with details on, every one (the rows are the verified tokens and what the wallet holds, so a token not read would not be listed), or with a `cap` the first `cap` of them and every legacy row
 * (it shows only for a wallet that holds it); off, the first 16 as before, and every legacy row.
 */
export const readQueue = (rows: TokenEntry[], all: boolean, cap?: number): TokenEntry[] => (all ? (cap === undefined ? [...rows] : [...rows.filter((t) => t.legacy !== true).slice(0, cap), ...rows.filter((t) => t.legacy === true)]) : [...rows.slice(0, 16), ...rows.slice(16).filter((t) => t.legacy === true)]);

/** The order a capped read goes in: the verified tokens, then the starred and recent ones, then the rest of the list. */
export const readOrderOf = (list: TokenEntry[], pinned: ReadonlySet<string>): TokenEntry[] => [
  ...list.filter((t) => t.verified === true),
  ...list.filter((t) => t.verified !== true && pinned.has(t.mint)),
  ...list.filter((t) => t.verified !== true && !pinned.has(t.mint)),
];

/** One token's read, kept as the API answered (null: the read failed) with the wallets it was asked for: the figure is worked out at each render, so a changed SOL balance or side needs no new read. */
interface Read { view: BalancesView | null; wallets: Wallets }

/**
 * What the picker holds of each token for the wallet of this side: one read per token, three at a time, only while the picker is open. Reads are kept, never wiped: a side or wallet change reads only what the wallet of that side has no read for.
 * `held` is the figure of each token (as the reads come in); `order` is what the list is sorted and grouped by: the last whole set, so the rows stay where they are while reads are in and move at most once, when every read is in.
 */
function useRowBalances(list: TokenEntry[] | null, side: Side, wallets: Wallets, ownSol: bigint | null, read: typeof loadBalances, all = false, cap?: number): { held: Record<string, string>; order: Record<string, string> } {
  const [reads, setReads] = useState<Record<string, Read>>({});
  const lane = laneOf(side);
  const address = wallets[lane];
  const walletKey = `${wallets.evm ?? ""}|${wallets.solana ?? ""}`;
  const mine = (r: Read | undefined): r is Read => r !== undefined && address !== null && r.wallets[lane] === address;
  useEffect(() => {
    if (!address || !list) return;
    let live = true;
    const queue = readQueue(list, all, cap).filter((t) => !mine(reads[t.mint]));
    const work = async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        let view: BalancesView | null = null;
        // A read that failed shows a dash, never a missing figure that reads as nothing held.
        try { view = await read(t.address, wallets); } catch { view = null; }
        if (live) setReads((r) => ({ ...r, [t.mint]: { view, wallets } }));
      }
    };
    void Promise.all([work(), work(), work()]);
    return () => { live = false; };
  }, [address, walletKey, list, all, cap]);
  const held: Record<string, string> = {};
  const wanted = address && list ? readQueue(list, all, cap) : [];
  for (const t of wanted) {
    const r = reads[t.mint];
    if (!mine(r)) continue;
    const text = r.view ? heldText(figureOn(r.view, side, address!, { wallet: wallets.solana, wanted: t.mint === NATIVE_SOL_MINT, value: ownSol }), t.decimals, t.decimals) : "—";
    if (text !== null) held[t.mint] = text;
  }
  const last = useRef<Record<string, string>>({});
  if (wanted.every((t) => mine(reads[t.mint]))) last.current = held;
  return { held, order: last.current };
}

const FOUND_WHY: Record<"token" | "origin", (chain: string) => string> = {
  token: (chain) => sayRow("B36", { chain }) ?? "",
  origin: (chain) => sayRow("D12", { chain }) ?? "",
};
const GROUPS: Record<Group, string> = { held: "Your tokens", verified: "Verified", found: "" };
/** The heading of the rest of the list, under the tokens the wallet holds (details off). */
const REST_HEADING = "All tokens";
/** The name's "(Rome)" is for the details (About): a row's line says where the token comes from. */
const withoutRome = (name: string): string => name.replace(/ \(Rome\)$/, "");
const idOf = (t: TokenEntry): string => keyOf("solana", t.mint);
const COPY_SAID = "A version of a token Solgate does not list yet.";

/** Under a card that offers no send of its own: the token can still go to a Rome chain, from where its path into Solana is made. One line per Rome chain on the list. */
export function RomeOffer({ symbol, romes, onUse }: { symbol: string; romes: ChainView[]; onUse: (rome: ChainView) => void }) {
  return (
    <>
      {romes.map((c) => <p key={c.networkId} className="sg-said">Or <button type="button" className="sg-link" onClick={() => onUse(c)}>bridge {symbol} to {romeNameOf(c)}</button> first.</p>)}
    </>
  );
}

/** The card for a pasted token Solgate has not seen: what its chain says, and what Solgate will do. */
export function FoundCard({ found, chain, tag, rome = "Rome", onUse, closed = false, look = NO_LOOK }: { found: OriginToken; /** Not on the verified list, or a verified symbol's look-alike. */ look?: Look; chain: ChainView; tag: Side; rome?: string; onUse: () => void; /** The list is closed: the card says the token is not on Solgate and offers nothing. */ closed?: boolean }) {
  const base = explorerOf(chain);
  // A token whose route the book does not carry has no Rome-copy path: no Solana name to show, no "bridge it first" line and no button. Its card says why.
  const routed = Boolean(found.notes?.route) || closed;
  return (
    <div className="sg-found">
      <div className="sg-found-card">
        <div className="sg-found-top">
          <TokenMark symbol={found.symbol} badge={badgeOf(tag)} />
          <span className="text">
            <b>{found.symbol}{!closed && <> <span className="sg-new">New to Solana</span></>}<UnverifiedTag look={look} /></b>
            <small>{found.name} · <span className="addr">{shortAddress(found.address)}{base && <> <a href={`${base}/address/${found.address}`} target="_blank" rel="noopener noreferrer" aria-label={`Open ${found.symbol} in the explorer`}>↗</a></>}</span></small>
          </span>
          {found.balance !== null && <Held className="held" value={formatUnits(found.balance, found.decimals, found.decimals)} />}
        </div>
        <div className="sg-found-facts">
          <dl>
            <div><dt>Native on</dt><dd>{chain.name}</dd></div>
            {!routed && <div><dt>Shows in Solana wallets as</dt><dd>{romeName(found.name)} · {romeSymbol(found.symbol)}</dd></div>}
          </dl>
          <OriginNotes notes={found.notes} />
          <LookalikeLine look={look} />
          {closed && !found.notes?.route && <p>{found.symbol} is not on Solgate.</p>}
          {!routed && <p>{romeFirst(rome)}</p>}
        </div>
      </div>
      {!routed && <button type="button" className="sg-cta" onClick={onUse}>Use {found.symbol}</button>}
    </div>
  );
}

/** A row of quick picks: the favorites, or the last tokens picked (with Clear). A chip is the token's mark and symbol; one tap picks it. */
function TokenChips({ label, tokens, side, onPick, onClear }: { label: "Favorites" | "Recent"; tokens: TokenEntry[]; side: Side; onPick: (t: TokenEntry) => void; onClear?: (() => void) | undefined }) {
  return (
    <div className="sg-quick" role="group" aria-label={label}>
      {onClear && (
        <div className="sg-qhead">
          <span className="sg-mono-label">{label}</span>
          <button type="button" className="sg-linkbtn" onClick={onClear}>Clear</button>
        </div>
      )}
      <div className="sg-chips">
        {tokens.map((t) => (
          <button key={t.mint} type="button" className="sg-tchip" onClick={() => onPick(t)}>
            <TokenMark symbol={symbolOn(t, side)} logo={t.logo} /><span>{symbolOn(t, side)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Choosing a token and the side it is on: Solana or Rome on your side, an AggLayer chain on the other; a token address pasted from that chain too. */
export function TokenPicker(p: TokenPickerProps) {
  const [query, setQuery] = useState("");
  const [chainQuery, setChainQuery] = useState("");
  const [detected, setDetected] = useState<WalletOption[]>([]);
  const [about, setAbout] = useState<TokenEntry | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const details = p.details === true;
  const favorites = useFavorites();
  const recents = useRecents("bridge");
  const home = p.side.kind !== "other";
  const chain = p.side.kind === "other" ? p.side.chain : null;
  const romes = romeChainsOf(p.chains);
  const rome = romeChainOf(p.chains, p.romeId);
  // The dialog takes the focus, not the search box (the box stays as the design draws it until a person goes into it), and Escape closes the window that is open: About first, then the picker (Dialog.tsx).
  useEffect(() => { void p.listWallets?.().then(setDetected, () => {}); }, []);
  // With details the verified tokens are read first: the rows are those and what the wallet holds.
  // With listPaging the starred and recent tokens, as they were when the picker opened (a star pressed in it moves nothing), come next, and the reads stop at PICKER_READS.
  const paged = p.listPaging === true;
  const capped = paged && details;
  const [pinned] = useState<ReadonlySet<string>>(() => new Set([...favorites.list, ...recents.list].flatMap((s) => (s.where === "solana" ? [s.address] : []))));
  const readOrder = useMemo(() => (details && p.tokens ? (capped ? readOrderOf(p.tokens, pinned) : [...p.tokens.filter((t) => t.verified === true), ...p.tokens.filter((t) => t.verified !== true)]) : p.tokens), [details, capped, pinned, p.tokens]);
  const { held: balances, order } = useRowBalances(readOrder, p.side, p.wallets, p.ownSol, p.readBalances ?? loadBalances, details, capped ? PICKER_READS : undefined);

  // A token address pasted for an AggLayer chain: a listed one is a plain row; one Solgate has not seen is read from its chain.
  // A typed address is read once the person pauses (a pasted one arrives whole): no read while keys are still coming.
  const [settled, setSettled] = useState("");
  useEffect(() => { const t = setTimeout(() => setSettled(query.trim()), TYPING_PAUSE_MS); return () => clearTimeout(t); }, [query]);
  const address = settled === query.trim() ? pasteTarget(home, query) : null;
  const listed = address && chain ? listedOrigin(p.tokens, chain.networkId, address) : undefined;
  const chainId = chain ? chain.chainId ?? (chain.kind === "ethereum" ? p.ethereumChainId : null) : null;
  const [lookup, setLookup] = useState<Lookup>({ kind: "idle" });
  // "Try again" under a read that failed asks for the token again.
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!address || !chain || listed) { setLookup({ kind: "idle" }); return; }
    let live = true;
    setLookup({ kind: "reading" });
    void lookupPasted({
      address, chain, tokens: p.tokens, romeNetworkId: rome?.networkId ?? null, romeNetworkIds: romes.map((c) => c.networkId), ask: p.readOrigin ?? loadTokenOrigin,
      read: () => readToken(address, chain.networkId, p.readInfo ?? loadTokenInfo),
    }).then((l) => { if (live) setLookup(l); });
    return () => { live = false; };
  }, [address, chain?.networkId, listed?.mint, p.tokens, again]);
  // What the token is comes from the API and needs no wallet. The holder's balance is the wallet's own read, made only while the wallet is on this token's chain, and again whenever the wallet's network or account changes.
  const shownToken = lookup.kind === "new" ? lookup.found : lookup.kind === "copy" ? lookup.found : undefined;
  const held = useHolderBalance(shownToken ? address : null, p.wallets.evm, chainId, p.walletChainId ?? null, 0, p.readHolder ?? readHolderBalance);
  const withHeld = (f: OriginToken): OriginToken => (held !== null ? { ...f, balance: held } : f);

  // A legacy row is never listed: it shows only once the wallet holds some of it.
  const shown = shownTokens(p.tokens ?? [], order);
  const ordered = [...shown.filter((t) => t.addedBy !== "user"), ...shown.filter((t) => t.addedBy === "user")];
  // A pasted address that is the bridge's copy of a listed token shows that token's row, whatever the box says.
  const copyOf = address !== null && lookup.kind === "listed" ? lookup.token : null;
  const rows: { t: TokenEntry; group?: Group }[] = copyOf ? [{ t: copyOf }] : details ? detailRows(p.tokens ?? [], query, order) : heldFirst(ordered.filter((t) => tokenMatches(t, query)), order).map((t) => ({ t }));
  const isHeld = (t: TokenEntry): boolean => holds(order[t.mint]);
  // The token on the card is in view when the picker opens, and again when the list's one move changes the order of the rows.
  const rowOrder = query === "" ? rows.map((r) => r.t.mint).join(",") : "";
  useEffect(() => { listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [rowOrder]);
  // The quick picks above the list (the guide's picker): the starred tokens, then the last five picked, each looked for among every token the list holds (with details on the plain rows are only the verified and held
  // ones, and a token found by its address must come back too). Both show under an empty box only; the list under them is whole, with the stars on.
  const searching = query.trim() !== "";
  const byKey = new Map(ordered.map((t) => [idOf(t), t] as const));
  const named = (list: readonly { where: unknown; address: string }[]): TokenEntry[] => list.flatMap((s) => (s.where === "solana" ? [byKey.get(keyOf("solana", s.address))] : [])).filter((t): t is TokenEntry => t !== undefined);
  const favoriteChips = !searching && !copyOf ? named(favorites.list) : [];
  const recentChips = !searching && !copyOf ? named(recents.list).slice(0, RECENT_MAX) : [];
  // With listPaging the list is drawn a page at a time (a new search or side starts again; the token on the card is always in it); the search runs over every row.
  const { shown: entries, more, showMore } = useReveal(rows, paged, `${query}|${p.side.kind}|${chain?.networkId ?? ""}`, searching || p.mint === null ? 0 : rows.findIndex((r) => r.t.mint === p.mint) + 1);
  const unknownMint = home && rows.length === 0 && isSolanaAddress(query.trim());
  const namesOf = (lane: Lane): string => {
    const names = detected.filter((o) => o.lane === lane).map((o) => o.name).slice(0, 2);
    return names.length ? names.join(", ") : SIDE_NAMES[lane];
  };
  const otherChains = (p.chains ?? []).filter((c) => c.kind !== "rome");
  const chainRows = matchChains(otherChains, chainQuery);
  const romeName = romeLabel(p.chains, p.romeId);
  // The token goes to the Rome chain: the form takes it with that chain as its destination.
  const useOnRome = (found: OriginToken, at: ChainView, origin: TokenOrigin, to: ChainView) => { p.onUseNew(found, at, origin); goRome(to.networkId); p.onClose(); };
  // Picking a side whose wallet is not connected opens the wallet chooser on that kind (kinds named here: the page's own route-based default would read the route from before this pick).
  const ask = (lane: Lane) => { if (p.wallets[lane] === null) window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { kinds: [lane] } })); };
  const goRome = (networkId: number) => { if (p.onRomeChain) p.onRomeChain(networkId); else p.onRomeSide("rome"); };
  const showFound = address !== null && lookup.kind !== "idle" && lookup.kind !== "listed";
  // Every token picked is kept as a recent (the last five, newest first).
  const choose = (t: TokenEntry) => { recents.add(solanaSaved(t)); p.onMint(t.mint); p.onClose(); };

  // The rows, in groups: a heading starts a new list, so each group is one list of rows.
  const sections: { heading: string | null; items: ReactNode[] }[] = [];
  // What the rows before this one were, kept as the rows go by (one pass, never a slice of the list for each row).
  let heldBefore = false, userBefore = false, allHeldBefore = true, groupBefore: Group | undefined;
  entries.forEach(({ t, group }) => {
    const link = details && p.side.kind === "other" ? chainLink(t, chain) : tokenLink(t, p.side, p.solana, explorerOf, rome);
    const from = bornOn(t, p.chains);
    const user = t.addedBy === "user";
    // A token a person added shows its address only; one born on another chain, its name and where it was born; any other, its name and address. With details, a token also says how it came.
    // The name is left out of the line when it is the symbol already written above it and the line has where the token was born to say instead.
    const nameLine = withoutRome(nameOn(t, p.side));
    const sub = subParts(t, link.short, from, details, from && nameLine.trim().toLowerCase() === symbolOn(t, p.side).trim().toLowerCase() ? "" : nameLine);
    // The tokens the wallet holds are the first section ("Your tokens", the largest balance first); the others follow under their own heading.
    const mine = isHeld(t);
    const heading = details
      ? (group && group !== "found" && groupBefore !== group ? GROUPS[group] : null)
      : mine ? (heldBefore ? null : GROUPS.held)
      : user && !userBefore ? "Added by people"
      : heldBefore && allHeldBefore ? REST_HEADING : null;
    heldBefore ||= mine; userBefore ||= user; allHeldBefore &&= mine; groupBefore = group;
    if (heading !== null || sections.length === 0) sections.push({ heading, items: [] });
    const name = symbolOn(t, p.side);
    const look = lookOf(p.tokens, details, t, name);
    sections[sections.length - 1]!.items.push(
      <PickRow key={t.mint} picked={t.mint === p.mint} onPick={() => choose(t)} label={name}>
        <TokenMark symbol={name} logo={t.logo} />
        <RowText>
          <b>{details && t.verified === true ? <span className="sym">{name}<VerifiedMark /></span> : name}{t.wormhole === true && <span className="sg-tag">Wormhole copy</span>}{t.legacy === true && <span className="sg-tag">Legacy</span>}<UnverifiedTag look={look} /></b>
          <small><SubLine parts={sub} />{link.href && <> <a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} in the explorer`}>↗</a></>}</small>
          <LookalikeLine look={look} />
        </RowText>
        <span className="sg-end">
          {/* A zero balance is not drawn: only what is held (or a read that failed, as a dash) shows beside the token. */}
          {(holds(balances[t.mint]) || balances[t.mint] === "—") && <Held className={`held${user ? " user" : ""}`} value={balances[t.mint]!} />}
          <Star on={favorites.keys.has(idOf(t))} name={name} onToggle={() => favorites.toggle(solanaSaved(t))} />
          {/* The way into About is the one control kept at the row's end on phones (24 px). */}
          {details && <button type="button" className="sg-info" aria-label={`About ${name}`} onClick={() => setAbout(t)}><InfoIcon /></button>}
        </span>
      </PickRow>,
    );
  });
  if (about) return <AboutPanel token={about} side={p.side} chains={p.chains} romeId={p.romeId} solana={p.solana} onUse={() => choose(about)} onClose={() => setAbout(null)} wallet={p.wallets.evm} screens={p.screens} />;
  return (
    <Dialog title={p.title} label="Select token" onClose={p.onClose} {...(p.pickerLayout ? { className: "sg-picker" } : {})}>
        <div className="sg-sides">
          <div className="sg-mono-label">{p.closeOnRome ? "Rome chain" : home ? "Your side" : "AggLayer chain"}</div>
          {home ? (
            <div className={`sg-tiles${romes.length + (p.closeOnRome ? 0 : 1) > 2 ? " three" : ""}`}>
              {/* Opened to choose a Rome chain, only the Rome chains are tiles. */}
              {!p.closeOnRome && (
                <button type="button" className="sg-tile" aria-pressed={p.side.kind === "solana"} onClick={() => { p.onRomeSide("solana"); ask("solana"); }}>
                  <ChainMark chain={{ kind: "solana", name: "Solana" }} />
                  <span className="t"><b>Solana</b><small>{namesOf("solana")}</small></span>
                </button>
              )}
              {/* One tile for the one Rome chain, as it always was; with several, one tile for each, by its own name. */}
              {(romes.length > 0 ? romes : [null]).map((c) => (
                <button key={c?.networkId ?? "rome"} type="button" className="sg-tile" aria-pressed={p.side.kind === "rome" && (c === null || p.side.chain?.networkId === c.networkId)}
                  onClick={() => { if (c) goRome(c.networkId); else p.onRomeSide("rome"); ask("evm"); if (p.closeOnRome) p.onClose(); }}>
                  <ChainMark chain={chainRefOf(c, "Rome")} />
                  <span className="t"><b>{romeNameOf(c)}</b><small>{namesOf("evm")}</small></span>
                </button>
              ))}
            </div>
          ) : (
            otherChains.length > CHAIN_TILES_MAX ? (
              <div className="sg-chainpick">
                <label className="sg-search sg-chain-search">
                  <SearchIcon />
                  <span className="sg-sr">Search chains</span>
                  <input placeholder="Search a chain" autoComplete="off" autoCapitalize="off" spellCheck={false} value={chainQuery} onChange={(e) => setChainQuery(e.target.value)} />
                </label>
                <div className="sg-chainlist" role="listbox" aria-label="AggLayer chains">
                  {chainRows.length === 0 && <p className="sg-empty">No chain matches that.</p>}
                  {chainRows.map((c) => (
                    <button key={c.networkId} type="button" role="option" aria-selected={c.networkId === chain?.networkId} className="sg-crow" onClick={() => { p.onOther(c.networkId); ask("evm"); }}>
                      <ChainMark chain={chainRefOf(c)} />
                      <span className="name">{c.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="sg-tiles three">
                {otherChains.map((c) => (
                  <button key={c.networkId} type="button" className="sg-tile sg-chain" aria-pressed={c.networkId === chain?.networkId} onClick={() => { p.onOther(c.networkId); ask("evm"); }}>
                    <ChainMark chain={chainRefOf(c)} />
                    <span className="name">{c.name}</span>
                  </button>
                ))}
              </div>
            )
          )}
        </div>

        {!p.closeOnRome && (<>
        <label className={`sg-search${showFound ? " on" : ""}`}>
          <SearchIcon />
          <span className="sg-sr">Search tokens</span>
          <input ref={searchRef} className={address ? "mono" : ""} placeholder="Search or paste address" autoComplete="off" autoCapitalize="off" spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)} />
          {query !== "" && <button type="button" className="sg-close sg-clear" aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><CloseIcon size={12} /></button>}
        </label>
        {(favoriteChips.length > 0 || recentChips.length > 0) && !showFound && (
          <div className="sg-quicks">
            {favoriteChips.length > 0 && <TokenChips label="Favorites" tokens={favoriteChips} side={p.side} onPick={choose} />}
            {recentChips.length > 0 && <TokenChips label="Recent" tokens={recentChips} side={p.side} onPick={choose} onClear={() => { recents.clear(); searchRef.current?.focus(); }} />}
          </div>
        )}

        {showFound && chain && lookup.kind === "new" && lookup.origin.network === chain.networkId ? (
          <FoundCard found={withHeld(lookup.found)} chain={chain} tag={p.side} rome={romeName} onUse={() => { p.onUseNew(withHeld(lookup.found), chain, lookup.origin); p.onClose(); }} closed={p.listingClosed === true} look={lookOfPasted(p.tokens, details, lookup.found.address, lookup.found.symbol)} />
        ) : showFound && chain && lookup.kind === "new" ? (
          // A token pasted on a chain it was not born on has a source of its own and still goes to Rome like any other.
          <>
            <p className="sg-said" role="status">{COPY_SAID}</p>
            {!p.listingClosed && <RomeOffer symbol={lookup.found.symbol} romes={romes} onUse={(to) => useOnRome(withHeld(lookup.found), chain, lookup.origin, to)} />}
          </>
        ) : showFound && lookup.kind === "reading" ? (
          <p className="sg-said" role="status">Reading the token…</p>
        ) : showFound && lookup.kind === "copy" ? (
          // A Rome token's copy is never set up for Solana, and still goes back to a Rome chain like any other.
          <>
            <p className="sg-said" role="status">{COPY_SAID}</p>
            {lookup.found && chain && !p.listingClosed && <RomeOffer symbol={lookup.found.symbol} romes={romes} onUse={(to) => useOnRome(withHeld(lookup.found!), chain, lookup.origin, to)} />}
          </>
        ) : showFound && lookup.kind === "unreadable" ? (
          <p className="sg-said" role="status">{FOUND_WHY[lookup.why](chain?.name ?? "that chain")}{lookup.why === "origin" && <> <button type="button" className="sg-link" onClick={() => setAgain((n) => n + 1)}>Try again</button></>}</p>
        ) : (
          <div className="sg-list" role="group" aria-label="Tokens" ref={listRef}>
            {rows.length === 0 && !unknownMint && (!details || query.trim() !== "") && <p className="sg-empty">No token matches that.</p>}
            {unknownMint && (p.listingClosed ? <p className="sg-empty">That token is not on Solgate.</p> : <p className="sg-empty">That token is not on Solgate yet. <button type="button" className="sg-link" onClick={p.onAddToken}>Add it</button></p>)}
            {sections.map((sec, i) => (
              <div key={`${i}:${sec.heading ?? ""}`}>
                {sec.heading && <GroupHeading>{sec.heading}</GroupHeading>}
                <Rows>{sec.items}</Rows>
              </div>
            ))}
            {more > 0 && <div className="sg-more"><button type="button" className="sg-ghost wide" onClick={showMore}>Show more</button></div>}
          </div>
        )}

        </>)}

        {home && !p.closeOnRome && <div className="sg-foot">{details ? "Not listed? Paste its address." : "Not listed? Paste its mint address."}</div>}
    </Dialog>
  );
}
