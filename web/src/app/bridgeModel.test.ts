import { buildView } from "../errors/view";
import type { RowId } from "../errors/rows";
import type { Params } from "../errors/table";
import { describe, expect, it, vi } from "vitest";
import { buttonState, pressed, flip, recipientOf, signerLane, laneOf, sidesOf, sideKey, homeOf, needed, sideOfFirstWallet, startDirection, START_SIDE, type FormState, type Side, type Wallets } from "./bridgeModel";
import type { ChainView, QuoteView } from "./api";
import { ctaState as ctaOf } from "../newscreens/model";
import { buildQuoteQuery, type QuoteState } from "../bridge/quote";
import type { TokenEntry } from "./api";

const rome: ChainView = { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null };
const eth: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null };
const chains = [rome, eth];
const open = { kind: "ready", switches: { outbound: true, inbound: true } } as const;
const shut = { kind: "ready", switches: { outbound: false, inbound: false } } as const;
const none: Wallets = { evm: null, solana: null };
const step = { id: "send", kind: "evm-tx", chain: "Rome Hadrian", networkId: 7, to: "0xaa", data: "0x", value: "0", label: "Send wSOL", oneTime: false, skipIf: null } as const;
const ready: QuoteState = { kind: "ready", amount: "1.5", symbol: "wSOL", quote: { steps: [step], etaSeconds: null } as unknown as QuoteView };
const base: FormState = { direction: "fromRome", romeSide: "rome", otherId: 0, chains, bridge: open, wallets: none, custom: null, evmChainId: null, ethereumChainId: 11155111, romeChainId: 200010, quote: ready, canBridge: true, amountCheck: { kind: "ok" } };
const EVM = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const SOL = "So11111111111111111111111111111111111111112";
const evmOnly: Wallets = { evm: EVM, solana: null };
const solOnly: Wallets = { evm: null, solana: SOL };
const both: Wallets = { evm: EVM, solana: SOL };

describe("direction", () => {
  it("flips between to Rome and from Rome and keeps the chosen chains", () => {
    expect(flip("toRome")).toBe("fromRome");
    expect(flip("fromRome")).toBe("toRome");
  });
  it("puts the Rome side (Solana or Rome) on the receive box going to Rome, and on the send box going from Rome", () => {
    expect(sidesOf({ ...base, direction: "toRome" })).toMatchObject({ send: { kind: "other" }, receive: { kind: "rome" } });
    expect(sidesOf({ ...base, direction: "fromRome", romeSide: "solana" })).toMatchObject({ send: { kind: "solana" }, receive: { kind: "other" } });
  });
});

describe("the signer", () => {
  const rm = { kind: "rome", chain: rome } as const;
  const other = { kind: "other", chain: eth } as const;
  it("is the Solana wallet when Solana sends, and the EVM wallet on Rome, Ethereum and any other chain", () => {
    expect(signerLane({ kind: "solana" })).toBe("solana");
    expect(signerLane(rm)).toBe("evm");
    expect(signerLane(other)).toBe("evm");
    expect(signerLane({ kind: "other", chain: { ...eth, kind: "agglayer" } })).toBe("evm");
  });
  it("follows the sending side in every direction", () => {
    const sig = (direction: "toRome" | "fromRome", romeSide: "rome" | "solana") => signerLane(sidesOf({ ...base, direction, romeSide }).send);
    expect(sig("fromRome", "solana")).toBe("solana"); // Solana to Ethereum
    expect(sig("toRome", "solana")).toBe("evm"); // Ethereum to Solana
    expect(sig("fromRome", "rome")).toBe("evm"); // Rome to Ethereum
    expect(sig("toRome", "rome")).toBe("evm"); // Ethereum to Rome
  });
});

