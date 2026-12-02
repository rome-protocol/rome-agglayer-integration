import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { ChainView } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import { claimKind, sentWord } from "../claim/model";
import type { ClaimControl } from "../claim/control";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import type { MessageView } from "../messages/api";
import { asTransfer, groupMessages, isContract, messageView, walletsOf } from "../messages/model";
import { previewOf } from "../messages/messageText";
import { useMessageList, type MessageList } from "../messages/useMessages";
import { useClaimableMessages, type ClaimableMessages } from "../messages/useClaimableMessages";
import { useSolanaClaims } from "../messages/useSend";
import { offered, type WalletKind } from "../messages/sendModel";
import { ASK_MAX, chainsSeen, toAsk, type SeenChain } from "../messages/contractModel";
import { useContractFacts } from "../messages/useContractFacts";
import type { StepSigners } from "../steps/run";
import { countLabel } from "../history/counts";
import { statusTone, shortAddress } from "./model";
import { statusWord } from "../status/model";
import { ActButton, ClickLine, RouteTwo } from "./Lists";
import { PageHead } from "./Parts";
import { SendForm } from "./MessageSendForm";
import { MESSAGE_PANEL_ID, MessageTabs, tabDomId, type MessageTab } from "./MessageTabs";
import { ContractCard } from "./ContractCard";

/** The API reference the API serves while messages are on (it answers 404 when they are off). */
const API_REFERENCE = "/v1/messages/openapi.yaml";
/** The SDK tag that carries the messages entry. */
const SDK = "github:rome-protocol/rome-sdk-ts#v0.7.0";

export interface MessagesPageProps {
  chains: ChainView[] | null;
  wallets: Wallets;
  /** The claim button's state and click: the same one the Claim tab uses. Left out, the rows have no button. */
  claims?: ClaimControl | undefined;
  /** The page's signers. They sign the send form's steps and a Solana wallet's claim. Left out, the page has neither the form nor that claim. */
  signers?: StepSigners | undefined;
  /** The Solana-wallet switch (messagesSolanaWallet): with it on, a Solana wallet sends out of Rome and claims into Rome. Left out, messages are offered to EVM wallets only. */
  solana?: boolean | undefined;
  /** The network ids the send form may offer besides Rome (the deploy's networks setting). Left out or empty, the page has no form: a chain is offered only after its message test has passed. */
  networks?: readonly number[] | undefined;
  /** The redesign is on (the switches' messagesScreens): the Send, Sent and Look up tabs, the chain pickers and the plain-text message field. Left out, the page is as it was. */
  screens?: boolean | undefined;
  /** The connected wallets' names, as the wallet bar shows them: the small line of a From entry (the redesign). Left out, the entries say "EVM wallets" and "Solana wallets". */
  walletNames?: Record<WalletKind, string | null> | undefined;
  /** The messages the connected wallets sent that are ready to claim, read once by the app for this page and the Claim tab. Left out (with `screens`), the page reads them itself. */
  readyMessages?: ClaimableMessages | undefined;
  /** A claim signed on this page moved a message on: the app reads the ready messages again (they are its read, not the page's). Left out, nothing is told. */
  onReadyMoved?: (() => void) | undefined;
}

/** The redesign is on: a row names who the message is for and what it says, and the lists carry their counts. */
const Screens = createContext(false);

/** The Claim button's state for a Solana wallet, given only where the Solana-wallet switch is on. */
const SolanaClaims = createContext<ClaimControl | undefined>(undefined);

const SEND_LEDE = "Send a message to a contract on another chain.";
const LEDE = "See the messages you sent, look up the messages sent from or to a contract, and claim them.";

const connect = (): void => { window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: {} })); };

