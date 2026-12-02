import type { ErrorView } from "../errors/view";
import { ErrorNote } from "./ErrorNote";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AddControl, AddOpen } from "../addtoken/add";
import type { BridgeStateValue } from "../app/BridgeState";
import type { Tab } from "../app/screenProps";
import { agentAccessOn, messagesNetworksOf, messagesOn, messagesScreensOn, messagesSolanaOn, shownTab, tokensOn } from "../app/tabUrl";
import { networkOf } from "../app/network";
import { countLabel, type TabCounts } from "../history/counts";
import type { HistoryState } from "../history/list";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import type { Lane } from "../wallet/controller";
import { BridgeCard, type NewScreensProps } from "./BridgeCard";
import { NewAddToken, type AddShellState, type RomeAccess } from "./AddPage";
import type { RomeCopy } from "../addtoken/romeTokens";
import { backOf, needed, sidesOf } from "../app/bridgeModel";
import { romeChainsOf } from "../app/rome";
import type { TokenEntry, TransferView } from "../app/api";
import { defaultLane } from "../addtoken/romeModel";
import { Flight } from "./Flight";
import { Dialog } from "./Dialog";
import { LazyChooser } from "./lazyChooser";
import { NewLists } from "./Lists";
import type { FilterControl } from "./ActivityFilters";
import { hasFilter } from "../app/filterUrl";
import { NewTokens } from "./TokensPage";
import { MessagesLoading, NewMessages } from "./MessagesPage";
import { WalletBar } from "./WalletBar";
import { useReadyNotice } from "./useReadyNotice";
import { arrivedActionsOn, detailsOn, filtersOn, listPagingOn, plainTokens } from "./details";
import { networkLabel } from "./model";
import { PageFoot } from "./PageFoot";
import { MoreMenu, type MoreItem } from "./MoreMenu";
import { MessageIcon, PlusIcon, TokensIcon } from "./icons";
import "./screens.css";

export type { NewScreensProps } from "./BridgeCard";

/** The pages in the bar; Tokens and Messages (each with its switch on) and Add a token are in its More menu. */
const TABS: { id: Tab; label: string }[] = [{ id: "bridge", label: "Bridge" }, { id: "claim", label: "Claim" }, { id: "activity", label: "Activity" }];

const NO_NAMES: Record<Lane, string | null> = { evm: null, solana: null };
const NO_ADD: AddControl = { state: { kind: "idle" }, start: () => {}, reset: () => {}, connect: () => {} };
const addOpen = (b: BridgeStateValue): AddOpen => (b.kind === "ready" ? (b.switches.outbound ? "open" : "closed") : "unknown");

/** Where a node sits in the tab row: its offsets, added up through the nodes it is placed in (More's button sits in its own wrapper). */
function offsetIn(node: HTMLElement, row: HTMLElement): { left: number; top: number } {
  let left = 0;
  let top = 0;
  for (let n: HTMLElement | null = node; n && n !== row; n = n.offsetParent as HTMLElement | null) { left += n.offsetLeft; top += n.offsetTop; }
  return { left, top };
}

