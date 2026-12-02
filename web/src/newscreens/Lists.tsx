import { sayRow } from "../errors/classes";
import type { ErrorView } from "../errors/view";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ErrorNote } from "./ErrorNote";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { depositArrival } from "../bridge/precision";
import { messageView } from "../messages/model";
import { arrivedHere, arrivesAsWrappedSol, claimKind, claimLabel, followed, inRome, leaveable, SAY, sentWord, withoutRecording } from "../claim/model";
import { TxLink } from "../claim/TxLink";
import { useClaimProofNotReady } from "../claim/useClaimProof";
import { updateId, UPDATE_SUB, UPDATE_ALL_LINE } from "../claim/update";
import type { ClaimControl } from "../claim/control";
import type { HistoryState } from "../history/list";
import { waiting } from "../history/counts";
import { agoOf, ARRIVED, claimNote, endsOf, isTerminal, statusWord, whenOf } from "../status/model";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { endMark, rowAmount, rowAmountNote, shortAddress, shortChain, statusTone, type EndMark } from "./model";
import { Tip } from "./Tip";
import { AfterPoint } from "./AmountField";
import { ChainMark } from "./Marks";
import { PageHead, TokenMark } from "./Parts";
import { ReceiveNote } from "./ReceiveNote";
import { receiveWaits, useReceiveFee, useReceiverCheck } from "./useFlightFacts";
import { ownRomeClaim, proofWait } from "./flightFacts";
import { ProofWaitNote, useNow } from "./ProofWaiting";
import { OnRome } from "./OnRome";
import { ClaimCaution } from "./Notes";
import type { RomeCopy } from "../addtoken/romeTokens";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import { entryOfTransfer, lookOfTransfer, withListedToken, type Look } from "./lookalike";
import { CheckIcon, ChevronDown } from "./icons";
import { hasFilter } from "../app/filterUrl";
import { ActivityFilters, FILTER_COPY, type FilterControl } from "./ActivityFilters";

/** A row's amount: the figure as two parts that break only at its point (see AfterPoint), then the symbol. */
function RowAmount({ t, focusable = false }: { t: TransferView; focusable?: boolean }) {
  const [num = "", ...rest] = rowAmount(t).split(" ");
  // The guide's number rules leave digits out of a long figure: the whole amount is in its tooltip.
  const note = rowAmountNote(t);
  const symbol = rest.length > 0 ? ` ${rest.join(" ")}` : "";
  if (!note) return <><AfterPoint text={num} />{symbol}</>;
  return <Tip text={`${note}${symbol}`} cue align="start" focusable={focusable}><span><AfterPoint text={num} />{symbol}</span></Tip>;
}

type Tab = "claim" | "activity";

const NAME: Record<Tab, string> = { claim: "Claim", activity: "Activity" };
const LEDE: Record<Tab, string> = { claim: "Waiting for you.", activity: "Newest first." };
const NOTHING: Record<Tab, string> = { claim: "Nothing to claim", activity: "No transfers yet" };
/** With no wallet connected nothing is known: the page asks for a wallet, never says there is nothing. */
const CONNECT_TO_SEE: Record<Tab, string> = { claim: "Connect a wallet to see your claims.", activity: "Connect a wallet to see your transfers." };

/** A chain's round mark: Solana, Ethereum and Rome as the Bridge page draws them, the AggLayer route mark for any other AggLayer chain. */
const Glyph = ({ mark }: { mark: EndMark }) => <span className="sg-glyph"><ChainMark chain={mark.chain} /></span>;

/** The arrow between two ends, set in the canvas's own font stack: the brand sans has no arrow, and the stack the page would fall back to draws a long thin one. */
const Arrow = () => <span className="sg-arr">→</span>;

/**
 * The second line of a row: a mark and the name of the chain it left, an arrow, a mark and the name of the chain it goes to, then how long ago (the full time is its tooltip).
 * The bridge it went over (via AggLayer) is not on a row: it is in the transfer's own view.
 */
