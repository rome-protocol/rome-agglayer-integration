import { sayRow } from "../errors/classes";
import { useEffect, useRef, useState } from "react";
import { ErrorNote } from "./ErrorNote";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import type { Side, Wallets } from "../app/bridgeModel";
import { figStyle } from "../app/format";
import { formatUnits, groupDigits } from "../app/units";
import { arrivesLine, landsOn } from "../bridge/precision";
import type { ClaimControl } from "../claim/control";
import { arrivedHere, arrivesAsWrappedSol, claimKind, claimLabel, claimOfOtherWallet, followed, inRome, inWallet, leaveable, SAY, withoutRecording } from "../claim/model";
import { TxLink } from "../claim/TxLink";
import { useClaimProofState } from "../claim/useClaimProof";
import { endsOf, isTerminal, landedSymbolOf, routeOf, unknownAmountWords } from "../status/model";
import type { PanelState } from "../status/usePanel";
import type { Lane } from "../wallet/controller";
import { afterLine, ownRomeClaim, proofWait, receiverShown } from "./flightFacts";
import { badgeOf, clockText, flightSteps, flightTitle, routeFor, shortAddress, tookText, type FlightStep } from "./model";
import { receiveWaits, useMoveStepCount, useReceiveFee, useReceiverCheck } from "./useFlightFacts";
import { AfterPoint } from "./AmountField";
import { ReceiveNote } from "./ReceiveNote";
import { ProofWaiting, useNow } from "./ProofWaiting";
import { CheckIcon } from "./icons";
import type { NotifyControl } from "./useReadyNotice";
import { ChainMark } from "./Marks";
import { RouteRow, TokenMark } from "./Parts";
import { OnRome, useLandedCopy } from "./OnRome";
import { ArrivedActions } from "./ArrivedActions";
import { landedOnRome } from "./landed";
import { ClaimCaution } from "./Notes";
import type { RomeCopy } from "../addtoken/romeTokens";
import { logoFor } from "../addtoken/romeModel";
import { AddToWalletButton, placesOf } from "./AddToWallet";
import { UnverifiedTag } from "./Unverified";
import { entryOfTransfer, lookOfTransfer, withListedToken } from "./lookalike";
import { TAB_LINKS } from "../app/tabUrl";

/** The title of the view, which fades to the new one (150 ms, off under reduced motion) when the words change: "Arriving." to "Ready to claim." to "Arrived.". The class is set in the same render as the new words, so the new title never shows once at full strength first. */
function FlightTitle({ text }: { text: string }) {
  const [shown, setShown] = useState(text);
  const [turn, setTurn] = useState<0 | 1 | 2>(0);
  if (shown !== text) {
    setShown(text);
    setTurn(turn === 1 ? 2 : 1);
  }
  return <h2 className={turn === 0 ? undefined : `sg-retitle-${turn}`}>{text}</h2>;
}

/** One step of the progress list: a finished one is a filled marker with a check, and it pops (240 ms) when its stage lands while the view is open (the pop is set in the render that shows the check). */
function StepRow({ s }: { s: FlightStep }) {
  const [prev, setPrev] = useState(s.state);
  const [pop, setPop] = useState(false);
  if (prev !== s.state) {
    setPrev(s.state);
    if (prev !== "done" && s.state === "done") setPop(true);
  }
  useEffect(() => {
    if (!pop) return undefined;
    const id = setTimeout(() => setPop(false), 600);
    return () => clearTimeout(id);
  }, [pop]);
  return (
    <li className={s.state}>
      <span className={`n${s.state === "done" ? " ck" : ""}${pop ? " pop" : ""}`} aria-hidden="true">{s.state === "done" ? <CheckIcon size={14} /> : s.mark}</span>
      <span className="what">{s.label}</span>
      <span className={`when${s.state === "turn" ? " turn" : s.state === "attention" ? " attention" : ""}`}>
        {s.state === "done" ? <>{clockText(s.at)}{s.link && <>{s.at ? " " : ""}<a href={s.link} target="_blank" rel="noopener noreferrer" aria-label={`Open ${s.label} in the explorer`}>↗</a></>}</> : WORD[s.state]}
      </span>
    </li>
  );
}

/** True from the moment a button that was held off (the proof's wait, the fee line) is ready while the view is open: it is lit with a soft ring (set in the render that enables it) until the wait is back or the button is used. */
function useLitOnReady(held: boolean): boolean {
  const [was, setWas] = useState(held);
  const [lit, setLit] = useState(false);
  if (was !== held) {
    setWas(held);
    setLit(was && !held);
  }
  return lit;
}

