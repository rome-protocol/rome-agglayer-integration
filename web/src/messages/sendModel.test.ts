import { describe, expect, it } from "vitest";
import type { ChainView, StepView } from "../app/api";
import { ApiFailure, RowError } from "../errors/classes";
import { sendFailure } from "./sender";
import { contractCheck, dataCheck, defaultFrom, destinations, destinationsOf, endsOf, MAX_BYTES, offered, SAY, sendable, senderOf, walletFor } from "./sendModel";

const chain = (networkId: number, kind: ChainView["kind"], name = `Chain ${networkId}`): ChainView => ({ networkId, name, kind, nativeSymbol: null, etaSeconds: null, autoClaim: null });
const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";

describe("the contract and the message as typed", () => {
  it("a contract is 0x and 40 digits; the zero address is its own refusal", () => {
    expect(contractCheck("0x67326ebaf507ac3990e0206f094fee20f2eebc1c")).toBe("ok");
    expect(contractCheck(" 0x67326ebaf507ac3990e0206f094fee20f2eebc1c ")).toBe("ok");
    expect(contractCheck("0x12")).toBe("bad");
    expect(contractCheck("67326ebaf507ac3990e0206f094fee20f2eebc1c")).toBe("bad");
    expect(contractCheck(`0x${"0".repeat(40)}`)).toBe("zero");
  });
  it("a message is 0x and whole bytes, at most 8,192", () => {
    expect(dataCheck("0x")).toBe("ok");
    expect(dataCheck("0x1234")).toBe("ok");
    expect(dataCheck("0x123")).toBe("bad");
    expect(dataCheck("1234")).toBe("bad");
    expect(dataCheck("0xzz")).toBe("bad");
    expect(dataCheck(`0x${"ab".repeat(MAX_BYTES)}`)).toBe("ok");
    expect(dataCheck(`0x${"ab".repeat(MAX_BYTES + 1)}`)).toBe("big");
  });
  it("a message typed as text is its UTF-8 bytes, counted in bytes and not letters, at most 8,192", () => {
    expect(dataCheck("Hello", "text")).toBe("ok");
    expect(dataCheck("0x not hex at all", "text")).toBe("ok");
    expect(dataCheck("a".repeat(MAX_BYTES), "text")).toBe("ok");
    expect(dataCheck("a".repeat(MAX_BYTES + 1), "text")).toBe("big");
    expect(dataCheck("é".repeat(MAX_BYTES / 2), "text")).toBe("ok");
    expect(dataCheck("é".repeat(MAX_BYTES / 2 + 1), "text")).toBe("big");
    expect(dataCheck("😀".repeat(MAX_BYTES / 4 + 1), "text")).toBe("big");
  });
  it("the mode is raw bytes unless it says text, so the old field is unchanged", () => {
    expect(dataCheck("Hello")).toBe("bad");
    expect(dataCheck("Hello", "bytes")).toBe("bad");
    expect(dataCheck("0x1234", "bytes")).toBe("ok");
  });
  it("says the words of the text field", () => {
    expect(SAY.textPlaceholder).toBe("Write your message");
    expect(SAY.bytesOf(5)).toBe("5 of 8,192 bytes");
    expect(SAY.bytesOf(8192)).toBe("8,192 of 8,192 bytes");
    expect(SAY.toRaw).toBe("Send raw bytes");
    expect(SAY.toText).toBe("Send text");
  });
  it("says the words of the proposal", () => {
    expect(SAY.zero).toBe("Pick a contract. The zero address won't work.");
    expect(SAY.tooBig).toBe("That message is too big. The most is 8,192 bytes.");
    expect(SAY.noCode("Ethereum Sepolia")).toBe("There is no contract at this address on Ethereum Sepolia. The message would arrive and do nothing.");
    expect(SAY.contractHelp("Rome Hadrian")).toBe("The contract on Rome Hadrian that reads the message.");
    expect(SAY.dataHelp).toBe("The bytes the contract reads, starting 0x. Up to 8,192 bytes.");
    expect(SAY.sent).toBe("Sent. It shows in your messages.");
    expect("sentLate" in SAY).toBe(false);
  });
});

