import { describe, expect, it } from "vitest";
import { evmBySolgate, evmBySolgatePending, evmEligible, evmPending, evmShown, noSteps, solanaBySolgate, solanaPending, solanaRelay, solanaRelayNamed, solanaRelayPending, solanaShown, withoutFee } from "./fixtures";
import { approxSol, approxUsdc, costLine, costOf, costTip, decimalsTip, doneText, elapsedText, feeText, hasStep, journeyOf, nowText, rowsOf, signaturesOf, signaturesText, solgateSends, solgateSendsRow, stageText, stepLabel } from "./model";

describe("the three rows of a setup, one for each thing that happens, by the steps the API lists", () => {
  it("are Make the Solana token, Put the name on Solana, Open the bridge path for a token with nothing done", () => {
    expect(rowsOf(evmShown).map((r) => [r.id, r.title])).toEqual([["begin", "Make the Solana token"], ["name", "Put the name on Solana"], ["finish", "Open the bridge path"]]);
    expect(rowsOf(solanaShown).map((r) => r.id)).toEqual(["begin", "finish", "name"]);
  });
  it("have no logo row when no image was picked, and no first claim", () => {
    for (const a of [evmShown, solanaShown]) expect(rowsOf(a).map((r) => r.id)).not.toContain("logo");
    for (const a of [evmShown, solanaShown]) expect(rowsOf(a, false)).toEqual(rowsOf(a));
  });
  it("make the logo its own row when an image was picked: after begin, before the name and the finish, for either wallet", () => {
    expect(rowsOf(evmShown, true).map((r) => [r.id, r.title])).toEqual([["begin", "Make the Solana token"], ["logo", "Add the logo"], ["name", "Put the name on Solana"], ["finish", "Open the bridge path"]]);
    expect(rowsOf(solanaShown, true).map((r) => r.id)).toEqual(["begin", "logo", "finish", "name"]);
  });
  it("put the logo first in a setup already begun (the adapter is known), still before the name and the finish", () => {
    expect(rowsOf(evmPending, true).map((r) => r.id)).toEqual(["logo", "name", "finish"]);
    expect(rowsOf(solanaPending, true).map((r) => r.id)).toEqual(["logo", "finish", "name"]);
    const j = journeyOf(evmPending, true);
    expect(j.rows.map((r) => r.id)).toEqual(["begin", "logo", "name", "finish"]);
    expect(j.at).toBe(1);
  });
  it("number the logo among the steps and say who acts, with no network fee", () => {
    const rows = rowsOf(evmShown, true);
    expect(rows.map((r, i) => stepLabel(i, rows.length, r.id))).toEqual(["Step 1 of 4: Begin", "Step 2 of 4: Logo", "Step 3 of 4: Name it", "Step 4 of 4: Finish"]);
    expect(nowText("logo", "evm", "MetaMask")).toBe("Sign in MetaMask. No network fee");
    expect(doneText("logo", evmShown)).toBe("Added");
    expect(solgateSendsRow(evmBySolgate, "logo")).toBe(false);
  });
  it("leave out what is done: a begun setup has no first row, a named one no second", () => {
    expect(rowsOf(evmPending).map((r) => r.id)).toEqual(["name", "finish"]);
    expect(rowsOf({ ...evmPending, steps: evmPending.steps.filter((s) => s.id === "finish") }).map((r) => r.id)).toEqual(["finish"]);
    expect(rowsOf(solanaPending).map((r) => r.id)).toEqual(["finish", "name"]);
  });
  it("always end with the bridge path, whatever the API lists", () => {
    expect(rowsOf(noSteps("eligible")).map((r) => r.id)).toEqual(["finish"]);
  });
  it("read a step by its id", () => {
    expect(hasStep(evmShown, "begin")).toBe(true);
    expect(hasStep(evmPending, "begin")).toBe(false);
  });
});