/** True from the moment a view that was open while the transfer was still under way sees it arrive (the arrival's motion plays then, never for a transfer that had already arrived). */
function useArrivedNow(finished: boolean): boolean {
  const [was, setWas] = useState(finished);
  const [now, setNow] = useState(false);
  if (was !== finished) {
    setWas(finished);
    if (!was && finished) setNow(true);
  }
  return now;
}

const WORD: Record<FlightStep["state"], string> = { done: "", now: "In progress", turn: "Your move", attention: "Needs a look", paused: "Paused", waiting: "" };

/** One line for a record the API could not give: not found, slow, or still loading. */
const WHY = (p: PanelState): string => (p.problem === "missing" ? sayRow("B35") ?? "" : p.problem === "slow" ? sayRow("D10") ?? "" : "Loading…");

/** "Arriving.": the transfer being followed, its four steps, and the move that is the person's own (Receive, Move to my wallet, or a claim by hand). */
export function Flight({ state, chains, tokens, details = false, wallets, walletNames, walletIcons, claims, onMakeBridgeable, onClose, onActivity, onBridgeBack, backOpen, notify, arrivedActions = false, onConnect, wrappedSolLine = false }: {
  state: PanelState;
  chains: ChainView[] | null;
  tokens?: TokenEntry[] | null;
  /** Token details are on: a token that is not on the verified list is tagged Unverified here too. */
  details?: boolean;
  wallets: Wallets;
  walletNames?: Record<Lane, string | null> | undefined;
  /** The connected wallets' icons (the Arrived card's Add to wallet button shows the EVM wallet's). */
  walletIcons?: Record<Lane, string | null> | undefined;
  claims?: ClaimControl | undefined;
  /** Make it bridgeable to Solana, for a token that has landed on a Rome chain: Add a token opens on it. Left out, the view offers nothing of the kind. */
  onMakeBridgeable?: ((copy: RomeCopy) => void) | undefined;
  /** Leaves this view for the bridge card. Left out, the view offers no way back. */
  onClose?: (() => void) | undefined;
  /** Opens the Activity tab inside the app (no page load). Left out, the link goes to the tab's address. */
  onActivity?: (() => void) | undefined;
  /** Bridge back: the form opens the other way round with the token that arrived (its mint, when the list holds it). Left out, the view has no such button. */
  onBridgeBack?: ((mint: string | null, t: TransferView) => void) | undefined;
  /** Whether the way back is open for this transfer (its switch is on and the token can go that way). Left out, it is offered. */
  backOpen?: ((t: TransferView, landed: TokenEntry | undefined) => boolean) | undefined;
  /** "Notify me when ready" under the proof wait. Left out (the browser has no Notification API), the view has no such button. */
  notify?: NotifyControl | undefined;
  /** The Arrived card's actions are on (the arrivedActions switch): Add to wallet for any wallet, the token's address and explorer links. Off or left out: the card is as it was. */
  arrivedActions?: boolean;
  /** Opens the wallet chooser, for Add to wallet with no EVM wallet connected. */
  onConnect?: (() => void) | undefined;
  /** The Messages redesign's switch (messagesScreens): the Arrived card of a Solana wallet's wrapped SOL says how to get SOL. Off or left out: the card is as it was. */
  wrappedSolLine?: boolean;
}) {
  // A record that does not know its token is written with what the token list says of it.
  const recorded: TransferView | null = state.transfer ? withListedToken(tokens, state.transfer) : null;
  // A Receive or Move this page signed and saw confirmed is finished: the transfer is shown as arrived, with its transaction, while the record catches up in the background.
  const signed = recorded !== null && claims !== undefined ? claims.uiOf(recorded.id) : null;
  // The page's own failed move (the claim landed in the Rome account) outranks the record's `recording` mark: the claim is not shown as in the wallet while the page knows it is not. Any other page error or info gives way to `recording` (the claim landed elsewhere).
  const ownError = signed !== null && inRome(signed);
  const shown: TransferView | null = recorded !== null && ownError && recorded.recording === true ? withoutRecording(recorded) : recorded;
  const t: TransferView | null = shown !== null && signed !== null ? arrivedHere(shown, signed) : shown;
  // Each read of the followed transfer tells the page what the record says (see ClaimControl.seen).
  const seenOf = useRef(claims?.seen);
  seenOf.current = claims?.seen;
  useEffect(() => { if (state.transfer) seenOf.current?.(state.transfer); }, [state.transfer]);
  // The record's own receiver: the connected wallet is shown only when it is the one the record names. A Move reads its step count from the steps API.
  const toSolanaTo = t !== null && endsOf(t).destination?.solana === true;
  const receiverCheck = useReceiverCheck(toSolanaTo ? wallets.solana : null, t?.recipient);
  const isReceiver = receiverCheck === "yes";
  // The fee line under Receive is read for the receiver's wallet; the button waits for the line (receiveWaits).
  const { read: feeRead, proofNotReady } = useReceiveFee(t?.id ?? "", isReceiver ? wallets.solana : null, claims !== undefined && t !== null && claimKind(t, chains, claims.receive === true, claims.evm) === "receive");
  const moveSteps = useMoveStepCount(t?.id ?? "", t?.status ?? "", wallets.solana, t !== null && toSolanaTo && isReceiver && claimKind(t, chains) === "move");
  // Until the proof is ready the button is there but off, and says why: before the record says ready, and while the API answers that its proof is not ready yet (proofNotReady). The clock runs only while that wait is on screen.
  const own = { receive: claims?.receive === true, evm: claims?.evm };
  const kind = t === null ? null : claimKind(t, chains, own.receive, own.evm);
  // A claim by the person's own EVM wallet waits for its proof the same way (the API answers 409 proof_not_ready until it has one).
  const claimUi = t !== null && kind === "claim" && claims !== undefined ? claims.uiOf(t.id) : null;
  // The click's own "Not ready to claim yet" counts as the wait, and the wait then stands in for that line.
  const clickedNotReady = claimUi?.kind === "info" && claimUi.view?.row === "B4";
  const claimProbeOn = t !== null && claims !== undefined && kind === "claim" && claimUi?.kind !== "done" && ownRomeClaim(t, chains, own) && proofWait(t, chains, 0, own, true) !== null;
  const claimProof = useClaimProofState(t?.id ?? "", claimProbeOn, clickedNotReady);
  // A wait that was on stands until the probe has answered once the record turns ready: the wait does not give way to an enabled Claim before the answer.
  const [sawWait, setSawWait] = useState(false);
  const claimNotReady = claimProof === "wait" || (claimProbeOn && claimProof === "unknown" && t?.status === "ready_to_claim" && sawWait);
  const proofKind = kind === "receive" || kind === "claim";
  const onWait = t !== null && claims !== undefined && (kind === "receive" ? proofNotReady : kind === "claim" ? claimNotReady : kind === null) && proofWait(t, chains, 0, own, proofKind) !== null;
  if (onWait && !sawWait) setSawWait(true);
  const now = useNow(onWait);
  const arrivedNow = useArrivedNow(t !== null && isTerminal(t));
  // The words of the notice, written by the render below with the amount and the chain, and said when the claim opens while the person asked to be told.
  // Receive is off until its fee line has been rendered (the fee a click signs is the one shown).
  const waits = kind === "receive" && claims !== undefined && receiveWaits(claims.fee === true, wallets.solana, receiverCheck, feeRead);
  const noticeText = useRef<{ title: string; body: string }>({ title: "Ready", body: "Open Solgate to continue." });
  // Positive evidence that the claim is open: the record says ready_to_claim, the transfer was not stopped, and where the page asks the API for the proof (an own claim on a Rome chain, a Receive with its fee line) that ask was answered with steps. A failed answer, a wallet that left or a stop is not evidence.
  const proofOpen = t !== null && claims !== undefined && kind !== null && t.status === "ready_to_claim" && !t.stopped && !isTerminal(t)
    && (kind === "claim" ? !ownRomeClaim(t, chains, own) || claimProof === "open" : kind === "receive" ? feeRead !== null : true);
  // The button is lit only on the same positive evidence Notify uses: a failed or pending answer never lights it.
  const lit = useLitOnReady(!(proofOpen && !waits && !onWait));
  // The wallets the wait was started with: a different one is another person's claim, and its wait ending says nothing to this ask.
  const who = `${wallets.solana ?? ""}|${wallets.evm ?? ""}|${claims?.evm ?? ""}`;
  const stopped = !!t?.stopped;
  const waitedFor = useRef<string | null>(null);
  useEffect(() => {
    if (onWait) { waitedFor.current = who; return; }
    if (waitedFor.current === null) return;
    if (waitedFor.current !== who || t === null || t.stopped || isTerminal(t)) { waitedFor.current = null; return; }
    if (!proofOpen) return;
    waitedFor.current = null;
    if (notify?.on === true) notify.ready(noticeText.current);
  }, [onWait, proofOpen, who, stopped]);
  // The Arrived card's actions row leaves out the address and its link while the "is on Rome" line is drawn (it has both), so the card asks for that copy itself and gives it to the line. Off: the line asks for itself, as it did.
  const justClaimedNow = (kind && claims && t !== null ? claims.uiOf(t.id).kind === "done" : false) || (signed !== null && inWallet(signed));
  const romeLanded = arrivedActions && onMakeBridgeable !== undefined && t !== null ? landedOnRome(t, chains, justClaimedNow) : null;
  const romeCopy = useLandedCopy(romeLanded, justClaimedNow);
  if (!t) {
    return (
      <section className="sg-flight" aria-label="Transfer status">
        <div className="sg-flight-head"><h2>Arriving.</h2></div>
        <p className="sg-flight-status" role="status">{WHY(state)}</p>
        {onClose && <button type="button" className="sg-ghost wide" onClick={onClose}>Back to Bridge</button>}
      </section>
    );
  }
  const { source, destination } = endsOf(t);
  // A ready claim only another wallet can make: no button here, so the view says who can claim.
  const byOther = kind === null && claimOfOtherWallet(t, chains, own.receive, own.evm);
  const steps = flightSteps(t, chains, byOther);
  const finished = isTerminal(t);
  // The token a transfer landed with: the lookup the Claim rows use (where it was born, its Rome address, then the key the record names it by). A chain coin the list does not hold has no mint, so it names nothing here.
  const found = entryOfTransfer(tokens, t);
  const landed = found?.mint ? found : undefined;
  // The record names the token by where it was born, a listed foreign token by its wrapper: the logo is found by either.
  const logo = landed?.logo ?? (t.token?.address ? logoFor(tokens, { originNetwork: t.token.originNetwork ?? -1, originToken: t.token.address, address: t.token.address }) : null);
  // The sent amount's name (the dust line's remainder stays with the bridge under it) and the name where it lands: the head, with the destination's badge, says the second.
  const symbol = t.token?.symbol ?? landed?.symbol ?? "";
  const landedSymbol = landedSymbolOf(t) ?? landed?.symbol ?? "";
  const look = lookOfTransfer(tokens, details, t);
  const decimals = t.token?.decimals ?? null;
  // A transfer's own figures keep every digit, as the rows do (app/format.ts): a part below one Solana unit is never shown as 0, a long amount is never cut.
  const amount = decimals !== null && t.amount !== undefined && /^\d+$/.test(t.amount) ? groupDigits(formatUnits(BigInt(t.amount), decimals, decimals)) : null;
  const ui = kind && claims ? claims.uiOf(t.id) : null;
  // The record says `recording` and the move failed here: the error stands, with no Claim button (a click would answer `recording` and read "Arrived." while the tokens sit in the Rome account). Move is offered once the record reads claimed.
  const noClaim = ownError && kind === "receive";
  const toSolana = destination?.solana === true;
  const wait = onWait ? proofWait(t, chains, now, own, proofKind) : null;
  // With the API's proof wait on screen, its button stands in for Receive's.
  const proofHolds = wait !== null && proofKind && (ui?.kind === "idle" || clickedNotReady);
  // A deposit sent from elsewhere whose amount is not whole Solana units: only the whole units arrive, in a Solana wallet and in an EVM address on a Rome chain alike. The API says what, so the panel says it before anything is signed.
  const arrival = t.direction === "in" ? arrivesLine({ symbol: symbol || null, decimals }, t.arrives, landsOn(t), t.receives?.symbol) : ({ kind: "none" } as const);
  const receiver = receiverShown(t, toSolana, wallets.solana, isReceiver);
  const dest = chains?.find((c) => c.networkId === destination?.networkId);
  const here = chains?.find((c) => c.networkId === (destination?.solana ? source?.networkId : destination?.networkId) && c.kind !== "rome");
  const destSide: Side | null = !destination ? null : destination.solana ? { kind: "solana" } : dest?.kind === "rome" ? { kind: "rome", chain: dest } : { kind: "other", chain: dest ?? null };
  const destRef = destSide ? badgeOf(destSide) : undefined;
  const route = routeFor(here ?? chains?.find((c) => c.kind !== "rome") ?? null);
  const signs = toSolana ? names(walletNames, "solana") : names(walletNames, "evm");
  const title = flightTitle(t, ui && ui.kind === "done" ? null : kind, byOther);
  noticeText.current = {
    title: kind ? flightTitle(t, kind).replace(/\.$/, "") : "Ready",
    // A Receive or a Move is the person's own signature: the tokens are in the bridge or the Rome account, not yet on Solana.
    body: `${amount !== null ? `${amount}${landedSymbol ? ` ${landedSymbol}` : ""}` : "Your transfer"} is ready${kind === "receive" ? " to claim on Solana. Open Solgate." : kind === "move" ? " to move. Open Solgate." : `${destination ? ` on ${destination.name}` : ""}. Open Solgate to claim.`}`,
  };
  return (
    <section className={`sg-flight${finished ? " is-arrived" : ""}${arrivedNow ? " arrived-now" : ""}`} aria-label="Transfer status">
      <div className="sg-flight-head">
        <FlightTitle text={title} />
        <span>{routeOf(t)}</span>
      </div>

      <div className="sg-flight-sum">
        <span className="what">
          <TokenMark symbol={landedSymbol || "—"} logo={logo} badge={destRef} />
          <span className="amt" style={figStyle(amount ?? unknownAmountWords(t))}>{amount === null ? unknownAmountWords(t) : <AfterPoint text={amount} />}</span>
          {amount !== null && landedSymbol && <span className="sym">{landedSymbol}</span>}
          <UnverifiedTag look={look} />
        </span>
        {(receiver || toSolana) && <span className="sg-chip">{destRef && <ChainMark chain={destRef} />}{receiver ? <><span className="w">to</span> {shortAddress(receiver)}</> : <span className="w">to a Solana wallet</span>}<i aria-hidden="true" /></span>}
      </div>

      {look.lookalike !== null && <p className="sg-flight-line sg-lookalike" role="status">Not the verified {look.lookalike}.</p>}

      {arrival.kind === "dust" && <p className="sg-flight-line" role="status">{arrival.line}</p>}

      {route && <RouteRow route={route} />}

      <ol className="sg-steps" aria-label="Progress">
        {steps.map((s) => (s.state === "turn" && ui && followed(ui) ? { ...s, state: "now" as const } : s)).map((s) => <StepRow key={s.mark} s={s} />)}
      </ol>

      <ClaimCaution t={t} flight />

      {byOther && (
        <>
          <p className="sg-flight-line" role="status">Only {shortAddress(t.recipient ?? "")} can claim this. Connect that wallet to claim.</p>
          {wallets.evm === null && onConnect && <button type="button" className="sg-ghost wide" onClick={onConnect}>Connect an EVM wallet</button>}
        </>
      )}

      {wait && (kind === null || proofHolds) && <ProofWaiting wait={wait} notify={notify} />}

      {kind && claims && ui && (
        <>
          {ui.kind !== "done" && !proofHolds && !noClaim && (
            <button type="button" className={`sg-cta${lit && ui.kind === "idle" && !claims.busy && !waits && arrival.kind !== "tooSmall" ? " lit" : ""}`} disabled={claims.busy || arrival.kind === "tooSmall" || waits} aria-busy={ui.kind === "busy" || undefined} onClick={() => !claims.busy && !waits && arrival.kind !== "tooSmall" && claims.run(t, kind)}>{ui.kind === "busy" ? "Working…" : claimLabel(t, kind)}</button>
          )}
          {waits && !proofHolds && ui.kind === "idle" && <p className="sg-flight-after" role="status">{SAY.checking}</p>}
          {arrival.kind === "tooSmall" ? <div className="sg-note" role="alert">{arrival.line}</div> : ui.kind === "error" ? <ErrorNote view={ui.view} fallback={ui.line} onRetry={noClaim ? undefined : () => !claims.busy && claims.run(t, kind)} handles={["open-activity"]} onAction={(a) => { if (a === "open-activity") claims.toActivity?.(); }} /> : ui.kind !== "idle" ? (proofHolds && clickedNotReady ? null : <p className="sg-flight-line" role="status">{ui.line}<TxLink ui={ui} /></p>) : (
            <p className="sg-flight-after">{kind === "receive" ? <ReceiveNote read={feeRead} wallet={wallets.solana} name={signs} feeOn={claims.fee === true} own /> : afterLine(kind, toSolana, signs, moveSteps)}</p>
          )}
          {/* The fee line stays on screen whenever Receive can be clicked, under the status or error line too: a click signs only the fee shown. */}
          {kind === "receive" && !noClaim && ui.kind !== "idle" && ui.kind !== "done" && arrival.kind !== "tooSmall" && (
            <p className="sg-flight-after"><ReceiveNote read={feeRead} wallet={wallets.solana} name={signs} feeOn={claims.fee === true} noFee={"noFee" in ui} own /></p>
          )}
        </>
      )}
      {signed !== null && inWallet(signed) && signed.kind === "done" && <p className="sg-flight-line" role="status">{signed.line}<TxLink ui={signed} /></p>}
      {kind && claims && ui && followed(ui) && (
        <div className="sg-flight-out">
          {leaveable(ui) && <p className="sg-flight-line">{SAY.leave}</p>}
          {claims.toActivity && <button type="button" className="sg-cta" onClick={claims.toActivity}>{SAY.openActivity}</button>}
        </div>
      )}
      {!finished && t.recording !== true && !(ui && followed(ui) && leaveable(ui)) && <p className="sg-flight-line sg-leave">{notify?.on === true && wait !== null ? "Switch tabs freely." : "You can leave this page."} This transfer stays in <a href={TAB_LINKS.activity} onClick={(e) => { if (onActivity && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); onActivity(); } }}>Activity</a>.</p>}
      {finished && <Arrived t={t} chains={chains} wrappedSol={wrappedSolLine && arrivesAsWrappedSol(t, landed?.mint)} dest={toSolana ? undefined : dest} wallet={wallets.evm} landed={landed} symbol={landedSymbol} logo={logo} link={steps[3]?.link ?? null} onBack={onBridgeBack && landed && (!backOpen || backOpen(t, landed)) ? () => onBridgeBack(landed.mint, t) : undefined}
        actions={arrivedActions ? { walletName: names(walletNames, "evm"), walletIcon: walletIcons?.evm ?? null, onConnect, romeLine: romeLanded !== null && romeCopy !== null && onMakeBridgeable !== undefined, lookalike: look.lookalike !== null } : undefined} />}
      <OnRome t={t} chains={chains} justClaimed={ui?.kind === "done" || (signed !== null && inWallet(signed))} onMake={onMakeBridgeable} {...(arrivedActions ? { copy: romeCopy } : {})} />
      {/* The way back is always there: while it loads, while it is in flight, when it is not found, and once it has arrived (a new transfer). */}
      {onClose && <button type="button" className="sg-ghost wide" onClick={onClose}>{finished || t.recording === true ? "New transfer" : "Back to Bridge"}</button>}
      {state.problem === "slow" && <p className="sg-flight-line">{sayRow("D10")}</p>}
    </section>
  );
}

