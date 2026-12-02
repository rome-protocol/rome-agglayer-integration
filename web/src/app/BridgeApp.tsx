"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { RowError, explain, isRejected } from "../wallet/errors";
import { wordsOf } from "../errors/explain";
import type { ErrorView } from "../errors/view";
import { withRetries } from "../steps/retries";
import { useWallet } from "../wallet/WalletProvider";
import { placesOf } from "../bridge/precision";
import { cleanAmount, formQuery, quoteNow, scheduleQuote, type QuoteQuery, type QuoteState } from "../bridge/quote";
import { readsAfterLanded } from "../claim/follow";
import { useClaims } from "../claim/useClaims";
import { useUpdates } from "../claim/useUpdates";
import { updateId } from "../claim/update";
import { inRome } from "../claim/model";
import { pendingCounts, withMessages } from "../history/counts";
import { useLists } from "../history/useHistory";
import { usePaging } from "../history/usePaging";
import { useLeaveWarning } from "./useLeaveWarning";
import { keepSigned } from "../history/list";
import { clearTransferInAddressBar, forgetSend, recordTransfer, rememberSend, resendPending, showTransferInAddressBar, transferInAddressBar } from "../steps/record";
import { usePanel } from "../status/usePanel";
import { createRunner, type RunState, type StepSigners } from "../steps/run";
import { browserSigners, heldCallPath } from "../steps/signers";
import { browserSkipReads, pendingSteps } from "../steps/skip";
import { loadChains, loadTokens, rememberToken, type BalancesView, type ChainView, type StepView, type TokenEntry, type TransferView } from "./api";
import { AFTER_CACHE_MS, feeOfQuote, lessFee, NATIVE_SOL_MINT, sendBalance, spendable, watchBalances, type OwnSol } from "./balances";
import { BridgeStateProvider, useBridgeState } from "./BridgeState";
import { ThemeProvider } from "./Theme";
import type { Tab } from "./screenProps";
import { bridgeLinksOn, messagesScreensOn, pushTab, replaceTab, shownTab, tabOf, TAB_TITLES } from "./tabUrl";
import { isBridgeLink, readBridgeLink, removeLinkFromAddressBar } from "./bridgeLink";
import { asTransfer, walletsOf } from "../messages/model";
import { useClaimableMessages } from "../messages/useClaimableMessages";
import { filterOf, hasFilter, knownFilter, NO_FILTER, replaceFilter, type ActivityFilter } from "./filterUrl";
import { filtersOn } from "../newscreens/details";
import { evmNetworkOf } from "./networks";
import { evmChainIdOf, homeOf, laneOf, recipientOf, sideKey, sideOfFirstWallet, sidesOf, signerLane, sideName, START_SIDE, startDirection, type CustomRecipient, type Direction, type FormState, type RomeSide, type Wallets } from "./bridgeModel";
import { networkOf } from "./network";
import { chooseRome, romeChainOf, romeIdOfTransfer } from "./rome";
import { bridgeIt, createAdder, type AddState } from "../addtoken/add";
import { sendHandoff } from "../addtoken/romeFlow";
import { forgetMintFacts, loadCreateSteps, recordAdded } from "../addtoken/api";
import { NewScreensWired } from "../newscreens/NewScreensWired";
import { entryOfPasted, type PastedToken } from "../newscreens/origin";
import { explorerOf, symbolOn } from "../newscreens/model";
import { useHolderBalance } from "../newscreens/useHolderBalance";
import { bridgeChoice } from "../newscreens/tokensModel";

/** Waits before each new try of the chains and tokens reads, in ms. */
const LOAD_RETRY_MS: readonly number[] = [800, 2000, 4000];

function useEvmChainId(on: boolean, epoch: number): number | null {
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    setId(null);
    if (!on) return;
    let live = true;
    void import("../wallet/evm").then((m) => m.readEvmChainId()).then((n) => { if (live) setId(n); }, () => {});
    return () => { live = false; };
  }, [on, epoch]);
  return id;
}

