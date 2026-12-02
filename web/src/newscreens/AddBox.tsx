// Add a token as one box: no tabs. The box takes a word, a Solana mint or any 0x address; the list under it is Favorites, what was received on the Rome chain, Recent, and the tokens that are not on Solana yet. A token's card is short
// (the token, what Solana wallets will show, an optional logo, one cost line, who pays, one button) and its setup is one progress view with a plain row for each step, then Done. Two columns on a desktop screen, one on a phone.
// The view is built from small parts that are functions of what they are told; the stateful `AddBox` below holds the state and the reads. Nothing here is written for one Rome chain: the chains come from the API's list.
import { ErrorNote } from "./ErrorNote";
import { sayRow } from "../errors/classes";
import { useEffect, useReducer, useState, type ReactNode } from "react";
import type { ChainView, TokenEntry } from "../app/api";
import { isSolanaAddress } from "../app/address";
import { evmNetworkOf } from "../app/networks";
import type { Wallets } from "../app/bridgeModel";
import type { SolanaNetwork } from "../app/network";
import { chooseRome, chosenRomeId, romeChainOf, romeNameOf } from "../app/rome";
import { ADD_COST_SOL, NOT_OPEN, safeLink } from "../addtoken/model";
import { OriginNotes, RefusalLine } from "./Notes";
import type { AddControl, AddOpen } from "../addtoken/add";
import { useMintFacts } from "../addtoken/useMintFacts";
import { useRomeBalance, useSolBalance } from "../addtoken/balance";
import { LEDE, NO_MATCH, NO_TOKEN, PLACEHOLDER, composeShelves, listedMatches, matchesWords, shortLine, targetOf, typedOf, type BoxRow, type MintToken, type Picked, type Target } from "../addtoken/boxModel";
import type { NotYet } from "../addtoken/lookup";
import { useAddressLookup } from "../addtoken/useAddressLookup";
import { useReceived } from "../addtoken/received";
import { madeKey, runOf, runRome, withoutMade, type RomeRun } from "../addtoken/romeFlow";
import { answerLine, closedLine, defaultLane, logoFor, originName, romesOf, type RomeListToken } from "../addtoken/romeModel";
import { useDebounced, useRomeTokenList, type RomeListState } from "../addtoken/romeTokens";
import type { HistoryState } from "../history/list";
import { AddLogo } from "../setup/AddLogo";
import { CLOSED, loadRomeSetupSteps, readSetUpToken, type MySetup, type SetupAnswer } from "../setup/api";
import { costOf } from "../setup/model";
import { MakeCard, SetupRun } from "../setup/SetupFlow";
import { listedToken, madeNowItem, splitMine } from "../setup/myTokens";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import { lookOf, NO_LOOK, type Look } from "./lookalike";
import { useMySetups, type MineItem } from "../setup/useMySetups";
import { useSetupAnswer, type AnswerState } from "../setup/useSetupAnswer";
import type { StepSigners } from "../steps/run";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import type { Lane } from "../wallet/controller";
import { WalletChip, imageProblem } from "./CardParts";
import { ChainMark } from "./Marks";
import { CloseIcon, SearchIcon } from "./icons";
import { badgeOf, chainRefOf, explorerOf, shortAddress, tokenLink } from "./model";
import { Facts, savedFacts } from "./MintParts";
import { PageHead, SubLine, TokenMark } from "./Parts";
import { PickRow, RowText, Rows } from "./PickRow";
import { keyOf, keyOfSaved, type Saved } from "./favorites";
import { GroupHeading, Star } from "./Star";
import { AddToWallet, placesOf, type Place } from "./AddToWallet";
import { useFavorites, useRecents } from "./useFavorites";
import { useOfferedOnRome, useTakenMints } from "./useSavedChecks";
import { signingLabel, slowNote } from "../steps/stepText";
import { useWide } from "./useWide";
import { unreadSaved } from "./unreadSaved";

const CHECK_FAILED = "Solgate cannot check this token right now.";
const connect = (lane: Lane) => window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { lane } }));

/** A token on a Rome chain as the favorites and recents keep it: the Rome chain and its address there. */
const savedOf = (networkId: number, t: Pick<RomeListToken, "address" | "symbol" | "name">): Saved => ({ where: networkId, address: t.address, symbol: t.symbol, name: t.name });