/** One message: what it is, the way it goes, where it stands and, when it is ready, the button that claims it. */
function MessageRow({ m, chains, wallets, claims: evmClaims, onMoved }: { m: MessageView; chains: ChainView[] | null; wallets: Wallets; claims: ClaimControl | undefined; onMoved: () => void }) {
  const t = asTransfer(m, chains);
  // A Solana wallet claims into Rome only where the Solana-wallet switch is on (the page then gives its claims); every other claim is an EVM wallet's.
  const solClaims = useContext(SolanaClaims);
  const bySolana = solClaims !== undefined && wallets.evm === null && wallets.solana !== null && t.direction === "in";
  const claims = bySolana ? solClaims : evmClaims;
  const ui = claims?.uiOf(m.id);
  // A claim signed here (and, later, shown by the record) moves the message on: the page reads its lists again.
  const step = ui?.kind === "done" ? `done ${ui.track ?? ""}` : "";
  useEffect(() => { if (step) onMoved(); }, [step]);
  const kind = claimKind(t, chains, false, wallets.evm) === "claim" ? "claim" : null;
  const to = m.destination.name;
  // A Solana wallet claims only on the Rome chain, and only where its switch is on: anywhere else the claim is signed by an EVM wallet.
  const needsEvm = kind === "claim" && wallets.evm === null && wallets.solana !== null && !bySolana;
  const sent = ui ? sentWord(t, ui) : null;
  const tone = sent ? "good" : statusTone(t);
  // The redesign: who the message is for, and what it says (its text, or how many bytes) in place of the hash of its data.
  const screens = useContext(Screens);
  const said = screens ? previewOf(m.data) : null;
  const forAddress = shortAddress(m.receiver);
  return (
    <li>
      <div className="sg-lrow top two claim">
        <span className="l1"><span className="sg-amt">{screens ? `A message to ${forAddress}` : "A message"}</span><span className={`sg-status${tone ? ` ${tone}` : ""}`}>{sent ?? statusWord(t)}</span></span>
        <RouteTwo t={t} chains={chains} />
        {claims && kind && !needsEvm && <span className="sg-actcell"><ActButton label={`Claim on ${to}`} short="Claim" claims={claims} id={m.id} onClick={() => claims.run(t, "claim")} /></span>}
        <span className="more">
          {screens ? said !== null && <span className="sg-sub sg-mtext">{said}</span> : <span className="sg-sub">Data {shortAddress(m.dataHash)}</span>}
          {needsEvm && <span className="sg-sub">Claim on {to} needs an EVM wallet.</span>}
          {claims && kind && <ClickLine claims={claims} id={m.id} say={(v) => messageView(v, { valueIntoRome: t.direction === "in" && /[1-9]/.test(m.value) })} onRetry={() => { if (!claims.busy) claims.run(t, "claim"); }} />}
        </span>
      </div>
    </li>
  );
}

/** A list of messages, or why there is none: loading, could not be read, or nothing yet. */
function Messages({ title, list, none, chains, wallets, claims, onMoved, counted = false }: { title: string; list: MessageList; none: ReactNode; /** The redesign: the heading carries how many rows the list holds ("20+" when it goes on). */ counted?: boolean; chains: ChainView[] | null; wallets: Wallets; claims: ClaimControl | undefined; onMoved: () => void }) {
  let body: ReactNode = null;
  if (list.kind === "loading") body = <p className="sg-sub" role="status">Loading…</p>;
  else if (list.kind === "failed") body = <p className="sg-sub" role="alert">The messages could not be read. <button type="button" className="sg-ilink" onClick={list.retry}>Try again</button></p>;
  else if (list.kind === "idle" || (list.kind === "ready" && list.items.length === 0)) body = <p className="sg-sub">{none}</p>;
  else if (list.kind === "ready") {
    body = (
      <>
        <ul className="sg-rows">{list.items.map((m) => <MessageRow key={m.id} m={m} chains={chains} wallets={wallets} claims={claims} onMoved={onMoved} />)}</ul>
        {list.more && (
          <div className="sg-more">
            {list.pageFailed && <p className="sg-rt-line bad" role="alert">The messages could not be read.</p>}
            <button type="button" className="sg-ghost wide" disabled={list.paging} aria-busy={list.paging || undefined} onClick={list.more}>{list.paging ? "Loading…" : list.pageFailed ? "Try again" : "Show more"}</button>
          </div>
        )}
      </>
    );
  }
  return (
    <section className="sg-sec" aria-label={title}>
      <div className="sg-sechead"><h2>{title}{counted && list.kind === "ready" && countLabel(list.items.length, list.more !== null) !== null && <b>{countLabel(list.items.length, list.more !== null)}</b>}</h2></div>
      {body}
    </section>
  );
}