export function RouteTwo({ t, chains, ago = true, note }: { t: TransferView; chains: ChainView[] | null; ago?: boolean; /** The row's caveat, as the tooltip of the line. */ note?: string | null | undefined }) {
  const { source, destination } = endsOf(t);
  const when = ago ? agoOf(t.createdAt, Date.now()) : "";
  const line = (
    <span className="l2">
      {source && <><Glyph mark={endMark(source, chains)} /><span className="nm">{shortChain(source.name)}</span></>}
      {source && destination && <Arrow />}
      {destination && <><Glyph mark={endMark(destination, chains)} /><span className="nm to">{shortChain(destination.name)}</span></>}
      {when && <time className="sg-when" dateTime={t.createdAt} title={whenOf(t.createdAt)}>· {when}</time>}
    </span>
  );
  return note ? <Tip text={note} align="start" block focusable>{line}</Tip> : line;
}

/** The state of one button's last click: the plain line, or the error in the error style. Nothing while idle. */
export function ClickLine({ claims, id, hidden = false, onRetry, say }: { claims: ClaimControl; id: string; hidden?: boolean; onRetry?: (() => void) | undefined; /** Rewords the failure's row for a screen that has its own words for it (the Messages page). Left out, the table's words. */ say?: ((view: ErrorView) => ErrorView) | undefined }) {
  const ui = claims.uiOf(id);
  if (ui.kind === "idle" || hidden) return null;
  if (ui.kind === "info" && ui.view && ui.view.retry === "auto") return <ErrorNote view={say ? say(ui.view) : ui.view} fallback={ui.line} className="sg-sub" role="status" as="span" onRetry={onRetry} />;
  return ui.kind === "error" ? <ErrorNote view={ui.view && say ? say(ui.view) : ui.view} fallback={ui.line} className="sg-row-err" as="span" onRetry={onRetry} handles={claims.toActivity ? ["open-activity"] : []} onAction={(a) => { if (a === "open-activity") claims.toActivity?.(); }} /> : <span className="sg-sub" role="status">{ui.line}<TxLink ui={ui} /></span>;
}

/** The button of a Claim row. Hidden once its click is done (the line under the row says what happened). `short` is what it shows when its full label is only for a screen reader. `alt`: the secondary look. */
export function ActButton({ label, short, alt = false, claims, id, onClick, waits = false }: { label: string; short?: string | undefined; alt?: boolean; claims: ClaimControl; id: string; onClick: () => void; waits?: boolean }) {
  const ui = claims.uiOf(id);
  const working = ui.kind === "busy";
  return ui.kind !== "done" ? <button type="button" className={alt ? "sg-act alt" : "sg-act"} aria-label={short ? label : undefined} disabled={claims.busy || waits} aria-busy={working || undefined} onClick={() => !claims.busy && !waits && onClick()}>{working ? "Working…" : short ?? label}</button> : null;
}

/** Under a claim or move that was signed: that the person can leave and where it is followed, and the way there. */
function WayOut({ claims, id }: { claims: ClaimControl; id: string }) {
  const ui = claims.uiOf(id);
  if (!followed(ui)) return null;
  return (
    <>
      {leaveable(ui) && <span className="sg-sub">{SAY.leave}</span>}
      {claims.toActivity && <button type="button" className="sg-act" onClick={claims.toActivity}>{SAY.openActivity}</button>}
    </>
  );
}

/** One row of Updates: the token's mark and name, and at the right the Update button, or (once Update all started) where that token is: Queued, In your wallet, Done. */
function UpdateRow({ token, claims }: { token: TokenEntry; claims: ClaimControl }) {
  const id = updateId(token);
  const ui = claims.uiOf(id);
  const batch = claims.batch;
  const inBatch = batch?.ids.includes(id) === true;
  const status = !inBatch ? null : ui.kind === "done" ? "done" : ui.kind === "busy" && ui.line.startsWith("Approve") ? "now" : batch?.running && ui.kind !== "error" ? "queued" : null;
  return (
    <li>
      <div className="sg-lrow two claim mk">
        <span className="sg-mark"><TokenMark symbol={token.symbol} logo={token.logo} size={34} /></span>
        <span className="l1"><span className="sg-amt">{token.symbol}</span></span>
        <span className="l2">{UPDATE_SUB}</span>
        <span className="sg-actcell">
          {status === null ? <ActButton label="Update" alt claims={claims} id={id} onClick={() => claims.update?.(token)} /> : (
            <span className={`sg-st ${status}`}>
              {status === "done" ? <span className="sg-tick"><CheckIcon size={11} /></span> : status === "now" ? <span className="sg-spinner" aria-hidden="true" /> : <span className="sg-q" aria-hidden="true" />}
              {status === "done" ? "Done" : status === "now" ? "In your wallet" : "Queued"}
            </span>
          )}
        </span>
        <span className="more"><ClickLine claims={claims} id={id} hidden={inBatch && ui.kind !== "error"} /></span>
      </div>
    </li>
  );
}

