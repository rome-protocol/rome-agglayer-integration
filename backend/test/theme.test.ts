import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { canonicalWallet, hashWallet, parseTheme, serveTheme } from "../src/theme.js";

// Wallets are derived here, so no address literal sits in a test.
const EVM = "0x" + "ab".repeat(20);
const EVM_MIXED = "0x" + "aB".repeat(20);
const SOL = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const SOL_OTHER = new PublicKey(new Uint8Array(32).fill(8)).toBase58();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

describe("canonicalWallet: the form a wallet is compared in", () => {
  it("lower-cases an EVM address and keeps a Solana public key exactly", () => {
    expect(canonicalWallet(EVM_MIXED)).toBe(EVM);
    expect(canonicalWallet(SOL)).toBe(SOL);
    // a Solana key is never lower-cased: base58 is case-sensitive, so the lower-cased text is another key
    expect(canonicalWallet(SOL.toLowerCase())).not.toBe(SOL);
  });
  it("is null for anything that is neither", () => {
    for (const bad of ["", "0x1234", "ab".repeat(20), "not a wallet", "0X" + "ab".repeat(20), 5, null, undefined, {}]) expect(canonicalWallet(bad)).toBeNull();
  });
});

describe("hashWallet: SHA-256 hex of the canonical wallet", () => {
  it("hashes an EVM address in its lower-cased form, so the cases of one address give one hash", () => {
    expect(hashWallet(EVM_MIXED)).toBe(sha256(EVM));
    expect(hashWallet(EVM)).toBe(hashWallet(EVM_MIXED));
    expect(hashWallet(EVM)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("hashes a Solana key exactly as it is", () => {
    expect(hashWallet(SOL)).toBe(sha256(SOL));
    expect(hashWallet(SOL)).not.toBe(hashWallet(SOL_OTHER));
  });
});

describe("parseTheme: AGGLAYER_THEME is on, off, or a list of wallets", () => {
  it("reads on and off, whatever their case or spaces", () => {
    expect(parseTheme("on")).toEqual({ state: "on", warnings: [] });
    expect(parseTheme("off")).toEqual({ state: "off", warnings: [] });
    expect(parseTheme("  ON \n").state).toBe("on");
    expect(parseTheme("Off").state).toBe("off");
  });

  it("reads a JSON list, and a comma or space separated list, with each wallet in its canonical form and no duplicates", () => {
    expect(parseTheme(JSON.stringify([EVM_MIXED, SOL]))).toEqual({ state: [EVM, SOL], warnings: [] });
    expect(parseTheme(`${EVM_MIXED}, ${SOL}`)).toEqual({ state: [EVM, SOL], warnings: [] });
    expect(parseTheme(`${EVM} ${SOL}\n${EVM_MIXED}`)).toEqual({ state: [EVM, SOL], warnings: [] });
    expect(parseTheme(JSON.stringify([SOL])).state).toEqual([SOL]);
  });

  it("an unset or empty setting is off, with a warning that says so", () => {
    for (const raw of [undefined, "", "   "]) {
      const r = parseTheme(raw);
      expect(r.state).toBe("off");
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain("AGGLAYER_THEME");
    }
  });

  it("an invalid setting is off, with a warning: a word that is not on or off, a bad JSON list, a list with a bad wallet, a list that is not strings", () => {
    for (const raw of ["yes", "true", "1", "[", `[${JSON.stringify(EVM)}, 5]`, `${EVM}, nonsense`, `{"theme":"on"}`, `["0x1234"]`, `"on"`]) {
      const r = parseTheme(raw);
      expect(r.state, raw).toBe("off");
      expect(r.warnings.length, raw).toBeGreaterThan(0);
      expect(r.warnings[0], raw).toContain("AGGLAYER_THEME");
    }
  });

  it("a list with a single bad wallet turns the whole list off, never part of it on", () => {
    expect(parseTheme(`${EVM}, ${SOL}, not-a-wallet`).state).toBe("off");
  });

  it("an empty list is off, not an error", () => {
    expect(parseTheme("[]")).toEqual({ state: "off", warnings: [] });
  });
});

describe("serveTheme: what GET /v1/switches answers", () => {
  it("answers on and off as the words", () => {
    expect(serveTheme("on")).toBe("on");
    expect(serveTheme("off")).toBe("off");
  });
  it("answers a list as the SHA-256 hashes of its wallets, so the page never lists them", () => {
    const served = serveTheme([EVM, SOL]);
    expect(served).toEqual({ wallets: [sha256(EVM), sha256(SOL)] });
    const text = JSON.stringify(served);
    expect(text).not.toContain(EVM);
    expect(text).not.toContain(SOL);
  });
});