const names = (n: Record<Lane, string | null> | undefined, lane: Lane): string | null => n?.[lane] ?? null;

/** What a transfer that has arrived offers: how long it took, the token in the EVM wallet (for a send to an EVM chain), the way back, and the transaction in the explorer. */
interface ArrivedProps { t: TransferView; /** 8.4: a Solana wallet's wrapped SOL: the card says it is wrapped and how to get SOL. */ wrappedSol?: boolean; chains: ChainView[] | null; dest: ChainView | undefined; wallet: string | null; landed: TokenEntry | undefined; symbol: string; logo: string | null; link: string | null; onBack: (() => void) | undefined; /** The arrivedActions switch is on: the actions row stands in for the Add button and the explorer link. */ actions?: { walletName: string | null; walletIcon: string | null; onConnect: (() => void) | undefined; romeLine: boolean; lookalike: boolean } | undefined }
function Arrived({ t, chains, wrappedSol = false, dest, wallet, landed, symbol, logo, link, onBack, actions }: ArrivedProps) {
  const took = tookText(t);
  return (
    <div className="sg-arrived">
      {took && <p className="sg-flight-line sg-took" role="status"><span aria-hidden="true">✓</span> {took}</p>}
      {wrappedSol && <p className="sg-flight-line" role="status">{SAY.wrappedSol}</p>}
      {actions ? <ArrivedActions t={t} chains={chains} dest={dest} landed={landed} logo={logo} link={link} wallet={wallet} {...actions} />
        : dest && <AddToWalletButton wallet={wallet} place={placesOf(landed, [dest])[0]} chains={chains} logo={logo} />}
      {onBack && <button type="button" className="sg-ghost wide" onClick={onBack}>Bridge {symbol || "it"} back</button>}
      {!actions && link && <a className="sg-ghost wide" href={link} target="_blank" rel="noopener noreferrer">View on explorer ↗</a>}
    </div>
  );
}
