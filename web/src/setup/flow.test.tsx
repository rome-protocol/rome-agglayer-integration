import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { ADAPTER, evmBySolgate, evmShown, ROME_TOKEN, solanaBySolgate, solanaNeedsEvm, solanaShown, evmPending } from "./fixtures";
import { MakeCard, SetupRunView, type MakeCardProps, type RunView } from "./SetupFlow";
import { journeyOf, rowsOf } from "./model";

const noop = () => {};
const alpha: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, explorerUrl: "https://rome.example" };
const meta = { name: "Chainlink", symbol: "LINK", decimals: 18 };
const EVM = "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
/** The words on the screen: a tooltip's words are in the page for a screen reader, but not on the screen until hovered. */
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const card = (over: Partial<MakeCardProps> = {}) => renderToStaticMarkup(
  <MakeCard
    meta={meta} address={ROME_TOKEN} rome={alpha} comesFrom="Ethereum Sepolia" answer={evmShown} other={null} lane="evm" wallets={{ evm: EVM, solana: null }} walletNames={{ evm: "MetaMask", solana: null }}
    logo file={null} fileError={null} short={null} onChoose={noop} onLane={noop} onStart={noop} onConnect={noop} {...over}
  />,
);

describe("the short card for a token on a Rome chain that can be made bridgeable", () => {
  it("is the token with its short address, what Solana wallets will show, an optional logo, one cost line with the signatures, the payer, and one button", () => {
    const t = text(card());
    for (const line of ["LINK", "Chainlink · from Ethereum Sepolia", "0xc0c0…c0c0", "In Solana wallets Chainlink (Rome) · LINK", "Logo Optional Add image", "Cost ≈ 1.2 USDC · 3 signatures", "Paid with MetaMask · 0x5667…e597", "Make it bridgeable to Solana"]) expect(t).toContain(line);
  });
  it("says on the card that the logo is its own step, not that an Add logo button is there (none is)", () => {
    const t = text(card());
    expect(t).toContain("Its own step, one more signature.");
    expect(t).not.toContain("press Add logo");
  });
  it("links the token's address to the Rome chain's explorer, named for the token", () => {
    const html = card();
    expect(html).toContain('href="https://rome.example/address/' + ROME_TOKEN + '"');
    expect(html).toContain('aria-label="Open LINK in the explorer"');
    expect(card({ rome: { ...alpha, explorerUrl: null } })).not.toContain("in the explorer");
  });
  it("is short: no steps list, no totals, no paragraph of who pays, none of the old rows", () => {
    const t = text(card());
    for (const gone of ["Three steps", "Network fee", "Pay the setup fee", "Finish the setup", "Network fees in all", "Setup fee", "Comes from", "Decimals", "top-up", "Who pays", "Paid by you"]) expect(t).not.toContain(gone);
    expect(t.split(" ").length).toBeLessThan(45);
  });
  it("shows a Solana payer's price in SOL, with its two signatures, and never USDC", () => {
    const t = text(card({ answer: solanaShown, lane: "solana", wallets: { evm: null, solana: SOL }, walletNames: { evm: null, solana: "Phantom" } }));
    expect(t).toContain("Cost ≈ 0.15 SOL · 2 signatures");
    expect(t).toContain("Paid with Phantom · BsdL…YxMX");
    expect(t).not.toContain("USDC");
  });
  it("counts the logo as one more signature once an image is picked, and shows the picked file with Change", () => {
    const t = text(card({ file: { name: "link.png", size: 18 * 1024 } }));
    expect(t).toContain("Logo link.png · 18 KB Change");
    expect(t).toContain("· 4 signatures");
    expect(t).not.toContain("Add image");
  });
  it("has no logo row when the logo is off (token details off: the API serves no upload then)", () => {
    const t = text(card({ logo: false }));
    expect(t).not.toContain("Logo");
    expect(t).toContain("· 3 signatures");
  });
  it("tells a refused image in plain words under the logo row", () => {
    expect(text(card({ fileError: "The image is larger than 256 KB." }))).toContain("The image is larger than 256 KB.");
  });
  it("shows both wallets when both are connected: each with its own price and signatures, the chosen one pressed", () => {
    const html = card({ wallets: { evm: EVM, solana: SOL }, walletNames: { evm: "MetaMask", solana: "Phantom" }, other: solanaShown });
    const t = text(html);
    expect(t).toContain("MetaMask ≈ 1.2 USDC · 3 signatures");
    expect(t).toContain("Phantom ≈ 0.15 SOL · 2 signatures");
    expect(html).toMatch(/role="group"[^>]*aria-label="Paid with"/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*MetaMask/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Phantom/);
    expect(t).not.toContain("Cost ≈");
  });
  it("with the setup by Solgate off the Solana choice says it needs an EVM wallet and cannot be chosen (a Solana wallet cannot send the finish)", () => {
    const html = card({ wallets: { evm: EVM, solana: SOL }, walletNames: { evm: "MetaMask", solana: "Phantom" }, other: solanaNeedsEvm });
    expect(text(html)).toContain("Phantom Needs an EVM wallet");
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Phantom/);
    expect(html).not.toMatch(/<button[^>]*aria-pressed="true"[^>]*disabled/);
  });
  it("shows the other wallet without a price while its answer is not in", () => {
    const t = text(card({ wallets: { evm: EVM, solana: SOL }, walletNames: { evm: "MetaMask", solana: "Phantom" }, other: null }));
    expect(t).toContain("Phantom");
    expect(t).not.toContain("0.15 SOL");
  });
  it("says a wallet is not connected, and the button connects the payer's kind in place of starting", () => {
    const none = card({ wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, other: solanaShown });
    expect(text(none)).toContain("An EVM wallet Not connected · ≈ 1.2 USDC · 3 signatures");
    expect(text(none)).toContain("Connect an EVM wallet");
    expect(text(none)).not.toContain("Make it bridgeable to Solana");
    expect(text(card({ lane: "solana", answer: solanaShown, wallets: { evm: EVM, solana: null }, walletNames: { evm: "MetaMask", solana: null } }))).toContain("Connect a Solana wallet");
  });
  it("says one short line with both amounts when the wallet holds less than the cost, and holds the button", () => {
    const html = card({ short: { have: "0.40 USDC on Rome Alpha", need: "≈ 1.2 USDC" } });
    expect(text(html)).toContain("You have 0.40 USDC on Rome Alpha. This needs ≈ 1.2 USDC.");
    expect(html).toMatch(/role="alert"/);
    expect(html).toMatch(/<button[^>]*class="sg-cta"[^>]*disabled=""[^>]*>Make it bridgeable to Solana/);
    expect(card()).not.toMatch(/<button[^>]*class="sg-cta"[^>]*disabled/);
  });
  it("carries on a setup already begun, and costs only what is left", () => {
    const t = text(card({ answer: evmPending }));
    expect(t).toContain("Cost ≈ 6.4 USDC · 2 signatures");
    expect(t).toContain("Make it bridgeable to Solana");
  });
  it("has a star for favorites on the token", () => {
    expect(card({ star: { on: true, onToggle: noop } })).toContain('aria-label="Remove LINK from favorites"');
    expect(card()).not.toContain("favorites");
  });
});

