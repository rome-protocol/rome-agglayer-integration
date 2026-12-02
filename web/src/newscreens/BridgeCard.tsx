import { useState, type CSSProperties } from "react";
import type { ScreenProps } from "../app/screenProps";
import { useBridgeRetry } from "../app/BridgeState";
import type { ChainView, TokenEntry } from "../app/api";
import { figureOn, heldText, isOwnCoin, maxText, NATIVE_SOL_MINT, sendBalance, type OwnSol } from "../app/balances";
import { messagesScreensOn } from "../app/tabUrl";
import { etaOf, evmChainIdOf, needed, pressed, recipientOf, sidesOf, sideName, signerLane, type FormState, type Side } from "../app/bridgeModel";
import { networkOf } from "../app/network";
import { romeChainsOf, romeChosen, romeLabel } from "../app/rome";
import { amountNote, fmtAmount } from "../app/format";
import { formatUnits, groupDigits } from "../app/units";
import { arrivesText, stepOf } from "../bridge/precision";
import { balanceToCheck, checkAmount, oneTimeCount } from "../bridge/quote";
import { useAmountBox } from "../bridge/useAmountBox";
import { claimsByHand } from "../status/model";
import { signingLabel, slowNote } from "../steps/stepText";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import type { Lane, WalletOption } from "../wallet/controller";
import { ChevronDown, ChevronUp, ClockIcon, SwapIcon } from "./icons";
import { aboutText, badgeOf, claimShort, connectFor, costText, ctaState, ctaText, feeShown, noCodeNote, portionText, routeFor, shortAddress, summaryLine, symbolOn } from "./model";
import { detailsOn, listingClosed, listPagingOn, pickerLayoutOn } from "./details";
import type { RomeCopy } from "../addtoken/romeTokens";
import { useRomeCopy } from "../addtoken/useRomeCopy";
import { useRomeBalance, useRomeCodeSize } from "../addtoken/balance";
import { useSendShort } from "./useSendShort";
import { DetailsLine, ErrorNote } from "./ErrorNote";
import { isChainCoin, lookOf, lookOfPasted } from "./lookalike";
import { buildView, type ErrorView } from "../errors/view";
import { copyChains } from "../addtoken/romeFlow";
import { romeFirst } from "./origin";
import { AmountFigure, AmountInput } from "./AmountField";
import { StopLink, noStepsView } from "./Notes";
import { RouteRow, RouteWait, SideBox, type BoxTopProps } from "./Parts";
import { TokenPicker } from "./TokenPicker";

/** What the card needs beyond what the page hands every screen. */
export interface NewScreensProps extends ScreenProps {
  /** The name each connected wallet gives itself. */
  walletNames?: Record<Lane, string | null>;
  /** The icon each connected wallet announced about itself. */
  walletIcons?: Record<Lane, string | null>;
  /** What a wallet said when a connection failed. */
  walletError?: string | null;
  /** The same failure with its Details. */
  walletErrorView?: ErrorView | null;
  onDisconnect?: (lane: Lane) => void;
  /** The wallets this browser has, for the "Your side" tiles. */
  listWallets?: () => Promise<WalletOption[]>;
  /** The Bridge link on the bar: the transfer being followed is put away and the form is back. */
  onCloseTransfer?: () => void;
  /** Whether the details under the card start open (they start shut). */
  detailsOpen?: boolean;
  /** Make it bridgeable to Solana, from the card of a token with a copy on a Rome chain: the Add a token page opens on that token. */
  onMakeBridgeable?: (copy: RomeCopy) => void;
}

/** What the card of a token with no path into Solana offers when Solana is the destination: to bridge it to the Rome chain first and, when it already has a copy on a Rome chain, to make it bridgeable to Solana. */
export function RomeFirstActions({ romeName, copy, onBridge, onMake }: { romeName: string; copy: RomeCopy | null; onBridge: () => void; onMake: () => void }) {
  return (
    <>
      <div className="sg-hint" role="status">{romeFirst(romeName)}</div>
      <button type="button" className="sg-cta" onClick={onBridge}>Bridge to {romeName}</button>
      {copy && <button type="button" className="sg-ghost wide" onClick={onMake}>Make it bridgeable to Solana</button>}
    </>
  );
}

