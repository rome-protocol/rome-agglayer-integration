import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChainView, QuoteView, StepView } from "../app/api";
import { loadSwitches } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";
import { NewScreens } from "./NewScreens";
import { feeShown, flightSteps, lamportsText, summaryLine } from "./model";
import { ReceiveLines } from "./ReceiveNote";
import { ClaimError } from "../claim/api";
import { authorizeReceiveFee, feeOfWallet, feeOutcomeOfWallet, forgetFees, readReceiveFee, receiveFee, shownReceiveFee } from "./flightFacts";

const chains: ChainView[] = [
  { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const plain = (h: string) => h.replace(/<span class="sg-whole">([^<]*)<\/span><span class="sg-dec">([^<]*)<\/span>/g, "$1$2").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const arrived = transfer("ready_to_claim", { id: "r1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, token: { symbol: "USDT", decimals: 6 }, amount: "25000000", recipient: "0xaa" });
const control = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), ...over });
const ONE = "Usually one approval in Phantom.";
const ANON = ONE.replace("Phantom", "your wallet");

describe("the fee as the canvas writes it", () => {
  it("writes lamports as SOL: 200,000 is 0.0002 SOL", () => {
    expect(lamportsText("200000")).toBe("0.0002 SOL");
    expect(lamportsText("5000000")).toBe("0.005 SOL");
    expect(lamportsText("1000000000")).toBe("1 SOL");
    expect(lamportsText("soon")).toBeNull();
  });
  it("is none for a quote with no fee, the quote's own amount when it has one, and nothing yet while the fee is on and no quote is in", () => {
    const fee = { lamports: "200000", recipient: "Rcpt", symbol: "SOL" };
    expect(feeShown({ ready: true, fee }, true)).toBe("0.0002 SOL");
    expect(feeShown({ ready: true, fee: null }, true)).toBe("none");
    expect(feeShown({ ready: true }, false)).toBe("none");
    expect(feeShown({ ready: false }, false)).toBe("none");
    expect(feeShown({ ready: false }, true)).toBeNull();
  });
  it("heads the summary line with it: Bridge fee: none · about 18 min", () => {
    expect(summaryLine("none", "≈ 18 min", false)).toBe("Bridge fee: none · ≈ 18 min");
    expect(summaryLine("0.0002 SOL", "≈ 18 min", true)).toBe("Bridge fee: 0.0002 SOL · ≈ 18 min · then claim");
    expect(summaryLine(null, "≈ 18 min", false)).toBe("≈ 18 min");
    expect(summaryLine("none", null, false)).toBe("Bridge fee: none");
  });
});

describe("the bridge card with the fee", () => {
  const noop = () => {};
  const step = (id: string): StepView => ({ id, kind: "evm-tx", chain: "Rome Hadrian", networkId: 1, to: "0xaa", data: "0x", value: "0", label: id, oneTime: false, skipIf: null });
  const quote = (fee?: QuoteView["fee"]): QuoteView => ({
    direction: "out", amount: "1500000000", token: { address: "0xaa", symbol: "wSOL", decimals: 9, originNetwork: 1, originToken: "0xaa" },
    source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {}, steps: [step("send")], etaSeconds: 1080, stale: false, ...(fee !== undefined ? { fee } : {}),
  });
  const base = {
    tab: "bridge" as const, chains, tokens: [{ address: "0xaa", mint: "So11111111111111111111111111111111111111112", symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" as const }], loadFailed: false,
    wallets: { evm: null, solana: SOL }, custom: null, evmChainId: null, ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome" as const, romeSide: "solana" as const, otherId: 0,
    mint: "So11111111111111111111111111111111111111112", amount: "1.5", balance: null, error: null, busy: false, connect: null,
    onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
  };
  const page = (switches: object, q: QuoteView | null, open = true) => renderToStaticMarkup(
    <NewScreens {...(base as unknown as React.ComponentProps<typeof NewScreens>)} bridge={{ kind: "ready", switches: { outbound: true, inbound: true, ...switches } }} quote={q ? { kind: "ready", quote: q, amount: "1.5", symbol: "wSOL" } : { kind: "idle" }} detailsOpen={open} />,
  );
  it("shows the amount in the summary and in its row when the quote carries a fee", () => {
    const out = page({ fee: true }, quote({ lamports: "200000", recipient: "Rcpt", symbol: "SOL" }));
    expect(plain(out)).toContain("Bridge fee: 0.0002 SOL · ≈ 18 min");
    expect(out).toContain("<dt>Bridge fee</dt><dd>0.0002 SOL</dd>");
  });
  it("is none, in the summary and in its row, with the fee off", () => {
    const out = page({}, quote(null));
    expect(plain(out)).toContain("Bridge fee: none · ≈ 18 min");
    expect(out).toContain("<dt>Bridge fee</dt><dd>none</dd>");
    expect(page({}, null)).toContain("Bridge fee: none");
  });
  it("has no fee row and no fee in the summary while the fee is on and no quote has said what it is", () => {
    const out = page({ fee: true }, null);
    expect(out).not.toContain("<dt>Bridge fee</dt>");
    expect(plain(out)).not.toContain("Bridge fee:");
  });
});

describe("Receive in Arriving", () => {
  it("lights step III with the time and link of the transfer's ready stage", () => {
    const steps = flightSteps(arrived);
    expect(steps.map((x) => x.state)).toEqual(["done", "done", "done", "turn"]);
    expect(steps[2]!.link).toBe("https://explorer.example/tx/0x3");
  });
  const flight = (claims: ClaimControl, name: string | null = "Phantom") => renderToStaticMarkup(<Flight state={{ id: arrived.id, transfer: arrived, problem: null }} chains={chains} wallets={{ evm: null, solana: SOL }} walletNames={{ evm: null, solana: name }} claims={claims} />);
  it("shows Receive and the canvas's lines with the switch on, naming the wallet by the name it gives itself", () => {
    const out = flight(control({ receive: true }));
    expect(out).toContain("Your move");
    expect(out).toContain(">Claim on Solana</button>");
    expect(out).toContain(ONE.replace("'", "&#x27;"));
    expect(flight(control({ receive: true }), null)).toContain(ANON.replace("'", "&#x27;"));
    expect(out).toContain("Solana fee from your wallet.");
    expect(out).not.toContain("Move to my wallet");
  });
  it("shows no button with the switch off: today's screen, unchanged", () => {
    const out = flight(control());
    expect(out).not.toContain("Claim on Solana");
    expect(out).not.toContain("Move to my wallet");
  });
  it("still says Move to my wallet for a transfer already claimed, with the switch on or off", () => {
    const claimed = { id: "m", transfer: transfer("claimed", { id: "m", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: "0xaa" }), problem: null };
    for (const receive of [true, false]) {
      const out = renderToStaticMarkup(<Flight state={claimed} chains={chains} wallets={{ evm: null, solana: SOL }} claims={control({ receive })} />);
      expect(out).toContain("Move to my wallet");
    }
  });
});

describe("the lines under Receive", () => {
  it("are the canvas's, with the bridge fee last: its amount, or none", () => {
    expect(plain(renderToStaticMarkup(<ReceiveLines fee="0.0002 SOL" own wallet="Phantom" />)).trim()).toBe(`${ONE} Solana fee from your wallet. Bridge fee: 0.0002 SOL`);
    expect(plain(renderToStaticMarkup(<ReceiveLines fee="none" own wallet="Phantom" />)).trim()).toContain("Bridge fee: none");
  });
  it("leave out the Solana fee line in a Claim row, as the canvas does, and the fee line until it is known", () => {
    expect(plain(renderToStaticMarkup(<ReceiveLines fee="0.0002 SOL" own={false} wallet="Phantom" />)).trim()).toBe(`${ONE} Bridge fee: 0.0002 SOL`);
    expect(plain(renderToStaticMarkup(<ReceiveLines fee={null} own={false} wallet="Phantom" />)).trim()).toBe(ONE);
  });
  it("reads the fee off what the steps API answers for a Receive: its amount, none, or unknown", async () => {
    const step = (fee?: object) => ({ id: "receive", kind: "solana-receive", ...(fee ? { fee } : {}) });
    expect(await receiveFee(async () => ({ steps: [step({ lamports: "200000", recipient: "R" })] as never }), "t", "w")).toBe("0.0002 SOL");
    expect(await receiveFee(async () => ({ steps: [step()] as never }), "t", "w")).toBe("none");
    expect(await receiveFee(async () => ({ steps: [] }), "t", "w")).toBeNull();
    expect(await receiveFee(async () => { throw new Error("down"); }, "t", "w")).toBeNull();
  });
});

describe("the fee read under Receive", () => {
  const withFee = async () => ({ steps: [{ id: "receive", kind: "solana-receive", fee: { lamports: "200000", recipient: "R" } }] as never });
  it("is kept per wallet once a transfer has answered, each transfer is read once itself, and a read that was not known is asked again", async () => {
    forgetFees();
    const load = vi.fn(withFee);
    expect((await Promise.all(["a", "a"].map((id) => feeOfWallet(load, id, "w")))).map((r) => r?.text)).toEqual(["0.0002 SOL", "0.0002 SOL"]);
    expect(load).toHaveBeenCalledTimes(1);
    await feeOfWallet(load, "a", "w");
    expect(load).toHaveBeenCalledTimes(1);
    await feeOfWallet(load, "b", "w");
    expect(load).toHaveBeenCalledTimes(2);
    await feeOfWallet(load, "b", "w");
    await feeOfWallet(load, "a", "w");
    expect(load).toHaveBeenCalledTimes(2);
    await feeOfWallet(load, "d", "other");
    expect(load).toHaveBeenCalledTimes(3);
    forgetFees();
    const down = vi.fn(async () => { throw new Error("busy"); });
    expect(await feeOfWallet(down, "a", "w")).toBeNull();
    await Promise.resolve();
    await feeOfWallet(down, "b", "w");
    expect(down).toHaveBeenCalledTimes(2);
  });
  it("tells the API's proof_not_ready from a read that failed, caches neither, and reads as unknown for the fee line", async () => {
    forgetFees();
    const early = vi.fn(async () => { throw new ClaimError(409, "proof_not_ready", "Not ready."); });
    expect(await feeOutcomeOfWallet(early, "a", "w")).toBe("proof_not_ready");
    await Promise.resolve();
    expect(await feeOutcomeOfWallet(early, "b", "w")).toBe("proof_not_ready");
    expect(early).toHaveBeenCalledTimes(2);
    expect(await feeOfWallet(early, "c", "w")).toBeNull();
    expect(await feeOutcomeOfWallet(async () => { throw new ClaimError(500, "internal", "down"); }, "d", "x")).toBeNull();
    expect(await readReceiveFee(early, "a", "w")).toBeNull();
  });
  it("never lends one transfer's readiness to another: a warm wallet fee does not answer for a transfer whose proof is missing", async () => {
    forgetFees();
    const load = vi.fn(async (id: string) => { if (id === "b") throw new ClaimError(409, "proof_not_ready", "Not ready."); return withFee(); });
    expect((await feeOutcomeOfWallet(load, "a", "w"))).toMatchObject({ text: "0.0002 SOL" });
    expect(await feeOutcomeOfWallet(load, "b", "w")).toBe("proof_not_ready");
    expect(await feeOutcomeOfWallet(load, "b", "w")).toBe("proof_not_ready");
    expect(await feeOutcomeOfWallet(load, "a", "w")).toMatchObject({ text: "0.0002 SOL" });
    expect(load.mock.calls.map((c) => c[0])).toEqual(["a", "b", "b"]);
  });
  it("authorizes nothing when it is read: a fee is authorized for a click only when the page says its line is on screen", async () => {
    forgetFees();
    const read = await readReceiveFee(withFee, "a", "w");
    expect(read).toEqual({ text: "0.0002 SOL", fee: { lamports: "200000", recipient: "R" } });
    expect(await feeOfWallet(withFee, "a", "w")).toEqual(read);
    expect(shownReceiveFee("w")).toBeUndefined();
    authorizeReceiveFee("w", read!.fee);
    expect(shownReceiveFee("w")).toEqual({ lamports: "200000", recipient: "R" });
    forgetFees();
    expect(shownReceiveFee("w")).toBeUndefined();
  });
  it("is read as unknown, and nothing is shown or authorized, when the amount is not a number of lamports", async () => {
    forgetFees();
    expect(await readReceiveFee(async () => ({ steps: [{ id: "receive", kind: "solana-receive", fee: { lamports: "soon", recipient: "R" } }] as never }), "a", "w")).toBeNull();
    expect(shownReceiveFee("w")).toBeUndefined();
  });
  it("is not read at all with the fee off: the rows say none", () => {
    const list = renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [arrived], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control({ receive: true, solana: SOL, fee: false })} />);
    expect(plain(list)).toContain("Bridge fee: none");
    const on = renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [arrived], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control({ receive: true, solana: SOL, fee: true })} />);
    expect(plain(on)).not.toContain("Bridge fee:");
  });
});

