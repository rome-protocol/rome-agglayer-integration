import { useEffect, useState, type FormEvent } from "react";
import type { ChainView } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { contractCheck, dataCheck, defaultFrom, destinationsOf, endsOf, SAY, senderOf, walletFor, WALLET_WORDS, type End, type WalletKind } from "../messages/sendModel";
import { byteCount, fromHex, textToData } from "../messages/messageText";
import { useMessageSender } from "../messages/useSend";
import type { StepSigners } from "../steps/run";
import { signingLabel, slowNote } from "../steps/stepText";
import { ErrorNote } from "./ErrorNote";
import { EndField } from "./EndField";
import type { EndEntry } from "./EndChoice";
import { chainRefOf, shortAddress } from "./model";
import "./messageSend.css";

export interface SendFormProps {
  chains: ChainView[] | null;
  /** The network ids the form may offer besides Rome (the networks setting). None: the form does not show. */
  networks: readonly number[] | undefined;
  wallets: Wallets;
  /** The connected wallets' names, as the wallet bar shows them: the small line of the From entry that uses that kind (redesign only). */
  walletNames?: Record<WalletKind, string | null> | undefined;
  signers: StepSigners | undefined;
  /** The Solana-wallet switch (messagesSolanaWallet): with it on, a Solana wallet may send out of Rome; with the redesign, it is what opens the Solana entry. */
  solana: boolean;
  /** A message was sent: the page reads its lists again. */
  onSent: () => void;
  /** The redesign is on (messagesScreens): the form is a tab of its own, with no heading, and the line after a send links to the Sent tab. */
  screens?: boolean | undefined;
  /** Opens the Sent tab (the link in "Sent. It shows in your messages."). */
  onOpenSent?: (() => void) | undefined;
}

/**
 * An entry of the redesign's From or To. From: the small line is the connected wallet's name, or "EVM wallets" / "Solana wallets" while none of that kind is connected, so the entry says which wallet signs. To: no line, except that a Solana entry
 * names its Rome chain when there are several (picking it fixes the Rome chain of the send).
 */
function entryOf(e: End, o: { from: boolean; wallets: Wallets; names: Record<WalletKind, string | null>; several: boolean }): EndEntry {
  const rome = e.wallet === "solana" && o.several ? e.chain.name : null;
  const wallet = o.from ? (o.wallets[e.wallet] !== null ? o.names[e.wallet] : null) ?? WALLET_WORDS[e.wallet] : null;
  const sub = [wallet, rome].filter((x): x is string => x !== null).join(" · ");
  return { key: e.key, name: e.name, chain: e.wallet === "solana" ? { kind: "solana", name: "Solana" } : chainRefOf(e.chain), ...(sub !== "" && { sub }), ...(e.closed && { closed: true }) };
}

const connect = (lane?: WalletKind): void => { window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: lane ? { lane } : {} })); };