describe("the two ends", () => {
  const list = [chain(0, "ethereum"), chain(74, "rome"), chain(37, "agglayer"), chain(75, "rome")];
  it("from Rome the To list holds the other chains; from another chain it holds the Rome chains", () => {
    expect(destinations(list, list[1]).map((c) => c.networkId)).toEqual([0, 37]);
    expect(destinations(list, list[0]).map((c) => c.networkId)).toEqual([74, 75]);
    expect(destinations(list, undefined)).toEqual([]);
  });
});

describe("the chains the form may offer", () => {
  const list = [chain(0, "ethereum"), chain(74, "rome"), chain(37, "agglayer"), chain(20, "agglayer")];
  it("the Rome chain and the chains the deploy names, in the list's order; nothing else", () => {
    expect(offered(list, [0]).map((c) => c.networkId)).toEqual([0, 74]);
    expect(offered(list, [37, 0]).map((c) => c.networkId)).toEqual([0, 74, 37]);
  });
  it("names none, or only ids the list does not hold: no chain beyond Rome, so nothing to send to", () => {
    expect(offered(list, []).some((c) => c.kind !== "rome")).toBe(false);
    expect(offered(list, undefined).some((c) => c.kind !== "rome")).toBe(false);
    expect(offered(list, [999]).some((c) => c.kind !== "rome")).toBe(false);
    expect(offered(null, [0])).toEqual([]);
  });
});

describe("which wallet sends", () => {
  it("an EVM wallet sends both ways, whatever the Solana switch says", () => {
    for (const out of [true, false]) for (const on of [true, false]) expect(senderOf({ evm: EVM, solana: "SolW" }, out, on)).toEqual({ wallet: EVM, solana: false });
  });
  it("a Solana wallet alone sends out of Rome only with its switch on", () => {
    expect(senderOf({ evm: null, solana: "SolW" }, true, true)).toEqual({ wallet: "SolW", solana: true });
    expect(senderOf({ evm: null, solana: "SolW" }, true, false)).toEqual({ need: "evm" });
  });
  it("a Solana wallet alone never sends into Rome: the message goes from an EVM wallet on the other chain", () => {
    expect(senderOf({ evm: null, solana: "SolW" }, false, true)).toEqual({ need: "evm" });
  });
  it("no wallet: any wallet will do to start", () => {
    expect(senderOf({ evm: null, solana: null }, true, true)).toEqual({ need: "any" });
  });
});

describe("the steps and the failures", () => {
  const s = (kind: StepView["kind"]): StepView => ({ id: "send", kind, chain: "x", networkId: 0, to: "0x1", data: "0x", value: "0", label: "x", oneTime: false, skipIf: null });
  it("only calls from the wallet are signed, and each wallet signs its own kind: an EVM wallet an evm-tx, a Solana wallet a rome-call-from-solana", () => {
    expect(sendable([s("evm-tx")], false)).toBe(true);
    expect(sendable([s("rome-call-from-solana")], true)).toBe(true);
    expect(sendable([s("rome-call-from-solana")], false)).toBe(false);
    expect(sendable([s("evm-tx")], true)).toBe(false);
    expect(sendable([s("evm-tx"), s("rome-call-from-solana")], false)).toBe(false);
    expect(sendable([s("solana-instructions")], false)).toBe(false);
    expect(sendable([s("solana-instructions")], true)).toBe(false);
    expect(sendable([], false)).toBe(false);
  });
  it("the words of a refusal carry no 'tokens are safe' and no 'receive'", () => {
    const views = [
      sendFailure(new ApiFailure(409, "send_would_fail", "x"), "Ethereum Sepolia", false),
      sendFailure(new ApiFailure(400, "bad_receiver", "x"), "Ethereum Sepolia", false),
      sendFailure(new ApiFailure(403, "inbound_disabled", "x"), "Ethereum Sepolia", false),
      sendFailure(new Error("boom"), "Ethereum Sepolia", false),
      sendFailure(new RowError("A15", {}, "0xabc · receipt status 0x0"), "Ethereum Sepolia", true),
      sendFailure(new RowError("C23a"), "Rome Hadrian", true),
      sendFailure(new RowError("C23e"), "Rome Hadrian", true),
    ];
    for (const v of views) {
      expect(v.message).not.toMatch(/receiv/i);
      expect(v.message).not.toMatch(/tokens are safe/i);
    }
  });
  it("a send that was mined and reverted (A15, or C23a and C23e on the Solana path) says the message was rejected and only the fee was spent: a zero-value message moves no tokens", () => {
    expect(sendFailure(new RowError("A15", {}, "0xabc · receipt status 0x0"), "Ethereum Sepolia", true).message).toBe("Ethereum Sepolia rejected this message. Only the network fee was spent.");
    expect(sendFailure(new RowError("C23a"), "Rome Hadrian", true).message).toBe("Solana rejected this message. Only the network fee was spent.");
    expect(sendFailure(new RowError("C23e"), "Rome Hadrian", true).message).toBe("Solana rejected this message. Only the network fee was spent.");
    for (const row of ["A15", "C23a", "C23e"] as const) expect(sendFailure(new RowError(row), "Ethereum Sepolia", true).message, row).not.toMatch(/tokens/i);
  });
});