describe("the deliver-to row", () => {
  const rm = { kind: "rome", chain: rome } as const;
  const other = { kind: "other", chain: eth } as const;
  const solana = { kind: "solana" } as const;
  it("defaults to your own wallet on the receiving side: EVM chains get the EVM address, Solana gets the Solana address", () => {
    expect(recipientOf(rm, both, null)).toEqual({ kind: "mine", lane: "evm", address: EVM });
    expect(recipientOf(other, both, null)).toEqual({ kind: "mine", lane: "evm", address: EVM });
    expect(recipientOf(solana, both, null)).toEqual({ kind: "mine", lane: "solana", address: SOL });
  });
  it("is nobody while the right kind of wallet is not connected", () => {
    expect(recipientOf(other, solOnly, null)).toEqual({ kind: "none", lane: "evm" });
    expect(recipientOf(rm, none, null)).toEqual({ kind: "none", lane: "evm" });
    expect(recipientOf(solana, evmOnly, null)).toEqual({ kind: "none", lane: "solana" });
  });
  it("a pasted address replaces the wallet, even when the wallet is connected, and is shown whole", () => {
    const custom = { lane: "evm" as const, address: "0x" + "12".repeat(20), side: sideKey(other) };
    expect(recipientOf(other, both, custom)).toEqual({ kind: "custom", lane: "evm", address: custom.address });
    expect(recipientOf(other, none, custom).kind).toBe("custom"); // no wallet needed
  });
  it("a pasted address belongs to one Rome chain: another Rome chain on the list does not reuse it", () => {
    const beta = { ...rome, networkId: 99, name: "Rome Beta" };
    const toAlpha: Side = { kind: "rome", chain: rome };
    const toBeta: Side = { kind: "rome", chain: beta };
    const custom = { lane: "evm" as const, address: "0x" + "12".repeat(20), side: sideKey(toAlpha) };
    expect(sideKey(toAlpha)).not.toBe(sideKey(toBeta));
    expect(recipientOf(toAlpha, both, custom).kind).toBe("custom");
    expect(recipientOf(toBeta, both, custom)).toEqual({ kind: "mine", lane: "evm", address: EVM });
  });
  it("a pasted address of the other kind does not apply when the receiving side changes kind", () => {
    const custom = { lane: "evm" as const, address: "0x" + "12".repeat(20), side: sideKey(other) };
    expect(recipientOf(solana, both, custom)).toEqual({ kind: "mine", lane: "solana", address: SOL });
    expect(laneOf(solana)).toBe("solana");
  });
});

const failed = (row: RowId, params: Params = {}): QuoteState => {
  const view = buildView(row, params);
  return { kind: "error", code: row, message: view.message, view };
};