/** The Look up a contract box: the messages sent from the contract and to it. */
function Lookup({ chains, wallets, claims, reload, onMoved, counted = false, networks }: { chains: ChainView[] | null; wallets: Wallets; claims: ClaimControl | undefined; reload: number; onMoved: () => void; counted?: boolean; networks?: readonly number[] | undefined }) {
  const [text, setText] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const addresses = address ? [address] : [];
  const from = useMessageList("sender", addresses, reload);
  const to = useMessageList("receiver", addresses, reload);
  // The redesign's contract card: the chains the address was seen on (or, with none, the chains the form offers) and what each chain's own code says.
  const read = from.kind === "ready" && to.kind === "ready";
  const seen = read ? chainsSeen(from.items, to.items) : [];
  const offeredAt: SeenChain[] = offered(chains, networks).map((c) => ({ networkId: c.networkId, name: c.name })).slice(0, ASK_MAX);
  const cardRows = read ? (seen.length > 0 ? seen : offeredAt) : [];
  const facts = useContractFacts(address, read ? toAsk(seen, offeredAt.map((c) => c.networkId)) : [], counted);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const a = text.trim();
    setBad(!isContract(a));
    setAddress(isContract(a) ? a : null);
  };
  return (
    <section className="sg-sec" aria-label="Look up a contract">
      <div className="sg-sechead"><h2>Look up a contract</h2></div>
      <p className="sg-sub">Enter a contract address to see the messages sent from it and to it.</p>
      <form className="sg-msg-look" onSubmit={submit}>
        <label className="sg-search">
          <input className="mono" value={text} placeholder="0x…" aria-label="Contract address" aria-invalid={bad || undefined} autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="sg-ghost">Look up</button>
      </form>
      {bad && <p className="sg-row-err" role="alert">That is not a contract address.</p>}
      {address && (
        <>
          {counted && <ContractCard address={address} chains={chains} rows={cardRows} from={from.kind === "ready" ? from.items : null} to={to.kind === "ready" ? to.items : null} more={{ from: from.kind === "ready" && from.more !== null, to: to.kind === "ready" && to.more !== null }} facts={facts} now={Date.now()} />}
          <Messages title="Sent from it" list={from} none="No messages." chains={chains} wallets={wallets} claims={claims} onMoved={onMoved} counted={counted} />
          <Messages title="Sent to it" list={to} none="No messages." chains={chains} wallets={wallets} claims={claims} onMoved={onMoved} counted={counted} />
        </>
      )}
    </section>
  );
}

/** What a developer needs to build with messages: the API reference, what the SDK has today, and the install line. */
function Build() {
  return (
    <section className="sg-empty-card" aria-label="Build with messages">
      <h2>Build with messages</h2>
      <p>Your contracts can send messages through the bridge and handle the ones sent to them. The API lists them, builds the send and hands you the claim. It never signs.</p>
      <p><a className="sg-ilink" href={API_REFERENCE} target="_blank" rel="noreferrer">API reference</a></p>
      <p>The SDK has the on-chain helpers and the API client in v0.7.0.</p>
      <p><code className="sg-msg-code">npm install {SDK} viem @solana/web3.js @solana/spl-token</code></p>
    </section>
  );
}

/** The Messages page as it was (the redesign's switch off): the messages sent from the connected wallet with Claim, a lookup for a contract, the send form and the developer block. */
function MessagesAsWas({ chains, wallets, claims, signers, solana = false, networks }: MessagesPageProps) {
  const mine = walletsOf(wallets);
  // Each claim made here that moves on reads the lists again, and so does a message sent here.
  const [reload, setReload] = useState(0);
  const onMoved = () => setReload((n) => n + 1);
  const solanaClaims = useSolanaClaims({ signers, wallets, chains });
  const sent = useMessageList("sender", mine, reload);
  // The form shows when there are signers and at least one chain besides Rome that the deploy offers.
  const canSend = signers !== undefined && offered(chains, networks).some((c) => c.kind !== "rome");
  const none = mine.length === 0
    ? <>Connect a wallet to see the messages sent from it. <button type="button" className="sg-ilink" onClick={connect}>Connect a wallet</button></>
    : <>No messages yet.<br />Messages sent from this wallet show here.</>;
  return (
    <SolanaClaims.Provider value={solana && signers ? solanaClaims : undefined}>
      <section className="sg-card wide sg-msg" aria-label="Messages">
        <PageHead title="Messages" lede={`${SEND_LEDE} ${LEDE}`} />
        <Messages title="Sent from this wallet" list={sent} none={none} chains={chains} wallets={wallets} claims={claims} onMoved={onMoved} />
        <p className="sg-sub">Anyone can claim a message. Whoever claims pays the fee.</p>
        <Lookup chains={chains} wallets={wallets} claims={claims} reload={reload} onMoved={onMoved} />
        {canSend && signers && <SendForm chains={chains} networks={networks} wallets={wallets} signers={signers} solana={solana} onSent={onMoved} />}
        <Build />
      </section>
    </SolanaClaims.Provider>
  );
}