/**
 * The tokens the EVM wallet can update. Folded into one summary row with a secondary "Update all" (the tokens one after another, each its own approval, with an "N of M done" counter and one state per row);
 * the summary opens to one Update button per token. One token is only its row.
 */
function Updates({ updates, claims }: { updates: TokenEntry[]; claims: ClaimControl }) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const opened = useRef(false);
  // The summary row unmounts when it opens: keyboard focus moves to the first Update button instead of dropping to the page.
  useEffect(() => { if (open && !opened.current) list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); opened.current = open; }, [open]);
  const batch = claims.batch ?? null;
  const pending = updates.filter((u) => claims.uiOf(updateId(u)).kind !== "done");
  const ids = batch?.ids ?? [];
  const total = ids.length;
  const done = ids.filter((id) => claims.uiOf(id).kind === "done").length;
  const many = updates.length > 1;
  const rows = !many || open || batch !== null;
  // A batch that stopped with updates left (declined, or an error) gives Update all back, for the rest.
  const stopped = batch !== null && !batch.running && pending.length > 0;
  const counting = batch !== null && !stopped;
  return (
    <section className="sg-sec" aria-label="Updates">
      <div className="sg-sechead">
        <h2>Updates<b>{updates.length}</b></h2>
        {many && claims.updateAll && (counting ? <span className="sg-count" role="status">{done} of {total} done</span> : <button type="button" className="sg-act alt" disabled={claims.busy} onClick={() => !claims.busy && claims.updateAll?.(pending)}>Update all</button>)}
      </div>
      {counting && <div className="sg-bar" role="progressbar" aria-label="Updating" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><i style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }} /></div>}
      {many && !rows && <p className="sg-seclede">{UPDATE_ALL_LINE}</p>}
      {many && !rows && (
        <button type="button" className="sg-fold" aria-expanded={false} onClick={() => setOpen(true)}>
          <span className="sg-stack">{updates.slice(0, 4).map((u) => <TokenMark key={u.address} symbol={u.symbol} logo={u.logo} size={28} />)}</span>
          <span className="t">{updates.length} tokens<small>{updates.slice(0, 3).map((u) => u.symbol).join(", ")}{updates.length > 3 ? ` +${updates.length - 3}` : ""}</small></span>
          <ChevronDown />
        </button>
      )}
      {rows && (
        <ul className="sg-rows" ref={list}>
          {updates.map((u) => <UpdateRow key={`update:${u.address}`} token={u} claims={claims} />)}
        </ul>
      )}
    </section>
  );
}