/** The Send message form: From, To, Contract and Message, and the button. Zero value only. */
export function SendForm({ chains, networks, wallets, walletNames, signers, solana, onSent, screens = false, onOpenSent }: SendFormProps) {
  // The entries: the chains the form offers; with the redesign also Solana (one for each Rome chain), which is closed until the Solana-wallet switch is on.
  const ends = screens ? endsOf(chains, networks, solana) : endsOf(chains, networks, false).filter((e) => e.wallet === "evm");
  const [fromKey, setFromKey] = useState<string | null>(null);
  const [toKey, setToKey] = useState<string | null>(null);
  const [contract, setContract] = useState("");
  const [data, setData] = useState("");
  // The redesign's Message field is text, sent as its UTF-8 bytes; the link turns it into the raw field (the old one) and back.
  const [raw, setRaw] = useState(false);
  const sender = useMessageSender({ signers, wallets, chains }, onSent);
  const { state } = sender;
  // A send that has landed empties the Message, so one more click cannot send the same message again (the Bridge empties its amount the same way). The button waits for a message to be typed.
  const landed = state.kind === "sent" || (state.kind === "failed" && state.sent);
  useEffect(() => { if (landed) setData(""); }, [landed]);
  // The person's pick is kept; until they pick, From is the first entry the connected wallets can send from (redesign) or the first chain that is not Rome (as it always was).
  const from = ends.find((e) => e.key === fromKey && !e.closed) ?? (screens ? defaultFrom(ends, wallets) : ends.find((e) => e.chain.kind !== "rome") ?? ends[0]);
  const tos = destinationsOf(ends, from);
  const to = tos.find((e) => e.key === toKey && !e.closed) ?? tos.find((e) => !e.closed);
  if (!from || !to) return null;
  // The redesign: the From entry decides the wallet. As it was: an EVM wallet whenever one is connected.
  const who: { wallet: string; solana: boolean } | { need: WalletKind | "any" } = screens ? walletFor(from, wallets) : senderOf(wallets, from.chain.kind === "rome", solana);
  const typed = contract.trim() === "" ? null : contractCheck(contract);
  const textual = screens && !raw;
  const bytes = data.trim() === "" ? null : dataCheck(data, textual ? "text" : "bytes");
  const wrongContract = typed === "bad" ? SAY.badContract : typed === "zero" ? SAY.zero : null;
  const wrongData = bytes === "bad" ? SAY.badData : bytes === "big" ? SAY.tooBig : null;
  const ready = typed === "ok" && bytes === "ok";
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); if (!sender.busy && state.kind !== "idle") sender.reset(); };
  const label = state.kind === "preparing" ? "Getting your step ready…" : state.kind === "signing" ? signingLabel(state) : state.kind === "recording" ? "Sent. Adding it to your messages…" : "need" in who ? (who.need === "evm" ? "Connect an EVM wallet" : who.need === "solana" ? "Connect a Solana wallet" : "Connect a wallet") : "Send message";
  const go = () => {
    if (sender.busy) return;
    if ("need" in who) return connect(who.need === "any" ? undefined : who.need);
    if (!ready || !signers) return;
    sender.start({ wallet: who.wallet, solana: who.solana, from: { networkId: from.chain.networkId, name: from.chain.name }, to: { networkId: to.chain.networkId, name: to.chain.name }, contract: contract.trim(), data: textual ? textToData(data) : data.trim() });
  };
  const submit = (e: FormEvent) => { e.preventDefault(); go(); };
  const pickFrom = (key: string) => { setFromKey(key); setToKey(null); };
  const many = ends.filter((e) => e.wallet === "solana").length > 1;
  const names = walletNames ?? { evm: null, solana: null };
  // Raw bytes carry what was typed over as its hex, so nothing is lost; back to text only when the bytes are valid UTF-8 (an empty field always is).
  const asText = data.trim() === "" ? "" : fromHex(data);
  const toRaw = () => { edit(setRaw)(true); edit(setData)(data === "" ? "" : textToData(data)); };
  // A pasted whole-byte 0x value in the text field is offered as bytes; the text is sent as its characters until the link is clicked.
  const looksRaw = !raw && /^0x([0-9a-fA-F]{2})+$/.test(data.trim());
  const toText = () => { if (asText === null) return; edit(setRaw)(false); edit(setData)(asText); };
  return (
    <section className="sg-sec" aria-label="Send a message">
      {!screens && <div className="sg-sechead"><h2>Send a message</h2></div>}
      <form className="sg-msg-send" onSubmit={submit}>
        <div className="sg-msg-ends">
          {screens ? (
            <>
              <EndField label="From" title="Message from." entries={ends.map((e) => entryOf(e, { from: true, wallets, names, several: many }))} picked={from.key} disabled={sender.busy} onPick={edit(pickFrom)} />
              <EndField label="To" title="Message to." entries={tos.map((e) => entryOf(e, { from: false, wallets, names, several: many }))} picked={to.key} disabled={sender.busy} onPick={edit(setToKey)} />
            </>
          ) : (
            <>
              <label className="sg-msg-field"><span className="sg-mono-label">From</span>
                <select value={from.key} disabled={sender.busy} onChange={(e) => edit(pickFrom)(e.target.value)}>{ends.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</select>
              </label>
              <label className="sg-msg-field"><span className="sg-mono-label">To</span>
                <select value={to.key} disabled={sender.busy} onChange={(e) => edit(setToKey)(e.target.value)}>{tos.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</select>
              </label>
            </>
          )}
        </div>
        <label className="sg-msg-field"><span className="sg-mono-label">Contract</span>
          <input className="mono" value={contract} placeholder="0x…" autoComplete="off" spellCheck={false} readOnly={sender.busy} aria-invalid={wrongContract !== null || undefined} onChange={(e) => edit(setContract)(e.target.value)} />
          <span className="sg-sub">{to.wallet === "solana" ? SAY.contractHelpSolana(to.chain.name) : SAY.contractHelp(to.name)}</span>
        </label>
        {wrongContract && <p className="sg-row-err" role="alert">{wrongContract}</p>}
        {screens ? (
          <div className="sg-msg-field">
            <div className="sg-msg-labelrow">
              <label className="sg-mono-label" htmlFor="sg-msg-data">Message</label>
              <button type="button" className="sg-ilink" disabled={sender.busy || (raw && asText === null)} onClick={raw ? toText : toRaw}>{raw ? SAY.toText : SAY.toRaw}</button>
            </div>
            <textarea id="sg-msg-data" className={raw ? "mono" : undefined} rows={4} value={data} placeholder={raw ? "0x…" : SAY.textPlaceholder} autoComplete="off" spellCheck={!raw} readOnly={sender.busy} aria-invalid={wrongData !== null || undefined} onChange={(e) => edit(setData)(e.target.value)} />
            <span className="sg-sub">{raw ? SAY.dataHelp : SAY.bytesOf(byteCount(data))}</span>
            {looksRaw && <span className="sg-sub">{SAY.hexHint} <button type="button" className="sg-ilink" disabled={sender.busy} onClick={() => edit(setRaw)(true)}>{SAY.hexToRaw}</button></span>}
          </div>
        ) : (
          <label className="sg-msg-field"><span className="sg-mono-label">Message</span>
            <textarea className="mono" rows={4} value={data} placeholder="0x…" autoComplete="off" spellCheck={false} readOnly={sender.busy} aria-invalid={wrongData !== null || undefined} onChange={(e) => edit(setData)(e.target.value)} />
            <span className="sg-sub">{SAY.dataHelp}</span>
          </label>
        )}
        {wrongData && <p className="sg-row-err" role="alert">{wrongData}</p>}
        {screens
          ? <p className="sg-sub sg-msg-by" role="status">{"need" in who ? (who.need === "solana" ? SAY.needsSolana : SAY.needsEvm(from.name)) : SAY.sentBy(shortAddress(who.wallet))}</p>
          : "need" in who && wallets.solana !== null && <p className="sg-sub">{SAY.needsEvm(from.name)}</p>}
        {state.kind === "signing" && slowNote(state) && <p className="sg-sub" role="status">{slowNote(state)}</p>}
        {sender.note && <p className="sg-sub" role="status">{sender.note}</p>}
        <button type="submit" className="sg-cta" disabled={sender.busy || (!("need" in who) && !ready)} aria-busy={sender.busy || undefined}>{label}</button>
        {state.kind === "failed" && <ErrorNote view={state.view} fallback={state.message} className="sg-row-err" onRetry={state.sent ? undefined : go}>{state.link && <> <a className="sg-ilink" href={state.link} target="_blank" rel="noreferrer">View transaction</a></>}</ErrorNote>}
        {state.kind === "sent" && (
          <p className="sg-sub" role="status">{state.recorded ? (screens && onOpenSent ? <>Sent. It shows in <button type="button" className="sg-ilink" onClick={onOpenSent}>your messages</button>.</> : SAY.sent) : SAY.sentOnly}{state.link && <> <a className="sg-ilink" href={state.link} target="_blank" rel="noreferrer">View transaction</a></>}</p>
        )}
      </form>
    </section>
  );
}