describe("Receive in the Claim list", () => {
  const list = (claims?: ClaimControl) => renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [arrived], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} />);
  it("shows the Receive button and the canvas's line under the route, with the switch on", () => {
    const out = plain(list(control({ receive: true, solana: SOL, solanaName: "Phantom" })));
    expect(out).toContain("25 USDT Sepolia → Solana Claim " + ONE);
    expect(out).not.toContain("Ready to move to your Solana wallet");
  });
  it("once a Receive is done its line stands alone: the button, the status and the approval note give way", () => {
    const out = plain(list(control({ receive: true, solana: SOL, solanaName: "Phantom", uiOf: () => ({ kind: "done", line: "This transfer is already in your wallet." }) })));
    expect(out).toContain("25 USDT Sepolia → Solana This transfer is already in your wallet.");
    expect((out.match(/Ready to claim/g) ?? []).length).toBe(1); // the section heading only, no row pill
    expect(out).not.toContain("Usually one approval");
    expect(out).not.toContain("Bridge fee");
    expect(out).not.toContain(">Claim<");
    expect(out).not.toMatch(/\bClaim on Solana\b/);
  });
  it("shows today's row with the switch off", () => {
    const out = plain(list(control()));
    expect(out).not.toContain("Claim on Solana");
    expect((out.match(/Ready to claim/g) ?? []).length).toBe(1);
  });
});

describe("the switches", () => {
  const answer = (body: unknown) => (async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  it("carry receive and fee when they are true, and nothing when they are false or missing", async () => {
    expect(await loadSwitches(answer({ outbound: true, inbound: true, receive: true, fee: true }))).toMatchObject({ receive: true, fee: true });
    const off = await loadSwitches(answer({ outbound: true, inbound: true, receive: false, fee: false }));
    expect(off).not.toHaveProperty("receive");
    expect(off).not.toHaveProperty("fee");
    expect(await loadSwitches(answer({ outbound: true, inbound: true, receive: "true" }))).not.toHaveProperty("receive");
  });
});
