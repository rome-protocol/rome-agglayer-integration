// The cards as plain functions: the freeze text, the fee card (the fee, the cap, who can change it, the 100% ceiling, the net after entry and exit), the "Moves by its
// issuer's own bridge" row with its link, and two lines on an EVM token. Each is a fact, never advice, and a link is only ever an http or https address.
import { describe, expect, it } from "vitest";
import { AUTH } from "./fixtures";
import { FREEZE_TEXT, MOVES_BY_ISSUER, feeRows, refusalLine, originLines, safeLink } from "./model";
import type { FeeCard } from "./api";

const FEE: FeeCard = { basisPoints: 100, maximumFee: "1000000000", authority: AUTH, ceilingBps: 10_000, net: { sample: "100000000", afterEntry: "99000000", afterExit: "98010000" } };

describe("the freeze text", () => {
  it("is the design's, word for word", () => {
    expect(FREEZE_TEXT).toBe("Its issuer can freeze Rome's account for this token. That stops every copy on other chains from coming back, and every Rome app balance of it, until the issuer unfreezes it. If the issuer gives up its freeze power while that account is frozen, the freeze is permanent.");
  });
});

describe("the fee card", () => {
  it("says the fee, the cap, who can change it, the 100% ceiling and the net of a sample after the fee in and out", () => {
    expect(feeRows(FEE, 6, "TKN")).toEqual([
      { label: "Transfer fee", value: "1% of each move" },
      { label: "Fee cap", value: "1,000 TKN per move" },
      { label: "Fee set by", value: AUTH, address: true },
      { label: "It can be raised to", value: "100% of each move" },
      { label: "100 TKN in and back out", value: "98.01 TKN" },
    ]);
  });

  it("shows a rate with its decimals (0.25%, 0.5%, 12.34%) and a whole rate without", () => {
    const rate = (basisPoints: number) => feeRows({ ...FEE, basisPoints }, 6, "TKN")[0]!.value;
    expect([25, 50, 1234, 10_000].map(rate)).toEqual(["0.25% of each move", "0.5% of each move", "12.34% of each move", "100% of each move"]);
  });

  it("says nobody can change a fee whose authority is renounced, and then names no ceiling", () => {
    const rows = feeRows({ ...FEE, authority: null }, 6, "TKN");
    expect(rows.map((r) => r.label)).toEqual(["Transfer fee", "Fee cap", "Fee set by", "100 TKN in and back out"]);
    expect(rows[2]).toEqual({ label: "Fee set by", value: "No one: it cannot change" });
  });

  it("says there is no cap when the cap is the most a token account can hold", () => {
    expect(feeRows({ ...FEE, maximumFee: "18446744073709551615" }, 6, "TKN")[1]).toEqual({ label: "Fee cap", value: "None" });
  });

  it("puts the token's own places and symbol in the lines", () => {
    const rows = feeRows({ ...FEE, maximumFee: "5000", net: { sample: "100000000000", afterEntry: "99999995000", afterExit: "99999990000" } }, 9, "ABC");
    expect(rows[1]).toEqual({ label: "Fee cap", value: "0.000005 ABC per move" });
    expect(rows[rows.length - 1]).toEqual({ label: "100 ABC in and back out", value: "99.99999 ABC" });
  });
});

describe("the link of a row", () => {
  it("is an http or https address, and nothing else (the book's text is shown as a link)", () => {
    expect(safeLink("https://issuer.example/bridge")).toBe("https://issuer.example/bridge");
    expect(safeLink("http://issuer.example/")).toBe("http://issuer.example/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x.example/", "//x.example/", "/relative", "not a url", "", null, undefined]) expect(safeLink(bad as string | null | undefined), String(bad)).toBeNull();
  });
});

describe("the refusals the cards add", () => {
  it("say Moves by its issuer's own bridge, and Wormhole's copy, each as a plain fact", () => {
    expect(MOVES_BY_ISSUER).toBe("Moves by its issuer's own bridge");
    expect(refusalLine("moves_by_issuer", "ABC")).toBe("ABC uses its issuer's bridge instead of Solgate.");
    expect(refusalLine("token_2022_not_carried")).toBe("Solgate does not support Token-2022 tokens on this route yet.");
    expect(refusalLine("wormhole_origin", "ABC")).toBe("This is a Wormhole copy of ABC. Bridge the original token instead.");
  });
});

describe("the lines on an EVM token's card", () => {
  it("is the issuer row with its link when the book routes the origin by its issuer or refuses it", () => {
    expect(originLines({ route: { reason: "Moves by its issuer's own bridge (CCTP)", url: "https://issuer.example/bridge" } })).toEqual([{ text: MOVES_BY_ISSUER, href: "https://issuer.example/bridge" }]);
    expect(originLines({ route: { reason: "x", url: null } })).toEqual([{ text: MOVES_BY_ISSUER, href: null }]);
    expect(originLines({ route: { reason: "x", url: "javascript:alert(1)" } })).toEqual([{ text: MOVES_BY_ISSUER, href: null }]);
  });

  it("words each by the book's kind (an issuer route is Moves by its issuer's own bridge, any other refusal shows its recorded reason, each with its link)", () => {
    const url = "https://issuer.example/bridge";
    expect(originLines({ route: { reason: "Moves by its issuer's own bridge (NTT)", url, kind: "issuer" } })).toEqual([{ text: MOVES_BY_ISSUER, href: url }]);
    expect(originLines({ route: { reason: "Moves by its issuer's own bridge (CCTP)", url, kind: "refused" } })).toEqual([{ text: "Moves by its issuer's own bridge (CCTP)", href: url }]);
    expect(originLines({ route: { reason: "Bridge ETH itself: it arrives as Ether (Rome)", url, kind: "refused" } })).toEqual([{ text: "Bridge ETH itself: it arrives as Ether (Rome)", href: url }]);
    expect(originLines({ route: { reason: "", url: null, kind: "refused" } })).toEqual([{ text: MOVES_BY_ISSUER, href: null }]);
    expect(originLines({ route: { reason: "x".repeat(500), url: null, kind: "refused" } })[0]!.text.length).toBeLessThanOrEqual(200);
  });

  it("is a hint, and nothing more, for a permissioned token, and a line for an upgradeable one", () => {
    expect(originLines({ hints: { permissioned: true } })).toEqual([{ text: "Its contract has an identity registry, so it may be a permissioned token.", href: null }]);
    expect(originLines({ hints: { upgradeable: true } })).toEqual([{ text: "Its contract is upgradeable. Its issuer can add controls later.", href: null }]);
    expect(originLines({ hints: { permissioned: true, upgradeable: true } })).toHaveLength(2);
  });

  it("is nothing for a token the book has no word on", () => {
    expect(originLines({})).toEqual([]);
    expect(originLines(undefined)).toEqual([]);
  });
});