describe("the cost the card and the progress say, all from the API's answer", () => {
  it("is the setup fee and the network fees in USDC for an EVM wallet, in all about 1.2 USDC", () => {
    const c = costOf(evmShown);
    expect(c.coin).toBe("USDC");
    expect(c.fee).toBeCloseTo(0.01, 6);
    expect(c.network).toBeCloseTo(1.213206, 6);
    expect(c.total).toBeCloseTo(1.223206, 6);
    expect(costLine(evmShown)).toBe("≈ 1.2 USDC");
  });
  it("is the setup fee and the steps the wallet signs and pays in SOL for a Solana wallet, in all about 0.15 SOL: Solgate's finish is not the wallet's", () => {
    const c = costOf(solanaShown);
    expect(c.coin).toBe("SOL");
    expect(c.fee).toBeCloseTo(0.08, 9);
    expect(c.network).toBeCloseTo(0.0651888, 6);
    expect(c.total).toBeCloseTo(0.1451888, 6);
    expect(costLine(solanaShown)).toBe("≈ 0.15 SOL");
  });
  it("never names USDC for a Solana wallet, whatever Rome gas an answer lists for finish", () => {
    expect(JSON.stringify([costLine(solanaShown), costTip(solanaShown, "Rome Alpha")])).not.toContain("USDC");
  });
  it("splits in the tooltip: the setup fee, the network fees and who pays", () => {
    expect(costTip(evmShown, "Rome Alpha")).toBe("Setup fee 0.01 USDC\nNetwork fees about 1.2 USDC\nPaid on Rome Alpha");
    expect(costTip(solanaShown, "Rome Alpha")).toBe("Setup fee 0.08 SOL\nSolgate opens the bridge path, paid from the setup fee\nNetwork fees about 0.07 SOL");
  });
  it("has no setup fee line when there is none", () => {
    expect(costTip(withoutFee(evmShown), "Rome Alpha")).toBe("Network fees about 1.2 USDC\nPaid on Rome Alpha");
    expect(costOf(withoutFee(evmShown)).fee).toBe(0);
  });
  it("says so when a step has no price yet (the proxy has not estimated its call): the line holds what is priced and says the network fee comes at each step; never a number made up for the missing step", () => {
    const unpriced = (a: typeof evmShown, ids: string[]): typeof evmShown => ({ ...a, steps: a.steps.map((s) => (ids.includes(s.id) ? { id: s.id, ...(s.fee && { fee: s.fee }) } : s)) });
    const some = unpriced(evmShown, ["metadata", "finish"]);
    expect(costOf(some).unpriced).toBe(true);
    expect(costLine(some)).toBe("≈ 0.6 USDC + network fee");
    expect(costTip(some, "Rome Alpha")).toBe("Setup fee 0.01 USDC\nNetwork fees are priced when you reach each step\nPaid on Rome Alpha");
    expect(costLine(withoutFee(unpriced(evmShown, ["begin", "metadata", "finish"])))).toBe("Network fee at each step");
    expect(costOf(evmShown).unpriced).toBe(false);
    // a Solana wallet's steps are priced in lamports; Solgate's finish is not the wallet's and never counts as missing
    const solana = unpriced(solanaShown, ["begin"]);
    expect(costOf(solana).unpriced).toBe(true);
    expect(costOf(solanaShown).unpriced).toBe(false);
    expect(costLine(solana)).toBe("≈ 0.09 SOL + network fee");
  });
  it("counts what is left of a begun setup", () => {
    expect(costOf(evmPending).total).toBeCloseTo(1.516347 + 4.888136, 5);
  });
  it("rounds for the eye: one place for USDC and two for SOL, a place more when a small figure would round to nothing", () => {
    expect(approxUsdc(1.223)).toBe("1.2");
    expect(approxUsdc(12.46)).toBe("12.5");
    expect(approxUsdc(0.04)).toBe("0.04");
    expect(approxSol(0.1452)).toBe("0.15");
    expect(approxSol(0.0139)).toBe("0.014");
    expect(approxSol(0.0513)).toBe("0.05");
  });
  it("reads the setup fee as the factory has it, in its own coin's places", () => {
    expect(feeText(evmEligible)).toBe("0.01 USDC");
    expect(feeText(solanaShown)).toBe("0.08 SOL");
    expect(feeText(withoutFee(evmEligible))).toBeNull();
  });
});