/** The developer block of the redesign: one line at the foot of the card, "Building with messages?" and the API reference, with the rest of the block (the same words) folded under it. */
function BuildFold() {
  const [open, setOpen] = useState(false);
  return (
    <section className="sg-build" aria-label="Build with messages">
      <p className="sg-build-line">
        <button type="button" className="sg-ilink" aria-expanded={open} aria-controls="sg-build-more" onClick={() => setOpen((v) => !v)}>Building with messages?</button>
        <a className="sg-ilink" href={API_REFERENCE} target="_blank" rel="noreferrer">API reference</a>
      </p>
      {open && (
        <div id="sg-build-more" className="sg-build-more">
          <p>Your contracts can send messages through the bridge and handle the ones sent to them. The API lists them, builds the send and hands you the claim. It never signs.</p>
          <p>The SDK has the on-chain helpers and the API client in v0.7.0.</p>
          <p><code className="sg-msg-code">npm install {SDK} viem @solana/web3.js @solana/spl-token</code></p>
        </div>
      )}
    </section>
  );
}

/** One group of the Sent tab: its heading with the count, and its rows. */
function Group({ title, count, rows, chains, wallets, claims, onMoved, aside }: { title: string; count: string | null; rows: MessageView[]; chains: ChainView[] | null; wallets: Wallets; claims: ClaimControl | undefined; onMoved: () => void; aside?: ReactNode }) {
  return (
    <section className="sg-sec" aria-label={title}>
      <div className="sg-sechead"><h2>{title}{count !== null && <b>{count}</b>}</h2>{aside}</div>
      {rows.length > 0 && <ul className="sg-rows">{rows.map((m) => <MessageRow key={m.id} m={m} chains={chains} wallets={wallets} claims={claims} onMoved={onMoved} />)}</ul>}
    </section>
  );
}

/** The Sent tab: Ready to claim (its own read, so an old ready message is never cut off), On the way, and Arrived, folded. */
function SentTab({ list, ready, none, chains, wallets, claims, onMoved }: { list: MessageList; ready: ClaimableMessages; none: ReactNode; chains: ChainView[] | null; wallets: Wallets; claims: ClaimControl | undefined; onMoved: () => void }) {
  const [arrivedOpen, setArrivedOpen] = useState(false);
  if (list.kind === "idle") return <p className="sg-sub">{none}</p>;
  if (list.kind === "loading") return <p className="sg-sub" role="status">Loading…</p>;
  if (list.kind === "failed") return <p className="sg-sub" role="alert">The messages could not be read. <button type="button" className="sg-ilink" onClick={list.retry}>Try again</button></p>;
  const g = groupMessages(list.items, ready.kind === "ready" ? ready.items : []);
  const goes = list.more !== null;
  const common = { chains, wallets, claims, onMoved };
  return (
    <>
      {g.ready.length > 0 && <Group title="Ready to claim" count={countLabel(g.ready.length, ready.kind === "ready" && ready.more)} rows={g.ready} {...common} />}
      {g.onTheWay.length > 0 && <Group title="On the way" count={countLabel(g.onTheWay.length, goes)} rows={g.onTheWay} {...common} />}
      {g.arrived.length > 0 && (
        <Group title="Arrived" count={countLabel(g.arrived.length, goes)} rows={arrivedOpen ? g.arrived : []} {...common}
          aside={<button type="button" className="sg-ghost" aria-expanded={arrivedOpen} onClick={() => setArrivedOpen((v) => !v)}>{arrivedOpen ? "Hide arrived" : `Show ${countLabel(g.arrived.length, goes)} arrived`}</button>} />
      )}
      {g.ready.length + g.onTheWay.length + g.arrived.length === 0 && <p className="sg-sub">{none}</p>}
      {list.more && (
        <div className="sg-more">
          {list.pageFailed && <p className="sg-rt-line bad" role="alert">The messages could not be read.</p>}
          <button type="button" className="sg-ghost wide" disabled={list.paging} aria-busy={list.paging || undefined} onClick={list.more}>{list.paging ? "Loading…" : list.pageFailed ? "Try again" : "Show more"}</button>
        </div>
      )}
      <p className="sg-sub">Anyone can claim a message. Whoever claims pays the fee.</p>
    </>
  );
}