/** The selected token on every chain for these wallets: one request per selection, again after a send or claim (`refresh`), never polled. */
function useBalances(token: TokenEntry | null, wallets: Wallets, refresh: number): BalancesView | null {
  const key = `${token?.address ?? ""}|${wallets.evm ?? ""}|${wallets.solana ?? ""}`;
  const [got, setGot] = useState<{ key: string; view: BalancesView } | null>(null);
  const seen = useRef(refresh);
  useEffect(() => {
    // After a send or claim the API may still hold its answer from the last 10 s: one more read follows once that has passed.
    const afterSend = refresh !== seen.current;
    seen.current = refresh;
    return watchBalances(token, wallets, (view) => setGot({ key, view }), undefined, afterSend ? AFTER_CACHE_MS : 0);
  }, [key, refresh]);
  // An answer for another token or other wallets is never shown; a refresh keeps the last one until the new one is in.
  return got && got.key === key ? got.view : null;
}

/** A Solana wallet's own SOL that a send of wrapped SOL can use (it wraps it). Null until read, and when it cannot be. Read again after a send or claim. */
function useOwnSol(address: string | null, refresh: number, fee = 0n): bigint | null {
  const [got, setGot] = useState<{ address: string; value: bigint } | null>(null);
  useEffect(() => {
    if (!address) return;
    let live = true;
    void (async () => {
      const lane = await import("../wallet/solanaLane");
      return lane.readOwnSol(await lane.buildLaneCtx());
    })().then((value) => { if (live) setGot({ address, value }); }, () => {});
    return () => { live = false; };
  }, [address, refresh]);
  // The flat bridge fee (the owner's setting, from the quote) is paid in SOL too, so it is kept back as well.
  return got && got.address === address ? lessFee(got.value, fee) : null;
}

/** The quote for the form: asked 400 ms after the last change, cancelled by the next one, and only while this direction is open. */
function useQuote(query: Record<string, string> | null, display: { amount: string; symbol: string }, refresh: number): QuoteState {
  const [state, setState] = useState<QuoteState>({ kind: "idle" });
  const key = query ? JSON.stringify([query, display, refresh]) : "";
  useEffect(() => scheduleQuote(query, display, setState), [key]);
  return state;
}

const NONE_ROWS: readonly TransferView[] = [];

