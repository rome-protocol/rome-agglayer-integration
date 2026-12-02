import { buildView } from "../errors/view";
import { factsFailure } from "../addtoken/useMintFacts";
import { AddError } from "../addtoken/api";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import type { AddViewProps } from "../addtoken/viewProps";
import { AUTH, OTHER, facts } from "../addtoken/fixtures";
import type { FactsState } from "../addtoken/useMintFacts";
import type { MintFacts } from "../addtoken/api";
import type { ClaimControl } from "../claim/control";
import type { ClaimUi } from "../claim/run";
import type { HistoryState } from "../history/list";
import { transfer } from "../status/fixtures";
import { NewAddTokenView } from "./AddPage";
import { NewLists } from "./Lists";
import { NewScreens } from "./NewScreens";
import { endMark, statusTone, viaOf } from "./model";

const list = <T,>(...items: T[]): T[] => items;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains: ChainView[] = [
  view({ networkId: 1, name: "Rome Hadrian", kind: "rome", bridge: null }),
  view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", bridge: { name: "AggLayer", by: "Polygon" } }),
  view({ networkId: 9, name: "Katana Bokuto", kind: "agglayer", autoClaim: true, bridge: { name: "AggLayer" } }),
];
const plain = (h: string) => h.replace(/<span class="sg-whole">([^<]*)<\/span><span class="sg-dec">([^<]*)<\/span>/g, "$1$2").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const control = (ui: Record<string, ClaimUi> = {}, over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: (id) => ui[id] ?? { kind: "idle" }, busy: false, run: vi.fn(), ...over });
const ready = (transfers: TransferView[], partial = false): HistoryState => ({ kind: "ready", transfers, partial });
const lists = (tab: "claim" | "activity", history: HistoryState, claims?: ClaimControl, open = true) =>
  renderToStaticMarkup(<NewLists tab={tab} history={history} chains={chains} open={open} activeId={null} onOpen={() => {}} claims={claims} />);

// The rows of the canvas: a move to a Solana wallet, a claim by hand, a stuck transfer into Rome, a claimed and a received one.
const toSolana = transfer("in_rome_account", { id: "a", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, token: { symbol: "USDT", decimals: 6 }, amount: "25000000" });
const byHand = transfer("ready_to_claim", { id: "b" });
const stuck = transfer("settled", { id: "c", direction: "in", needsAttention: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, token: { symbol: "WETH", decimals: 18 }, amount: "20000000000000000" });
const claimed = transfer("claimed", { id: "d", fromSolanaWallet: true, token: { symbol: "mSOL", decimals: 9 }, amount: "500000000" });
const received = transfer("received", { id: "e", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, token: { symbol: "JUP", decimals: 6 }, amount: "1000000" });

describe("the bridge tag of a row", () => {
  it("is the bridge the record names, which a later bridge does not change", () => {
    expect(viaOf({ ...byHand, bridge: { name: "CCTP" } }, chains)).toBe("via CCTP");
  });
  it("else the chain list's bridge for the end that is not the home side, the same either way round", () => {
    expect(viaOf(byHand, chains)).toBe("via AggLayer");
    expect(viaOf(toSolana, chains)).toBe("via AggLayer");
    expect(viaOf({ ...byHand, destination: { networkId: 9, name: "Katana Bokuto" } }, chains)).toBe("via AggLayer");
  });
  it("is nothing when neither says, never a fixed name", () => {
    expect(viaOf(byHand, null)).toBeNull();
    expect(viaOf(byHand, chains.map((c) => ({ ...c, bridge: null })))).toBeNull();
    expect(viaOf(byHand, chains.map((c) => ({ ...c, bridge: { name: "  " } })))).toBeNull();
  });
  it("is not on a row: the row says the route once, the bridge is for the transfer's own view", () => {
    expect(lists("activity", ready([byHand]), undefined)).not.toContain("sg-via");
    expect(lists("claim", ready([byHand]), undefined)).not.toContain("sg-via");
  });
});