describe("how many times the wallet signs", () => {
  it("is one for each row the wallet does: an EVM wallet signs all three, a Solana wallet the first two (Solgate does the last)", () => {
    expect(signaturesOf(evmShown, false)).toBe(3);
    expect(signaturesOf(solanaShown, false)).toBe(2);
  });
  it("is one more for a logo, its own row right after the first one (always the wallet's, even where Solgate sends the rest)", () => {
    expect(signaturesOf(evmShown, true)).toBe(4);
    expect(signaturesOf(solanaShown, true)).toBe(3);
    expect(signaturesOf(evmBySolgate, true)).toBe(signaturesOf(evmBySolgate, false) + 1);
  });
  it("counts only what is left of a begun setup", () => {
    expect(signaturesOf(evmPending, false)).toBe(2);
    expect(signaturesOf(solanaPending, false)).toBe(1);
    expect(signaturesOf(evmPending, true)).toBe(3);
  });
  it("says it plainly, in the singular for one", () => {
    expect(signaturesText(3)).toBe("3 signatures");
    expect(signaturesText(1)).toBe("1 signature");
  });
});

describe("what each row says: who acts, and what was paid", () => {
  it("for an EVM wallet the wallet signs every row, and the last takes a few minutes", () => {
    expect(nowText("begin", "evm", "MetaMask")).toBe("Sign in MetaMask");
    expect(nowText("name", "evm", "MetaMask")).toBe("Sign in MetaMask");
    expect(nowText("finish", "evm", "MetaMask")).toBe("Sign in MetaMask. A few minutes");
  });
  it("for a Solana wallet it signs a row unless the API marks it Solgate's", () => {
    expect(nowText("name", "solana", "Phantom")).toBe("Sign in Phantom");
    expect(nowText("finish", "solana", "Phantom")).toBe("Sign in Phantom. A few minutes");
    expect(nowText("finish", "solana", "Phantom", true)).toBe("Solgate does this. Nothing to sign. A few minutes");
  });
  it("says your wallet when the wallet has no name", () => {
    expect(nowText("begin", "evm", null)).toBe("Sign in your wallet");
  });
  it("says what a finished row paid: the fee and the network fee, in the wallet's coin", () => {
    expect(doneText("begin", evmShown)).toBe("0.01 USDC fee · 0.58 USDC paid");
    expect(doneText("name", evmShown)).toBe("0.16 USDC paid");
    expect(doneText("begin", solanaShown)).toBe("0.08 SOL fee · ≈ 0.05 SOL paid");
    expect(doneText("name", solanaShown)).toBe("≈ 0.014 SOL paid");
    expect(doneText("begin", withoutFee(evmShown))).toBe("0.58 USDC paid");
  });
});

describe("the decimals cue", () => {
  it("says what a token with more places than Solana holds becomes", () => {
    expect(decimalsTip(18)).toBe("18 decimals here, 9 on Solana.\nA Solana token holds 9 at most.");
    expect(decimalsTip(9)).toBeNull();
    expect(decimalsTip(6)).toBeNull();
  });
});

