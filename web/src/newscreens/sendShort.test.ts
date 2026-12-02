import { describe, expect, it } from "vitest";
import { SOL_FLOOR_LAMPORTS, shortOn } from "./useSendShort";

const base = { gasCost: 1_000_000n, evmBalance: 5_000_000n, solBalance: 5_000_000n, feeLamports: 0n, native: "USDC" } as const;

describe("the wallet cannot pay for the send, known before the click", () => {
  it("says the gas coin is short when the EVM wallet holds less than the quote's own cost, naming the coin", () => {
    expect(shortOn({ ...base, lane: "evm", evmBalance: 999_999n })).toEqual({ text: "Not enough USDC for gas" });
    expect(shortOn({ ...base, lane: "evm", evmBalance: 1_000_000n })).toBeNull();
  });
  it("says SOL is short when the Solana wallet holds less than the bridge fee and the base fees", () => {
    expect(shortOn({ ...base, lane: "solana", solBalance: 0n })).toEqual({ text: "Not enough SOL for the fee" });
    expect(shortOn({ ...base, lane: "solana", feeLamports: 200_000n, solBalance: 200_000n + SOL_FLOOR_LAMPORTS - 1n })).toEqual({ text: "Not enough SOL for the fee" });
    expect(shortOn({ ...base, lane: "solana", feeLamports: 200_000n, solBalance: 200_000n + SOL_FLOOR_LAMPORTS })).toBeNull();
  });
  it("refuses nothing on a guess: a figure that is not known (the balance, the cost) is never short", () => {
    expect(shortOn({ ...base, lane: "evm", evmBalance: null })).toBeNull();
    expect(shortOn({ ...base, lane: "evm", gasCost: null, evmBalance: 0n })).toBeNull();
    expect(shortOn({ ...base, lane: "solana", solBalance: null })).toBeNull();
  });
});