const view = (over: Partial<RunView> = {}): RunView => ({
  found: { address: ROME_TOKEN, name: "Chainlink", symbol: "LINK", decimals: 18, balance: null }, chain: alpha, comesFrom: "Ethereum Sepolia", tag: { kind: "rome", chain: alpha }, lane: "evm", walletName: "MetaMask", wallet: EVM,
  answer: evmShown, adapter: undefined, meta, rows: rowsOf(evmShown), at: 1, phase: { kind: "working" }, stage: "checking", since: 0, gated: "metadata", entry: null, solanaLink: () => null,
  logo: { on: true, state: "none", error: null, file: null }, onChoose: noop, onAddLogo: noop, onRetry: noop, onGo: noop, onSend: noop, onAnother: noop, onClose: noop, ...over,
});

describe("the logo's step in the progress", () => {
  const withLogo = (over: Partial<RunView> = {}) => view({ rows: rowsOf(evmShown, true), adapter: ADAPTER, at: 1, gated: "logo", ...over });
  it("is the second of four, between Begin and Name it, with its own button (Sign to add the logo) and no other row's wording", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...withLogo()} />));
    for (const line of ["Step 1 of 4: Begin", "Step 2 of 4: Logo", "Step 3 of 4: Name it", "Step 4 of 4: Finish", "Add the logo Sign in MetaMask. No network fee Now", "Sign to add the logo"]) expect(t).toContain(line);
    expect(t.indexOf("Step 2 of 4: Logo")).toBeLessThan(t.indexOf("Step 3 of 4: Name it"));
    // The step is the logo's place: no second Add logo row under the list.
    expect(t).not.toContain("Optional");
  });
  it("says a failed or refused signature at the step, with Try again and Continue without the logo", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...withLogo({ gated: null, phase: { kind: "failed", message: "The wallet did not sign the logo." }, onSkipLogo: noop })} />));
    expect(t).toContain("The wallet did not sign the logo. Try again Continue without the logo");
  });
  it("offers no Continue without the logo on any other step", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ phase: { kind: "failed", message: "x" }, onSkipLogo: noop })} />));
    expect(t).not.toContain("Continue without the logo");
  });
  it("is not in the list when no image was picked", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view()} />));
    expect(t).not.toContain("Step 2 of 4");
    expect(t).not.toContain("Sign to add the logo");
  });
});