describe("the big button", () => {
  const sendFromSolana: Partial<FormState> = { direction: "fromRome", romeSide: "solana" }; // Solana to Ethereum
  const sendFromEthereum: Partial<FormState> = { direction: "toRome", romeSide: "solana" }; // Ethereum to Solana
  it("asks for the wallet the sending chain needs: a Solana wallet to send from Solana, an EVM wallet everywhere else", () => {
    expect(buttonState({ ...base, ...sendFromSolana })).toEqual({ kind: "connect", lane: "solana", text: "Connect a Solana wallet", disabled: false });
    expect(buttonState({ ...base, ...sendFromEthereum })).toEqual({ kind: "connect", lane: "evm", text: "Connect an EVM wallet", disabled: false });
    expect(buttonState({ ...base })).toMatchObject({ kind: "connect", lane: "evm", text: "Connect an EVM wallet" }); // Rome to Ethereum
    expect(buttonState({ ...base, direction: "toRome" })).toMatchObject({ kind: "connect", lane: "evm" }); // Ethereum to Rome
  });
  it("asks again when only the other kind is connected", () => {
    expect(buttonState({ ...base, ...sendFromSolana, wallets: evmOnly })).toMatchObject({ kind: "connect", lane: "solana" });
    expect(buttonState({ ...base, ...sendFromEthereum, wallets: solOnly })).toMatchObject({ kind: "connect", lane: "evm" });
    expect(buttonState({ ...base, wallets: solOnly })).toMatchObject({ kind: "connect", lane: "evm" });
  });
  it("is closed when the matching switch is off, per direction", () => {
    const outOnly = { kind: "ready", switches: { outbound: true, inbound: false } } as const;
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both, bridge: shut }).text).toBe("Bridging out of Solana is not open yet.");
    expect(buttonState({ ...base, ...sendFromEthereum, wallets: both, evmChainId: 11155111, bridge: outOnly }).kind).toBe("closed");
    expect(buttonState({ ...base, ...sendFromEthereum, wallets: both, evmChainId: 11155111, bridge: outOnly }).text).toMatch(/^Bridging into .* is not open yet\.$/);
    expect(buttonState({ ...base, wallets: evmOnly, direction: "toRome", evmChainId: 11155111, bridge: outOnly })).toMatchObject({ kind: "closed", disabled: true, text: expect.stringMatching(/^Bridging into .* is not open yet\.$/) });
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, bridge: outOnly }).kind).toBe("ready");
  });
  it("keeps closed ahead of the network switch: a closed bridge never asks to change network", () => {
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1, bridge: shut }).kind).toBe("closed");
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1, direction: "toRome", bridge: shut }).kind).toBe("closed");
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1, bridge: open }).kind).toBe("switch");
  });
  it("says loading while the switches load, and offers a retry when they could not be read: never 'not open'", () => {
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both, bridge: { kind: "loading" } })).toEqual({ kind: "loading", text: "Loading…", disabled: true });
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both, bridge: { kind: "failed" } })).toEqual({ kind: "reload", text: "Solgate is unavailable. Retry", disabled: false });
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both, bridge: shut }).kind).toBe("closed");
  });
  it("presses Retry to read the switches again and Try again to ask for the quote again", () => {
    const h = { onAction: vi.fn(), onReload: vi.fn(), onAgain: vi.fn() };
    pressed({ kind: "reload", text: "x", disabled: false }, { kind: "idle" }, h);
    pressed({ kind: "again", text: "x", disabled: false }, { kind: "idle" }, h);
    expect(h.onReload).toHaveBeenCalledTimes(1);
    expect(h.onAgain).toHaveBeenCalledTimes(1);
    expect(h.onAction).not.toHaveBeenCalled();
  });
  it("never lets the zero address be the receiving address: the button asks for another", () => {
    const zero = { lane: "evm" as const, address: `0x${"0".repeat(40)}`, side: sideKey(sidesOf(base).receive) };
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, custom: zero })).toEqual({ kind: "recipient", text: "Add a receiving address", disabled: true });
  });
  it("asks an EVM wallet on the wrong network to switch to the chain it sends from", () => {
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1 })).toEqual({ kind: "switch", text: "Switch to Rome Hadrian", disabled: false, chainId: 200010 });
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1, direction: "toRome" })).toMatchObject({ kind: "switch", text: "Switch to Ethereum Sepolia", chainId: 11155111 });
  });
  it("never asks the Solana wallet to switch a network", () => {
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both, evmChainId: 1 })).toEqual({ kind: "ready", text: "Bridge 1.5 wSOL", disabled: false });
  });
  it("is live only when everything is in place, a quote with steps is in and a handler is wired", () => {
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, custom: null, direction: "fromRome" })).toEqual({ kind: "ready", text: "Bridge 1.5 wSOL", disabled: false });
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both })).toEqual({ kind: "ready", text: "Bridge 1.5 wSOL", disabled: false });
  });
  it("reads Bridge <amount> <symbol> but stays disabled when no handler is wired (signing is a later slice)", () => {
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, canBridge: false })).toEqual({ kind: "ready", text: "Bridge 1.5 wSOL", disabled: true });
  });
  it("asks for an amount while it is empty or zero, whatever the quote says", () => {
    const empty = { amountCheck: { kind: "empty" } } as const;
    expect(buttonState({ ...base, ...empty, wallets: evmOnly, evmChainId: 200010, quote: { kind: "idle" } })).toEqual({ kind: "amount", text: "Enter an amount", disabled: true });
    expect(buttonState({ ...base, ...empty, wallets: evmOnly, evmChainId: 200010 })).toEqual({ kind: "amount", text: "Enter an amount", disabled: true });
  });
  it("says it is getting the quote once there is an amount to price", () => {
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: { kind: "loading" } })).toEqual({ kind: "quoting", text: "Getting your quote…", disabled: true });
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: { kind: "idle" } })).toEqual({ kind: "quoting", text: "Getting your quote…", disabled: true });
  });
  it("names the token when the amount is more than the balance, and refuses an amount past the token's limit", () => {
    const over = { amountCheck: { kind: "over", symbol: "wSOL" } } as const;
    expect(buttonState({ ...base, ...over, wallets: evmOnly, evmChainId: 200010 })).toEqual({ kind: "balance", text: "Not enough wSOL", disabled: true });
    expect(buttonState({ ...base, amountCheck: { kind: "large" }, wallets: evmOnly, evmChainId: 200010 })).toEqual({ kind: "large", text: "Amount too large", disabled: true });
  });
  it("puts the amount checks in order: connect, closed, switch (only when open), empty, balance or too large, recipient", () => {
    const over = { amountCheck: { kind: "over", symbol: "wSOL" } } as const;
    const empty = { amountCheck: { kind: "empty" } } as const;
    expect(buttonState({ ...base, ...empty }).kind).toBe("connect");
    expect(buttonState({ ...base, ...over }).kind).toBe("connect");
    expect(buttonState({ ...base, ...empty, wallets: evmOnly, evmChainId: 200010, bridge: shut }).kind).toBe("closed");
    expect(buttonState({ ...base, ...over, wallets: evmOnly, evmChainId: 200010, bridge: shut }).kind).toBe("closed");
    expect(buttonState({ ...base, ...empty, wallets: evmOnly, evmChainId: 1 }).kind).toBe("switch");
    expect(buttonState({ ...base, ...over, wallets: evmOnly, evmChainId: 1 }).kind).toBe("switch");
    expect(buttonState({ ...base, ...empty, ...sendFromSolana, wallets: solOnly }).kind).toBe("amount");
    expect(buttonState({ ...base, ...over, ...sendFromSolana, wallets: solOnly }).kind).toBe("balance");
    expect(buttonState({ ...base, ...sendFromSolana, wallets: solOnly }).kind).toBe("recipient");
  });
  it("cannot bridge when the quote failed, or came with no steps", () => {
    const off = { kind: "unavailable", text: "Cannot bridge this yet", disabled: true };
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: failed("B26", { sym: "ABC" }) })).toEqual({ kind: "unavailable", text: "ABC is not listed on Solgate.", disabled: true });
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: failed("B2a", { sym: "ABC" }) })).toEqual({ kind: "unavailable", text: "ABC is paused", disabled: true });
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: failed("B3", { chain: "Ethereum Sepolia" }) })).toEqual({ kind: "unavailable", text: "Ethereum Sepolia bridge paused", disabled: true });
    for (const steps of [null, []]) expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: { ...ready, quote: { steps } as unknown as QuoteView } as QuoteState })).toEqual(off);
  });
  it("offers Try again only where trying again can work: the API did not answer, or asked for a wait; a refusal never does", () => {
    for (const row of ["D1b", "D1a", "B13"] as const) expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: failed(row) })).toEqual({ kind: "again", text: "Try again", disabled: false });
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: failed("B1") })).toEqual({ kind: "again", text: "Trying again soon", disabled: false });
    for (const row of ["B14", "B21", "B2a", "B3", "B26"] as const) expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, quote: failed(row) }).kind, row).toBe("unavailable");
  });
  it("closed, the wrong network and a missing recipient come before the quote", () => {
    const idle: QuoteState = { kind: "idle" };
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010, bridge: shut, quote: idle }).kind).toBe("closed");
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1, quote: idle }).kind).toBe("switch");
    expect(buttonState({ ...base, ...sendFromSolana, wallets: solOnly, quote: idle }).kind).toBe("recipient");
  });
  it("needs somebody to receive: the other kind's wallet or a pasted address", () => {
    // Solana to Ethereum with only the Solana wallet: nobody is set to receive on Ethereum.
    expect(buttonState({ ...base, ...sendFromSolana, wallets: solOnly })).toEqual({ kind: "recipient", text: "Add a receiving address", disabled: true });
    expect(buttonState({ ...base, ...sendFromSolana, wallets: solOnly, custom: { lane: "evm", address: EVM, side: sideKey(sidesOf({ ...base, ...sendFromSolana }).receive) } }).kind).toBe("ready");
    // Rome to Ethereum, EVM wallet only: the same wallet receives.
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010 }).kind).toBe("ready");
  });
});