// The redesign's From and To (messagesScreens): the entries, the Solana entry, and the wallet each one needs.
describe("endsOf: the entries of From and To", () => {
  const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
  const hadrian = [chain(0, "ethereum", "Ethereum Sepolia"), chain(74, "rome", "Rome Hadrian"), chain(37, "agglayer", "Katana Bokuto"), chain(75, "agglayer", "Ostia")];
  const rubicon = [chain(0, "ethereum", "Ethereum"), chain(1, "rome", "Rome Rubicon"), chain(9, "agglayer", "X Layer")];
  const names = (ends: { name: string }[]): string[] => ends.map((e) => e.name);

  it("Hadrian today (networks 0, 37, 75; Solana on): the From list is the chains, the Rome chain and Solana, all open", () => {
    const ends = endsOf(hadrian, [0, 37, 75], true);
    expect(names(ends)).toEqual(["Ethereum Sepolia", "Rome Hadrian", "Katana Bokuto", "Ostia", "Solana"]);
    expect(ends.map((e) => e.closed)).toEqual([false, false, false, false, false]);
    expect(ends.map((e) => e.wallet)).toEqual(["evm", "evm", "evm", "evm", "solana"]);
    expect(ends[4]!.chain.networkId).toBe(74);
  });
  it("Rubicon today (network 0; Solana off): Ethereum, the Rome chain and Solana, which is not yet open", () => {
    const ends = endsOf(rubicon, [0], false);
    expect(names(ends)).toEqual(["Ethereum", "Rome Rubicon", "Solana"]);
    expect(ends.map((e) => e.closed)).toEqual([false, false, true]);
  });
  it("the To list is the mirror: from a chain that is not Rome, the Rome chain and Solana; from the Rome chain or from Solana, the other chains", () => {
    const ends = endsOf(rubicon, [0], false);
    const [eth, rome, sol] = ends as [typeof ends[0], typeof ends[0], typeof ends[0]];
    expect(names(destinationsOf(ends, eth))).toEqual(["Rome Rubicon", "Solana"]);
    expect(destinationsOf(ends, eth).map((e) => e.closed)).toEqual([false, true]);
    expect(names(destinationsOf(ends, rome))).toEqual(["Ethereum"]);
    expect(names(destinationsOf(ends, sol))).toEqual(["Ethereum"]);
    expect(destinationsOf(ends, undefined)).toEqual([]);
  });
  it("the chains the form offers are unchanged: with no network named there is nothing to send to", () => {
    expect(names(endsOf(hadrian, undefined, true))).toEqual(["Rome Hadrian", "Solana"]);
    expect(destinationsOf(endsOf(hadrian, [0], true), endsOf(hadrian, [0], true)[1])).toHaveLength(1);
  });
  it("with two Rome chains there is one Solana entry for each, keyed by its Rome chain, and a Rome chain's entry fixes the Rome chain of the send", () => {
    const two = [chain(0, "ethereum", "Ethereum"), chain(1, "rome", "Rome One"), chain(2, "rome", "Rome Two")];
    const ends = endsOf(two, [0], true);
    expect(names(ends)).toEqual(["Ethereum", "Rome One", "Rome Two", "Solana", "Solana"]);
    expect(ends.filter((e) => e.wallet === "solana").map((e) => [e.key, e.chain.networkId])).toEqual([["solana:1", 1], ["solana:2", 2]]);
    expect(new Set(ends.map((e) => e.key)).size).toBe(ends.length);
    expect(names(destinationsOf(ends, ends[0]))).toEqual(["Rome One", "Rome Two", "Solana", "Solana"]);
    expect(names(destinationsOf(ends, ends[3]))).toEqual(["Ethereum"]);
  });
  it("defaultFrom: the first chain the connected wallets can send from, EVM first; none can: the first chain that is not Rome", () => {
    const ends = endsOf(hadrian, [0, 37, 75], true);
    expect(defaultFrom(ends, { evm: EVM, solana: SOL })?.name).toBe("Ethereum Sepolia");
    expect(defaultFrom(ends, { evm: EVM, solana: null })?.name).toBe("Ethereum Sepolia");
    expect(defaultFrom(ends, { evm: null, solana: SOL })?.name).toBe("Solana");
    expect(defaultFrom(ends, { evm: null, solana: null })?.name).toBe("Ethereum Sepolia");
    // a Solana wallet alone, with Solana not yet open: nothing it can send from, so today's default
    expect(defaultFrom(endsOf(rubicon, [0], false), { evm: null, solana: SOL })?.name).toBe("Ethereum");
    expect(defaultFrom([], { evm: EVM, solana: null })).toBeUndefined();
  });
});

