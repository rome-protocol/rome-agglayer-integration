import { describe, expect, it } from "vitest";
import * as model from "./model";
import { explorerUrl, featureLines, labelOf, refusalLine, supplyText } from "./model";
import { AUTH } from "./fixtures";
import { MAINNET_SOLANA, TESTNET_SOLANA } from "../app/networkFixtures";

describe("the About card's words", () => {
  it("labels who added a token", () => {
    expect(labelOf("rome")).toBe("Added by Rome");
    expect(labelOf("user")).toBe("Added by a user");
    expect(labelOf(null)).toBeNull();
  });
  it("links the Solana explorer for the registry's cluster, with no cluster query on the main network", () => {
    expect(explorerUrl(AUTH, TESTNET_SOLANA)).toBe(`https://explorer.solana.com/address/${AUTH}?cluster=devnet`);
    expect(explorerUrl(AUTH, MAINNET_SOLANA)).toBe(`https://explorer.solana.com/address/${AUTH}`);
    expect(explorerUrl(AUTH, { cluster: "mainnet", explorerUrl: "https://explorer.example" })).toBe(`https://explorer.example/address/${AUTH}`);
    expect(explorerUrl(AUTH, { cluster: "testnet", explorerUrl: "https://explorer.example" })).toBe(`https://explorer.example/address/${AUTH}?cluster=testnet`);
  });
  it("lists each Token-2022 feature the mint carries as a plain fact, and nothing for none", () => {
    expect(featureLines(null)).toEqual([]);
    expect(featureLines({ permanentDelegate: null, transferFee: null, transferHook: null, nonTransferable: false })).toEqual([]);
    expect(featureLines({ permanentDelegate: AUTH, transferFee: { basisPoints: 150, maximumFee: "5" }, transferHook: { programId: AUTH, armed: true }, nonTransferable: true }))
      .toEqual([`Permanent delegate ${AUTH.slice(0, 6)}…${AUTH.slice(-4)}`, "Transfer fee 1.5%", "Transfer hook, active", "Non-transferable"]);
    expect(featureLines({ permanentDelegate: null, transferFee: null, transferHook: { programId: null, armed: false }, nonTransferable: false })).toEqual(["Transfer hook, none set"]);
  });
  it("writes the supply in the token's units with thousands separators", () => {
    expect(supplyText("1234567890000", 6)).toBe("1,234,567.89");
    expect(supplyText("0", 9)).toBe("0");
    expect(supplyText("500", 0)).toBe("500");
  });
  it("has no check of a name or symbol a person types: the own-name form is gone (E1 takes the name from the mint)", () => {
    expect(Object.keys(model)).not.toContain("nameProblem");
    expect(Object.keys(model)).not.toContain("symbolProblem");
  });
  it("says each refusal in plain words", () => {
    expect(refusalLine("usdc")).toBe("USDC uses Circle's bridge instead of Solgate.");
    expect(refusalLine("armed_hook", "ABC")).toBe("ABC runs code on each transfer, so Solgate cannot carry it.");
    expect(refusalLine("non_transferable", "ABC")).toBe("ABC cannot move between wallets, so Solgate cannot carry it.");
    expect(refusalLine("not_a_mint")).toBe("Enter a valid Solana token address.");
  });
  it("says each of E1's reasons, and the closed list, in one plain line of its own", () => {
    const reasons = ["no_name", "external_pointer", "bad_name", "bad_symbol", "grandfathered", "not_verified"] as const;
    for (const r of reasons) {
      expect(refusalLine(r), r).toMatch(/^[A-Z][^\n]{8,80}\.$/);
    }
    expect(new Set(reasons.map((r) => refusalLine(r))).size).toBe(reasons.length);
    expect(refusalLine("no_name")).toMatch(/name/i);
    expect(refusalLine("external_pointer")).toMatch(/elsewhere/i);
    expect(refusalLine("not_verified")).toMatch(/not open/i);
    expect(refusalLine("grandfathered", "ABC")).toBe("ABC already has a Rome token. Use the existing token.");
  });
});
