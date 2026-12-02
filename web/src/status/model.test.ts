import { describe, expect, it } from "vitest";
import type { TransferStatus, TransferView } from "../app/api";
import type { ChainView } from "../app/api";
import { badge, claimNote, endsOf, isTerminal, plainAmountOf, routeOf, statusWord, toMove } from "./model";

const ORDER: TransferStatus[] = ["sent", "certified", "settled", "ready_to_claim", "claimed", "in_rome_account", "received"];
const stage = (status: TransferStatus, n: number) => ({ status, txHash: `0x${n}`, at: `2026-10-30T08:0${n}:00Z`, explorerUrl: `https://explorer.example/tx/0x${n}` });
const make = (status: TransferStatus, over: Partial<TransferView> = {}): TransferView => ({
  id: "t-1", status, direction: "out", source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" },
  token: { symbol: "wSOL", decimals: 9 }, amount: "1500000000", recipient: "0xaa", createdAt: "2026-10-30T08:00:00Z", updatedAt: "2026-10-30T08:00:00Z",
  stages: ORDER.slice(0, ORDER.indexOf(status) + 1).map((s, i) => stage(s, i)), ...over,
});
const without = (t: TransferView, key: keyof TransferView): TransferView => { const { [key]: _drop, ...rest } = t; void _drop; return rest as TransferView; };

describe("the badge", () => {
  it("is Idle with no transfer, In flight while it moves, Done when claimed or received", () => {
    expect(badge(null)).toBe("Idle");
    for (const s of ["sent", "certified", "settled", "ready_to_claim", "in_rome_account"] as const) expect(badge(make(s))).toBe("In flight");
    expect(badge(make("claimed"))).toBe("Done");
    expect(badge(make("received"))).toBe("Done");
  });
  it("polling stops at claimed and received only", () => {
    expect(ORDER.filter((s) => isTerminal(make(s)))).toEqual(["claimed", "received"]);
  });
  it("a Solana receiver's claimed transfer waits to be moved: In flight, not terminal, Ready to move", () => {
    const t = make("claimed", { toSolanaWallet: true });
    expect(toMove(t)).toBe(true);
    expect(isTerminal(t)).toBe(false);
    expect(badge(t)).toBe("In flight");
    expect(statusWord(t)).toBe("Ready to move");
  });
  it("an EVM receiver's claimed transfer is Done, and so is a received one whatever the flag", () => {
    for (const t of [make("claimed", { toSolanaWallet: false }), make("claimed"), make("received", { toSolanaWallet: true })]) {
      expect(toMove(t)).toBe(false);
      expect(isTerminal(t)).toBe(true);
      expect(badge(t)).toBe("Done");
      expect(statusWord(t)).not.toBe("Ready to move");
    }
  });
});

describe("amount, route and status word", () => {
  it("writes the amount in the token's units", () => {
    expect(plainAmountOf(make("sent"))).toBe("1.5 wSOL");
    expect(plainAmountOf(make("sent", { amount: "1", token: { symbol: "USDC", decimals: 6 } }))).toBe("0.000001 USDC");
    // 8.7: a send of the Rome wrapper itself (ETH): the API names its 9 places, so 100 is 0.0000001 ETH, not 0.0000000000000001
    expect(plainAmountOf(make("sent", { amount: "100", token: { symbol: "ETH", decimals: 9 } }))).toBe("0.0000001 ETH");
  });
  it("keeps every digit: the screens cut it by the amount rule, never by a six-place cut that turns dust into 0", () => {
    expect(plainAmountOf(make("sent", { amount: "100000000000", token: { symbol: "ETH", decimals: 18 } }))).toBe("0.0000001 ETH");
    expect(plainAmountOf(make("sent", { amount: "1234567891200000000000", token: { symbol: "ETH", decimals: 18 } }))).toBe("1234.5678912 ETH");
  });
  it("says tokens when the token is not known", () => {
    expect(plainAmountOf(make("sent", { token: { symbol: null, decimals: null } }))).toBe("Your tokens");
    expect(plainAmountOf(make("sent", { token: { symbol: null, decimals: 9 } }))).toBe("1.5 tokens");
  });
  it("names the route from the chains", () => {
    expect(routeOf(make("sent"))).toBe("Rome Hadrian → Ethereum Sepolia");
    expect(routeOf(without(make("sent"), "source"))).toBe("");
  });
  it("gives a short word per status, and attention when it is set: the words the transfer's own page uses for its steps", () => {
    // Sent covers sent and certified (the page's first step), Confirmed covers settled (its second): one word for one stage on every screen.
    expect(ORDER.map((s) => statusWord(make(s)))).toEqual(["Sent", "Sent", "Confirmed", "Ready to claim", "Arrived", "Ready to move", "Arrived"]);
    expect(statusWord(make("settled", { needsAttention: true }))).toBe("Needs a look");
  });
  it("names a transfer to a Solana wallet as the Claim page does: Ready to claim, and Ready to move once it is on the Rome chain", () => {
    expect(statusWord(make("ready_to_claim", { toSolanaWallet: true }))).toBe("Ready to claim");
    expect(statusWord(make("ready_to_claim", { toSolanaWallet: false }))).toBe("Ready to claim");
    expect(statusWord(make("in_rome_account", { toSolanaWallet: true }))).toBe("Ready to move");
    expect(statusWord(make("received", { toSolanaWallet: true }))).toBe("Arrived");
  });
});