/** The top bar: the logo, the pages (Bridge, Claim, Activity, then More with the Tokens page, only with its switch on, Add a token and the theme), the network where it is a testnet, and the wallets. The guide's page is the footer's link. */
function Bar({ tab, onTab, label, counts, page, messages, wallets }: { tab: Tab; onTab: (t: Tab) => void; label: string | null; counts: TabCounts | undefined; /** The Tokens tab is on (its switch). */ page: boolean; /** The Messages tab is on (its switch). */ messages: boolean; wallets: ReactNode }) {
  const numbers: Partial<Record<Tab, string | null>> = counts ? { claim: countLabel(counts.claim, counts.claimMore), activity: countLabel(counts.activity, counts.activityMore) } : {};
  const row = useRef<HTMLDivElement>(null);
  // The chosen tab's pill is one element that slides from tab to tab (160 ms, off under reduced motion): measured from the chosen tab, and again when the row or that tab changes size.
  // The pill is placed by its two edges (left and right), so the edge it moves toward can lead and the other follow ("to": the direction of the last move).
  const [pill, setPill] = useState<{ left: number; right: number; top: number; height: number; to: "r" | "l" } | null>(null);
  const [slides, setSlides] = useState(false);
  useEffect(() => {
    const el = row.current;
    const on = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !on) { setPill(null); return undefined; }
    const measure = () => {
      const { left, top } = offsetIn(on, el);
      const next = { left, right: el.clientWidth - left - on.offsetWidth, top, height: on.offsetHeight };
      if (on.offsetWidth > 0) setPill((p) => (p && p.left === next.left && p.right === next.right && p.top === next.top && p.height === next.height ? p : { ...next, to: p && next.left < p.left ? "l" : p && next.left > p.left ? "r" : p?.to ?? "r" }));
    };
    measure();
    // The first place is taken without sliding.
    const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => setSlides(true)) : null;
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    watch?.observe(el);
    watch?.observe(on);
    return () => { watch?.disconnect(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [tab, page, messages, numbers.claim, numbers.activity]);
  const more: MoreItem[] = [
    ...(page ? [{ key: "tokens", label: "Tokens", icon: <TokensIcon />, onSelect: () => onTab("tokens") }] : []),
    ...(messages ? [{ key: "messages", label: "Messages", icon: <MessageIcon />, onSelect: () => onTab("messages") }] : []),
    { key: "add", label: "Add a token", icon: <PlusIcon />, onSelect: () => onTab("add") },
  ];
  return (
    <nav className="sg-nav" aria-label="Sections">
      <div className="sg-nav-in">
        <a href="/" className="sg-brand" aria-label="Solgate home">
          <img src="/brand/logomark-purple.svg" alt="Rome" width={35} height={20} />
          <span>Solgate</span>
        </a>
        <div className={`sg-tabs${pill ? " has-pill" : ""}`} ref={row}>
          {pill && <i className={`sg-pill-bg${slides ? " slides" : ""} to-${pill.to}`} aria-hidden="true" style={{ left: pill.left, right: pill.right, top: pill.top, height: pill.height }} />}
          {TABS.map((t) => (
            <button key={t.id} type="button" className="sg-tab" aria-current={tab === t.id ? "page" : undefined} onClick={() => onTab(t.id)}>{t.label}{numbers[t.id] && <>{" "}<span className="sg-n">{numbers[t.id]}</span></>}</button>
          ))}
          <MoreMenu items={more} current={tab} />
        </div>
        {label === "TESTNET" && <span className="sg-net"><i aria-hidden="true" />{label}</span>}
        {wallets}
      </div>
    </nav>
  );
}

/** Asked for from anywhere on the page (a Move or a claim with no wallet): the wallets of the kind that is missing. */
function ConnectDialog({ kinds, error, view, onClose }: { kinds: Lane[]; error: string | null | undefined; view?: ErrorView | null | undefined; onClose: () => void }) {
  return (
    <Dialog title="Connect a wallet." label="Wallets" onClose={onClose}>
      <div className="sg-chooser">
        {view ? <ErrorNote view={view} className="error" /> : error && <p className="error" role="alert">{error}</p>}
        <Suspense fallback={<p className="muted" aria-busy="true">Looking for wallets…</p>}>
          <LazyChooser kinds={kinds} onDone={onClose} />
        </Suspense>
      </div>
    </Dialog>
  );
}

/** The whole page in the new screens (the Solgate canvas, version 16): the bar, then the bridge or the page the bar names. */
export function NewScreens(p: NewScreensProps) {
  const [connect, setConnect] = useState<Lane[] | null>(null);
  // A token the bridge's card sent to the Add a token page: the Rome tab opens on it.
  const [focus, setFocus] = useState<RomeCopy | null>(null);
  // The address the Tokens tab sent to the Add page (its box opens with it).
  const [prefill, setPrefill] = useState<string | null>(null);
  // Asked for from any page: the Bridge button, a Move or a claim with no wallet, Add a token, and the empty lists.
  // The wallets the route on the form needs: the ask lists only these, and only the ones not connected yet.
  const { send, receive } = sidesOf(p);
  const lanes = needed(send, receive);
  const lanesKey = lanes.join();
  useEffect(() => {
    const show = (e: Event) => {
      const detail = (e as CustomEvent<{ lane?: Lane; kinds?: Lane[] } | undefined>).detail;
      const missing = (["solana", "evm"] as Lane[]).filter((l) => p.wallets[l] === null);
      const route = missing.filter((l) => lanesKey.split(",").includes(l));
      setConnect(detail?.kinds?.length ? detail.kinds : detail?.lane ? [detail.lane] : route.length > 0 ? route : missing);
    };
    window.addEventListener(CONNECT_EVENT, show);
    return () => window.removeEventListener(CONNECT_EVENT, show);
  }, [p.wallets.evm, p.wallets.solana, lanesKey]);

  // Token details off: every screen reads the tokens as they were before details (no verified mark, no links; logos are always drawn).
  const details = detailsOn(p.bridge);
  const listPaging = listPagingOn(p.bridge);
  // ?tab=tokens is the Tokens tab only with its switch on (while the switches load it waits; off, it is the Bridge).
  const tab = shownTab(p.tab, p.bridge);
  const tokensTab = tokensOn(p.bridge);
  const messagesTab = messagesOn(p.bridge);
  const tokens = useMemo(() => (details ? p.tokens : plainTokens(p.tokens)), [details, p.tokens]);
  // The Activity filter bar: with its switch on, on the Activity tab only.
  const filters: FilterControl | undefined = tab === "activity" && filtersOn(p.bridge) && p.filter ? { ...p.filter, romeId: p.romeId ?? null } : undefined;
  const run = p.run ?? { kind: "idle" };
  const notice = useReadyNotice(p.panel?.id ?? null);
  // The transfer the person asked to be told about stays in view across tabs until they leave it (Back to Bridge, New transfer, or another transfer opened), also after the notice has been said.
  const panelId = p.panel?.id ?? null;
  const [kept, setKept] = useState<string | null>(null);
  if (notice.watching && panelId !== null && kept !== panelId) setKept(panelId);
  else if (kept !== null && kept !== panelId) setKept(null);
  const keeps = kept !== null && kept === panelId;
  const signing = run.kind === "preparing" || run.kind === "signing" || run.kind === "recording";
  const open = p.bridge.kind === "ready" && (p.bridge.switches.inbound || p.bridge.switches.outbound);
  const history: HistoryState = p.history ?? (p.wallets.evm !== null || p.wallets.solana !== null ? { kind: "ready", transfers: [], partial: false } : { kind: "none" });
  const panel = p.panel;
  const flightShown = tab === "bridge" && panel !== undefined && panel !== null && !signing;
  // The Bridge tab is the card again, unless the person asked to be told when the transfer is ready: then it stays in view (its Back to Bridge button leaves), so the tabs can be switched freely.
  const onTab = (t: Tab) => { p.onTab(t); if (t === "bridge" && !keeps) p.onCloseTransfer?.(); };
  // Bridge back, from a transfer that arrived: the form is back, with the token that arrived, the AggLayer chain it went over and the direction the other way round.
  const bridgeBack = (mint: string | null, t: TransferView) => {
    const back = backOf(t, p.direction, p.chains);
    p.onCloseTransfer?.();
    if (mint) p.onMint(mint);
    p.onDirection(back.direction);
    if (back.otherId !== null) p.onOther(back.otherId);
  };
  // The way back is offered only while it is open: its switch is on, and a token that can only go out has no way in.
  const backOpen = (t: TransferView, landed: TokenEntry | undefined) => {
    if (p.bridge.kind !== "ready") return true;
    return backOf(t, p.direction, p.chains).direction === "toRome" ? p.bridge.switches.inbound && landed?.legacy !== true : p.bridge.switches.outbound;
  };
  // The second tab of Add a token: only where the deployment sets tokens up (the foreign switch), the page has its signers, and the list has a Rome chain.
  const foreignSpl = p.bridge.kind === "ready" && p.bridge.switches.foreignSpl === true;
  const romeTab: RomeAccess | undefined = foreignSpl && p.signers && p.chains && romeChainsOf(p.chains).length > 0
    ? { chains: p.chains, romeId: p.romeId, tokens, walletNames: p.walletNames ?? { evm: null, solana: null }, signers: p.signers, details, focus, onFocusUsed: () => setFocus(null), onSendToken: p.onSendToken ?? (() => {}), listPaging }
    : undefined;
  // Make it bridgeable to Solana, from a card or a row: Add a token opens on the Rome tab with that token picked. Offered only where that tab is.
  // The Add a token page's card is there while the switches or the chain list are being read (and says so when they cannot be), so it never turns into another page: only where the page is, not in a deployment that
  // has no Rome token setup (the foreign switch off), which is read from the switches themselves.
  const addShell: AddShellState | undefined = p.bridge.kind === "loading" ? "loading" : p.bridge.kind === "failed" ? "failed" : foreignSpl && p.chains === null ? (p.loadFailed ? "failed" : "loading") : undefined;
  const makeBridgeable = romeTab ? (c: RomeCopy) => { setFocus(c); p.onTab("add"); } : undefined;
  return (
    <div className="sg">
      <Bar tab={tab} onTab={onTab} label={networkLabel(p.chains, p.romeId)} counts={p.counts} page={tokensTab} messages={messagesTab} wallets={<WalletBar wallets={p.wallets} names={p.walletNames ?? NO_NAMES} icons={p.walletIcons ?? NO_NAMES} lanes={lanes} onConnect={setConnect} onDisconnect={(lane) => p.onDisconnect?.(lane)} />} />
      <main className="sg-main">
        {/* The transfer being followed. While the person asked to be told when it is ready it stays mounted (hidden) on the other tabs, so it still sees the proof arrive. */}
        {panel && (flightShown || keeps) && (
          <div className="sg-keep" hidden={!flightShown}>
            <Flight key={panel.id} state={panel} chains={p.chains} tokens={tokens} details={details} wallets={p.wallets} walletNames={p.walletNames} walletIcons={p.walletIcons} claims={p.claims} onMakeBridgeable={makeBridgeable} onClose={p.onCloseTransfer} onActivity={() => p.onTab("activity")} onBridgeBack={bridgeBack} backOpen={backOpen} wrappedSolLine={messagesScreensOn(p.bridge)} notify={notice.control?.(panel.id)} arrivedActions={arrivedActionsOn(p.bridge)} onConnect={() => setConnect(["evm"])} />
          </div>
        )}
        {tab === "bridge" ? (
          flightShown ? null : <BridgeCard {...p} tokens={tokens} onMakeBridgeable={(c) => { setFocus(c); p.onTab("add"); }} />
        ) : tab === "tokens" ? (
          <NewTokens rows={!tokensTab ? null : tokens} chains={p.chains} details={details} romeId={p.romeId} solana={networkOf(p.chains, p.romeId).solana} wallet={p.wallets.evm} loadFailed={p.loadFailed} onRetry={p.onRetryLoad} onBridge={p.onBridgeToken} lane={defaultLane(p.wallets)} onCheckInAdd={(address) => { setPrefill(address); p.onTab("add"); }} romeFlow={romeTab !== undefined} listPaging={listPaging} />
        ) : tab === "messages" ? (
          messagesTab ? <NewMessages chains={p.chains} wallets={p.wallets} claims={p.claims} signers={p.signers} solana={messagesSolanaOn(p.bridge)} networks={messagesNetworksOf(p.bridge)} screens={messagesScreensOn(p.bridge)} walletNames={p.walletNames} readyMessages={p.messagesReady} onReadyMoved={p.onMessagesMoved} /> : <MessagesLoading />
        ) : tab === "add" ? (
          <NewAddToken add={p.add ?? NO_ADD} solana={networkOf(p.chains, p.romeId).solana} wallets={p.wallets} open={addOpen(p.bridge)} details={details} onBridgeIt={p.onBridgeIt ?? (async () => true)} rome={romeTab} tokens={tokens} history={history} onBridgeFrom={p.onBridgeFrom} shell={addShell} prefill={prefill} onPrefillUsed={() => setPrefill(null)} />
        ) : (
          <NewLists tab={tab} history={history} chains={p.chains} tokens={tokens} details={details} filters={filters} more={tab === "claim" ? p.more?.claim : filters && hasFilter(filters.value) ? p.more?.filtered : p.more?.activity} canConnect={p.wallets.evm === null || p.wallets.solana === null} open={open} switches={p.bridge.kind === "ready" ? undefined : p.bridge.kind} activeId={p.panel?.id ?? null} onOpen={p.onOpenTransfer ?? (() => {})} messageTo={messagesScreensOn(p.bridge)} claims={p.claims} onMakeBridgeable={makeBridgeable} />
        )}
      </main>
      {/* The guide's page, the Terms and the Risk Notice are the footer's links on every screen. */}
      <PageFoot builders={agentAccessOn(p.bridge)} />
      {/* The live region is always there, empty, and the toast is put into it: a region that appears together with its words is often not read out. */}
      <div className="sg-toast-live" role="status" aria-live="polite">
        {notice.toast && (
          <div className="sg-toast" onClick={notice.dismiss}>
            <img src="/brand/logomark-purple.svg" alt="" width={28} height={16} />
            <div><b>{notice.toast.title}</b><span>{notice.toast.body}</span></div>
          </div>
        )}
      </div>
      {connect && <ConnectDialog kinds={connect} error={p.walletError} view={p.walletErrorView} onClose={() => setConnect(null)} />}
    </div>
  );
}
