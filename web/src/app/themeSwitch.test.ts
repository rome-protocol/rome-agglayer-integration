import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { canonicalWallet, hashWallet, isOn, readServed, themeStatus } from "./themeSwitch";

// Wallets are derived here, so no address literal sits in a test.
const EVM = "0x" + "ab".repeat(20);
const EVM_MIXED = "0x" + "aB".repeat(20);
const EVM_2 = "0x" + "cd".repeat(20);
const SOL = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const SOL_2 = new PublicKey(new Uint8Array(32).fill(8)).toBase58();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

describe("readServed: what /v1/switches said for theme", () => {
  it("reads on, and a list of hashes; anything else is off, so a bad answer never breaks the page", () => {
    expect(readServed("on")).toBe("on");
    expect(readServed({ wallets: ["a", "b"] })).toEqual({ wallets: ["a", "b"] });
    for (const bad of ["off", undefined, null, true, 1, "yes", [], {}, { wallets: "a" }, { wallets: [1] }, { wallets: null }]) expect(readServed(bad)).toBe("off");
  });
});

describe("the wallet hash is the one the backend serves", () => {
  it("lower-cases an EVM address and keeps a Solana key exactly", () => {
    expect(canonicalWallet(EVM_MIXED)).toBe(EVM);
    expect(canonicalWallet(SOL)).toBe(SOL);
  });
  it("is SHA-256 hex of the canonical wallet (the same as node's crypto, which the backend uses)", async () => {
    expect(await hashWallet(EVM_MIXED)).toBe(sha256(EVM));
    expect(await hashWallet(EVM)).toBe(await hashWallet(EVM_MIXED));
    expect(await hashWallet(SOL)).toBe(sha256(SOL));
    expect(await hashWallet(SOL)).not.toBe(await hashWallet(SOL_2));
  });
  it("isOn: on for everyone, or when a wallet's hash is in the list", async () => {
    const list = { wallets: [sha256(EVM), sha256(SOL)] };
    expect(isOn("on", [])).toBe(true);
    expect(isOn("off", [sha256(EVM)])).toBe(false);
    expect(isOn(list, [sha256(EVM)])).toBe(true);
    expect(isOn(list, [sha256(EVM_2), sha256(SOL)])).toBe(true);
    expect(isOn(list, [sha256(EVM_2)])).toBe(false);
    expect(isOn(list, [])).toBe(false);
  });
});

describe("themeStatus: on, off, or pending (paints nothing new until it is known)", () => {
  const list = { wallets: [sha256(EVM), sha256(SOL)] };
  const known = (...ws: string[]) => Object.fromEntries(ws.map((w) => [w, sha256(canonicalWallet(w) ?? w)]));
  const base = { served: list, restored: true, wallets: [null, null] as (string | null)[], hashes: {} as Record<string, string> };

  it("is pending until the switches have answered", () => {
    expect(themeStatus({ ...base, served: null })).toBe("pending");
    expect(themeStatus({ ...base, served: null, wallets: [EVM, SOL], hashes: known(EVM, SOL) })).toBe("pending");
  });
  it("on and off are the same for every wallet, connected or not", () => {
    expect(themeStatus({ ...base, served: "on" })).toBe("on");
    expect(themeStatus({ ...base, served: "off", wallets: [EVM, null], hashes: known(EVM) })).toBe("off");
  });
  it("a list is on when the EVM wallet is in it", () => {
    expect(themeStatus({ ...base, wallets: [EVM_MIXED, null], hashes: known(EVM_MIXED) })).toBe("on");
  });
  it("a list is on when only the Solana wallet is in it, with an EVM wallet connected that is not", () => {
    expect(themeStatus({ ...base, wallets: [EVM_2, SOL], hashes: known(EVM_2, SOL) })).toBe("on");
  });
  it("a list stays pending while a connected wallet's hash is not known, and while the wallets are still reconnecting", () => {
    expect(themeStatus({ ...base, wallets: [EVM, null], hashes: {} })).toBe("pending");
    expect(themeStatus({ ...base, wallets: [EVM_2, SOL], hashes: known(EVM_2) })).toBe("pending"); // the Solana wallet's hash is not in yet
    expect(themeStatus({ ...base, restored: false })).toBe("pending");
    expect(themeStatus({ ...base, restored: false, wallets: [EVM_2, null], hashes: known(EVM_2) })).toBe("pending");
  });
  it("a list is on as soon as one wallet matches, even while the other's hash is not known or the wallets are still reconnecting", () => {
    expect(themeStatus({ ...base, restored: false, wallets: [EVM, SOL_2], hashes: known(EVM) })).toBe("on");
  });
  it("a list is off once the wallets are known and none is in it, or none is connected", () => {
    expect(themeStatus({ ...base })).toBe("off");
    expect(themeStatus({ ...base, wallets: [EVM_2, SOL_2], hashes: known(EVM_2, SOL_2) })).toBe("off");
  });
});