// A transfer into or out of a Solana wallet: the record lists Rome's network for the Solana side, the flags say which wallet.
const into = (status: TransferStatus, over: Partial<TransferView> = {}) =>
  make(status, { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true, ...over });
const outOf = (status: TransferStatus, over: Partial<TransferView> = {}) => make(status, { direction: "out", fromSolanaWallet: true, ...over });

describe("a transfer into a Solana wallet names Solana", () => {
  it("names Solana as the destination and keeps the source as the record lists it", () => {
    expect(routeOf(into("sent"))).toBe("Ethereum Sepolia → Solana");
    expect(endsOf(into("sent"))).toMatchObject({ source: { name: "Ethereum Sepolia", solana: false }, destination: { name: "Solana", solana: true } });
  });
  it("has nothing to claim by hand, so no claim note", () => {
    const chains: ChainView[] = [{ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: null, etaSeconds: null, autoClaim: null }];
    for (const s of ["sent", "settled", "ready_to_claim"] as const) expect(claimNote(into(s), chains)).toBeNull();
  });
});

describe("a transfer out of a Solana wallet names Solana", () => {
  it("names Solana as the source and keeps the destination", () => {
    expect(routeOf(outOf("sent"))).toBe("Solana → Ethereum Sepolia");
    expect(endsOf(outOf("sent"))).toMatchObject({ source: { name: "Solana", solana: true }, destination: { name: "Ethereum Sepolia", solana: false } });
  });
});

describe("a transfer on the Rome tab, or an older record, keeps Rome Hadrian", () => {
  it("flag false, flag absent, and the Solana flag on the wrong direction all read as before", () => {
    for (const t of [into("sent", { toSolanaWallet: false }), without(into("sent"), "toSolanaWallet"), make("sent", { fromSolanaWallet: false }), without(make("sent"), "fromSolanaWallet"), make("sent", { toSolanaWallet: true }), into("sent", { toSolanaWallet: false, fromSolanaWallet: true })]) {
      const { source, destination } = endsOf(t);
      expect(source?.solana).toBe(false);
      expect(destination?.solana).toBe(false);
    }
    expect(routeOf(into("sent", { toSolanaWallet: false }))).toBe("Ethereum Sepolia → Rome Hadrian");
    expect(routeOf(without(into("sent"), "toSolanaWallet"))).toBe("Ethereum Sepolia → Rome Hadrian");
    expect(routeOf(make("sent", { fromSolanaWallet: false }))).toBe("Rome Hadrian → Ethereum Sepolia");
    expect(routeOf(without(make("sent"), "fromSolanaWallet"))).toBe("Rome Hadrian → Ethereum Sepolia");
  });
  it("leaves a missing end empty", () => {
    expect(endsOf(without(make("sent"), "source")).source).toBeNull();
    expect(routeOf(without(into("sent"), "source"))).toBe("");
  });
});