describe("the progress: the steps, each saying who acts", () => {
  it("is Making it bridgeable, with the count, the token, the paying wallet and the rows: done (what was paid), now and next", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view()} />));
    for (const line of ["Making it bridgeable.", "2 of 3", "Chainlink (Rome)", "LINK · from Ethereum Sepolia", "0x5667…e597", "Make the Solana token 0.01 USDC fee · 0.58 USDC paid Done", "Put the name on Solana Sign in MetaMask Now", "Open the bridge path Sign in MetaMask. A few minutes Next"]) expect(t).toContain(line);
    for (const line of ["Step 1 of 3: Begin", "Step 2 of 3: Name it", "Step 3 of 3: Finish"]) expect(t).toContain(line);
  });
  it("numbers the steps 1, 2, 3 in their circles, and shows a check on the done one", () => {
    const html = renderToStaticMarkup(<SetupRunView {...view()} />);
    expect(html).toContain('<span class="n">✓</span>');
    expect(html).toContain('<span class="n">2</span>');
    expect(html).toContain('<span class="n">3</span>');
    expect(html).not.toContain('<span class="n">II</span>');
  });
  it("gives the current step its own button, and the next steps a button that waits; the done step has none", () => {
    const html = renderToStaticMarkup(<SetupRunView {...view()} />);
    expect(html.match(/<button[^>]*class="sg-cta"[^>]*>Sign in MetaMask<\/button>/g)).toHaveLength(1);
    expect(html.match(/<button[^>]*class="sg-ghost"[^>]*disabled=""[^>]*>Sign in MetaMask<\/button>/g)).toHaveLength(1);
    // Done shows a check, no button; the progress is not drawn while the wallet waits for the press.
    expect(html).not.toContain("sg-su-progress");
  });
  it("shows a progress with what is happening and the time it has taken while a step works, and no button then", () => {
    for (const [stage, words] of [["checking", "Checking where this step stands."], ["signing", "Confirm in MetaMask. Then it goes on chain."], ["signingLogo", "Confirm in MetaMask."], ["confirming", "Sent. Waiting for Rome to show it."]] as const) {
      const html = renderToStaticMarkup(<SetupRunView {...view({ stage, gated: null, since: Date.now() })} />);
      expect(text(html)).toContain(words);
      expect(html).toContain('role="status"');
      expect(html).toMatch(/class="sg-su-elapsed" aria-hidden="true">0:0\d</);
      expect(html).not.toMatch(/<button[^>]*class="sg-cta"/);
    }
  });
  it("shows no button on a step Solgate sends: it says Solgate does it, with a progress while it works", () => {
    const html = renderToStaticMarkup(<SetupRunView {...view({ answer: evmBySolgate, rows: rowsOf(evmBySolgate), at: 1, stage: "solgate", gated: null, since: Date.now() })} />);
    expect(text(html)).toContain("Put the name on Solana Solgate does this. Nothing to sign Now");
    expect(text(html)).toContain("Solgate is on it. Nothing to sign.");
    expect(html).not.toMatch(/<button[^>]*class="sg-cta"/);
    expect(html).not.toMatch(/<button[^>]*class="sg-ghost"[^>]*disabled/);
  });
  it("opens a begun setup on its next step, with the earlier steps shown as done: the whole journey stays on the screen", () => {
    const { rows, at } = journeyOf(evmPending);
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ answer: evmPending, rows, at })} />));
    expect(t).toContain("2 of 3");
    expect(t).toContain("Step 1 of 3: Begin Make the Solana token Done Done");
    expect(t).toContain("Step 2 of 3: Name it");
    expect(t).toContain("Step 3 of 3: Finish");
  });
  it("offers the logo in the steps once the setup is begun, with the picked image and one button", () => {
    const picked = { name: "link.png", size: 4096 };
    expect(text(renderToStaticMarkup(<SetupRunView {...view({ adapter: ADAPTER, logo: { on: true, state: "none", error: null, file: picked } })} />))).toContain("link.png · 4 KB Change Pick the image, then press Add logo. Add logo");
    expect(text(renderToStaticMarkup(<SetupRunView {...view({ adapter: undefined, logo: { on: true, state: "none", error: null, file: picked } })} />))).not.toContain("Add logo");
    expect(text(renderToStaticMarkup(<SetupRunView {...view({ adapter: ADAPTER, logo: { on: false, state: "none", error: null, file: null } })} />))).not.toContain("Logo");
  });
  it("has no logo stop: the logo is picked on the card", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ at: 0 })} />));
    for (const gone of ["Choose image", "Skip", "Add logo", "Optional. Free.", "cannot change it afterwards"]) expect(t).not.toContain(gone);
  });
  it("shows a Solana payer's bridge path row as Solgate's, with nothing to sign, before the name, and its SOL figures", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ lane: "solana", walletName: "Phantom", wallet: SOL, answer: solanaShown, rows: rowsOf(solanaShown), at: 1 })} />));
    expect(t).toContain("2 of 3");
    expect(t).toContain("Make the Solana token 0.08 SOL fee · ≈ 0.05 SOL paid Done");
    expect(t).toContain("Open the bridge path Solgate does this. Nothing to sign. A few minutes Now");
    expect(t).toContain("Put the name on Solana Sign in Phantom");
    expect(t.indexOf("Open the bridge path")).toBeLessThan(t.indexOf("Put the name on Solana"));
    expect(t).not.toContain("USDC");
  });
  it("counts what is left of a begun setup", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ answer: evmPending, rows: rowsOf(evmPending), at: 0 })} />));
    expect(t).toContain("1 of 2");
    expect(t).not.toContain("Make the Solana token");
  });
  it("draws the name from the values begin sends, cut as the metadata cuts them, and never promises a name it has not read", () => {
    expect(text(renderToStaticMarkup(<SetupRunView {...view({ meta: { name: "A very long bridged token name indeed", symbol: "LONGSYMBOL.e", decimals: 6 } })} />))).toContain("A very long bridged token (Rome)");
    const none = text(renderToStaticMarkup(<SetupRunView {...view({ meta: null })} />));
    expect(none).toContain("Chainlink LINK · from Ethereum Sepolia");
    expect(none).not.toContain("(Rome)");
  });
  it("can be closed, and offers Try again when a call failed", () => {
    expect(renderToStaticMarkup(<SetupRunView {...view()} />)).toMatch(/aria-label="Close"/);
    expect(text(renderToStaticMarkup(<SetupRunView {...view({ at: 0, phase: { kind: "failed", message: "You cancelled in your wallet." } })} />))).toContain("You cancelled in your wallet. Try again");
  });
  it("is drawn in the page, never as a dialog over it", () => {
    const html = renderToStaticMarkup(<SetupRunView {...view()} />);
    expect(html).toContain("sg-inline");
    expect(html).not.toContain("sg-veil");
    expect(html).not.toContain('aria-modal');
  });
});