describe("setups by Solgate (SETUP_BY_SOLGATE on): the API marks the name and the finish, for either wallet, and the wallet signs begin only", () => {
  it("reads who sends a call from the API's mark only, never from the wallet kind (an unmarked finish is nobody's but the wallet's)", () => {
    for (const a of [evmBySolgate, solanaBySolgate]) {
      expect(solgateSends(a, "metadata")).toBe(true);
      expect(solgateSends(a, "finish")).toBe(true);
      expect(solgateSends(a, "begin")).toBe(false);
    }
    expect([solgateSends(evmShown, "metadata"), solgateSends(evmShown, "finish"), solgateSends(solanaShown, "metadata"), solgateSends(solanaShown, "finish")]).toEqual([false, false, false, true]);
    const unmarked = { ...solanaShown, steps: solanaShown.steps.map((s) => ({ id: s.id, romeGasUsdc: s.romeGasUsdc })) };
    expect(solgateSends(unmarked, "finish")).toBe(false);
  });
  it("is one signature for either wallet, two with a logo", () => {
    expect(signaturesOf(evmBySolgate, false)).toBe(1);
    expect(signaturesOf(solanaBySolgate, false)).toBe(1);
    expect(signaturesOf(evmBySolgate, true)).toBe(2);
    expect(signaturesOf(solanaBySolgate, true)).toBe(2);
    expect(signaturesOf(evmBySolgatePending, false)).toBe(0);
  });
  it("costs the wallet the setup fee and begin's network fee only: 11 USDC and 6.50 USDC for an EVM wallet, 0.12 SOL and 0.05 SOL for a Solana wallet", () => {
    const e = costOf(evmBySolgate);
    expect([e.coin, e.fee]).toEqual(["USDC", 11]);
    expect(e.network).toBeCloseTo(6.498785, 6);
    expect(e.total).toBeCloseTo(17.498785, 6);
    expect(costLine(evmBySolgate)).toBe("≈ 17.5 USDC");
    const s = costOf(solanaBySolgate);
    expect(s.coin).toBe("SOL");
    expect(s.fee).toBeCloseTo(0.12, 9);
    expect(s.network).toBeCloseTo(0.05127736, 8);
    expect(costLine(solanaBySolgate)).toBe("≈ 0.17 SOL");
  });
  it("says in the tooltip what the fee buys, and the network fees, for both wallets, in the same words", () => {
    expect(costTip(evmBySolgate, "Rome Alpha")).toBe("Setup fee 11 USDC\nSolgate names the token and opens the bridge path with it\nNetwork fees about 6.5 USDC\nPaid on Rome Alpha");
    expect(costTip(solanaBySolgate, "Rome Alpha")).toBe("Setup fee 0.12 SOL\nSolgate names the token and opens the bridge path with it\nNetwork fees about 0.05 SOL");
  });
  it("says on rows II and III that Solgate does it and nothing is to be signed, III adding the wait", () => {
    expect(nowText("name", "evm", "MetaMask", true)).toBe("Solgate does this. Nothing to sign");
    expect(nowText("finish", "evm", "MetaMask", true)).toBe("Solgate does this. Nothing to sign. A few minutes");
    expect(nowText("name", "solana", "Phantom", true)).toBe("Solgate does this. Nothing to sign");
  });
  it("says done by Solgate for the rows Solgate did", () => {
    expect(doneText("name", evmBySolgate)).toBe("Done by Solgate");
    expect(doneText("finish", evmBySolgate)).toBe("Done by Solgate");
    expect(doneText("begin", evmBySolgate)).toBe("11 USDC fee · 6.50 USDC paid");
    expect(doneText("finish", solanaShown)).toBe("Done by Solgate");
    expect(doneText("finish", evmShown)).toBe("");
  });
  it("says done by Solgate for the bridge path of a resumed Solana setup with only the name left, and plain Done for what a wallet did", () => {
    expect(doneText("finish", solanaRelayNamed)).toBe("Done by Solgate");
    expect(doneText("begin", solanaRelayNamed)).toBe("Done");
    expect(doneText("finish", { ...evmEligible, state: "set_up", steps: evmEligible.steps.filter((s) => s.id === "metadata") })).toBe("Done");
  });
});