/** A transfer that waits for the person: what it is, what to do, and the button that does it (Claim on <chain>, or Move to my wallet). */
function ClaimRow({ t, chains, claims, onMake, look, listed: list, messageTo = false }: { messageTo?: boolean; t: TransferView; chains: ChainView[] | null; look: Look; listed: readonly TokenEntry[] | null | undefined; claims: ClaimControl | undefined; onMake: ((copy: RomeCopy) => void) | undefined }) {
  const note = claimNote(t, chains);
  // The token's mark, as in the picker (a letter when it has no logo, a ? when the record does not know it); a message carries no token.
  const sym = t.receives?.symbol ?? t.token?.symbol;
  const mark = sym || t.token ? <TokenMark symbol={sym ?? "?"} logo={entryOfTransfer(list, t)?.logo} size={34} /> : null;
  const kindRaw = claimKind(t, chains, claims?.receive === true, claims?.evm);
  const kind = kindRaw === "receive" && claims !== undefined && inRome(claims.uiOf(t.id)) ? null : kindRaw;
  // A deposit sent from elsewhere that is not whole Solana units: the row says what arrives; one below a unit is refused before anything is signed (as on the Arriving panel), for a Solana wallet and an EVM address alike.
  const arrival = depositArrival(t);
  // Once the claim or move was signed, the lines that say it waits for the person give way to the click's own line.
  const signed = claims ? followed(claims.uiOf(t.id)) : false;
  // A done state the page holds (a Receive it signed, here or before a reload, or the API's `recording` answer) says "Arrived" whatever the record shows or the row offers.
  const uiKind = claims?.uiOf(t.id).kind ?? "idle";
  // The page's own state that stands over the record's `recording` mark: a click under way, a done state, or the failed move of a split Receive (its claim landed in the Rome account). Any other error or info gives way to `recording`.
  const ownUi = uiKind === "done" || uiKind === "busy" || (claims !== undefined && inRome(claims.uiOf(t.id)));
  // A Solana wallet's claim on the chain that the page holds no state for (another tab or device): the same line, no button.
  const recordingRow = t.recording === true && !ownUi;
  // A Receive that is done (the API says the tokens are in the wallet) stands on its own line: what waited for the person no longer does.
  const received = kind === "receive" && claims?.uiOf(t.id).kind === "done";
  // The fee line under Receive is read for the receiver's wallet, and the button waits for the line (receiveWaits): the fee a click signs is the one shown.
  const receiverCheck = useReceiverCheck(kind === "receive" ? claims?.solana ?? null : null, t.recipient);
  const { read: feeRead, proofNotReady } = useReceiveFee(t.id, receiverCheck === "yes" ? claims?.solana ?? null : null, kind === "receive");
  const waits = kind === "receive" && receiveWaits(claims?.fee === true, claims?.solana ?? null, receiverCheck, feeRead);
  // The record says ready but the API has no proof yet: the button is off for that, and the row says so with the time so far.
  const proofOn = proofNotReady && !signed && !received && claims !== undefined && proofWait(t, chains, 0, { receive: true, evm: claims.evm }, true) !== null;
  // A claim by the person's own EVM wallet waits for its proof the same way: the button is off with the wait under it, and opens when the API has the proof.
  const claimUi = kind === "claim" && claims ? claims.uiOf(t.id) : null;
  const claimWaiting = useClaimProofNotReady(t.id, kind === "claim" && claims !== undefined && claimUi?.kind !== "done" && ownRomeClaim(t, chains, { receive: true, evm: claims.evm }) && proofWait(t, chains, 0, { receive: true, evm: claims?.evm }, true) !== null, claimUi?.kind === "info" && claimUi.view?.row === "B4") && !signed;
  const now = useNow(proofOn || claimWaiting);
  // A paused or flagged deposit carries the word Activity and the transfer view give it.
  const flagged = (!!t.stopped || t.needsAttention === true) && !isTerminal(t);
  const wait = proofOn || claimWaiting ? proofWait(t, chains, now, { receive: true, evm: claims?.evm }, true) : null;
  return (
    <li>
      {/* Two lines: the amount, then the route; the button is at the right of them (under them on a phone). What else the row has to say (a click's line, a wait, a note) is under both. */}
      <div className={`sg-lrow top two claim${mark ? " mk" : ""}`}>
        {mark && <span className="sg-mark">{mark}</span>}
        <span className="l1"><span className="sg-amt">{messageTo && t.message && t.recipient ? `A message to ${shortAddress(t.recipient)}` : <RowAmount t={t} focusable />}</span><UnverifiedTag look={look} />{flagged && <span className={`sg-status${statusTone(t) ? ` ${statusTone(t)}` : ""}`}>{statusWord(t)}</span>}</span>
        {/* The caveat ("You claim on X.") is the route line's tooltip, not a line of its own. */}
        <RouteTwo t={t} chains={chains} ago={false} note={arrival.kind !== "tooSmall" && !signed && !received ? note : undefined} />
        {arrival.kind !== "tooSmall" && claims && kind && <span className="sg-actcell"><ActButton label={claimLabel(t, kind)} short={kind === "claim" || kind === "receive" ? "Claim" : undefined} claims={claims} id={t.id} onClick={() => claims.run(t, kind)} waits={waits || proofOn || claimWaiting} /></span>}
        <span className="more">
          <LookalikeLine look={look} as="span" />
          {arrival.kind === "dust" && <span className="sg-sub" role="status">{arrival.line}</span>}
          {arrival.kind === "tooSmall" ? <span className="sg-row-err" role="alert">{arrival.line}</span> : (
            <>
              {recordingRow && <span className="sg-sub" role="status">{SAY.recording}</span>}
              {claims && (kind || ownUi) && <ClickLine claims={claims} id={t.id} say={messageTo && t.message ? (v) => messageView(v, { valueIntoRome: t.direction === "in" && /[1-9]/.test(t.amount ?? "") }) : undefined} onRetry={kind ? () => { if (!claims.busy) claims.run(t, kind); } : undefined} hidden={claimWaiting && claimUi?.kind === "info" && claimUi.view?.row === "B4"} />}
              {wait && <ProofWaitNote wait={wait} id={`sg-proof-wait-${t.id}`} />}
              {claims && (kind || ownUi) && <WayOut claims={claims} id={t.id} />}
              {/* 8.4 (messagesScreens): a Solana wallet's SOL arrives as wrapped SOL; the done row says so and how to get SOL. */}
              {messageTo && (isTerminal(t) || uiKind === "done") && arrivesAsWrappedSol(t, entryOfTransfer(list, t)?.mint) && <span className="sg-sub" role="status">{SAY.wrappedSol}</span>}
              {claims && kind === "receive" && !received && <span className="sg-sub"><ReceiveNote read={feeRead} wallet={claims.solana ?? null} name={claims.solanaName ?? null} feeOn={claims.fee === true} noFee={"noFee" in claims.uiOf(t.id)} own={false} /></span>}
            </>
          )}
          <ClaimCaution t={t} />
          {/* Once the claim is done (or the record says the token has landed), where the token is on the Rome chain and the way to make it bridgeable to Solana. */}
          <OnRome t={t} chains={chains} justClaimed={claims?.uiOf(t.id).kind === "done"} onMake={onMake} />
        </span>
      </div>
    </li>
  );
}