describe("the marks and the status pills", () => {
  it("name the chain by what the chain list says it is: Solana for a Solana wallet, Ethereum, Rome, else an AggLayer chain with its first letter", () => {
    expect(endMark({ networkId: 1, name: "Solana", solana: true }, chains).chain.kind).toBe("solana");
    expect(endMark({ networkId: 0, name: "Ethereum Sepolia" }, chains).chain.kind).toBe("ethereum");
    expect(endMark({ networkId: 1, name: "Rome Hadrian" }, chains).chain.kind).toBe("rome");
    expect(endMark({ networkId: 9, name: "Katana Bokuto" }, chains)).toEqual({ chain: { kind: "agglayer", name: "Katana Bokuto", logo: null }, name: "Katana Bokuto" });
    expect(endMark({ networkId: 77, name: "Unknown" }, null).chain).toEqual({ kind: "agglayer", name: "Unknown", logo: null });
  });
  it("draw purple for what waits or has arrived, amber for a look, green when over, plain on the way", () => {
    expect(statusTone(toSolana)).toBe("act");
    expect(statusTone(byHand)).toBe("act");
    expect(statusTone(stuck)).toBe("attn");
    expect(statusTone(claimed)).toBe("good");
    expect(statusTone(received)).toBe("good");
    expect(statusTone(transfer("sent"))).toBe("");
    expect(statusTone(transfer("certified"))).toBe("");
    expect(statusTone(transfer("settled"))).toBe("");
  });
});