function ChainChoice({ romes, rome, onRome }: { romes: readonly ChainView[]; rome: ChainView; onRome: (id: number) => void }) {
  return (
    <div className="sg-rt-chains">
      <div className="sg-mono-label">Rome chain</div>
      <div className="sg-tiles">
        {romes.map((c) => (
          <button key={c.networkId} type="button" className="sg-tile" aria-pressed={c.networkId === rome.networkId} onClick={() => onRome(c.networkId)}>
            <ChainMark chain={chainRefOf(c, "Rome")} />
            <span className="t"><b>{romeNameOf(c)}</b></span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** The one box: a word, a Solana mint or any 0x address. A button clears it. */
function SearchBox({ value, onChange }: { value: string; onChange: (t: string) => void }) {
  const t = value.trim();
  const mono = t !== "" && (isSolanaAddress(t) || /^0x[0-9a-fA-F]{40}$/.test(t));
  return (
    <label className={`sg-search sg-rt-search${value !== "" ? " on" : ""}`}>
      <SearchIcon />
      <input aria-label={PLACEHOLDER} placeholder={PLACEHOLDER} autoComplete="off" autoCapitalize="off" spellCheck={false} value={value} className={mono ? "mono" : undefined} onChange={(e) => onChange(e.target.value)} />
      {value !== "" && <button type="button" className="sg-close sg-clear" aria-label="Clear" onClick={() => onChange("")}><CloseIcon size={12} /></button>}
    </label>
  );
}

/** The tag of a token the wallet set up that Solgate now carries only as a legacy row. */
export const LEGACY_TAG = "Legacy: exit only";

/** A token set up on a Rome chain: the copy Solgate lists for it there (the one the person holds and Bridge opens), for a wallet on that chain. None while the token is not listed. */
const romePlaces = (chains: ChainView[] | null, listed: TokenEntry | undefined, romeNetworkId: number): Place[] => {
  const rome = chains?.find((c) => c.networkId === romeNetworkId && c.kind === "rome");
  return rome ? placesOf(listed, [rome]) : [];
};

/** A row of the list: the token, where it comes from (or its address), and its star. */
function TokenRow({ row, picked, rome, chains, tokens, starred, onPick, onStar, tag, action, wallet, listed, look = NO_LOOK }: { /** My tokens: the connected EVM wallet, which the token can be added to, and the token as Solgate lists it. */ wallet?: string | null; listed?: TokenEntry | undefined; /** My tokens only: not on the verified list, or a verified symbol's look-alike. */ look?: Look; row: BoxRow; picked: boolean; rome: ChainView; chains: ChainView[] | null; tokens: ReadonlyArray<TokenEntry> | null; starred: ReadonlySet<string>; onPick: () => void; onStar: () => void; /** A word that replaces the state tag (a token the wallet set up: "Set up"). */ tag?: string; /** A button on the row (a token the wallet set up: "Bridge"); its press picks nothing. */ action?: { label: string; busy: boolean; onClick: () => void } }) {
  const t = row.token;
  const sub = row.kind === "rome" ? (row.token.fromSaved ? [row.token.name] : [row.token.name, `from ${originName(chains, row.token.originNetwork)}`]) : (t.name ? [t.name, shortAddress(row.token.mint)] : [shortAddress(row.token.mint)]);
  return (
    <PickRow
      picked={picked} onPick={onPick} label={t.symbol}
      controls={(
        <>
          {action && <button type="button" className="sg-ghost sg-small" disabled={action.busy} aria-busy={action.busy || undefined} onClick={action.onClick}>{action.label}</button>}
          {wallet !== undefined && row.kind === "rome" && <AddToWallet wallet={wallet} places={romePlaces(chains, listed, row.token.romeNetworkId)} logo={listed?.logo} />}
          <Star on={starred.has(row.key)} name={t.symbol} onToggle={onStar} />
        </>
      )}
    >
      {row.kind === "rome"
        ? <TokenMark symbol={row.token.symbol} logo={logoFor(tokens, row.token)} badge={badgeOf({ kind: "rome", chain: rome })} />
        : <TokenMark symbol={row.token.symbol} logo={row.token.logo} />}
      <RowText>
        <b>{t.symbol}{tag ? <span className="sg-tag">{tag}</span> : row.kind === "rome" && (row.token.state === "pending" || row.token.state === "set_up") && <span className="sg-tag">{row.token.state === "pending" ? "Setup begun" : "Name left"}</span>}<UnverifiedTag look={look} /></b>
        <small><SubLine parts={sub} /></small>
        <LookalikeLine look={look} />
      </RowText>
    </PickRow>
  );
}

/** A plain line in the left column. */
const Line = ({ children, bad = false, busy = false, plain = false, retry }: { children: ReactNode; bad?: boolean; busy?: boolean; /** Words with no box round them (no match, no token). */ plain?: boolean; /** A line about a read that failed: the button that makes the read again. */ retry?: () => void }) => (
  <p className={plain ? "sg-plain" : `sg-rt-line${bad ? " bad" : ""}`} role={bad ? "alert" : "status"} aria-busy={busy || undefined}>{children}{retry && <> <button type="button" className="sg-link" onClick={retry}>Try again</button></>}</p>
);

/** The card's column: a plain line, or a card. */
function Pane({ children, run = false }: { children: ReactNode; run?: boolean }) {
  return <section className={`sg-card sg-pane${run ? " run" : ""}`} aria-label="The token">{children}</section>;
}

/** What the steps' answer is for the token now looked at: not another token's, payer's kind or Rome chain's (a read still on its way is "checking"). */
function currentAnswer(answer: AnswerState, target: { networkId: number; address: string }, lane: Lane): AnswerState {
  if (answer.kind !== "answer" || !answer.answer.open) return answer;
  const a = answer.answer;
  return typeof a.romeToken === "string" && a.romeToken.toLowerCase() === target.address.toLowerCase() && a.wallet === lane && a.romeNetwork === target.networkId ? answer : { kind: "loading" };
}
const open = (a: AnswerState): Extract<SetupAnswer, { open: true }> | null => (a.kind === "answer" && a.answer.open ? a.answer : null);

/** The card of a token on a Rome chain: checking, a plain line for what cannot be done, or the short card. */
function RomeDetail(p: {
  chain: ChainView; target: { networkId: number; address: string }; answer: AnswerState; other: AnswerState; lane: Lane; wallets: Wallets; walletNames: Record<Lane, string | null>; chains: ChainView[] | null; tokens: readonly TokenEntry[] | null;
  logo: boolean; file: File | null; fileError: string | null; onChoose: (f: File | null) => void; short: { have: string; need: string } | null;
  /** The token is one the connected wallet set up (finished): the kind of wallet that began it and the token's adapter, when known. */
  mine: { lane: Lane; adapter: string | undefined } | null;
  star: { on: boolean; onToggle: () => void }; onLane: (l: Lane) => void; onStart: () => void;
  /** Reads the token's steps again. */
  onRetry: () => void;
  /** The token is already set up for Solana: opens the Bridge card with it chosen. Null while it cannot be (not set up, or no origin named). */
  onBridge: (() => void) | null;
  /** The Bridge button is looking for the token on Solgate's list ("busy"), or did not find it ("failed"). */
  bridging: "busy" | "failed" | null;
}) {
  const where = romeNameOf(p.chain);
  const answer = currentAnswer(p.answer, p.target, p.lane);
  if (answer.kind === "idle" || answer.kind === "loading") return <Line busy>Checking…</Line>;
  if (answer.kind === "failed") return <Line bad retry={p.onRetry}>{CHECK_FAILED}</Line>;
  const a = answer.answer;
  if (!a.open) return <Line>{closedLine()}</Line>;
  const line = answerLine(a, where);
  if (line !== null) {
    // The book's word on the origin comes with its link, when it gave an http or https one.
    const href = a.state === "not_eligible" && a.reason === "route" ? safeLink(a.route?.url) : null;
    // A token this wallet set up that has no logo yet: the logo can still be added, signed by the wallet that began the setup.
    const adapter = a.adapter ?? p.mine?.adapter;
    const wallet = p.mine ? p.wallets[p.mine.lane] : null;
    const addLogo = a.state === "set_up" && a.steps.length === 0 && p.mine !== null && p.mine.lane === a.wallet && adapter && wallet ? <AddLogo key={adapter} adapter={adapter} answer={a} wallet={wallet} rome={{ networkId: p.chain.networkId, name: where, chainId: p.chain.chainId ?? 0, evmNetwork: evmNetworkOf([p.chain], p.chain.chainId ?? null) }} /> : null;
    // A token that is already set up goes on to the Bridge card: the line and the button that opens it with this token.
    const bridge = a.state === "set_up" && p.onBridge ? (
      <>
        <button type="button" className="sg-cta add" disabled={p.bridging === "busy"} aria-busy={p.bridging === "busy" || undefined} onClick={p.onBridge}>Bridge {a.meta?.symbol ?? "it"} →</button>
        {p.bridging === "failed" && <Line bad>That token is not on Solgate&apos;s list yet. Try Bridge again in a minute.</Line>}
      </>
    ) : null;
    return <><Line>{line}{href && <> <a href={href} target="_blank" rel="noopener noreferrer" aria-label="Open the source page">↗</a></>}</Line>{bridge}{addLogo}</>;
  }
  if (!a.meta || !a.origin) return <Line bad retry={p.onRetry}>{CHECK_FAILED}</Line>;
  const otherNow = currentAnswer(p.other, p.target, p.lane === "evm" ? "solana" : "evm");
  const other = open(otherNow);
  return (
    <MakeCard
      meta={a.meta} address={a.romeToken} logoPath={logoFor(p.tokens, { originNetwork: a.origin.network, originToken: a.origin.token, address: a.romeToken })} rome={p.chain} comesFrom={originName(p.chains, a.origin.network)}
      answer={a} other={other} otherRead={otherNow.kind === "loading" ? "loading" : otherNow.kind === "failed" ? "failed" : undefined} lane={p.lane} wallets={p.wallets} walletNames={p.walletNames} logo={p.logo} file={p.file && { name: p.file.name, size: p.file.size }} fileError={p.fileError} onChoose={p.onChoose}
      short={p.short} star={p.star} onLane={p.onLane} onStart={p.onStart} onConnect={connect}
    />
  );
}

/** A token on its home chain that no Rome chain has a copy of: the token, "Not yet" on the Rome chain, and the button that bridges it there. */
export function NotYetCard({ item, rome, onBridge }: { item: NotYet; rome: ChainView; onBridge: () => void }) {
  const where = romeNameOf(rome);
  const { found, chain } = item;
  // A token whose route the book does not carry (an issuer's own bridge, or a refusal) has no Rome-copy path: its line is the card's note, and there is no button to bridge it to Rome.
  return (
    <div className="sg-found sg-rt-card sg-short">
      <div className="sg-found-card">
        <div className="sg-found-top">
          <TokenMark symbol={found.symbol} badge={chainRefOf(chain)} />
          <span className="text"><b>{found.symbol}</b><small>{found.name} · on {chain.name}</small></span>
        </div>
        <div className="sg-found-facts"><dl><div><dt>On {where}</dt><dd>Not yet</dd></div></dl><OriginNotes notes={found.notes} /></div>
      </div>
      {!found.notes?.route && <button type="button" className="sg-cta" onClick={onBridge}>Bridge {found.symbol} to {where}</button>}
    </div>
  );
}

/** A Solana token that Solgate lists: its symbol, its short mint, "On Solgate · Already added" (or Added, once it was added from here) and the button that opens the bridge on it. */
function ListedCard({ symbol, logo, mint, what, failed, onBridge }: { symbol: string; /** The token's logo path from the page's list, when it has one. */ logo?: string | null | undefined; mint: string; what: string; failed: boolean; onBridge: () => void }) {
  return (
    <div className="sg-found sg-rt-card sg-short">
      <div className="sg-found-card">
        <div className="sg-found-top">
          <TokenMark symbol={symbol} logo={logo} />
          <span className="text"><b>{symbol}</b><small>Solana · {shortAddress(mint)}</small></span>
        </div>
        <div className="sg-found-facts"><dl><div><dt>On Solgate</dt><dd>{what}</dd></div></dl></div>
      </div>
      {failed && <p className="sg-warn" role="alert">{sayRow("D14")}</p>}
      <button type="button" className="sg-cta" onClick={onBridge}>Bridge {symbol}</button>
    </div>
  );
}

export interface AddBoxProps {
  chains: ChainView[];
  /** The Rome chain the page is on (the first on the list while none is chosen). */
  romeId?: number | null | undefined;
  /** The page's token list: the logos tokens already have, and the Solana tokens Solgate lists. */
  tokens: TokenEntry[] | null;
  wallets: Wallets;
  walletNames: Record<Lane, string | null>;
  signers: StepSigners;
  solana: SolanaNetwork | null;
  /** Token details are on: a token's logo is part of the setup. */
  details: boolean;
  /** A token the bridge's card named, and the Rome chain it is on: the page opens on it. */
  focus: { romeNetworkId: number; address: string } | null;
  onFocusUsed: () => void;
  /** Done's button: the token as Solgate lists it, to send. */
  onSendToken: (t: TokenEntry, romeNetworkId: number) => void;
  /** Adding a Solana token, and the bridge on a listed one. */
  add: AddControl;
  open: AddOpen;
  onBridgeIt(mint: string): Promise<boolean>;
  /** The connected wallets' transfers (the Received group), and the bridge on a token that is not on a Rome chain yet. */
  history?: HistoryState | undefined;
  onBridgeFrom?: ((t: { found: NotYet["found"]; chain: ChainView; origin: NotYet["origin"] }, romeNetworkId: number) => void) | undefined;
  /** An address the Tokens tab sent here: the box opens with it (read once). */
  prefill?: string | null | undefined;
  onPrefillUsed?: (() => void) | undefined;
  /** My tokens is read a page at a time with Show more (the switches' listPaging). Left out or off: the newest ten, as it was. */
  listPaging?: boolean | undefined;
}

type Action = { type: "text"; text: string } | { type: "pick"; picked: Picked } | { type: "back" } | { type: "lane"; lane: Lane } | { type: "chain"; networkId: number };
interface State { networkId: number | null; text: string; picked: Picked | null; lanePick: Lane | null }
function reducer(s: State, a: Action): State {
  switch (a.type) {
    // What was typed or picked belongs to the chain it was on; the payer's choice does not.
    case "chain": return { networkId: a.networkId, text: "", picked: null, lanePick: s.lanePick };
    case "text": return { ...s, text: a.text, picked: null };
    case "pick": return { ...s, picked: a.picked };
    case "back": return { ...s, text: "", picked: null };
    case "lane": return { ...s, lanePick: a.lane };
  }
}

/** The same with its address in lower case (the API's steps are asked by lower case addresses). */
const lowered = <T extends { address: string }>(t: T): T => ({ ...t, address: t.address.toLowerCase() });

/** The steps of a run read again: by the Rome copy's address, or by the origin when the token has no copy on the Rome chain yet. */
function reloadOf(r: RomeRun, evm: string | null, solana: string | null): Promise<SetupAnswer> {
  const { address: token } = lowered(r.found);
  return loadRomeSetupSteps({ network: r.chain.networkId, token, wallet: r.lane, from: r.lane === "evm" ? evm : solana, ...(r.byOrigin && { origin: r.origin }) }).catch(() => CLOSED);
}

/** The page with its state: what is typed and picked, the lists and the steps the API gives, the add, and the run. */
export function AddBox(p: AddBoxProps) {
  const romes = romesOf(p.chains);
  const others = p.chains.filter((c) => c.kind !== "rome");
  const [s, dispatch] = useReducer(reducer, undefined, (): State => ({ networkId: p.focus?.romeNetworkId ?? romeChainOf(p.chains, p.romeId)?.networkId ?? null, text: p.prefill ?? "", picked: p.focus ? { kind: "rome", networkId: p.focus.romeNetworkId, address: p.focus.address } : null, lanePick: null }));
  const [again, setAgain] = useState(0);
  // "Try again" under a failed check of a mint or an address: that read is made again.
  const [checkAgain, setCheckAgain] = useState(0);
  const [run, setRun] = useState<{ run: RomeRun; file: File | null } | null>(null);
  // Tokens set up in this visit: left out of the list until the index has caught up with them.
  const [made, setMade] = useState<string[]>([]);
  // The same tokens as the person's own (My tokens), and the token whose Bridge is being opened, or that could not be.
  const [madeNow, setMadeNow] = useState<MineItem[]>([]);
  const [bridging, setBridging] = useState<{ key: string; failed: boolean } | null>(null);
  // The logo picked on the card, for the token it was picked for.
  const [logo, setLogo] = useState<{ key: string; file: File } | null>(null);
  const [fileError, setFileError] = useState<{ key: string; why: string } | null>(null);
  const [bridgeFailed, setBridgeFailed] = useState<string | null>(null);
  // The token of "Your setups" that was picked: its card is skipped and its next step opens, once its steps are read.
  const [resume, setResume] = useState<string | null>(null);
  const wide = useWide();
  const favorites = useFavorites();
  const romeRecents = useRecents("rome");
  const solRecents = useRecents("solana");
  useEffect(() => { if (p.focus) p.onFocusUsed(); if (p.prefill) p.onPrefillUsed?.(); }, []);

  const rome = romes.find((c) => c.networkId === s.networkId) ?? romes[0] ?? null;
  const lane = s.lanePick ?? defaultLane(p.wallets);
  const typed = typedOf(s.text);
  const words = typed.kind === "word" ? typed.words : "";
  const searching = words !== "";
  // The API searches the whole list of the Rome chain for the words typed, a short pause after the last key (clearing the box is at once).
  const query = useDebounced(words);
  const { list, more } = useRomeTokenList(rome?.networkId ?? null, again, undefined, query);
  const lookup = useAddressLookup(typed.kind === "evm" ? typed.address : null, { romes, others, lane, from: p.wallets.evm }, undefined, checkAgain);
  const target: Target = targetOf(s.picked, typed, lookup);
  const baseTarget = target.kind === "rome" ? target : null;
  const notYetTarget = target.kind === "notyet" ? target : null;
  const tiles = (p.wallets.evm !== null) === (p.wallets.solana !== null);
  const otherLane: Lane = lane === "evm" ? "solana" : "evm";
  // A token on its home chain that no Rome chain has a copy of is asked for by its origin: the open setup has no first claim (factory v8), so the API answers its steps with no copy.
  const askOf = (l: Lane) => {
    const from = l === "evm" ? p.wallets.evm : p.wallets.solana;
    if (baseTarget) {
      const { address: token } = lowered(baseTarget);
      return { network: baseTarget.networkId, token, wallet: l, from, ...(baseTarget.origin && { origin: baseTarget.origin }) };
    }
    if (notYetTarget && rome) {
      const { origin } = notYetTarget.item;
      const { address: token } = lowered({ address: origin.token });
      return { network: rome.networkId, token, wallet: l, from, origin };
    }
    return null;
  };
  // Each step is priced from the proxy's estimate of its call from the paying wallet (an EVM address, or a Solana wallet's public key) when the API can.
  const answer = useSetupAnswer(askOf(lane), again);
  const otherAnswer = useSetupAnswer(tiles ? askOf(otherLane) : null, again);
  // The setup card is offered for such a token when the API answers steps to take with the token's values (eligible or begun); any other answer (not claimed, the switch off, a refusal) leaves the bridge-first card.
  const originOffer = notYetTarget && rome && answer.kind === "answer" && answer.answer.open && answer.answer.wallet === lane && answer.answer.romeNetwork === rome.networkId && (answer.answer.state === "eligible" || answer.answer.state === "pending") && answer.answer.steps.length > 0 && answer.answer.meta && answer.answer.origin && typeof answer.answer.romeToken === "string" ? answer.answer : null;
  const romeTarget = baseTarget ?? (originOffer && notYetTarget ? { kind: "rome" as const, networkId: originOffer.romeNetwork, address: originOffer.romeToken, origin: notYetTarget.item.origin } : null);
  const targetChain = romeTarget ? romes.find((c) => c.networkId === romeTarget.networkId) ?? rome : rome;
  const targetKey = romeTarget ? `rome:${romeTarget.networkId}:${romeTarget.address.toLowerCase()}` : target.kind === "mint" ? `mint:${target.mint}` : "";
  const a = open(romeTarget ? currentAnswer(answer, romeTarget, lane) : answer);
  // The paying wallet's balance, for the one short line.
  const evmHeld = useRomeBalance(a && lane === "evm" ? targetChain : null, p.wallets.evm, again);
  const solHeld = useSolBalance(a && lane === "solana" ? p.wallets.solana : null, again);
  const needed = a && (a.state !== "set_up" || a.steps.length > 0) ? costOf(a) : null;
  const short = a && needed && p.wallets[lane] ? shortLine({ coin: lane === "evm" ? "USDC" : "SOL", have: lane === "evm" ? evmHeld : solHeld, decimals: lane === "evm" ? 18 : 9, need: needed.total, where: lane === "evm" ? romeNameOf(targetChain) : null }) : null;
  const received = useReceived(p.history?.kind === "ready" ? p.history.transfers : null, p.chains, rome, lane, p.wallets.evm, again);
  // The setups the connected wallets began and did not finish: closing the page never loses one, and picking one goes straight to its next step.
  const mineList = useMySetups(p.wallets, rome?.networkId ?? null, again, p.listPaging === true);
  const { unfinished, finished } = splitMine(mineList.items, madeNow.filter((x) => x.setup.romeNetwork === rome?.networkId));
  const next = answer.kind === "answer" && romeTarget && targetChain ? runOf(answer.answer, { rome: targetChain, chains: p.chains, lane, wallets: p.wallets, byOrigin: romeTarget.origin !== undefined }) : null;
  useEffect(() => {
    if (resume === null || run || !romeTarget || targetKey !== resume || !a) return;
    setResume(null);
    if (next) setRun({ run: next, file: null });
  }, [resume, targetKey, a, run]);

  // The Solana mint looked at: a pasted one or a picked one.
  const mint = target.kind === "mint" ? target.mint : null;
  const added = p.add.state.kind === "added" ? p.add.state.token.mint : null;
  const facts = useMintFacts(mint, (added !== null && added === mint ? 1 : 0) + 2 * checkAgain);
  const looked = facts.kind === "ready" && facts.facts.status !== "refused" ? facts.facts : null;
  useEffect(() => { if (looked) solRecents.add(savedFacts(looked, null)); }, [looked?.mint, looked?.status]);
  // A token pasted by its address that the API says can be set up is a recent too (a row picked from a search is kept where it is picked).
  const pasted = a && target.kind === "rome" && typed.kind === "evm" && (a.state === "eligible" || a.state === "pending") && a.meta ? { networkId: a.romeNetwork, address: a.romeToken, symbol: a.meta.symbol, name: a.meta.name } : null;
  useEffect(() => { if (pasted) romeRecents.add(savedOf(pasted.networkId, pasted)); }, [pasted?.networkId, pasted?.address]);

  // While the steps run, the Solana wallet's path builds its calls for the Rome chain of the run; the page's own choice is back when it closes.
  useEffect(() => {
    if (!run) return;
    const before = chosenRomeId();
    chooseRome(run.run.chain.networkId);
    return () => chooseRome(before);
  }, [run]);

  // ---- the list ----
  const known = [...favorites.list, ...romeRecents.list, ...solRecents.list];
  const unread = list.kind === "ready" && list.query === "" && rome ? unreadSaved(list, known, rome.networkId) : [];
  const offered = useOfferedOnRome(rome?.networkId ?? null, unread.map((t) => t.address.toLowerCase()), lane);
  // The saved Solana tokens the page's list does not hold are asked of the API before they show: it must still be one Solgate takes.
  const onList = new Map((p.tokens ?? []).map((t) => [t.mint, t] as const));
  const savedMints = known.filter((x) => x.where === "solana");
  const unlistedMints = [...new Set(savedMints.filter((x) => !onList.has(x.address)).map((x) => x.address))];
  const taken = useTakenMints(unlistedMints);
  const mintRow = (t: MintToken): BoxRow => ({ kind: "mint", key: keyOf("solana", t.mint), token: t });
  const fromSaved = (x: Saved): BoxRow => mintRow(onList.get(x.address) ?? { mint: x.address, symbol: x.symbol ?? shortAddress(x.address), name: x.name ?? "" });
  const mintPool: BoxRow[] = [...(p.tokens ?? []).filter((t) => t.legacy !== true).map(mintRow), ...savedMints.filter((x) => !onList.has(x.address) && taken.has(x.address)).map(fromSaved)];
  const romeRow = (t: RomeListToken & { fromSaved?: true }): BoxRow => ({ kind: "rome", key: keyOf(t.romeNetworkId, t.address), token: t });
  const shownList: RomeListState = list.kind === "ready" && rome ? { ...list, tokens: withoutMade(list.tokens, made, rome.networkId) } : list;
  const readyTokens = shownList.kind === "ready" ? shownList.tokens : [];
  const savedHere = known.filter((x) => rome && x.where === rome.networkId && offered.has(x.address.toLowerCase()));
  const romePool = [...readyTokens, ...(shownList.kind === "ready" && rome ? unreadSaved(shownList, savedHere, rome.networkId) : [])].map(romeRow);
  const recentKeys = [...romeRecents.list.filter((r) => rome && r.where === rome.networkId).map(keyOfSaved), ...solRecents.list.map(keyOfSaved)];
  const receivedRows = withoutMade(received, made, rome?.networkId ?? -1).filter((t) => !searching || matchesWords(t, words)).map(romeRow);
  const mineRowOf = (m: MySetup) => romeRow({ romeNetworkId: m.romeNetwork, originNetwork: m.origin.network, originToken: m.origin.token, address: m.romeToken, name: m.name, symbol: m.symbol, decimals: m.decimals, state: m.state });
  const mineRows = searching ? [] : unfinished.map(({ setup: m }) => mineRowOf(m));
  const doneRows = searching ? [] : finished.map(({ setup: m }) => mineRowOf(m));
  const mineLane = new Map(unfinished.map(({ lane: l, setup: m }) => [keyOf(m.romeNetwork, m.romeToken), l] as const));
  const doneByKey = new Map(finished.map(({ setup: m }) => [keyOf(m.romeNetwork, m.romeToken), m] as const));
  // My tokens: a token the person set up is not on the verified list by being set up, so its row says Unverified, and when its symbol is a verified token's, that it is not that one.
  const mineByKey = new Map([...unfinished, ...finished].map(({ setup: m }) => [keyOf(m.romeNetwork, m.romeToken), m] as const));
  const lookOfRow = (r: BoxRow): Look => { const m = mineByKey.get(r.key); return m ? lookOf(p.tokens, p.details, listedToken(p.tokens, m), m.symbol) : NO_LOOK; };
  // The kind of wallet that began each finished setup (the first one listed), for the logo that can still be added.
  const doneLane = new Map<string, Lane>();
  for (const { lane: l, setup: m } of finished) { const k = keyOf(m.romeNetwork, m.romeToken); if (!doneLane.has(k)) doneLane.set(k, l); }
  // A token that is one of the person's own is on its own shelf only.
  const elsewhere = (rows: BoxRow[]) => rows.filter((r) => !mineLane.has(r.key) && !doneByKey.has(r.key));
  const shelved = composeShelves({
    rome: readyTokens.map(romeRow), romePool, mints: listedMatches(p.tokens, words, 6).map(mintRow), mintPool, received: receivedRows,
    favorites: favorites.keys, recents: recentKeys, searching,
  });
  const shelves = searching ? shelved : { favorites: elsewhere(shelved.favorites), received: elsewhere(shelved.received), recent: elsewhere(shelved.recent), rest: elsewhere(shelved.rest), listed: shelved.listed };
  if (!rome) return null;
  const where = romeNameOf(rome);

  // ---- what a tap does ----
  const clearFile = () => { setLogo(null); setFileError(null); };
  const addBusy = p.add.state.kind === "preparing" || p.add.state.kind === "signing" || p.add.state.kind === "confirming";
  const pick = (picked: Picked) => { if (run || addBusy) return; clearFile(); setResume(null); setBridgeFailed(null); p.add.reset(); dispatch({ type: "pick", picked }); };
  // A setup begun from the origin with no copy on the Rome chain yet is picked with its origin: its steps are asked for by the origin.
  const originOfRow = (r: BoxRow) => { const m = mineByKey.get(r.key); return m?.noCopy ? { origin: m.origin } : {}; };
  const onRow = (r: BoxRow) => {
    const mineOne = mineLane.get(r.key);
    if (r.kind === "rome" && mineOne !== undefined) {
      if (run || addBusy) return;
      // Their own unfinished setup: the wallet that began it carries it on, and its next step opens.
      pick({ kind: "rome", networkId: r.token.romeNetworkId, address: r.token.address, ...originOfRow(r) });
      dispatch({ type: "lane", lane: mineOne });
      setResume(`rome:${r.token.romeNetworkId}:${r.token.address.toLowerCase()}`);
      return;
    }
    if (r.kind === "rome") {
      if (searching) romeRecents.add(savedOf(r.token.romeNetworkId, r.token));
      pick({ kind: "rome", networkId: r.token.romeNetworkId, address: r.token.address, ...originOfRow(r) });
      // A token the person set up: its card is read for the wallet that began it, so a logo can still be added.
      const doneOne = doneLane.get(r.key);
      if (doneOne !== undefined && !run && !addBusy) dispatch({ type: "lane", lane: doneOne });
    }
    else { solRecents.add(solanaSavedOf(r.token)); pick({ kind: "mint", mint: r.token.mint }); }
  };
  const onStar = (r: BoxRow) => favorites.toggle(r.kind === "rome" ? savedOf(r.token.romeNetworkId, r.token) : solanaSavedOf(r.token));
  const onText = (text: string) => { if (run || addBusy) return; clearFile(); setResume(null); setBridgeFailed(null); p.add.reset(); dispatch({ type: "text", text }); };
  const back = () => { if (run) return; clearFile(); setResume(null); p.add.reset(); dispatch({ type: "back" }); };
  const file = logo && logo.key === targetKey ? logo.file : null;
  const onChoose = (f: File | null) => {
    if (f === null) { setLogo(null); return; }
    const why = imageProblem(f, open(answer)?.logoMaxBytes);
    if (why) { setFileError({ key: targetKey, why }); return; }
    setFileError(null);
    setLogo({ key: targetKey, file: f });
  };
  const close = () => { setRun(null); setAgain((n) => n + 1); };
  // Bridge on a token the person set up: the token as Solgate lists it, opened on the bridge page. The page's own list first; else the API's, read a few times.
  const bridgeMine = (m: MySetup) => {
    const key = keyOf(m.romeNetwork, m.romeToken);
    if (bridging?.key === key && !bridging.failed) return;
    const listed = listedToken(p.tokens, m);
    if (listed) { p.onSendToken(listed, m.romeNetwork); return; }
    setBridging({ key, failed: false });
    void readSetUpToken({ ...m.origin, adapter: m.adapter }, { tries: 4, waitMs: 3000 }).then((entry) => {
      if (entry) { setBridging(null); p.onSendToken(entry, m.romeNetwork); } else setBridging({ key, failed: true });
    });
  };

  // A token that is already set up for Solana (a pasted address, or a row picked): "Bridge DAI" opens the Bridge card with it chosen, as the Bridge on a token the person set up does.
  const setUpKey = a && a.state === "set_up" && a.steps.length === 0 && a.origin ? keyOf(a.romeNetwork, a.romeToken) : null;
  const setUpOrigin = a?.origin;
  const setUpToBridge = setUpKey !== null && a && setUpOrigin
    ? () => bridgeMine({ romeNetwork: a.romeNetwork, romeToken: a.romeToken, adapter: a.adapter, origin: setUpOrigin, name: a.meta?.name ?? "", symbol: a.meta?.symbol ?? "", decimals: a.meta?.decimals ?? 0, state: "set_up", left: [] })
    : null;

  // ---- the left column ----
  const heading = (head: string, onClear?: () => void) => <GroupHeading onClear={onClear}>{head}</GroupHeading>;
  const isPicked = (r: BoxRow) => (r.kind === "rome" ? romeTarget !== null && romeTarget.address.toLowerCase() === r.token.address.toLowerCase() && romeTarget.networkId === r.token.romeNetworkId : target.kind === "mint" && target.mint === r.token.mint);
  const rows = (list: BoxRow[]) => list.map((r) => <TokenRow key={r.key} look={lookOfRow(r)} row={r} picked={isPicked(r)} rome={rome} chains={p.chains} tokens={p.tokens} starred={favorites.keys} onPick={() => onRow(r)} onStar={() => onStar(r)} />);
  const group = (head: string, list: BoxRow[], onClear?: () => void) => list.length > 0 && <div key={head}>{heading(head, onClear)}<Rows>{rows(list)}</Rows></div>;
  // The tokens the person set up: tagged "Set up", each with its own Bridge.
  const doneGroup = (list: BoxRow[]) => list.length > 0 && (
    <div>
      {heading("Set up")}
      <Rows>{list.map((r) => {
        const m = doneByKey.get(r.key) as MySetup;
        // A token whose only Solgate form is a legacy row stays here, and only goes out: Bridge opens the bridge in the exit direction.
        const listed = listedToken(p.tokens, m);
        const legacy = listed?.legacy === true;
        return <TokenRow key={r.key} look={lookOfRow(r)} row={r} picked={isPicked(r)} rome={rome} chains={p.chains} tokens={p.tokens} starred={favorites.keys} onPick={() => onRow(r)} onStar={() => onStar(r)} wallet={p.wallets.evm} listed={listed} tag={legacy ? LEGACY_TAG : "Set up"} action={{ label: "Bridge", busy: bridging?.key === r.key && !bridging.failed, onClick: () => bridgeMine(m) }} />;
      })}</Rows>
    </div>
  );
  const showMine = typed.kind !== "evm" && typed.kind !== "mint" && (mineRows.length > 0 || doneRows.length > 0 || mineList.hasMore);
  const anyShelf = shelves.favorites.length + shelves.received.length + shelves.recent.length + shelves.rest.length + shelves.listed.length > 0;
  const listBody = () => {
    if (shownList.kind === "loading" || (shownList.kind === "ready" && shownList.query !== words)) return <Line busy>{searching ? `Searching ${where}…` : `Loading ${where}…`}</Line>;
    if (shownList.kind === "failed") return <Line bad retry={() => setAgain((n) => n + 1)}>{sayRow("D9", { chain: where })}</Line>;
    return (
      <>
        {!shownList.ready && <Line>The list of tokens on {where} is still being put together, so it may be short. Paste a token&apos;s address to check one.</Line>}
        {shownList.ready && !searching && !anyShelf && mineRows.length === 0 && <Line>No token on {where} is waiting to be made bridgeable to Solana.</Line>}
        {searching && !shownList.next && !anyShelf && <Line plain>{NO_MATCH}</Line>}
        {anyShelf && (
          <div className="sg-list sg-rt-list sg-box-list" role="group" aria-label="Tokens">
            {group("Favorites", shelves.favorites)}
            {group(`Arrived on ${where}`, shelves.received)}
            {group("Recent", shelves.recent, () => { romeRecents.clear(rome.networkId); solRecents.clear(); })}
            {group("Not on Solana yet", shelves.rest)}
            {group("On Solgate", shelves.listed)}
          </div>
        )}
        {shownList.more === "failed" && <Line bad retry={more}>{sayRow("D7", { variant: "tokens" })}</Line>}
        {shownList.next && <button type="button" className="sg-ghost wide" disabled={shownList.more === "loading"} aria-busy={shownList.more === "loading" || undefined} onClick={more}>{shownList.more === "loading" ? "Loading…" : "Show more tokens"}</button>}
      </>
    );
  };
  const lookupBody = () => {
    if (lookup.kind === "idle" || lookup.kind === "reading") return <Line busy>Checking…</Line>;
    if (lookup.kind === "failed") return <Line bad retry={() => setCheckAgain((n) => n + 1)}>{CHECK_FAILED}</Line>;
    if (lookup.kind === "none") return <Line plain>{NO_TOKEN}</Line>;
    // One token on its home chain: its card says it all, and there is no row to choose.
    if (lookup.rome.length === 0 && lookup.notYet.length === 1) return null;
    // A token pasted by the address it has where it was born: that address is its origin (the logo of the token it came from is found by it).
    const rowOfHit = (h: { networkId: number; address: string; symbol: string; name: string; originNetwork?: number }): BoxRow => romeRow({ romeNetworkId: h.networkId, originNetwork: h.originNetwork ?? -1, originToken: typed.kind === "evm" && h.originNetwork !== undefined ? typed.address : "", address: h.address, name: h.name, symbol: h.symbol, decimals: 0, state: "eligible", ...(h.originNetwork === undefined && { fromSaved: true as const }) });
    return (
      <div className="sg-list sg-rt-list sg-box-list" role="group" aria-label="Tokens">
        {lookup.rome.map((h) => {
          const chain = romes.find((c) => c.networkId === h.networkId) ?? rome;
          const r = rowOfHit(h);
          return <div key={r.key}>{heading(`${h.symbol} on ${romeNameOf(chain)}`)}<Rows><TokenRow row={r} picked={isPicked(r)} rome={chain} chains={p.chains} tokens={p.tokens} starred={favorites.keys} onPick={() => pick({ kind: "rome", networkId: h.networkId, address: h.address })} onStar={() => onStar(r)} /></Rows></div>;
        })}
        {lookup.notYet.map((n) => (
          <div key={n.chain.networkId}>
            {heading(`${n.found.symbol} on ${n.chain.name}`)}
            <Rows>
              <PickRow picked={target.kind === "notyet" && target.item.chain.networkId === n.chain.networkId} onPick={() => pick({ kind: "notyet", chain: n.chain.networkId, address: n.found.address })} label={n.found.symbol}>
                <TokenMark symbol={n.found.symbol} badge={chainRefOf(n.chain)} />
                <RowText><b>{n.found.symbol}</b><small><SubLine parts={[n.found.name, `on ${n.chain.name}`]} /></small></RowText>
              </PickRow>
            </Rows>
          </div>
        ))}
      </div>
    );
  };
  const left = (
    <section className="sg-card sg-left" aria-label="Add a token">
      <PageHead title="Add a token" lede={LEDE} roomy />
      {romes.length > 1 && <ChainChoice romes={romes} rome={rome} onRome={(id) => { if (!run) dispatch({ type: "chain", networkId: id }); }} />}
      <SearchBox value={s.text} onChange={onText} />
      {showMine && (
        <div className="sg-mytokens" role="group" aria-label="My tokens">
          <div className="sg-mono-label">My tokens</div>
          {mineRows.length > 0 && <div className="sg-list sg-rt-list sg-box-list" role="group" aria-label="Your setups">{group("Your setups", mineRows)}</div>}
          {doneRows.length > 0 && <div className="sg-list sg-rt-list sg-box-list" role="group" aria-label="Set up">{doneGroup(doneRows)}</div>}
          {bridging?.failed && <Line bad>That token is not on Solgate&apos;s list yet. Try Bridge again in a minute.</Line>}
          {mineList.more === "failed" && <Line bad retry={mineList.showMore}>{sayRow("D7", { variant: "tokens" })}</Line>}
          {mineList.hasMore && <button type="button" className="sg-ghost wide" disabled={mineList.more === "loading"} aria-busy={mineList.more === "loading" || undefined} onClick={mineList.showMore}>{mineList.more === "loading" ? "Loading…" : "Show more"}</button>}
        </div>
      )}
      {typed.kind === "evm" ? lookupBody() : typed.kind === "mint" ? null : listBody()}
    </section>
  );

  // ---- the right column ----
  const steps = run && (
    <SetupRun
      found={run.run.found} chain={run.run.chain} origin={run.run.origin} comesFrom={run.run.comesFrom} tag={{ kind: "rome", chain: run.run.chain }} answer={run.run.answer} lane={run.run.lane} walletName={p.walletNames[run.run.lane]} logo={p.details && run.run.answer.logoUpload !== false} file={run.file}
      ctx={{ wallet: p.wallets[run.run.lane] ?? "", rome: runRome(run.run), signers: p.signers }}
      reload={() => reloadOf(run.run, p.wallets.evm, p.wallets.solana)}
      readEntry={(adapter) => readSetUpToken({ network: run.run.origin.network, token: run.run.origin.token, adapter })}
      solanaLink={(m) => tokenLink({ mint: m } as TokenEntry, { kind: "solana" }, p.solana, explorerOf, null).href}
      onDone={(adapter) => {
        const r = run.run;
        setMade((m) => [...m, madeKey(r.chain.networkId, r.found.address)]);
        // The API learns of the setup on its refresh: the token is among the person's own at once.
        setMadeNow((list) => [...list, madeNowItem(r, adapter)]);
      }}
      onSend={(entry) => { close(); if (entry) p.onSendToken(entry, run.run.chain.networkId); }}
      onAnother={() => { close(); clearFile(); dispatch({ type: "back" }); }} onClose={close}
    />
  );
  const mintBody = () => {
    if (!mint) return null;
    if (facts.kind === "idle" || facts.kind === "loading") return <Line busy>Checking…</Line>;
    if (facts.kind === "failed") return <ErrorNote view={facts.view} fallback={facts.message ?? CHECK_FAILED} className="sg-warn bad" onRetry={() => setCheckAgain((n) => n + 1)} />;
    const f = facts.facts;
    const bridge = () => { setBridgeFailed(null); void p.onBridgeIt(f.mint).then((ok) => { if (!ok) setBridgeFailed(f.mint); }); };
    const failedHere = bridgeFailed === f.mint;
    const logoOfMint = (m: string): string | undefined => p.tokens?.find((t) => t.mint === m)?.logo ?? f.token?.logo ?? undefined;
    const done = p.add.state;
    if (done.kind === "added" && done.token.mint === f.mint) return <ListedCard symbol={done.token.symbol} logo={logoOfMint(f.mint) ?? done.token.logo} mint={f.mint} what="Added" failed={failedHere} onBridge={bridge} />;
    const sym = f.token?.symbol ?? f.symbol;
    if (f.status === "listed" || f.status === "added") return <ListedCard symbol={sym ?? shortAddress(f.mint)} logo={logoOfMint(f.mint)} mint={f.mint} what="Already added" failed={failedHere} onBridge={bridge} />;
    if (f.status === "refused") return <><div className="sg-found sg-rt-card sg-short"><Facts f={f} symbol={sym} solana={p.solana} details={p.details} look={lookOf(p.tokens, p.details, f.token ?? undefined, sym)} /></div><p className="sg-warn bad" role="alert"><RefusalLine f={f} /></p></>;
    const shown = f.symbol || "token";
    const busy = done.kind === "preparing" || done.kind === "signing" || done.kind === "confirming";
    // A Solana wallet is preferred when both are connected, as the add itself does.
    const payer = p.wallets.solana !== null ? ({ lane: "solana" as const, address: p.wallets.solana }) : p.wallets.evm !== null ? ({ lane: "evm" as const, address: p.wallets.evm }) : null;
    const label = done.kind === "preparing" ? "Getting your step ready…" : done.kind === "signing" ? signingLabel(done) : done.kind === "confirming" ? "Adding it to the list…" : payer ? `Add ${shown} to Solgate` : "Connect a Solana wallet";
    return (
      <>
        <div className="sg-found sg-rt-card sg-short">
          <Facts
            f={f} symbol={f.symbol} solana={p.solana} details={p.details} look={lookOf(p.tokens, p.details, f.token ?? undefined, f.symbol)}
            star={{ on: favorites.keys.has(keyOf("solana", f.mint)), onToggle: () => favorites.toggle(savedFacts(f, f.symbol)) }}
            rows={payer && (
              <>
                {payer.lane === "solana" && <div><dt>Cost</dt><dd><span className="sg-fig">≈ {ADD_COST_SOL} SOL</span></dd></div>}
                <div><dt>Paid with</dt><dd><WalletChip address={payer.address} name={p.walletNames[payer.lane]} /></dd></div>
              </>
            )}
          />
          {p.open !== "closed" && <button type="button" className="sg-cta" disabled={busy || p.open === "unknown"} aria-busy={busy || undefined} onClick={() => (payer ? p.add.start({ mint: f.mint }) : p.add.connect())}>{label}</button>}
        </div>
        {p.open === "closed" && <p className="sg-warn" role="status">{sayRow("B25c") ?? NOT_OPEN}</p>}
        {done.kind === "failed" && <ErrorNote view={done.view} fallback={done.message} className="sg-warn bad" onRetry={payer ? () => p.add.start({ mint: f.mint }) : undefined} />}
        {done.kind === "signing" && slowNote(done) && <p className="sg-warn" role="status">{slowNote(done)}</p>}
      </>
    );
  };
  const mineOf = (t: { networkId: number; address: string }): { lane: Lane; adapter: string | undefined } | null => {
    const k = keyOf(t.networkId, t.address);
    const m = doneByKey.get(k);
    const l = doneLane.get(k);
    return m && l ? { lane: l, adapter: m.adapter } : null;
  };
  const detail = (): ReactNode => {
    // A token on a Rome chain, or one on its home chain that the API offers the setup of with no copy on Rome.
    if (romeTarget) {
      const t = romeTarget;
      return (
          <RomeDetail
            chain={targetChain ?? rome} target={t} answer={answer} other={otherAnswer} lane={lane} wallets={p.wallets} walletNames={p.walletNames} chains={p.chains} tokens={p.tokens} logo={p.details && a?.logoUpload !== false} file={file} fileError={fileError?.key === targetKey ? fileError.why : null}
            onChoose={onChoose} short={short} mine={mineOf(t)} star={{ on: favorites.keys.has(keyOf(t.networkId, t.address)), onToggle: () => favorites.toggle(savedOf(t.networkId, { address: t.address, symbol: a?.meta?.symbol ?? "", name: a?.meta?.name ?? "" })) }}
            onLane={(l) => dispatch({ type: "lane", lane: l })} onStart={() => { if (next) setRun({ run: next, file }); }} onRetry={() => setAgain((n) => n + 1)}
            onBridge={setUpToBridge} bridging={setUpKey !== null && bridging?.key === setUpKey ? (bridging.failed ? "failed" : "busy") : null}
          />
      );
    }
    switch (target.kind) {
      case "rome": return null;
      case "mint": return mintBody();
      case "notyet":
        // The API's word on the token comes first: a setup card when it offers steps, else the bridge-first card once the answer is in.
        if (answer.kind === "idle" || answer.kind === "loading") return <Line busy>Checking…</Line>;
        return <NotYetCard item={target.item} rome={rome} onBridge={() => p.onBridgeFrom?.({ found: target.item.found, chain: target.item.chain, origin: target.item.origin }, rome.networkId)} />;
      case "none": return null;
    }
  };

  if (run) {
    // The steps under way take the page: they are drawn in the right column on a wide screen, and alone on a phone.
    return wide ? <div className="sg-two">{left}<Pane run>{steps}</Pane></div> : <div className="sg-two"><Pane run>{steps}</Pane></div>;
  }
  const body = detail();
  if (!wide) {
    return body === null ? <div className="sg-two">{left}</div> : <div className="sg-two"><Pane><button type="button" className="sg-linkbtn sg-back" onClick={back}>‹ Add a token</button>{body}</Pane></div>;
  }
  // The token's pane comes in beside the page only once a token is chosen; until then the page is the one column, on the same axis as every other tab.
  return body === null ? <div className="sg-two solo">{left}</div> : <div className="sg-two">{left}<Pane>{body}</Pane></div>;
}

const solanaSavedOf = (t: { mint: string; symbol: string; name: string }): Saved => ({ where: "solana", address: t.mint, symbol: t.symbol, name: t.name });
