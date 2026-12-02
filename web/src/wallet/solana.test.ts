import { describe, expect, it, vi } from "vitest";
import { watchWallet } from "./solana";

function fakeWallet() {
  let listener: ((p: { accounts?: readonly { address: string }[]; chains?: readonly string[] }) => void) | null = null;
  const off = vi.fn(() => { listener = null; });
  const wallet = { features: { "standard:events": { on: vi.fn((_e: string, l: typeof listener) => { listener = l; return off; }) } } };
  return { wallet, off, fire: (p: Parameters<NonNullable<typeof listener>>[0]) => listener?.(p) };
}

describe("watching a Solana wallet", () => {
  it("reports an account change, and an empty list as a disconnect", () => {
    const w = fakeWallet();
    const seen: unknown[] = [];
    watchWallet(w.wallet as never, (e) => seen.push(e));
    w.fire({ accounts: [{ address: "SolNew" }] });
    w.fire({ accounts: [] });
    expect(seen).toEqual([{ type: "account", address: "SolNew" }, { type: "account", address: null }]);
  });
  it("reports a network change", () => {
    const w = fakeWallet();
    const seen: unknown[] = [];
    watchWallet(w.wallet as never, (e) => seen.push(e));
    w.fire({ chains: ["solana:devnet"] });
    expect(seen).toEqual([{ type: "chain" }]);
  });
  it("stops listening when told to", () => {
    const w = fakeWallet();
    const stop = watchWallet(w.wallet as never, () => {});
    stop();
    expect(w.off).toHaveBeenCalledTimes(1);
  });
  it("does nothing for a wallet without change events", () => {
    expect(() => watchWallet({ features: {} } as never, () => {})()).not.toThrow();
  });
});