describe("a pasted address belongs to the chain it was typed for", () => {
  const pasted = { lane: "evm" as const, address: "0x" + "12".repeat(20), side: sideKey({ kind: "other", chain: eth }) };
  const rm = { kind: "rome", chain: rome } as const;
  it("applies on that chain and not on another chain of the same kind", () => {
    expect(recipientOf({ kind: "other", chain: eth }, solOnly, pasted).kind).toBe("custom");
    expect(recipientOf(rm, evmOnly, pasted)).toEqual({ kind: "mine", lane: "evm", address: EVM });
    expect(recipientOf(rm, both, pasted)).toEqual({ kind: "mine", lane: "evm", address: EVM });
    expect(recipientOf(rm, solOnly, pasted).kind).toBe("none");
  });
});

describe("connecting a wallet does not change the tab or the chains on screen", () => {
  it("Ethereum to Solana: connecting EVM keeps Ethereum to Solana, delivered to the Solana wallet", () => {
    const form: FormState = { ...base, direction: "toRome", romeSide: "solana", wallets: both };
    expect(sidesOf(form)).toMatchObject({ send: { kind: "other" }, receive: { kind: "solana" } });
    expect(recipientOf(sidesOf(form).receive, both, null)).toEqual({ kind: "mine", lane: "solana", address: SOL });
  });
  it("Solana to Ethereum: connecting EVM keeps the Solana wallet signing and the EVM address receiving", () => {
    const form: FormState = { ...base, direction: "fromRome", romeSide: "solana", wallets: both };
    const { send, receive } = sidesOf(form);
    expect(send.kind).toBe("solana");
    expect(signerLane(send)).toBe("solana");
    expect(recipientOf(receive, both, null)).toEqual({ kind: "mine", lane: "evm", address: EVM });
  });
});