describe("the Activity page", () => {
  // The fixtures are dated 2026-10-30; a row over a month old shows its date, so the clock is pinned while the page renders.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-30T12:00:00Z"));
  const out = lists("activity", ready([toSolana, byHand, stuck, claimed, received]));
  vi.useRealTimers();
  it("is the page name over the line and the lede, with each transfer's amount, route, bridge, status and time", () => {
    expect(out).toContain('<h1 class="sg-title">Activity.</h1>');
    expect(out).not.toContain("Enabled by");
    expect(plain(out)).toContain("Newest first.");
    // Two lines: the amount and the status, then the route (the test network without its leading "Ethereum") and how long ago.
    expect(plain(out)).toMatch(/25 USDT Ready to move Sepolia → Solana · .+ ago/);
    expect(plain(out)).toMatch(/1\.5 wSOL Ready to claim Rome Hadrian → Sepolia · /);
    expect(plain(out)).toMatch(/0\.02 WETH Needs a look Sepolia → Rome Hadrian · /);
    expect(plain(out)).not.toContain("via AggLayer");
    expect(out).toContain('<span class="sg-status act">Ready to move</span>');
    expect(out).toContain('<span class="sg-status act">Ready to claim</span>');
    expect(out).toContain('<span class="sg-status attn">Needs a look</span>');
    expect(out.match(/<span class="sg-status good">Arrived<\/span>/g)).toHaveLength(2);
    expect(out.match(/class="sg-when"/g)).toHaveLength(5);
  });
  it("has the marks of both ends in each row, and no claim button", () => {
    expect(out.match(/class="sg-cm solana"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(out).toContain('class="sg-cm ethereum"');
    expect(out).toContain('class="sg-cm rome"');
    expect(out).not.toContain("sg-act");
  });
  it("opens the transfer a row names", () => {
    const html = lists("activity", ready([byHand]));
    expect(html).toMatch(/<button type="button" class="sg-lrow act two"/);
  });
  it("is a button per row so the list can be used from the keyboard, and marks the transfer being followed", () => {
    const html = renderToStaticMarkup(<NewLists tab="activity" history={ready([byHand])} chains={chains} open activeId={byHand.id} onOpen={() => {}} />);
    expect(html).toContain('aria-current="true"');
  });
  it("says no transfers yet, in its own card, when the list is empty: with a wallet, bridging open or not, and with none", () => {
    expect(plain(lists("activity", ready([])))).toContain("No transfers yet Sends show here.");
    expect(plain(lists("activity", ready([]), undefined, false))).toContain("Bridging is not open yet.");
    const none = lists("activity", { kind: "none" });
    expect(plain(none)).toContain("Connect a wallet to see your transfers.");
    expect(plain(none)).not.toContain("No transfers yet");
    expect(none).toContain('<button type="button" class="sg-cta">Connect a wallet</button>');
    expect(none).toContain('class="sg-empty-card"');
  });
  it("says Loading… while the switches load, Could not reach Solgate. with Retry when they fail, and that bridging is not open only once they are read and off", () => {
    const withSwitches = (switches?: "loading" | "failed") => renderToStaticMarkup(<NewLists tab="claim" history={ready([])} chains={chains} open={false} switches={switches} activeId={null} onOpen={() => {}} />);
    expect(plain(withSwitches("loading"))).toContain("Loading…");
    expect(plain(withSwitches("loading"))).not.toContain("Bridging is not open yet.");
    expect(plain(withSwitches("failed"))).toContain("Solgate is unavailable. Try again in a minute. Retry");
    expect(withSwitches("failed")).toContain('<button type="button" class="sg-ilink">Retry</button>');
    expect(plain(withSwitches("failed"))).not.toContain("Bridging is not open yet.");
    expect(plain(withSwitches())).toContain("Bridging is not open yet.");
  });
  it("says it is loading and that it failed, and that some could not be loaded", () => {
    expect(plain(lists("activity", { kind: "loading" }))).toContain("Loading…");
    expect(plain(lists("activity", { kind: "failed" }))).toContain("Solgate cannot load your transfers. Existing transfers are unaffected.");
    expect(plain(lists("activity", ready([byHand], true)))).toContain("Some transfers did not load.");
    // These two are not drawn in the canvas, so their card carries the line alone, not the page's name over again.
    const loading = lists("activity", { kind: "loading" });
    expect(loading).toContain('<section class="sg-empty-card" aria-label="Activity"><p>Loading…</p></section>');
    expect(lists("claim", { kind: "failed" })).not.toContain("<h2>");
  });
});

describe("the Claim page", () => {
  const token: TokenEntry = { address: "0xcc", mint: "M", symbol: "wJUP", name: "Jupiter", decimals: 6 };
  const claims = control({}, { updates: [token], update: vi.fn() });
  const out = lists("claim", ready([byHand, toSolana]), claims);
  it("lists each transfer to claim with what to do and its button first, then the update", () => {
    expect(out).toContain('<h1 class="sg-title">Claim.</h1>');
    expect(plain(out)).toContain("Waiting for you.");
    expect(plain(out)).toContain("wJUP Solana wallet version Update");
    expect(out.indexOf("Update</button>")).toBeGreaterThan(out.indexOf('<span class="sg-dec">.5</span> wSOL'));
    expect(plain(out)).toContain("Ready to claim 2");
    expect(plain(out)).toContain("1.5 wSOL Rome Hadrian → Sepolia Claim");
    expect(plain(out)).toContain("25 USDT Sepolia → Solana Move to my wallet");
  });
  it("keeps the claim caveat in the route line's tooltip, not on a line of its own", () => {
    expect(plain(out)).not.toContain("You claim on Ethereum Sepolia.");
    expect(out).toContain("tip tip-block");
  });
  it("is two lines: the amount, then the route with the button at its right (no 'via' pill, no status, no time)", () => {
    expect(out).toContain('<div class="sg-lrow top two claim mk"><span class="sg-mark">');
    expect(out).toContain('<span class="sg-actcell"><button type="button" class="sg-act"');
    expect(out).not.toContain("sg-via");
  });
  it("has the button of the claim, the move and the update and no other", () => {
    expect(out.match(/<button type="button" class="sg-act( alt)?"/g)).toHaveLength(3);
    expect(out).not.toContain("sg-status");
  });
  it("has no buttons when the page gives no control", () => {
    expect(lists("claim", ready([byHand, toSolana]))).not.toContain("sg-act");
  });
  it("shows a click's state: busy and disabled, a plain line, an error in red, and no button once done", () => {
    const busy = lists("claim", ready([byHand]), control({ [byHand.id]: { kind: "busy", line: "Approve in your wallet" } }, { busy: true }));
    expect(busy).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Working…<\/button>/);
    expect(plain(busy)).toContain("Approve in your wallet");
    const info = lists("claim", ready([byHand]), control({ [byHand.id]: { kind: "info", line: "Not ready to claim yet. Try again." } }));
    expect(info).toContain('<span class="sg-sub" role="status">Not ready');
    expect(info).toContain('aria-label="Claim on Ethereum Sepolia">Claim</button>');
    const err = lists("claim", ready([byHand]), control({ [byHand.id]: { kind: "error", line: "Your balance is not enough for this." } }));
    expect(err).toContain('<span class="sg-row-err" role="alert">Your balance is not enough for this.</span>');
    const done = lists("claim", ready([byHand]), control({ [byHand.id]: { kind: "done", line: "Claim sent. Waiting for confirmation." } }));
    expect(done).not.toContain('aria-label="Claim on Ethereum Sepolia"');
    expect(plain(done)).toContain("Claim sent.");
  });
  it("says nothing to claim in its own card, and an update alone is not an empty page", () => {
    expect(plain(lists("claim", ready([]), control()))).toContain("Nothing to claim Arrivals show here.");
    expect(plain(lists("claim", { kind: "none" }))).toContain("Connect a wallet to see your claims.");
    expect(lists("claim", ready([]), claims)).not.toContain("sg-empty-card");
  });
});

describe("the Add a token page", () => {
  const noop = () => {};
  const f = (over: Partial<MintFacts> = {}): FactsState => ({ kind: "ready", facts: facts({ mint: OTHER, name: "Samoyed Coin", symbol: "SAMO", decimals: 9, supply: "1000000000000000000", mintAuthority: null, freezeAuthority: null, ...over }) });
  const base: AddViewProps = {
    text: OTHER, onText: noop, facts: f(), solana: TESTNET_SOLANA, open: "open", wallets: { evm: null, solana: "SolWallet1111111111111111111111111111111111" },
    add: { kind: "idle" }, onAdd: noop, onConnect: noop, bridgeFailed: false, onBridgeIt: noop,
  };
  const page = (p: Partial<AddViewProps> = {}) => renderToStaticMarkup(<NewAddTokenView {...base} {...p} />);

  it("shows the page name, the mint box, the token's facts, the cost and the button for a token that can be added", () => {
    const out = page();
    expect(out).toContain('<h1 class="sg-title">Add a token.</h1>');
    expect(plain(out)).toContain("Paste a mint address to add a token.");
    expect(out).toContain('aria-label="Token mint address"');
    expect(plain(out)).toContain("SAMO Samoyed Coin ·");
    expect(plain(out)).toContain("Decimals 9 Supply 1,000,000,000 Mint authority none Freeze authority none");
    expect(plain(out)).toContain("Adding costs ≈ 0.04 SOL, from your wallet.");
    expect(out).toMatch(/<button[^>]*class="sg-cta add"[^>]*>Add SAMO<\/button>/);
    expect(out).toContain('aria-label="Open SAMO in the explorer"');
    expect(out).not.toContain("sg-answers");
  });
  it("shows a mint authority as the short address", () => {
    expect(plain(page({ facts: f({ mintAuthority: AUTH }) }))).toMatch(/Mint authority \S+…\S+ Freeze/);
  });
  it("asks for a connection when no wallet is connected, and says what each step of the add is", () => {
    expect(page({ wallets: { evm: null, solana: null } })).toMatch(/>Connect a Solana wallet<\/button>/);
    expect(page({ add: { kind: "preparing" } })).toContain("Getting your step ready…");
    expect(page({ add: { kind: "signing", index: 1, total: 2, label: "Create", phase: "wallet" } })).toContain("Confirm in your wallet (1 of 2)");
    expect(page({ add: { kind: "signing", index: 1, total: 2, label: "Create", phase: "ready" } })).toContain("Getting step 1 ready…");
    expect(page({ add: { kind: "signing", index: 1, total: 2, label: "Create", phase: "wallet", slow: true } })).toMatch(/role="status">Your wallet has not opened the request/);
    expect(page({ add: { kind: "confirming" } })).toContain("Adding it to the list…");
    expect(page({ add: { kind: "preparing" } })).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"/);
  });
  it("shows an add that failed under the card", () => {
    const out = page({ add: { kind: "failed", message: "Your wallet said no.", view: buildView("A1", {}), cancelled: true } });
    expect(out).toContain('<div class="sg-ans bad" role="alert" data-row="A1"><span class="sg-err-line">You cancelled in your wallet. Nothing was sent.</span></div>');
  });
  it("shows a token already on Solgate, and one just added, with who added it and Bridge it", () => {
    const listed = page({ facts: f({ status: "listed", addedBy: "rome", add: null }) });
    expect(plain(listed)).toContain("SAMO · Already on Solgate · Added by Rome Bridge it");
    expect(listed).not.toContain("sg-cta add");
    const added = page({ add: { kind: "added", token: { address: "0xaa", mint: OTHER, symbol: "SGT22", name: "S", decimals: 6, addedBy: "user" } } });
    expect(plain(added)).toContain("SGT22 · Added · Added by a user Bridge it");
    expect(plain(page({ facts: f({ status: "listed", addedBy: null, add: null }) }))).toContain("SAMO · Already on Solgate Bridge it");
    expect(page({ facts: f({ status: "listed", addedBy: "rome", add: null }), bridgeFailed: true })).toContain("Could not open the Bridge form. Try again.");
  });
  it("gives each refusal in its own words, under the card, and no button", () => {
    const say = (reason: MintFacts["reason"], decimals: number | null = 9) => page({ facts: f({ status: "refused", reason, add: null, ...(decimals === null ? { decimals: null, supply: null } : {}) }) });
    expect(plain(say("usdc", null))).toContain("USDC uses Circle's bridge instead of Solgate.");
    expect(plain(say("armed_hook"))).toContain("runs code on each transfer, so Solgate cannot carry it.");
    expect(plain(say("non_transferable"))).toContain("cannot move between wallets, so Solgate cannot carry it.");
    expect(plain(say("not_a_mint", null))).toContain("Enter a valid Solana token address.");
    // The wrapper factory's reasons and the closed list
    expect(plain(say("no_name"))).toContain("This token has no on-chain name, so Solgate cannot add it.");
    expect(plain(say("external_pointer"))).toContain("This token stores its name elsewhere, so Solgate cannot add it.");
    expect(plain(say("bad_name"))).toContain("has a name Solgate cannot use.");
    expect(plain(say("bad_symbol"))).toContain("has a symbol Solgate cannot use.");
    expect(plain(say("grandfathered"))).toContain("already has a Rome token. Use the existing token.");
    expect(plain(say("not_verified"))).toContain("is not open yet.");
    expect(say("armed_hook")).not.toContain("sg-cta add");
    expect(say("usdc", null)).not.toContain("sg-fcard");
  });
  it("says that text that is not a mint address is not one, and shows nothing else for it", () => {
    const out = page({ text: "hello", facts: { kind: "idle" } });
    expect(out).toContain('<div class="sg-ans bad loose" role="alert">Enter a valid Solana token address.</div>');
    expect(out).toContain('aria-invalid="true"');
    expect(out).not.toContain("sg-fcard");
    expect(page({ text: "", facts: { kind: "idle" } })).not.toContain("sg-answers");
  });
  it("says it is not open yet and has no button, still letting a token be checked", () => {
    const out = page({ open: "closed" });
    expect(out).toContain('<div class="sg-ans quiet">Adding tokens is not open yet.</div>');
    expect(out).not.toContain("sg-cta add");
    expect(out).toContain("sg-fcard");
    expect(page({ open: "unknown" })).toMatch(/<button[^>]*disabled=""[^>]*>Add SAMO<\/button>/);
  });
  it("says why a token with no name of its own cannot be added, with no name form and no button (the own-name form is gone)", () => {
    const refused = f({ status: "refused", reason: "no_name", name: null, symbol: null, add: null });
    const out = page({ facts: refused });
    expect(plain(out)).toContain("This token has no on-chain name, so Solgate cannot add it.");
    for (const gone of ['aria-label="Name and symbol"', 'placeholder="Name"', 'placeholder="Symbol"', "Add your own", "sg-cta add"]) expect(out, gone).not.toContain(gone);
    // A mint with no symbol is headed by its short address.
    expect(plain(out)).toContain("none declared");
  });
  it("says it is checking, and that it could not check", () => {
    expect(plain(page({ facts: { kind: "loading" } }))).toContain("Checking…");
    expect(page({ facts: { kind: "failed" } })).toContain("Solgate cannot check this token right now.");
  });
  it("shows the API's own retry line when Solana did not give the token's name just now, with Try again", () => {
    const view = factsFailure(new AddError(409, "metadata_unreadable", "Could not read this token's name from Solana. Try again."));
    const out = page({ facts: { kind: "failed", message: view.message, view }, onRetry: () => {} });
    expect(plain(out)).toContain("Solgate could not read this token's name on Solana. Try again.");
    expect(plain(out)).not.toContain("Solgate cannot check this token right now.");
    expect(out).toContain("Try again</button>");
  });
  it("lists Token-2022 features when the mint carries them", () => {
    const out = page({ facts: f({ tokenProgram: "token-2022", extensions: { permanentDelegate: null, transferFee: { basisPoints: 50, maximumFee: "0" }, transferHook: null, nonTransferable: false } }) });
    expect(plain(out)).toContain("Token-2022 features Transfer fee 0.5%");
    expect(plain(page())).not.toContain("Token-2022 features");
  });
});

describe("the pages inside the new screens", () => {
  const noop = () => {};
  const SOL_MINT = "So11111111111111111111111111111111111111112";
  const base: ScreenProps = {
    tab: "claim", chains, tokens: list(), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
    ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null,
    quote: { kind: "idle" }, error: null, busy: false,
    onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
  };
  const screen = (p: Partial<ScreenProps>) => renderToStaticMarkup(<NewScreens {...base} {...p} />);
  it("are in the new look under the bar, with no page of the old screens", () => {
    for (const [tab, name] of [["claim", "Claim"], ["activity", "Activity"], ["add", "Add a token"]] as const) {
      const out = screen({ tab });
      expect(out).toContain(`<h1 class="sg-title">${name}.</h1>`);
      expect(out).toContain('aria-current="page"');
      for (const old of ["sg-legacy", 'class="stage"', 'class="eyebrow"', "wallet-pills", "Connect wallet</button>"]) expect(out).not.toContain(old);
    }
  });
  it("follow the connected wallets: a list for the history the page holds, and the empty cards by what is connected", () => {
    expect(plain(screen({ tab: "activity", wallets: { evm: null, solana: null } }))).toContain("Connect a wallet to see your transfers.");
    expect(plain(screen({ tab: "activity", wallets: { evm: "0xaa", solana: null } }))).toContain("No transfers yet Sends show here.");
    expect(plain(screen({ tab: "activity", wallets: { evm: "0xaa", solana: null }, history: ready([received]) }))).toContain("1 JUP");
  });
  it("say adding is not open when the outbound switch is off", () => {
    expect(plain(screen({ tab: "add", bridge: { kind: "ready", switches: { outbound: false, inbound: true } } }))).toContain("Adding tokens is not open yet.");
  });
});

describe("the files", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  it("take the colours of the canvas for the answers and the pills", () => {
    for (const v of ["#e3b5cf", "#fbeef4", "#7a1f4f"]) expect(css).toContain(v);
    expect(css).toContain(".sg-status.attn");
    expect(css).not.toContain(".sg-legacy");
  });
  it("draw the name and symbol box and the Bridge it button of an answer as the canvas does", () => {
    expect(css).toMatch(/\.sg-ns \{ background: var\(--bg-surface\);/);
    expect(css).toMatch(/\.sg-ns input \{[^}]*background: var\(--bg-page\);/);
    expect(css).toContain(".sg-ans .sg-act { padding: 7px 14px; font-weight: 400; margin-top: 0; align-self: center; flex-shrink: 0; }");
  });
});