describe("the numbered steps of the setup page", () => {
  it("name each step with its place in the journey: Step 1 of 3: Begin, Step 2 of 3: Name it, Step 3 of 3: Finish", () => {
    const rows = rowsOf(evmShown);
    expect(rows.map((r, i) => stepLabel(i, rows.length, r.id))).toEqual(["Step 1 of 3: Begin", "Step 2 of 3: Name it", "Step 3 of 3: Finish"]);
  });
  it("keep the whole journey for a setup begun and not finished: the steps the API no longer lists are done, and the first one to do is the next step", () => {
    expect(journeyOf(evmShown)).toMatchObject({ at: 0 });
    const begun = journeyOf(evmPending);
    expect(begun.rows.map((r) => r.id)).toEqual(["begin", "name", "finish"]);
    expect(begun.at).toBe(1);
    const named = journeyOf({ ...evmPending, steps: evmPending.steps.filter((s) => s.id === "finish") });
    expect(named.rows.map((r) => r.id)).toEqual(["begin", "name", "finish"]);
    expect(named.at).toBe(2);
    // The steps Solgate sends stay in the list: a begun setup shows what Solgate is doing.
    expect(journeyOf(evmBySolgatePending)).toMatchObject({ at: 1 });
  });
  it("say a step the API no longer lists is done, with no figure it did not give", () => {
    expect(doneText("begin", evmPending)).toBe("Done");
    expect(doneText("name", evmPending)).not.toBe("Done");
  });
  it("write the time a step has taken as minutes and seconds", () => {
    expect(elapsedText(0)).toBe("0:00");
    expect(elapsedText(7_400)).toBe("0:07");
    expect(elapsedText(151_000)).toBe("2:31");
    expect(elapsedText(-5)).toBe("0:00");
  });
  it("say what each stage is doing, so nothing waits in silence", () => {
    expect(stageText("signing", "your wallet")).toBe("Confirm in your wallet. Then it goes on chain.");
    expect(stageText("confirming", "x")).toBe("Sent. Waiting for Rome to show it.");
    expect(stageText("solgate", "x")).toBe("Solgate is on it. Nothing to sign.");
    expect(stageText("checking", "x")).toContain("Checking");
  });
});

describe("the Solana setup relay (AGGLAYER_SOLANA_SETUP_RELAY): only a Solana wallet's finish is marked, and the wallet signs begin and the name", () => {
  it("says in the tooltip that Solgate opens the bridge path from the setup fee, and not that it names the token", () => {
    expect(costTip(solanaShown, "Rome Alpha")).toContain("Solgate opens the bridge path, paid from the setup fee");
    expect(costTip(solanaShown, "Rome Alpha")).not.toContain("names the token");
    expect(costTip(evmShown, "Rome Alpha")).not.toContain("Solgate");
  });
  it("counts the wallet's signatures without the finish", () => {
    expect(signaturesOf(solanaShown, false)).toBe(2);
    expect(signaturesOf(solanaRelay, false)).toBe(2);
  });
  it("lists a Solana wallet's journey with the relay on as begin (the wallet's), finish (Solgate's, no button), then the name (the wallet's)", () => {
    expect(rowsOf(solanaRelay).map((r) => r.id)).toEqual(["begin", "finish", "name"]);
    expect(journeyOf(solanaRelay)).toMatchObject({ at: 0 });
    expect(rowsOf(solanaRelay).map((r) => solgateSendsRow(solanaRelay, r.id))).toEqual([false, true, false]);
    const rows = rowsOf(solanaRelay);
    expect(rows.map((r, i) => stepLabel(i, rows.length, r.id))).toEqual(["Step 1 of 3: Begin", "Step 2 of 3: Finish", "Step 3 of 3: Name it"]);
    expect(nowText("finish", "solana", "Phantom", true)).toBe("Solgate does this. Nothing to sign. A few minutes");
    expect(nowText("name", "solana", "Phantom", false)).toBe("Sign in Phantom");
  });
  it("opens a begun Solana setup on Solgate's finish, and one the relay finished on the wallet's name, with the earlier steps done", () => {
    const begun = journeyOf(solanaRelayPending);
    expect(begun.rows.map((r) => r.id)).toEqual(["begin", "finish", "name"]);
    expect(begun.at).toBe(1);
    expect(doneText("finish", solanaRelayPending)).toBe("Done by Solgate");
    const named = journeyOf(solanaRelayNamed);
    expect(named.rows.map((r) => r.id)).toEqual(["begin", "finish", "name"]);
    expect(named.at).toBe(2);
  });
});