describe("the tabs name the home side", () => {
  it("the page opens on Solana whatever wallets are connected", () => {
    expect(START_SIDE).toBe("solana");
  });
  it("put the home side on the receive box going in and on the send box going out, with the far side always an AggLayer chain", () => {
    for (const romeSide of ["solana", "rome"] as const) {
      const into = sidesOf({ ...base, direction: "toRome", romeSide });
      const out = sidesOf({ ...base, direction: "fromRome", romeSide });
      expect(into.receive.kind).toBe(romeSide);
      expect(out.send.kind).toBe(romeSide);
      expect(into.send).toMatchObject({ kind: "other", chain: { networkId: 0 } });
      expect(out.receive).toMatchObject({ kind: "other", chain: { networkId: 0 } });
    }
  });
  it("ask the API the same question as before in each of the four combinations", () => {
    const token: TokenEntry = { address: "0x00000000000000000000000000000000000000aa", mint: "MINT111111111111111111111111111111111111111", symbol: "wSOL", name: "Rome SOL", decimals: 9 };
    const query = (direction: FormState["direction"], romeSide: FormState["romeSide"]) => {
      const form: FormState = { ...base, direction, romeSide, wallets: both };
      const { send, receive } = sidesOf(form);
      const signer = signerLane(send);
      return buildQuoteQuery({ direction, token, amount: "1.5", otherId: 0, romeNetworkId: 1, signer, wallets: both, recipient: recipientOf(receive, both, null), balance: null });
    };
    const amount = "1500000000";
    expect(query("fromRome", "solana")).toEqual({ direction: "out", amount, token: token.address, destination: "0", solanaWallet: SOL, recipient: EVM });
    expect(query("toRome", "solana")).toEqual({ direction: "in", amount, token: token.address, source: "0", originNetwork: "1", originToken: token.address, account: EVM, recipient: SOL });
    expect(query("fromRome", "rome")).toEqual({ direction: "out", amount, token: token.address, destination: "0", account: EVM, recipient: EVM });
    expect(query("toRome", "rome")).toEqual({ direction: "in", amount, token: token.address, source: "0", originNetwork: "1", originToken: token.address, account: EVM, recipient: EVM });
  });
  it("close the bridge per direction on either tab: only the switch of the direction on screen counts", () => {
    const inboundOff = { kind: "ready", switches: { outbound: true, inbound: false } } as const;
    for (const romeSide of ["solana", "rome"] as const) {
      const w = romeSide === "solana" ? solOnly : evmOnly;
      const form: FormState = { ...base, romeSide, wallets: w, evmChainId: 200010, bridge: inboundOff };
      expect(buttonState({ ...form, direction: "toRome", wallets: both }).text).toMatch(/^Bridging into .* is not open yet\.$/);
      expect(buttonState({ ...form, direction: "fromRome" }).kind).not.toBe("closed");
    }
  });
});