/** The Messages page of the redesign (messagesScreens): Send, Sent and Look up, one thing in each tab. */
function MessagesWithTabs({ chains, wallets, claims, signers, solana = false, networks, readyMessages, walletNames, onReadyMoved }: MessagesPageProps) {
  const mine = walletsOf(wallets);
  const [reload, setReload] = useState(0);
  // A claim signed here moves the page's lists; the ready messages are the app's read when it gave them, so it is told too.
  const onMoved = () => { setReload((n) => n + 1); if (readyMessages !== undefined) onReadyMoved?.(); };
  const solanaClaims = useSolanaClaims({ signers, wallets, chains });
  const sent = useMessageList("sender", mine, reload);
  // The app reads the ready messages once for this page and the Claim tab; a page mounted alone reads them itself.
  const own = useClaimableMessages(mine, reload, readyMessages === undefined);
  const ready = readyMessages ?? own;
  const canSend = signers !== undefined && offered(chains, networks).some((c) => c.kind !== "rome");
  // The tab the person chose; none yet: Send when the form is on offer, else Sent. The tab is the page's own state, not the address: a reload opens the default.
  const [chosen, setChosen] = useState<MessageTab | null>(null);
  const tab: MessageTab = chosen === null || (chosen === "send" && !canSend) ? (canSend ? "send" : "sent") : chosen;
  const none = mine.length === 0
    ? <>Connect a wallet to see the messages sent from it. <button type="button" className="sg-ilink" onClick={connect}>Connect a wallet</button></>
    : <>No messages yet.<br />Messages sent from this wallet show here.</>;
  const badge = ready.kind === "ready" ? countLabel(ready.items.length, ready.more) : null;
  return (
    <SolanaClaims.Provider value={solana && signers ? solanaClaims : undefined}>
      <Screens.Provider value>
        <section className="sg-card wide sg-msg" aria-label="Messages">
          <PageHead title="Messages" lede="Send a message to a contract on another chain, and claim the ones that are ready." />
          <MessageTabs tab={tab} onTab={setChosen} send={canSend} sentCount={badge} />
          <div className="sg-mtab-page" role="tabpanel" id={MESSAGE_PANEL_ID} aria-labelledby={tabDomId(tab)}>
            {tab === "send" && canSend && signers && <SendForm chains={chains} networks={networks} wallets={wallets} walletNames={walletNames} signers={signers} solana={solana} onSent={onMoved} screens onOpenSent={() => setChosen("sent")} />}
            {tab === "sent" && <SentTab list={sent} ready={ready} none={none} chains={chains} wallets={wallets} claims={claims} onMoved={onMoved} />}
            {tab === "lookup" && <Lookup chains={chains} wallets={wallets} claims={claims} reload={reload} onMoved={onMoved} counted networks={networks} />}
          </div>
          <BuildFold />
        </section>
      </Screens.Provider>
    </SolanaClaims.Provider>
  );
}

/** The Messages page (More, with the messages switch on). With the redesign's switch on, the Send, Sent and Look up tabs; off, the page as it was. */
export function NewMessages(p: MessagesPageProps) {
  return p.screens === true ? <MessagesWithTabs {...p} /> : <MessagesAsWas {...p} />;
}

/** The page while the switches are read: it is not known yet whether Messages is on, so nothing is read for it. */
export function MessagesLoading() {
  return (
    <section className="sg-card wide sg-msg" aria-label="Messages" aria-busy="true">
      <PageHead title="Messages" lede={`${SEND_LEDE} ${LEDE}`} />
      <p className="sg-sub" role="status">Loading…</p>
    </section>
  );
}