describe("with SETUP_BY_SOLGATE on: one signature, and rows II and III are Solgate's for either wallet", () => {
  it("the card says one cost line with one signature, two with a logo, for an EVM wallet in USDC and a Solana wallet in SOL", () => {
    expect(text(card({ answer: evmBySolgate }))).toContain("Cost ≈ 17.5 USDC · 1 signature");
    expect(text(card({ answer: solanaBySolgate, lane: "solana", wallets: { evm: null, solana: SOL }, walletNames: { evm: null, solana: "Phantom" } }))).toContain("Cost ≈ 0.17 SOL · 1 signature");
    expect(text(card({ answer: evmBySolgate, file: { name: "link.png", size: 18 * 1024 } }))).toContain("· 2 signatures");
  });
  it("the progress says Solgate does rows II and III with nothing to sign, III adding the wait, for an EVM wallet", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ answer: evmBySolgate, rows: rowsOf(evmBySolgate), at: 1 })} />));
    expect(t).toContain("2 of 3");
    expect(t).toContain("Make the Solana token 11 USDC fee · 6.50 USDC paid Done");
    expect(t).toContain("Put the name on Solana Solgate does this. Nothing to sign Now");
    expect(t).toContain("Open the bridge path Solgate does this. Nothing to sign. A few minutes Next");
    expect(t).not.toContain("Sign in");
  });
  it("and for a Solana wallet, in SOL", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ lane: "solana", walletName: "Phantom", wallet: SOL, answer: solanaBySolgate, rows: rowsOf(solanaBySolgate), at: 1 })} />));
    expect(t).toContain("Make the Solana token 0.12 SOL fee · ≈ 0.05 SOL paid Done");
    expect(t).toContain("Put the name on Solana Solgate does this. Nothing to sign Now");
    expect(t).not.toContain("USDC");
  });
  it("shows a done name and finish as done by Solgate", () => {
    const t = text(renderToStaticMarkup(<SetupRunView {...view({ answer: evmBySolgate, rows: rowsOf(evmBySolgate), at: 2 })} />));
    expect(t).toContain("Put the name on Solana Done by Solgate Done");
  });
});