describe("a transfer that is resumed", () => {
  it("into a Solana wallet opens the Solana tab going in; into any other receiver, the Rome tab going in", () => {
    expect(homeOf({ direction: "in", toSolanaWallet: true })).toEqual({ direction: "toRome", romeSide: "solana" });
    expect(homeOf({ direction: "in", toSolanaWallet: false })).toEqual({ direction: "toRome", romeSide: "rome" });
    expect(homeOf({ direction: "in" })).toEqual({ direction: "toRome", romeSide: "rome" });
  });
  it("out of the home side opens going out, on the sender's tab when the record names it and on the current tab until then", () => {
    expect(homeOf({ direction: "out" })).toEqual({ direction: "fromRome", romeSide: null });
    expect(homeOf({ direction: "out", fromSolanaWallet: true })).toEqual({ direction: "fromRome", romeSide: "solana" });
    expect(homeOf({ direction: "out", fromSolanaWallet: false })).toEqual({ direction: "fromRome", romeSide: "rome" });
  });
  it("is left alone when the record has no direction", () => {
    expect(homeOf({})).toBeNull();
  });
});

describe("pressing the big button", () => {
  it("runs the connect or switch action for those states, and hands the quote to onBridge when it is ready", () => {
    const calls: string[] = [];
    const h = { onAction: () => calls.push("action"), onBridge: (q: QuoteView) => calls.push(`bridge:${q.amount}`) };
    pressed(buttonState({ ...base }), ready, h);
    pressed(buttonState({ ...base, wallets: evmOnly, evmChainId: 1 }), ready, h);
    expect(calls).toEqual(["action", "action"]);
    const quote = { ...(ready as { quote: QuoteView }).quote, amount: "15" } as QuoteView;
    pressed(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010 }), { ...(ready as object), quote } as QuoteState, h);
    expect(calls).toEqual(["action", "action", "bridge:15"]);
  });
  it("does nothing for a disabled button, or with no handler", () => {
    const calls: string[] = [];
    pressed(buttonState({ ...base, amountCheck: { kind: "over", symbol: "wSOL" }, wallets: evmOnly, evmChainId: 200010 }), ready, { onAction: () => calls.push("a"), onBridge: () => calls.push("b") });
    pressed(buttonState({ ...base, amountCheck: { kind: "empty" }, wallets: evmOnly, evmChainId: 200010, quote: { kind: "idle" } }), { kind: "idle" }, { onAction: () => calls.push("a"), onBridge: () => calls.push("b") });
    pressed(buttonState({ ...base, wallets: evmOnly, evmChainId: 200010 }), ready, { onAction: () => calls.push("a") });
    expect(calls).toEqual([]);
  });
});

describe("the wallets a route needs", () => {
  const route = (over: Partial<FormState>) => { const { send, receive } = sidesOf({ ...base, ...over }); return needed(send, receive); };
  it("Solana <-> an AggLayer chain needs a Solana wallet and an EVM wallet (Solana first)", () => {
    expect(route({ direction: "fromRome", romeSide: "solana" })).toEqual(["solana", "evm"]);
    expect(route({ direction: "toRome", romeSide: "solana" })).toEqual(["solana", "evm"]);
  });
  it("Rome <-> an AggLayer chain needs one EVM wallet and no Solana wallet, in both directions", () => {
    expect(route({ direction: "fromRome", romeSide: "rome" })).toEqual(["evm"]);
    expect(route({ direction: "toRome", romeSide: "rome" })).toEqual(["evm"]);
  });
  it("Solana <-> Rome needs both kinds", () => {
    expect(needed({ kind: "solana" }, { kind: "rome", chain: rome })).toEqual(["solana", "evm"]);
    expect(needed({ kind: "rome", chain: rome }, { kind: "solana" })).toEqual(["solana", "evm"]);
  });
  it("is empty of Solana for two EVM sides and has no duplicates", () => {
    expect(needed({ kind: "other", chain: eth }, { kind: "rome", chain: rome })).toEqual(["evm"]);
    expect(needed({ kind: "solana" }, { kind: "solana" })).toEqual(["solana"]);
  });
});