const NO_NAMES: Record<Lane, string | null> = { evm: null, solana: null };
/** The Details value of a claim whose receiver is a link's address. */
const BY_RECEIVER = "By the receiving wallet";

/**
 * The address a link named, under the To box and before the button, always open: it is never trusted. The whole address, wrapped; with a wallet of that kind connected (and the address not its own, or there would be no note) it says so and offers Use my wallet.
 * A send cannot be undone (a leaf has no refund).
 */
function LinkedRecipient({ lane, address, connected, onUseMine }: { lane: Lane; address: string; connected: boolean; onUseMine: (() => void) | undefined }) {
  return (
    <div className="sg-linknote" role="note" aria-label="Address from a link">
      <b>{lane === "solana" ? "Sending to a Solana address from a link" : "Sending to an address from a link"}</b>
      <span className="mono sg-linkaddr">{address}</span>
      <span>{connected ? "It is not your connected wallet. Check it before you sign. A send cannot be undone." : "Check it before you sign. A send cannot be undone."}</span>
      {connected && onUseMine && <button type="button" className="sg-ilink" onClick={onUseMine}>Use my wallet</button>}
    </div>
  );
}

const chainOfSide = (s: Side): ChainView | null => (s.kind === "solana" ? null : s.chain);

/** The bridge card: the two boxes, the route, the button, and the lines under it. */
export function BridgeCard(p: NewScreensProps) {
  const names = p.walletNames ?? NO_NAMES;
  const reloadSwitches = useBridgeRetry();
  const [picking, setPicking] = useState<"send" | "receive" | null>(null);
  /** The picker was opened by "Bridge to <Rome chain>" to choose among several Rome chains. */
  const [forRome, setForRome] = useState(false);
  // The direction button turns half a turn for each switch while the two boxes cross-fade (CSS; both off under reduced motion).
  const [turns, setTurns] = useState(0);
  const [swap, setSwap] = useState<0 | 1 | 2>(0);
  const [details, setDetails] = useState(p.detailsOpen ?? false);
  /** A token pasted from another chain that Solgate has not seen, chosen in the picker: the page holds it, prices it and sends it (to a Rome chain until it has a path into Solana). */
  const fresh = p.pasted ?? null;

  const token = p.tokens?.find((t) => t.mint === p.mint) ?? p.tokens?.[0] ?? null;
  // A pasted token Solgate has not seen is the token of the form, with its own symbol, decimals and balance (its chain's, read through the wallet).
  // What the page reads for a listed token (its balances) is not the pasted token's: the balance comes from the chain it was read on; its quote is the page's own.
  const active: TokenEntry | null = fresh ? { address: fresh.found.address, mint: "", symbol: fresh.found.symbol, name: fresh.found.name, decimals: fresh.found.decimals } : token;
  const pending: FormState = {
    direction: p.direction, romeSide: p.romeSide, romeId: p.romeId, otherId: p.otherId, chains: p.chains, bridge: p.bridge, wallets: p.wallets, custom: p.custom,
    evmChainId: p.evmChainId, ethereumChainId: p.ethereumChainId, romeChainId: p.romeChainId, quote: p.quote, canBridge: p.onBridge !== undefined, amountCheck: { kind: "ok" },
  };
  const { send, receive } = sidesOf(pending);
  /** What the signing wallet holds of the form's token: the pasted token's balance on its own chain, or the page's read for a listed token. */
  const sendBal = fresh ? (send.kind === "other" ? fresh.found.balance : null) : p.balance;
  // Each side its own strings: the sending side's symbol is the one the amount, the balance and the refusal speak of.
  const fromSymbol = fresh ? fresh.found.symbol : token ? symbolOn(token, send) : "";
  const checked = checkAmount(p.amount, active, balanceToCheck(signerLane(send), sendBal));
  const amountCheck = checked.kind === "over" ? { ...checked, symbol: fromSymbol } : checked;
  // A token set up from another chain with fewer places on Solana moves in whole Solana units: the box stops at them, Max and the shares round down to one.
  const step = stepOf(active);
  const box = useAmountBox(active, p.onAmount);
  const gas = useSendShort({ chain: chainOfSide(send), lane: signerLane(send), evm: p.wallets.evm, solana: p.wallets.solana, quote: p.quote, onChain: evmChainIdOf(send, pending) === p.evmChainId });
  const state: FormState = { ...pending, amountCheck, gas };
  const decimals = active?.decimals ?? 0;
  const own: OwnSol = { wallet: p.wallets.solana, wanted: !fresh && token?.mint === NATIVE_SOL_MINT, value: p.ownSol ?? null };
  const signer = signerLane(send);
  const recipient = recipientOf(receive, p.wallets, p.custom);
  const btn = ctaState(state);
  // The amount problem is said once: by the button when it is the button's turn (Not enough <symbol>, Amount too large), else under the box in the same words.
  const problemText = amountCheck.kind === "over" ? `Not enough ${amountCheck.symbol}` : amountCheck.kind === "large" ? "Amount too large" : null;
  const problem = btn.kind === "balance" || btn.kind === "large" ? null : problemText;
  const toSymbol = fresh ? fresh.found.symbol : token ? symbolOn(token, receive) : "";
  // The token of the form is tagged as it is in the picker's rows: not on the verified list, or a verified symbol's look-alike (a chain coin never).
  const tokenDetails = detailsOn(p.bridge);
  const sendLook = fresh ? lookOfPasted(p.tokens, tokenDetails, fresh.found.address, fromSymbol) : lookOf(p.tokens, tokenDetails, token ?? undefined, fromSymbol);
  const receiveLook = fresh ? lookOfPasted(p.tokens, tokenDetails, fresh.found.address, toSymbol) : lookOf(p.tokens, tokenDetails, token ?? undefined, toSymbol);
  /** The transfers still under way, for the clock in the card's header. */
  const pendingCount = p.counts?.activity ?? 0;

  // What each wallet holds of the token, for the line over its box.
  const freshHeld = fresh && fresh.found.balance !== null ? formatUnits(fresh.found.balance, fresh.found.decimals, fresh.found.decimals) : null;
  const sendHeld = fresh ? (send.kind === "other" ? freshHeld : null) : !p.wallets[signer] ? null : p.balance !== null ? formatUnits(p.balance, decimals, decimals) : sendBalance(p.balances ?? null, send, p.wallets, own)?.kind === "unavailable" ? "—" : null;
  const receiveHeld = fresh ? (receive.kind === "other" ? freshHeld : null) : recipient.kind === "none" ? null : heldText(figureOn(recipient.kind === "custom" ? p.recipientBalances ?? null : p.balances ?? null, receive, recipient.address, own), decimals, decimals);
  // A held figure is written by the guide's number rules (app/format.ts); when that leaves digits out, the exact amount is in its tooltip.
  const balanceLine = (held: string | null, symbol: string): { text: string | null; note: string | null } => (held === null ? { text: null, note: null } : held === "—" ? { text: held, note: null } : { text: `${fmtAmount(held)} ${symbol}`, note: amountNote(held) === null ? null : `${amountNote(held)} ${symbol}` });
  const sendLine = balanceLine(sendHeld, fromSymbol);
  const receiveLine = balanceLine(receiveHeld, toSymbol);

  const solana = networkOf(p.chains, p.romeId).solana;
  // The wallets are in the bar: a box keeps the balance (and, on the From box, Max); the To box also names the receiving wallet for a phone.
  const top = (box: "send" | "receive"): BoxTopProps => {
    const address = box === "send" ? p.wallets[signer] : recipient.kind === "none" ? null : recipient.address;
    const line = box === "send" ? sendLine : receiveLine;
    return { balance: line.text, balanceNote: line.note, onMax: box === "send" ? onMax : undefined, receiver: box === "receive" && address !== null ? { lane: recipient.lane, address, icon: recipient.kind === "mine" ? p.walletIcons?.[recipient.lane] ?? null : null } : null, connected: address !== null };
  };

  const typedAmount = p.amount.trim() !== "" && amountCheck.kind !== "empty" ? p.amount.trim() : null;
  // What arrives is what the quote says (the API's exact figure) once it is in; until then the typed amount, which is whole Solana units already.
  const ready = p.quote.kind === "ready" ? p.quote : null;
  const arriving = ready && active ? arrivesText(ready.quote.arrives, active.decimals) : null;
  const shown = typedAmount === null ? null : arriving ?? typedAmount;
  // Wrapped SOL from a Solana wallet counts its own SOL, which the bridge fee lowers: with the fee on, Max waits until a quote has named it (as the chain's own coin waits for its gas figure).
  const waitsForFee = p.feeWait === true && !fresh && send.kind === "solana" && token?.mint === NATIVE_SOL_MINT && p.wallets.solana !== null;
  const max = !active || sendBal === null || waitsForFee ? null : fresh ? formatUnits(sendBal, active.decimals, active.decimals) : maxText(sendBal, active.decimals, isOwnCoin(active, send), ready?.quote.sourceGas?.cost, step?.scale);
  // The 25%, 50% and Max chips are for a balance to take a share of: with nothing held (0) they are not drawn.
  const percent = active && sendBal !== null && sendBal > 0n && p.wallets[signer] ? (part: bigint, of: bigint) => () => { box.clear(); p.onAmount(portionText(sendBal, active.decimals, part, of, step?.scale)); } : null;

  // Max sits on the From label row beside the balance, where there is a balance to take (the box's own clear first, so a pasted figure's note goes).
  const onMax = percent && max !== null ? () => { box.clear(); p.onAmount(max); } : undefined;

  const run = p.run ?? { kind: "idle" };
  const running = run.kind === "preparing" || run.kind === "signing" || run.kind === "recording";
  // The chains and tokens are being read (or read again): the pills and the route are drawn as placeholders and the button waits, so it never invites a connect that the list is about to change.
  const loading = (p.chains === null || p.tokens === null) && !p.loadFailed;
  const text = btn.kind === "ready" && ready ? `Bridge ${groupDigits(ready.amount)} ${fromSymbol}` : ctaText(btn);
  const label = loading ? "Loading…" : p.busy ? "Working…" : run.kind === "signing" ? signingLabel(run) : run.kind === "preparing" ? "Preparing steps…" : run.kind === "recording" ? "Sent. Adding it to your list…" : text;
  const onCta = () => {
    if (running || loading) return;
    // Both connect buttons open the one chooser (the bar's), listing only the kinds this route needs and does not have yet.
    const lane = connectFor(btn);
    if (lane) { const kinds = needed(send, receive).filter((l) => p.wallets[l] === null); window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { kinds: kinds.length > 0 ? kinds : [lane] } })); return; }
    if (btn.kind === "destination") return;
    pressed(btn, p.quote, { onAction: p.onAction, onBridge: p.onBridge, onReload: reloadSwitches, onAgain: p.onRetryQuote });
  };

  const other = chainOfSide(send.kind === "other" ? send : receive.kind === "other" ? receive : { kind: "solana" });
  const route = routeFor(other);
  const claimByHand = receive.kind === "other" && claimsByHand(receive.chain);
  // An EVM wallet bridging into Rome claims there itself, paid in the Rome chain's gas coin: the card says what that costs, and under the button when the wallet's balance on the chain is short.
  const claimWallet = receive.kind === "rome" && receive.chain !== null && recipient.kind === "mine" && recipient.lane === "evm" ? recipient.address : null;
  // A Rome chain's EVM receiver, the connected wallet or a link's address: the claim there is a fact of the route whoever receives, so the card keeps the 2 steps line and the claim row for both.
  const romeEvm = receive.kind === "rome" && receive.chain !== null && recipient.kind !== "none" && recipient.lane === "evm";
  // The worker will claim this deposit (from Ethereum, over the floor, a mapped token, an EVM recipient): the person makes no claim, so the card shows no claim row, no 2 steps line, no "then claim" and no short-gas line.
  // The quote says so once it is in. Until then (nothing typed, or a new quote loading) the card goes by the route: only an ETH deposit from Ethereum with the auto-claim switch on can be the worker's, so every other route is a claim by hand from the first look, and the line never waits for or flickers with the quote.
  const mayAutoClaim = send.kind === "other" && send.chain?.kind === "ethereum" && p.bridge.kind === "ready" && p.bridge.switches.autoClaimDeposits === true && active !== null && active.originNetwork === 0 && isChainCoin(active.originToken);
  const autoClaimed = romeEvm && (ready ? ready.quote.autoClaim === true : mayAutoClaim);
  const claimOn = claimByHand || (romeEvm && !autoClaimed);
  // Ethereum (or another chain) to a Solana wallet, with Receive on: nothing reaches the wallet by itself. After the proof wait the person comes back and signs Receive (one approval, the Solana fee from their wallet).
  const receiveByHand = send.kind === "other" && receive.kind === "solana" && p.bridge.kind === "ready" && p.bridge.switches.receive === true;
  const claimChain = receive.kind === "solana" ? null : receive.chain;
  const claimLine = ready?.quote.claimCost ?? null;
  const claimAmount = costText(claimLine, claimChain?.nativeDecimals, claimChain?.nativeSymbol);
  const romeHeld = useRomeBalance(claimWallet !== null && receive.kind === "rome" ? receive.chain : null, claimWallet);
  const claimShortLine = claimWallet !== null && !autoClaimed ? claimShort(romeHeld, claimLine, sideName(receive), claimAmount) : null;
  // A Rome destination that is a link's address (not the connected wallet) and has no contract: its owner claims there.
  const otherRome = receive.kind === "rome" && recipient.kind === "custom" ? recipient.address : null;
  const noCode = noCodeNote(useRomeCodeSize(otherRome !== null && receive.kind === "rome" ? receive.chain : null, otherRome), sideName(receive));
  // A link's address receives: whoever claims pays the claim, so no line says it comes from the sender's wallet.
  const linked = recipient.kind === "custom";
  const sendChain = chainOfSide(send);
  const networkAmount = costText(ready?.quote.sourceGas, sendChain?.nativeDecimals, sendChain?.nativeSymbol);
  const eta = aboutText(ready?.quote.etaSeconds ?? etaOf(other, p.direction));
  // A send out to a chain the person claims on by hand is two steps: the line above the button says so, with the time the chain takes.
  const twoSteps = (claimOn || receiveByHand) && !loading && btn.kind !== "closed" ? `2 steps · send now, claim on ${sideName(receive)}${eta ? ` in ${eta}` : ""}` : null;
  const fee = feeShown({ ready: ready !== null, fee: ready?.quote.fee }, p.bridge.kind === "ready" && p.bridge.switches.fee === true);
  const firstTime = oneTimeCount(ready?.quote.steps ?? null);
  const youReceive = (
    <>
      {`${groupDigits(arriving ?? ready?.amount ?? shown ?? "—")} ${toSymbol}${recipient.kind === "none" ? "" : " to "}`}
      {recipient.kind !== "none" && <span className="mono">{shortAddress(recipient.address)}</span>}
    </>
  );
  // A token with no path into Solana yet cannot go there: with Solana as the destination the card says to bridge it to a Rome chain first, and one button switches the destination
  // (to the one Rome chain or the chosen one, or opens the choice when the list has several and none is chosen).
  const romeName = romeLabel(p.chains, p.romeId);
  const chosen = romeChosen(p.chains, p.romeId);
  const manyRome = romeChainsOf(p.chains).length > 1;
  const toRomeFirst = Boolean(fresh) && receive.kind === "solana";
  // A token that already has a copy on a Rome chain (the Rome chains' lists have it by where it was born) can be made bridgeable from the Add a token page: asked only while this card is up.
  const foreignSpl = p.bridge.kind === "ready" && p.bridge.switches.foreignSpl === true;
  const copy = useRomeCopy(toRomeFirst && foreignSpl && p.signers !== undefined, fresh ? (fresh.origin ?? { network: fresh.chain.networkId, token: fresh.found.address }) : { network: 0, token: "" }, copyChains(p.chains, p.romeId));
  const goToRome = () => { if (manyRome && !chosen) { setForRome(true); setPicking("receive"); } else p.onRomeSide("rome"); };
  const pickerSide = picking === "send" ? send : receive;

  return (
    <>
      <section className="sg-card" aria-label="Bridge form">
        <div className="sg-head">
          <div className="sg-head-text">
            <span className="sg-eyebrow">Solana ↔ AggLayer · Enabled by <b>Rome</b></span>
            <h1 className="sg-title">Bridge.</h1>
          </div>
          {/* The clock is the way to Activity only while a transfer is under way: it then carries how many (the Activity tab is in the bar otherwise). */}
          {pendingCount > 0 && <button type="button" className="sg-icon-btn pending" aria-label={`Your transfers, ${pendingCount} under way`} onClick={() => p.onTab("activity")}><ClockIcon size={16} /><span className="n">{pendingCount}</span></button>}
        </div>

        <SideBox
          swap={swap}
          role="from" label="From" symbol={fromSymbol} logo={fresh ? undefined : token?.logo} chainName={sideName(send)} badge={badgeOf(send)} top={top("send")} look={sendLook} loading={loading}
          onPick={() => setPicking("send")}
          amount={<AmountInput value={p.amount} invalid={problemText !== null} onPaste={box.onPaste} onChange={box.onChange} />}
          below={<>
            {problem && <p className="sg-problem" role="alert">{problem}</p>}
            {amountCheck.kind === "over" && max !== null && sendBal !== null && sendBal > 0n && <p className="sg-usemax"><button type="button" className="sg-ilink" onClick={() => { box.clear(); p.onAmount(max); }}>Use max</button></p>}
            {box.note && <p className="sg-step-note" role="status">{box.note}</p>}
            {percent && (
              <div className="sg-pcts">
                <button type="button" className="sg-pct" onClick={percent(1n, 4n)}>25%</button>
                <button type="button" className="sg-pct" onClick={percent(1n, 2n)}>50%</button>
              </div>
            )}
          </>}
        />

        <div className="sg-flip"><button type="button" aria-label="Switch direction" disabled={p.exitOnly === true} style={{ "--turn": `${turns * 180}deg` } as CSSProperties} onClick={() => { setTurns((n) => n + 1); setSwap((n) => (n === 1 ? 2 : 1)); p.onDirection(p.direction === "toRome" ? "fromRome" : "toRome"); }}><SwapIcon /></button></div>

        <SideBox
          swap={swap}
          role="to" label="To" symbol={toSymbol} logo={fresh ? undefined : token?.logo} chainName={sideName(receive)} badge={badgeOf(receive)} top={top("receive")} look={receiveLook} loading={loading}
          onPick={() => setPicking("receive")}
          amount={<AmountFigure text={shown} shown={Boolean(shown)} />}
        />

        {recipient.kind === "custom" && <LinkedRecipient lane={recipient.lane} address={recipient.address} connected={p.wallets[recipient.lane] !== null} onUseMine={p.onUseMyWallet} />}

        {route ? <RouteRow route={route} /> : p.chains === null && !p.loadFailed && <RouteWait />}

        {p.loadFailed && <ErrorNote view={buildView("D4", {}, [])} onRetry={p.onRetryLoad} />}
        {p.quote.kind === "error" && (btn.kind === "unavailable" && btn.text === p.quote.view.message ? (p.quote.view.details ? <p className="sg-step-note"><DetailsLine text={p.quote.view.details} /></p> : null) : <ErrorNote view={p.quote.view} onRetry={btn.kind === "again" && p.quote.view.retry === "manual" ? undefined : p.onRetryQuote} />)}
        {ready && ready.quote.steps === null && ready.quote.unavailable?.steps && btn.kind === "unavailable" && <ErrorNote view={noStepsView(ready.quote, active?.symbol ?? null)} className="sg-note" role="status" onRetry={p.onRetryQuote}><StopLink stop={ready.quote.stop} solana={solana} /></ErrorNote>}
        {p.error && <ErrorNote view={p.errorView} fallback={p.error} />}
        {run.kind === "failed" && (
          <ErrorNote view={run.view} fallback={run.message} onRetry={run.sent ? undefined : onCta} handles={["open-activity"]} onAction={(a) => { if (a === "open-activity") p.onTab("activity"); }}>
            {run.link && <> <a href={run.link} target="_blank" rel="noopener noreferrer" aria-label="Open your send in the explorer">View send ↗</a></>}
          </ErrorNote>
        )}
        {run.kind === "signing" && slowNote(run) && <div className="sg-note" role="status">{slowNote(run)}</div>}
        {toRomeFirst ? (
          <RomeFirstActions romeName={romeName} copy={copy} onBridge={goToRome} onMake={() => { if (copy) p.onMakeBridgeable?.(copy); }} />
        ) : (
          <>
            {twoSteps && <p className="sg-steps-line">{twoSteps}</p>}
            <button type="button" className="sg-cta" disabled={btn.disabled || p.busy || running || loading} aria-busy={running || loading || undefined} onClick={onCta}>{label}</button>
          </>
        )}
        {claimShortLine && <p className="sg-step-note" role="status">{claimShortLine}</p>}
        {noCode && !autoClaimed && <p className="sg-step-note" role="status">{noCode}</p>}
      </section>

      <div className="sg-under">
        <span>{summaryLine(fee, eta, ready !== null && claimOn, ready !== null && receiveByHand)}</span>
        <button type="button" className="more" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? <>Hide <ChevronUp /></> : <>Details <ChevronDown size={11} /></>}</button>
      </div>
      {details && (
        <dl className="sg-facts" aria-label="Details">
          {fee !== null && <div><dt>Bridge fee</dt><dd>{fee}</dd></div>}
          <div><dt>Network fee</dt><dd className="txt">{signer === "solana" ? "Solana fee, from your wallet" : networkAmount ? `${networkAmount}, from your wallet` : ready?.quote.unavailable?.sourceGas ? "Not known" : "From your wallet"}</dd></div>
          {firstTime > 0 && <div><dt>First time with {fromSymbol}</dt><dd className="txt">{firstTime} one-time signature{firstTime === 1 ? "" : "s"}</dd></div>}
          {claimOn && <div><dt>Claim on {sideName(receive)}</dt><dd className="txt">{linked ? BY_RECEIVER : claimAmount ? `${claimAmount}, from your wallet` : "From your wallet"}</dd></div>}
          {receiveByHand && <div><dt>Claim on {sideName(receive)}</dt><dd className="txt">{linked ? BY_RECEIVER : "One approval, Solana fee from your wallet"}</dd></div>}
          <div><dt>You get</dt><dd className="accent">{youReceive}</dd></div>
        </dl>
      )}
      <p className="sg-trust"><i aria-hidden="true">✦</i> You sign in your own wallet. Transfers settle through the AggLayer.</p>

      {picking && (
        <TokenPicker
          title={picking === "send" ? "Send from." : "Send to."} screens={messagesScreensOn(p.bridge)} side={pickerSide} romeSide={p.romeSide} onRomeSide={p.onRomeSide} romeId={p.romeId} onRomeChain={p.onRomeChain} closeOnRome={forRome}
          chains={p.chains} onOther={p.onOther} tokens={p.tokens} mint={fresh ? null : token?.mint ?? null} onMint={p.onMint}
          solana={solana} wallets={p.wallets} walletNames={names} ownSol={p.ownSol ?? null} ethereumChainId={p.ethereumChainId} walletChainId={p.evmChainId} listWallets={p.listWallets}
          details={detailsOn(p.bridge)} listingClosed={listingClosed(p.bridge)} pickerLayout={pickerLayoutOn(p.bridge)} listPaging={listPagingOn(p.bridge)}
          onUseNew={(found, chain, origin) => p.onPasted?.({ found, chain, origin })}
          onAddToken={() => { setPicking(null); setForRome(false); p.onTab("add"); }} onClose={() => { setPicking(null); setForRome(false); }}
        />
      )}
    </>
  );
}