/** A transfer in the history: its route, status and time. A click opens it where it is followed. */
function ActivityRow({ t, chains, active, onOpen, onMake, claims, look }: { t: TransferView; chains: ChainView[] | null; look: Look; active: boolean; onOpen: (t: TransferView) => void; onMake: ((copy: RomeCopy) => void) | undefined; claims: ClaimControl | undefined }) {
  // A claim or move signed here that the record does not show yet says so, as the Claim row does.
  const sent = claims ? sentWord(t, claims.uiOf(t.id)) : null;
  // A Receive or Move signed here and confirmed is in the wallet, whatever the record still says.
  // The failed move of a split Receive (the claim landed in the Rome account) is not "Arrived", whatever the record's `recording` mark says.
  const own = claims?.uiOf(t.id);
  const shown = own ? arrivedHere(inRome(own) && t.recording === true ? withoutRecording(t) : t, own) : t;
  const tone = sent === ARRIVED ? "good" : sent ? "" : statusTone(shown);
  // A deposit that is not whole Solana units says what arrives, or that it is too small, under its route.
  const arrival = depositArrival(t);
  return (
    <li>
      {/* Two lines: the amount and the status, then the route and how long ago. */}
      <button type="button" className="sg-lrow act two" aria-current={active ? "true" : undefined} onClick={() => onOpen(t)}>
        <span className="l1">
          <span className="sg-amt"><RowAmount t={t} /></span><UnverifiedTag look={look} />
          <span className={`sg-status${tone ? ` ${tone}` : ""}`}>{sent ?? statusWord(shown)}</span>
        </span>
        <RouteTwo t={t} chains={chains} />
        {(look.lookalike !== null || arrival.kind !== "none") && (
          <span className="more">
            <LookalikeLine look={look} as="span" />
            {arrival.kind !== "none" && <span className={arrival.kind === "tooSmall" ? "sg-row-err" : "sg-sub"}>{arrival.line}</span>}
          </span>
        )}
      </button>
      <OnRome t={t} chains={chains} onMake={onMake} />
    </li>
  );
}

/** What there is when there is nothing to list: inside the page's own card, under its header. */
function Empty({ title, label, children, after }: { title?: string; label?: string; children: ReactNode; after?: ReactNode }) {
  return (
    <section className="sg-empty-card" aria-label={title ?? label}>
      {title && <h2>{title}</h2>}
      <p>{children}</p>
      {after}
    </section>
  );
}

/** Under an empty list: a transfer sent from or to the person's other wallet is listed under that wallet. The button opens the chooser of the kind that is not connected; with both connected it is only the line. */
function OtherWallet({ canConnect }: { canConnect: boolean }) {
  return <p className="sg-other">Sent from or to another wallet? {canConnect ? <button type="button" className="sg-ilink" onClick={() => window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: {} }))}>Connect it too.</button> : "Connect it too."}</p>;
}