describe("Done", () => {
  const entry = { mint: "4Qm7Zk2pRtYh8WvXc3nLd9sBfJgAeU6iNoPqTrMwK5aH", name: "Chainlink", symbol: "LINK" } as TokenEntry;
  const done = (over: Partial<RunView> = {}) => text(renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry, solanaLink: (m) => `https://sol.example/address/${m}`, ...over })} />));
  it("says the token is on Solana, set up by a user, what everyone gets from now on, the Claim line, both links and two buttons", () => {
    for (const line of ["Done.", "Chainlink (Rome) is on Solana.", "Set up by a user", "LINK sent to a Solana wallet now arrives as Chainlink (Rome), for everyone. LINK already in your Rome Alpha wallet: update it on Claim.",
      "Solana 4Qm7…K5aH", "Rome Alpha 0xc0c0…c0c0", "Send LINK to Solana", "Add another token"]) expect(done()).toContain(line);
  });
  it("holds Send until the token shows in Solgate's list", () => {
    expect(renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry: null })} />)).toMatch(/<button[^>]*disabled=""[^>]*>Send LINK to Solana/);
    expect(renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry })} />)).not.toMatch(/<button[^>]*disabled=""[^>]*>Send LINK to Solana/);
  });
  it("says Solgate is listing the token while it is read, and when the reads stop without it says so, with a Try again", () => {
    expect(done({ entry: null, listing: "reading" })).toContain("Listing it on Solgate…");
    const stopped = renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry: null, listing: "stopped", onListAgain: noop })} />);
    expect(text(stopped)).toContain("Solgate has not listed it yet. Try again");
    expect(stopped).toMatch(/<button type="button" class="sg-linkbtn">Try again<\/button>/);
    expect(stopped).not.toContain("Listing it on Solgate…");
    // Once the token is listed there is nothing to wait for; with no state given nothing is said (as before).
    for (const quiet of [done({ entry, listing: "reading" }), done({ entry, listing: "stopped" }), done({ entry: null })]) expect(quiet).not.toMatch(/Listing it on Solgate|has not listed it yet/);
  });
  it("names no Solana name it has not read: with no values Done says only that the token arrives on Solana", () => {
    const t = done({ meta: null, entry: null });
    expect(t).toContain("The token is on Solana.");
    expect(t).toContain("LINK sent to a Solana wallet now arrives on Solana, for everyone.");
    expect(t).not.toContain("(Rome)");
  });
  it("names the token by the strings of the Solana token Solgate lists (the API gives them as they are on chain, already \"(Rome)\" and \"ro\"), as they are, when no values were read", () => {
    expect(done({ meta: null, entry: { ...entry, name: "A very long token name th (Rome)", symbol: "LINK" } })).toContain("A very long token name th (Rome) is on Solana.");
  });
  it("offers the logo when none was sent (token details on), and not when one was, or when the logo is off", () => {
    expect(done()).toContain("Logo Optional Add image");
    expect(done({ logo: { on: true, state: "added", error: null, file: null } })).not.toContain("Add image");
    expect(done({ logo: { on: false, state: "none", error: null, file: null } })).not.toContain("Logo");
    expect(done({ logo: { on: true, state: "failed", error: "Only the wallet that began this setup can give it a logo.", file: null } })).toContain("Only the wallet that began this setup can give it a logo.");
  });
  it("shows the logo that was added as the token's mark, from the adapter the setup made (the answer the setup began with has none)", () => {
    const html = renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry, adapter: ADAPTER, logo: { on: true, state: "added", error: null, file: null } })} />);
    expect(html).toContain(`/v1/logos/requester/${ADAPTER}`);
    expect(renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry, adapter: ADAPTER })} />)).not.toContain("/v1/logos/requester/");
  });
  it("sends a picked logo from Done with one button, held while it is sent", () => {
    const picked = { name: "link.png", size: 4096 };
    const t = done({ logo: { on: true, state: "none", error: null, file: picked } });
    expect(t).toContain("link.png · 4 KB Change");
    expect(t).toContain("Add logo");
    expect(renderToStaticMarkup(<SetupRunView {...view({ at: 3, entry, logo: { on: true, state: "sending", error: null, file: picked } })} />)).toMatch(/<button[^>]*disabled=""[^>]*>Add logo/);
  });
});