describe("walletFor: the From entry decides the wallet", () => {
  const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
  const ends = endsOf([chain(0, "ethereum", "Ethereum"), chain(1, "rome", "Rome")], [0], true);
  const [eth, rome, sol] = ends as [typeof ends[0], typeof ends[0], typeof ends[0]];
  const cases: [string, { evm: string | null; solana: string | null }, unknown, unknown, unknown][] = [
    ["EVM only", { evm: EVM, solana: null }, { wallet: EVM, solana: false }, { wallet: EVM, solana: false }, { need: "solana" }],
    ["Solana only", { evm: null, solana: SOL }, { need: "evm" }, { need: "evm" }, { wallet: SOL, solana: true }],
    ["both", { evm: EVM, solana: SOL }, { wallet: EVM, solana: false }, { wallet: EVM, solana: false }, { wallet: SOL, solana: true }],
    ["none", { evm: null, solana: null }, { need: "evm" }, { need: "evm" }, { need: "solana" }],
  ];
  it.each(cases)("%s: a chain entry and the Rome chain use the EVM wallet, the Solana entry the Solana wallet, and a missing one is asked for by its kind", (_, wallets, forEth, forRome, forSol) => {
    expect(walletFor(eth, wallets)).toEqual(forEth);
    expect(walletFor(rome, wallets)).toEqual(forRome);
    expect(walletFor(sol, wallets)).toEqual(forSol);
  });
  it("is never the other kind's wallet, whatever is connected", () => {
    for (const w of [{ evm: EVM, solana: SOL }, { evm: EVM, solana: null }, { evm: null, solana: SOL }]) {
      const a = walletFor(sol, w);
      if ("wallet" in a) expect(a.wallet).toBe(SOL);
      const b = walletFor(eth, w);
      if ("wallet" in b) expect(b.wallet).toBe(EVM);
    }
  });
  it("the words are the design's", () => {
    expect(SAY.needsSolana).toBe("Sending from Solana needs a Solana wallet.");
    expect(SAY.sentBy("0x1234…abcd")).toBe("Sent by 0x1234…abcd.");
    expect(SAY.contractHelpSolana("Rome Hadrian")).toBe("The contract on Rome Hadrian that acts on Solana.");
    expect(SAY.contractHelp("Rome Hadrian")).toBe("The contract on Rome Hadrian that reads the message.");
  });
});