/** The end of a list that goes on: Show more reads the page after (as Add a token does), and a failed read says so with the way to try again. */
export interface MoreControl { has: boolean; state: "idle" | "loading" | "failed"; onMore: () => void }
function ShowMore({ more }: { more: MoreControl }) {
  if (!more.has) return null;
  const loading = more.state === "loading";
  return (
    <div className="sg-more">
      {more.state === "failed" && <p className="sg-rt-line bad" role="alert">{sayRow("D7", { variant: "transfers" })}</p>}
      <button type="button" className="sg-ghost wide" disabled={loading} aria-busy={loading || undefined} onClick={more.onMore}>{loading ? "Loading…" : more.state === "failed" ? "Try again" : "Show more"}</button>
    </div>
  );
}

/** The main button of an empty list with no wallet: it opens the wallet chooser. */
function ConnectButton() {
  return <button type="button" className="sg-cta" onClick={() => window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: {} }))}>Connect a wallet</button>;
}

/**
 * The Claim and Activity pages (the Solgate canvas, version 16): the page card with its list, or the page card and, under it, the card that says why there
 * is nothing to list. `history` is the list for this page. `open`: whether bridging is open, for the line shown when there is nothing yet.
 */
export function NewLists({ tab, history, chains, tokens, details = false, filters, open, switches, activeId, onOpen, claims, onMakeBridgeable, more, canConnect = false, messageTo = false }: {
  tab: Tab;
  history: HistoryState;
  chains: ChainView[] | null;
  /** The token list and whether token details are on: a row whose token is not on the verified list says so (Unverified). */
  tokens?: TokenEntry[] | null | undefined;
  details?: boolean | undefined;
  /** The Activity filter bar (the switches' activityFilters on, the Activity tab): the filter set and what a pick does. Left out, there is no bar. */
  filters?: FilterControl | undefined;
  /** Show more under the list, when it goes on. */
  more?: MoreControl | undefined;
  /** A wallet of some kind is not connected: the line under an empty list offers to connect it. */
  canConnect?: boolean | undefined;
  open: boolean;
  /** While the switches are being read ("loading") or could not be ("failed"), the empty line says so: "open" is not known yet, so it never says bridging is not open. */
  switches?: "loading" | "failed" | undefined;
  activeId: string | null;
  onOpen: (t: TransferView) => void;
  /** The claim, move and update buttons of the Claim page. Left out, the rows have none. */
  claims?: ClaimControl | undefined;
  /** Make it bridgeable to Solana, from the row of a token that has landed on a Rome chain: Add a token opens on that token. Left out, the rows offer nothing of the kind. */
  onMakeBridgeable?: ((copy: RomeCopy) => void) | undefined;
  /** The Messages redesign is on (messagesScreens): a message row on the Claim page reads "A message to 0x…" (the contract it is for) instead of "A message". */
  messageTo?: boolean | undefined;
}) {
  const name = NAME[tab];
  const updates = tab === "claim" ? claims?.updates ?? [] : [];
  // A record that does not know its token is written with what the token list says of it.
  const rows = history.kind === "ready" ? history.transfers.map((t) => withListedToken(tokens, t)) : [];
  // A Solana wallet's claim already on the chain is done, not waiting: its own section on the Claim tab, never counted.
  // A recording row whose page state is a click under way, or the failed move of a split Receive, stays with the rows the person looks at: "Arrived" is only for rows that are.
  const isDone = (t: TransferView): boolean => { if (t.recording !== true) return false; const u = claims?.uiOf(t.id); return !(u !== undefined && (u.kind === "busy" || inRome(u))); };
  const doneRows = tab === "claim" ? rows.filter(isDone) : [];
  // A deposit whose token the book stopped has no claim to make: it is listed as Paused, never as ready to claim.
  const pausedRows = tab === "claim" ? rows.filter((t) => !isDone(t) && !!t.stopped && !isTerminal(t)) : [];
  const waitingRows = tab === "claim" ? rows.filter((t) => !isDone(t) && !pausedRows.includes(t)) : rows;
  const listed = rows.length > 0 || updates.length > 0;
  // Each read of the lists tells the page what the record now says (it prunes finished claims and takes back a stale done state).
  const seen = useRef(claims?.seen);
  seen.current = claims?.seen;
  useEffect(() => { if (history.kind === "ready") for (const t of history.transfers) seen.current?.(t); }, [history]);
  // A filter that matches nothing: with older transfers left to look at, the line above Show more (the next look goes further back); with none, the words and the way to clear it.
  const filtering = tab === "activity" && filters !== undefined && hasFilter(filters.value);
  const noneNewer = filtering && history.kind === "ready" && !listed && more?.has === true;
  let empty: ReactNode = null;
  if (history.kind === "none") empty = <Empty label={name} after={<ConnectButton />}>{CONNECT_TO_SEE[tab]}</Empty>;
  else if (history.kind === "loading") empty = <Empty label={name}>Loading…</Empty>;
  else if (history.kind === "failed") empty = <Empty label={name}>{claims?.reload ? <>{sayRow("D6")} <button type="button" className="sg-ilink" onClick={claims.reload}>Try again</button></> : sayRow("D6")}</Empty>;
  else if (filtering && !listed) empty = noneNewer ? null : <Empty title={FILTER_COPY.noMatch}><button type="button" className="sg-ilink" onClick={() => filters?.onChange({})}>{FILTER_COPY.clear}</button></Empty>;
  else if (!listed) empty = <Empty title={NOTHING[tab]} after={<OtherWallet canConnect={canConnect} />}>{open ? (tab === "claim" ? "Arrivals show here." : "Sends show here.") : "Bridging is not open yet."}</Empty>;
  // Whether bridging is open is not known while the switches load or when they could not be read: the line then says so, never that bridging is not open.
  if (!listed && !filtering && history.kind === "ready" && switches !== undefined) empty = switches === "loading" ? <Empty label={name}>Loading…</Empty> : <Empty label={name}>{sayRow("D3", typeof navigator !== "undefined" && navigator.onLine === false ? { variant: "offline" } : {})} <button type="button" className="sg-ilink" onClick={() => window.location.reload()}>Retry</button></Empty>;
  return (
    <>
      <section className="sg-card wide" aria-label={name}>
        <PageHead title={name} lede={tab === "claim" && waitingRows.length === 0 && updates.length === 0 && (doneRows.length > 0 || pausedRows.length > 0) ? "Nothing waiting for you." : LEDE[tab]} />
        {tab === "activity" && filters && <ActivityFilters control={filters} chains={chains} tokens={tokens} details={details} />}
        {history.kind === "ready" && history.partial && <p className="sg-partial">{sayRow("D8")}</p>}
        {listed && tab === "claim" ? (
          <>
            {waitingRows.length > 0 && (
              <section className="sg-sec" aria-label="Ready to claim">
                <div className="sg-sechead"><h2>Ready to claim<b>{waitingRows.filter((t) => waiting(t) || (claims !== undefined && inRome(claims.uiOf(t.id)))).length}</b></h2></div>
                <ul className="sg-rows">
                  {waitingRows.map((t) => <ClaimRow key={t.id} t={t} chains={chains} listed={tokens} look={lookOfTransfer(tokens, details, t)} claims={claims} onMake={onMakeBridgeable} messageTo={messageTo} />)}
                </ul>
              </section>
            )}
            {pausedRows.length > 0 && (
              <section className="sg-sec" aria-label="Paused">
                <div className="sg-sechead"><h2>Paused<b>{pausedRows.length}</b></h2></div>
                <ul className="sg-rows">
                  {pausedRows.map((t) => <ClaimRow key={t.id} t={t} chains={chains} listed={tokens} look={lookOfTransfer(tokens, details, t)} claims={claims} onMake={onMakeBridgeable} messageTo={messageTo} />)}
                </ul>
              </section>
            )}
            {doneRows.length > 0 && (
              <section className="sg-sec" aria-label="Arrived">
                <div className="sg-sechead"><h2>Arrived</h2></div>
                <ul className="sg-rows">
                  {doneRows.map((t) => <ClaimRow key={t.id} t={t} chains={chains} listed={tokens} look={lookOfTransfer(tokens, details, t)} claims={claims} onMake={onMakeBridgeable} messageTo={messageTo} />)}
                </ul>
              </section>
            )}
            {claims && updates.length > 0 && <Updates updates={updates} claims={claims} />}
          </>
        ) : listed && (
          <ul className="sg-rows">
            {rows.map((t) => <ActivityRow key={t.id} t={t} chains={chains} look={lookOfTransfer(tokens, details, t)} active={t.id === activeId} onOpen={onOpen} onMake={onMakeBridgeable} claims={claims} />)}
          </ul>
        )}
        {noneNewer && <p className="sg-fnone" role="status">{FILTER_COPY.noneNewer}</p>}
        {(listed || noneNewer) && more && <ShowMore more={more} />}
        {empty}
      </section>
    </>
  );
}