function Bridge() {
  const wallet = useWallet();
  const bridge = useBridgeState();
  const [asked, setTab] = useState<Tab>("bridge");
  // ?tab=tokens is the Tokens tab only with its switch on: it waits while the switches are read, and is the Bridge when the switch is off or could not be read.
  const tab = shownTab(asked, bridge);
  useEffect(() => { if (asked !== tab) { setTab(tab); replaceTab(tab); } }, [asked, tab]);
  // The Activity filter (?from=, ?to=, ?token=): in the address with the Activity tab, so a reload or a link opens the same view; it is dropped with every other tab.
  const [filterAsked, setFilterAsked] = useState<ActivityFilter>(NO_FILTER);
  /** The tab is in the address bar (?tab=): a reload keeps it, Back goes to the tab before. */
  const openTab = (t: Tab) => { setTab(t); if (t !== "activity") setFilterAsked(NO_FILTER); pushTab(t); };
  const changeFilter = (f: ActivityFilter) => { setFilterAsked(f); replaceFilter(f); };
  const [chains, setChains] = useState<ChainView[] | null>(null);
  const [tokens, setTokens] = useState<TokenEntry[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Until the visitor picks one, the page opens sending out of the home side, unless only the in switch is on (then into it).
  const [directionChoice, pickDirection] = useState<Direction | null>(null);
  // The new screens only: a token pasted from the other chain that Rome has not seen. The form is on it, sending into Rome, until another token, chain or direction is chosen.
  const [pasted, setPasted] = useState<PastedToken | null>(null);
  // The home side: what the visitor picked (the Rome tile, a transfer that belongs on another tab); else what the first wallet connected sets; else Solana.
  const [sideChoice, setRomeSide] = useState<RomeSide | null>(null);
  const [firstSide, setFirstSide] = useState<RomeSide | null>(null);
  // With several Rome chains on the list the visitor picks one (null: the first on the list). With one, nothing is picked.
  const [romeChoice, setRomeChoice] = useState<number | null>(null);
  const [otherChoice, setOther] = useState<number | null>(null);
  const [mintChoice, setMint] = useState<string | null>(null);
  // The token on the card is the list's first until the visitor picks another: nothing else (a wallet, a chain, a side, a flip, a tab) ever changes it.
  const [amount, setAmount] = useState("");
  // Leaving a pasted token (the flip, another chain, another token) puts the form back on a listed token: a pasted one is not a Solana token and has no other direction.
  const leavePasted = () => { if (pasted) { setPasted(null); setAmount(""); } };
  // The receiving address a link named (bridgeLinks): the only way one is set. The form model (bridgeModel.ts) and the quote read it; it stays only while the receiving side is the one the link named.
  const [custom, setCustom] = useState<CustomRecipient | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorView, setErrorView] = useState<ErrorView | null>(null);
  const error = errorView?.message ?? null;
  const [run, setRun] = useState<RunState>({ kind: "idle" });
  /** Goes up after a failed or cancelled run, so the quote is asked again: the steps already done are then left out of it. */
  const [refresh, setRefresh] = useState(0);
  /** Goes up when a send lands, so the balance is read again. */
  const [sends, setSends] = useState(0);
  /** Goes up when a claim or move was signed (or had nothing to sign), so the Claim and Activity lists and the balances are read again. */
  const [listReads, setListReads] = useState(0);
  /** Goes up when a claim or move landed or was signed with nothing to follow: the followed transfer is read again, since it is not read while it waits for the person. */
  const [panelReads, setPanelReads] = useState(0);
  /** The transfer the panel follows. A link or a reload names it in the address bar (?transfer=), with or without a wallet. */
  const [activeId, setActiveId] = useState<string | null>(null);
  /** The record a send that just landed answered with: it shows until the first read of the transfer. */
  const [seed, setSeed] = useState<TransferView | null>(null);
  /** Goes up when an action wants the panel in view (a row, a send landing, a link): the form is put on the transfer's own tab and direction. */
  const [scrollToken, setScrollToken] = useState(0);
  // A send the API never heard of (the page was closed, or the API was down for more than a minute) is posted again here, on load and when Activity or Claim opens.
  const [landedSends, setLanded] = useState(0);
  useEffect(() => { if (tab === "bridge" || tab === "add" || tab === "tokens") return; void resendPending().then((n) => { if (n > 0) setLanded((x) => x + 1); }); }, [tab]);
  useEffect(() => { void resendPending().then((n) => { if (n > 0) setLanded((x) => x + 1); }); }, []);
  useEffect(() => { const id = transferInAddressBar(); setActiveId(id); if (id) setScrollToken((n) => n + 1); }, []);
  // The address names the tab (?tab=): a reload or a link opens it, and Back and Forward move between the tabs and the transfer the address names.
  const firstTitle = useRef<string | null>(null);
  useEffect(() => {
    firstTitle.current = document.title;
    setTab(tabOf(window.location.search));
    setFilterAsked(tabOf(window.location.search) === "activity" ? filterOf(window.location.search) : NO_FILTER);
    const back = () => {
      setTab(tabOf(window.location.search));
      setFilterAsked(tabOf(window.location.search) === "activity" ? filterOf(window.location.search) : NO_FILTER);
      const id = transferInAddressBar();
      setActiveId(id);
      if (id) setScrollToken((n) => n + 1);
      else { setSeed(null); shownId.current = null; }
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  // Each tab has its own page title; the Bridge has the one the page was opened with.
  useEffect(() => {
    if (firstTitle.current === null) return;
    document.title = tab === "bridge" ? firstTitle.current : TAB_TITLES[tab];
  }, [tab]);

  // The lists are read again, a few times with a wait between, before the page says it could not load them; the note's Retry starts over.
  const [loadTry, setLoadTry] = useState(0);
  useEffect(() => {
    let live = true;
    setLoadFailed(false);
    void withRetries(() => Promise.all([loadChains(), loadTokens()]), LOAD_RETRY_MS, () => live).then(
      ([c, t]) => { if (live) { setChains(c); setTokens(t); } },
      () => { if (live) setLoadFailed(true); },
    );
    return () => { live = false; };
  }, [loadTry]);

  // A link (bridgeLinks): read once, from the address as it was opened, and applied once, after the switches, the chains and the tokens are all read. It only fills the form: nothing is connected, signed or sent.
  // A failed read of any of them applies nothing and leaves the address alone; the applied link leaves the address bar (one replaceState).
  const linkSearch = useRef<string | null>(null);
  const linkRead = useRef(false);
  useEffect(() => { linkSearch.current = window.location.search; }, []);
  useEffect(() => {
    if (linkRead.current || chains === null || tokens === null || bridge.kind === "loading" || bridge.kind === "failed") return;
    linkRead.current = true;
    const search = linkSearch.current;
    if (!bridgeLinksOn(bridge) || search === null || !isBridgeLink(search)) return;
    void readBridgeLink(search, chains, tokens).then((fill) => {
      // The person may have moved on while the lists were read (to Activity, say): the link then fills nothing and the address is left alone.
      if (!isBridgeLink(window.location.search)) return;
      if (fill.direction) pickDirection(fill.direction);
      if (fill.romeSide) setRomeSide(fill.romeSide);
      if (fill.romeId !== undefined) setRomeChoice(fill.romeId);
      if (fill.otherId !== undefined) setOther(fill.otherId);
      if (fill.mint !== undefined) setMint(fill.mint);
      if (fill.amount !== undefined) setAmount(fill.amount);
      if (fill.recipient) setCustom(fill.recipient);
      removeLinkFromAddressBar();
    });
  }, [chains, tokens, bridge.kind]);

  const wallets = { evm: wallet.evm, solana: wallet.solana };
  // Set once the visitor's wallets have reconnected, kept while a second wallet joins, and let go when none is left.
  const nextFirst = wallet.restored ? sideOfFirstWallet(wallets, firstSide) : firstSide;
  if (nextFirst !== firstSide) setFirstSide(nextFirst);
  const romeSide: RomeSide = sideChoice ?? nextFirst ?? START_SIDE;
  const rome = romeChainOf(chains, romeChoice);
  const romeId = rome?.networkId ?? null;
  const network = networkOf(chains, romeId);
  useEffect(() => { chooseRome(romeId); }, [romeId]);
  const otherId = otherChoice ?? chains?.find((c) => c.kind !== "rome")?.networkId ?? null;
  const listedToken = tokens?.find((t) => t.mint === mintChoice) ?? tokens?.[0] ?? null;
  // A pasted token is the form's token with its own symbol and places; what is read for a listed token (balances, the token's facts) is not asked for it.
  const token = pasted ? entryOfPasted(pasted) : listedToken;
  // A legacy token (a book route took its origin away) only goes out: the form stays on the exit direction and the flip is off while it is chosen.
  const exitOnly = !pasted && listedToken?.legacy === true;
  const direction: Direction = pasted ? "toRome" : exitOnly ? "fromRome" : directionChoice ?? (bridge.kind === "ready" ? startDirection(bridge.switches) : "fromRome");
  // A flip keeps the token on the card.
  const setDirectionChoice = (d: Direction) => {
    if (exitOnly && d === "toRome") return;
    leavePasted(); pickDirection(d);
  };
  const evmChainId = useEvmChainId(wallets.evm !== null, wallet.epoch);
  const form: FormState = {
    direction, romeSide, romeId, otherId, chains, bridge, wallets, custom, evmChainId, ethereumChainId: network.ethereumChainId, romeChainId: network.romeChainId, quote: { kind: "idle" }, canBridge: false, amountCheck: { kind: "ok" },
  };
  const { send, receive } = sidesOf(form);
  // A link's address is for the receiving side the link named: flipping, or another chain, drops it.
  const receiving = sideKey(receive);
  useEffect(() => { if (custom && (custom.side !== receiving || custom.lane !== laneOf(receive))) setCustom(null); }, [custom, receiving]);
  // The sending chain decides which wallet signs, and the balance and MAX come from that wallet, on the sending chain.
  const signer = signerLane(send);
  const signerAddress = wallets[signer];
  const signerWallet = signerAddress ? { lane: signer, address: signerAddress } : null;
  // A token Solgate has not set up for Solana has no path into it: with Solana as the destination the card says to bridge it to a Rome chain first, and nothing is priced.
  const toRomeFirst = pasted !== null && romeSide === "solana";
  // Nothing is asked of the API while that card is up, so `open` is shut then.
  const open = bridge.kind === "ready" && (direction === "toRome" ? bridge.switches.inbound : bridge.switches.outbound) && !toRomeFirst;
  const romeNetworkId = romeId;
  // One request per (token, wallets) serves the You send line, the You receive line and the chain pickers. A typed receiving address is
  // not a connected wallet, so it is read on its own.
  const reads = sends + listReads;
  // The bridge fee of the last quote that came in, in lamports: kept back from the wallet's own SOL so MAX leaves room for it. Not known (null) until a quote has named one.
  const [feeLamports, setFeeLamports] = useState<bigint | null>(null);
  const balances = useBalances(pasted ? null : token, wallets, reads);
  const recipient = recipientOf(receive, wallets, custom);
  const typed: Wallets = recipient.kind === "custom" && (wallets.evm !== null || wallets.solana !== null) ? { evm: recipient.lane === "evm" ? recipient.address : null, solana: recipient.lane === "solana" ? recipient.address : null } : { evm: null, solana: null };
  const recipientBalances = useBalances(pasted ? null : token, typed, reads);
  // Wrapped SOL on Solana: the wallet's own SOL counts too (a send wraps it). The screen shows this one figure wherever the Solana wallet's
  // balance appears (You send, You receive, the picker), so it is read whenever a Solana wallet is connected and the token is wrapped SOL.
  const ownSolWanted = token?.mint === NATIVE_SOL_MINT && wallets.solana !== null;
  // The picker's Solana row of wrapped SOL shows the same figure whatever token is selected, so the wallet's SOL is read whenever the list holds wrapped SOL.
  const ownSolListed = tokens?.some((t) => t.mint === NATIVE_SOL_MINT) === true;
  const ownSol = useOwnSol(ownSolListed ? wallets.solana : null, reads, feeLamports ?? 0n);
  const own: OwnSol = { wallet: wallets.solana, wanted: ownSolWanted, value: ownSol };
  // A Solana wallet can send the larger of its Rome address's balance and its own token account (plus its own SOL for wrapped SOL), never the sum.
  // A pasted token's balance is the wallet's own read on the token's chain: while the wallet is on that chain, again when it switches network or account and after a send; none otherwise.
  const pastedHeld = useHolderBalance(pasted?.found.address ?? null, wallets.evm, pasted ? evmChainIdOf({ kind: "other", chain: pasted.chain }, form) : null, evmChainId, reads);
  const pastedLive = useMemo(() => (pasted ? { ...pasted, found: { ...pasted.found, balance: pastedHeld } } : null), [pasted, pastedHeld]);
  const balance = pasted ? pastedHeld : spendable(sendBalance(balances, send, wallets, own));
  // An empty or zero amount, one past the token's limit, or one past the wallet's balance is never priced: no quote is asked.
  const query = formQuery({ open, fresh: pasted !== null, origin: pasted?.origin, direction, token, amount, otherId, romeNetworkId, signer, wallets, recipient, balance });
  const quote = useQuote(query, { amount: amount.trim(), symbol: token ? symbolOn(token, send) : "" }, refresh);
  // Only a quote that names the fee updates it; one with none (an EVM-wallet send, a send in from another chain) keeps the last one named: the fee is a flat owner setting.
  const quotedFee = quote.kind === "ready" ? feeOfQuote(quote.quote) : null;
  useEffect(() => { if (quotedFee !== null) setFeeLamports(quotedFee); }, [quotedFee]);
  const queryKey = JSON.stringify(query);
  // What the form asked for no longer matches the failure on screen. A failure after the send landed stays until the next run.
  useEffect(() => { setRun((r) => (r.kind === "failed" && !r.sent ? { kind: "idle" } : r)); }, [queryKey]);

  // The runner lives as long as the page, so a second click while one is under way finds it busy. It reads the form through `latest`.
  const latest = useRef({ query, wallets, recipient, chains, form, token, network, romeId, quote, bridge });
  latest.current = { query, wallets, recipient, chains, form, token, network, romeId, quote, bridge };
  const chainIdOfNetwork = (networkId: number | null): number | null => {
    const chain = latest.current.chains?.find((c) => c.networkId === networkId);
    // A Rome chain's own id, as the list gives it (the step may name a Rome chain other than the one chosen).
    if (chain?.kind === "rome") return chain.chainId ?? null;
    return chain ? evmChainIdOf({ kind: "other", chain }, latest.current.form) : null;
  };
  // The one set of signers: the Bridge button and the claim and move buttons sign through it.
  const signers = useRef<StepSigners | null>(null);
  signers.current ??= browserSigners({
    mint: () => latest.current.token?.mint || null,
    chainIdFor: (step) => chainIdOfNetwork(step.networkId),
    addNetwork: (chainId) => evmNetworkOf(latest.current.chains, chainId),
    // The call path is the one in the switches the page holds; with none held it is read fresh, and the call stops ("Could not reach Solgate") only if that read fails: it never falls back.
    callPath: heldCallPath(() => latest.current.bridge),
  });
  const todo = (steps: StepView[]) => pendingSteps(steps, browserSkipReads({
    romeNetworkId: () => latest.current.romeId,
    evmChainIdOf: chainIdOfNetwork,
  }));
  /** The transfer the form was last put on the tab of. A send that landed here is marked at once: the form is already on its tab and direction. */
  const shownId = useRef<string | null>(null);
  const runner = useRef<ReturnType<typeof createRunner> | null>(null);
  runner.current ??= createRunner({
    async requote() {
      const q: QuoteQuery | null = latest.current.query;
      if (!q) throw new RowError("D16");
      const s = await quoteNow(q);
      if (s.kind !== "ready") throw s.kind === "error" ? new RowError(s.view.row, s.view.params, s.view.details) : new RowError("D16");
      return s.quote;
    },
    // The fee of the quote on screen: a step that carries any other fee (amount or recipient) is not signed.
    shownFee: () => { const q = latest.current.quote; return q.kind === "ready" ? q.quote.fee ?? null : null; },
    todo,
    signers: signers.current,
    record: recordTransfer,
    remember: (i) => rememberSend(i),
    forget: forgetSend,
    txLink: (networkId, hash) => { const base = explorerOf(latest.current.chains?.find((c) => c.networkId === networkId)); return base ? `${base}/tx/${hash}` : null; },
    // The send is recorded under the wallets and, with an address a link named to receive on the Solana side, under that address as the Solana one: the row is then a Solana wallet's, so the worker never claims it for the address.
    wallets: () => { const { wallets: w, recipient: r } = latest.current; return { evm: w.evm, solana: r.kind === "custom" && r.lane === "solana" ? r.address : w.solana }; },
    onState: (s) => {
      setRun(s);
      if (s.kind === "failed") setRefresh((n) => n + 1);
      // A send that landed is done: the amount goes, so the same quote is not offered again by a stray click.
      // `recording` comes right after the send landed (or may have).
      if (s.kind === "recording" || s.kind === "sent" || (s.kind === "failed" && s.sent)) { setAmount(""); setPasted(null); }
      if (s.kind === "recording") setSends((n) => n + 1);
      if (s.kind === "sent") { showTransferInAddressBar(s.transfer.id); shownId.current = s.transfer.id; setSeed(s.transfer); setActiveId(s.transfer.id); setLanded((n) => n + 1); setScrollToken((n) => n + 1); }
    },
  });
  const onBridge = () => { void runner.current?.start(); };
  // While a send is being signed or recorded the browser asks before the page is closed or left.
  useLeaveWarning(run.kind === "signing" || run.kind === "recording");
  /** A token just added (or found on the chain) joins the list at once. */
  const addToList = (t: TokenEntry) => { rememberToken(t); setTokens((l) => (l && !l.some((x) => x.mint === t.mint) ? [...l, t] : l)); };
  // Add a token: the same signers sign the one create-token step; the API then checks the chain and lists the token.
  const [addState, setAddState] = useState<AddState>({ kind: "idle" });
  const adder = useRef<ReturnType<typeof createAdder> | null>(null);
  adder.current ??= createAdder({
    loadSteps: loadCreateSteps, todo, signers: signers.current, record: recordAdded, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    wallets: () => ({ evm: latest.current.wallets.evm, solana: latest.current.wallets.solana }),
    onState: (s) => {
      setAddState(s);
      if (s.kind === "added") { addToList(s.token); forgetMintFacts(s.token.mint); }
    },
  });
  const addControl = {
    state: addState,
    start: (i: Parameters<ReturnType<typeof createAdder>["start"]>[0]) => { void adder.current?.start(i); },
    reset: () => setAddState({ kind: "idle" }),
    connect: () => { window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { lane: "solana" } })); },
  };
  // The Tokens tab's Bridge: the Bridge tab with this token picked, out of its home chain when the list has it, in the direction it can go.
  const onBridgeToken = (t: TokenEntry) => {
    const pick = bridgeChoice(t, chains, direction);
    setPasted(null); setMint(t.mint); setAmount("");
    if (pick.direction !== direction) pickDirection(pick.direction);
    if (pick.otherId !== null) setOther(pick.otherId);
    openTab("bridge");
  };
  // Bridge it: the Bridge tab with this token selected.
  const onBridgeIt = (mint: string) => bridgeIt(mint, tokens, { record: recordAdded, added: addToList, open: (m) => { setMint(m); setAmount(""); openTab("bridge"); } });
  const panel = usePanel(activeId, seed, panelReads);
  // A transfer opened from a link or the Activity tab puts the form on its own tab and direction, once per opening.
  const opened = panel?.transfer ?? null;
  useEffect(() => {
    if (!opened || shownId.current === opened.id) return;
    shownId.current = opened.id;
    const home = homeOf(opened);
    if (!home) return;
    setDirectionChoice(home.direction);
    if (home.romeSide) setRomeSide(home.romeSide);
    // The record names its Rome chain: the page goes to that one.
    const onChain = romeIdOfTransfer(opened, latest.current.chains);
    if (onChain !== null) setRomeChoice(onChain);
  }, [opened?.id, scrollToken]);
  // Both lists are kept whatever the tab, for the numbers on the Claim and Activity tabs; each tab shows its own.
  // The filter in force: only on the Activity tab and with its switch on (while the switches are read, none), and without a chain the list does not hold.
  const filter = tab === "activity" && filtersOn(bridge) ? knownFilter(filterAsked, chains) : NO_FILTER;
  // The Messages redesign (messagesScreens): the messages the connected wallets sent that are ready to claim, read once for the Messages page and the Claim tab, which lists them with its own rows (an outbound one is in both reads and counts once).
  const messagesReady = useClaimableMessages(walletsOf(wallets), `${listReads + landedSends}|${tab}`, messagesScreensOn(bridge));
  const messageRows = useMemo(() => (messagesReady.kind === "ready" && chains !== null ? messagesReady.items.map((m) => asTransfer(m, chains)) : []), [messagesReady, chains]);
  const listsRead = useLists(wallets, listReads + landedSends, tab, filter);
  // The Claim list holds those rows too, so its page, its number and its Show more all read the one list; with the switch off there are none and the list is what it was.
  const lists = { ...listsRead, claim: withMessages(listsRead.claim, messageRows) };
  // Show more adds the pages after the first one read; the numbers on the tabs count the first page as read.
  const paged = usePaging(wallets, lists, listReads + landedSends, filter);
  // The tokens the EVM wallet can update are listed on the Claim tab with the claims, so its number counts them: read for the wallet, and again each time the Claim tab opens (and never when the list has no token born elsewhere).
  const updates = useUpdates(wallets.evm, tokens, romeNetworkId, tab === "claim");
  // A claim that landed while the Claim tab shows it stays on screen as Claimed; any other tab reads its list again so it shows the record as it is.
  const tabNow = useRef(tab);
  tabNow.current = tab;
  const claims = useClaims({ landed: () => { const r = readsAfterLanded(tabNow.current); setSends((n) => n + 1); if (r.list) setListReads((n) => n + 1); setPanelReads((n) => n + 1); }, toActivity: () => openTab("activity"), chains: () => latest.current.chains, signers: signers.current, wallets: () => latest.current.wallets, refresh: () => { setListReads((n) => n + 1); setPanelReads((n) => n + 1); }, todo, updates, receive: bridge.kind === "ready" && bridge.switches.receive === true, fee: bridge.kind === "ready" && bridge.switches.fee === true, solanaName: wallet.names.solana });
  // An update that was done here no longer waits: the number counts the ones still to do.
  const counts = pendingCounts(lists.claim, lists.activity, updates.filter((u) => claims.uiOf(updateId(u)).kind !== "done").length, (t) => t.recording === true && inRome(claims.uiOf(t.id)), messagesReady.kind === "ready" && messagesReady.more);
  // The Claim tab keeps a row whose claim, move or receive was signed here while the tab stays open: the 10 s read no longer drops it. The numbers count the list as read.
  const shownClaim = useRef<TransferView[]>([]);
  const claimList = tab === "claim" ? keepSigned(paged.claim, shownClaim.current, (id) => claims.uiOf(id).kind === "done") : paged.claim;
  shownClaim.current = tab === "claim" && claimList.kind === "ready" ? claimList.transfers : [];
  const history = tab === "claim" ? claimList : hasFilter(filter) ? paged.filtered : paged.activity;
  // The record the list holds seeds the panel, so it opens whole at once and the scroll lands on all of it.
  const onOpenTransfer = (t: TransferView) => { showTransferInAddressBar(t.id); shownId.current = null; setSeed(t); setActiveId(t.id); openTab("bridge"); setScrollToken((n) => n + 1); };

  const onAction = () => {
    if (!signerWallet) { window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { lane: signer } })); return; }
    const want = evmChainIdOf(send, form);
    if (signer !== "evm" || want === null) return;
    setBusy(true);
    setErrorView(null);
    const chainName = sideName(send);
    void import("../wallet/evm")
      .then((m) => m.switchEvmNetwork(want, evmNetworkOf(chains, want)))
      .catch((e: unknown) => { console.error(e); setErrorView(explain(e instanceof RowError ? e : new RowError("A16", { variant: isRejected(e) ? "cancelled" : "failed", chain: chainName }, isRejected(e) ? null : wordsOf(e)), { lane: "evm" })); })
      .finally(() => setBusy(false));
  };

  return (
    <NewScreensWired
      tab={tab} chains={chains} tokens={tokens} loadFailed={loadFailed} onRetryLoad={() => setLoadTry((n) => n + 1)} onRetryQuote={() => setRefresh((n) => n + 1)} bridge={bridge} wallets={wallets} custom={custom} evmChainId={evmChainId}
      ethereumChainId={network.ethereumChainId} romeChainId={network.romeChainId}
      quote={quote} direction={direction} romeSide={romeSide} romeId={romeChoice} otherId={otherId} mint={pasted ? null : token?.mint ?? null} amount={amount} balance={balance} balances={balances} recipientBalances={recipientBalances} ownSol={ownSol} feeWait={bridge.kind === "ready" && bridge.switches.fee === true && feeLamports === null} exitOnly={exitOnly}
      error={error} errorView={errorView} busy={busy} run={run} panel={panel} history={history} more={paged.more} filter={{ value: filter, onChange: changeFilter, seen: paged.activity.kind === "ready" ? paged.activity.transfers : NONE_ROWS }} counts={counts} claims={claims} messagesReady={messagesReady} onMessagesMoved={() => setListReads((n) => n + 1)} onOpenTransfer={onOpenTransfer} onBridge={onBridge}
      add={addControl} onBridgeIt={onBridgeIt} onBridgeToken={onBridgeToken}
      onSendToken={(t, romeNetworkId) => { const h = sendHandoff(t, romeNetworkId, chains); addToList(t); setPasted(null); setMint(h.mint); setAmount(""); pickDirection(t.legacy === true ? "fromRome" : "toRome"); setRomeChoice(h.romeId); setRomeSide("solana"); if (h.otherId !== null) setOther(h.otherId); openTab("bridge"); }}
      onCloseTransfer={() => { clearTransferInAddressBar(); setActiveId(null); setSeed(null); shownId.current = null; }}
      onBridgeFrom={(t, romeId) => { setPasted(t); setAmount(""); setOther(t.chain.networkId); pickDirection("toRome"); setRomeChoice(romeId); setRomeSide("rome"); openTab("bridge"); }}
      signers={signers.current} pasted={pastedLive} onPasted={(p) => { setPasted(p); setAmount(""); if (p) { setOther(p.chain.networkId); pickDirection("toRome"); } }}
      onUseMyWallet={() => setCustom(null)} onTab={openTab} onDirection={setDirectionChoice} onRomeSide={setRomeSide} onRomeChain={(id) => { setRomeChoice(id); setRomeSide("rome"); }} onOther={(id) => { if (pasted && pasted.chain.networkId !== id) leavePasted(); setOther(id); }}
      onMint={(m) => { setPasted(null); setMint(m); setAmount(""); }} onAmount={(t) => setAmount(cleanAmount(t, token ? placesOf(token) : 18))} onAction={onAction}
    />
  );
}

export function BridgeApp() {
  return <BridgeStateProvider><ThemeProvider><Bridge /></ThemeProvider></BridgeStateProvider>;
}