describe("the side the first wallet sets", () => {
  it("is Solana for a Solana wallet, the Rome chain for an EVM wallet alone, and nothing for no wallet", () => {
    expect(sideOfFirstWallet(none, null)).toBeNull();
    expect(sideOfFirstWallet(solOnly, null)).toBe("solana");
    expect(sideOfFirstWallet(evmOnly, null)).toBe("rome");
    expect(sideOfFirstWallet(both, null)).toBe("solana");
  });
  it("stays as set while a second wallet joins, and goes when the last wallet leaves", () => {
    expect(sideOfFirstWallet(both, "rome")).toBe("rome");
    expect(sideOfFirstWallet(both, "solana")).toBe("solana");
    expect(sideOfFirstWallet(none, "rome")).toBeNull();
  });
  it("keeps Solana the home with no wallet, and EVM first sends from Rome with no Solana ask", () => {
    expect(START_SIDE).toBe("solana");
    const side = sideOfFirstWallet(evmOnly, null) ?? START_SIDE;
    const s: FormState = { ...base, romeSide: side, direction: startDirection({ inbound: true, outbound: true } as never), wallets: evmOnly };
    expect(sidesOf(s)).toMatchObject({ send: { kind: "rome" }, receive: { kind: "other" } });
    expect(buttonState(s)).not.toMatchObject({ kind: "connect" });
  });
  it("Solana first opens Solana to the AggLayer chain and the next ask is an EVM wallet", () => {
    const s: FormState = { ...base, romeSide: sideOfFirstWallet(solOnly, null) ?? START_SIDE, wallets: solOnly };
    expect(sidesOf(s)).toMatchObject({ send: { kind: "solana" }, receive: { kind: "other" } });
    expect(ctaOf(s)).toMatchObject({ kind: "destination", lane: "evm" });
  });
});

describe("the pre-checks: a cause known before the click is a disabled button with its reason, never an error after it", () => {
  const live = { wallets: evmOnly, evmChainId: 200010 };
  const sendFromSolana: Partial<FormState> = { direction: "fromRome", romeSide: "solana" };
  it("is the gas coin short on the sending chain: a disabled button that says which coin", () => {
    expect(buttonState({ ...base, ...live, gas: { text: "Not enough USDC for gas" } })).toEqual({ kind: "gas", text: "Not enough USDC for gas", disabled: true });
    expect(buttonState({ ...base, ...live, gas: null }).kind).toBe("ready");
  });
  it("is SOL short in the Solana wallet: a disabled button, ahead of nothing it can pay for", () => {
    expect(buttonState({ ...base, ...sendFromSolana, wallets: both, evmChainId: 11155111, gas: { text: "Not enough SOL for the fee" } })).toMatchObject({ kind: "gas", text: "Not enough SOL for the fee", disabled: true });
  });
  it("comes after the things the person can fix first: the wrong network, the amount, a missing recipient", () => {
    const short = { gas: { text: "Not enough USDC for gas" } };
    expect(buttonState({ ...base, wallets: evmOnly, evmChainId: 1, ...short }).kind).toBe("switch");
    expect(buttonState({ ...base, ...live, amountCheck: { kind: "empty" }, ...short }).kind).toBe("amount");
    expect(buttonState({ ...base, ...live, quote: { kind: "loading" }, ...short }).kind).toBe("quoting");
  });
  it("is bridging not open: a disabled button naming the chain and the way, per direction", () => {
    const shut = { kind: "ready", switches: { outbound: false, inbound: false } } as const;
    expect(buttonState({ ...base, ...live, bridge: shut })).toMatchObject({ kind: "closed", disabled: true, text: expect.stringMatching(/^Bridging out of .* is not open yet\.$/) });
    expect(buttonState({ ...base, ...live, direction: "toRome", evmChainId: 11155111, bridge: shut })).toMatchObject({ kind: "closed", disabled: true, text: expect.stringMatching(/^Bridging into .* is not open yet\.$/) });
  });
  it("is a token that is paused, a bridge that is paused or a token that is not carried: a disabled button with the reason from the quote's code", () => {
    for (const [row, params, text] of [["B2a", { sym: "ABC" }, "ABC is paused"], ["B3", { chain: "Ethereum Sepolia" }, "Ethereum Sepolia bridge paused"], ["B14", { sym: "ABC", chain: "Ethereum Sepolia" }, "Solgate does not carry ABC to Ethereum Sepolia."], ["B21", {}, "USDC uses Circle's bridge instead of Solgate."]] as const) {
      expect(buttonState({ ...base, ...live, quote: failed(row, params) }), row).toEqual({ kind: "unavailable", text, disabled: true });
    }
  });
  it("offers no Try again on any of them", () => {
    for (const row of ["B2a", "B3", "B14", "B15", "B25a", "B21", "B26", "B28"] as const) expect(buttonState({ ...base, ...live, quote: failed(row) }).kind, row).toBe("unavailable");
  });
});
