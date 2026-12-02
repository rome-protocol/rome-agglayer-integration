import { describe, expect, it } from "vitest";
import { checkAddress, isEvmAddress, isSolanaAddress, isZeroEvmAddress } from "./address";

const EVM_LOWER = `0x${"ab12".repeat(10)}`;
const SOL = "So11111111111111111111111111111111111111112"; // 32 bytes
const SOL_ZERO = "1".repeat(32); // 32 zero bytes

describe("EVM addresses", () => {
  it("takes 0x and 40 hex digits in any letter case: the checksum is not enforced", () => {
    expect(isEvmAddress(EVM_LOWER)).toBe(true);
    expect(isEvmAddress(`0x${"AB12".repeat(10)}`)).toBe(true);
    expect(isEvmAddress(`0x${"aB12".repeat(10)}`)).toBe(true);
  });
  it("refuses a wrong length, a missing prefix and non-hex characters", () => {
    expect(isEvmAddress(EVM_LOWER.slice(0, -1))).toBe(false);
    expect(isEvmAddress(`${EVM_LOWER}0`)).toBe(false);
    expect(isEvmAddress(EVM_LOWER.slice(2))).toBe(false);
    expect(isEvmAddress(`0x${"zz12".repeat(10)}`)).toBe(false);
    expect(isEvmAddress("")).toBe(false);
  });
});

describe("Solana addresses", () => {
  it("takes base58 text that is 32 bytes", () => {
    expect(isSolanaAddress(SOL)).toBe(true);
    expect(isSolanaAddress(SOL_ZERO)).toBe(true);
  });
  it("refuses 31 or 33 bytes, characters outside base58, and an EVM address", () => {
    expect(isSolanaAddress(SOL.slice(0, -1))).toBe(false);
    expect(isSolanaAddress(`${SOL}2`)).toBe(false);
    expect(isSolanaAddress(`0${SOL.slice(1)}`)).toBe(false); // 0 is not base58
    expect(isSolanaAddress(`l${SOL.slice(1)}`)).toBe(false); // nor is l
    expect(isSolanaAddress(EVM_LOWER)).toBe(false);
    expect(isSolanaAddress("")).toBe(false);
  });
});

describe("checkAddress", () => {
  it("returns the address for its own kind, trimmed, and null for the other", () => {
    expect(checkAddress("evm", `  ${EVM_LOWER} `)).toBe(EVM_LOWER);
    expect(checkAddress("solana", SOL)).toBe(SOL);
    expect(checkAddress("evm", SOL)).toBeNull();
    expect(checkAddress("solana", EVM_LOWER)).toBeNull();
  });

  it("refuses the EVM zero address as a recipient: nothing sent there reaches anyone", () => {
    expect(isZeroEvmAddress(`0x${"0".repeat(40)}`)).toBe(true);
    expect(isZeroEvmAddress(EVM_LOWER)).toBe(false);
    expect(checkAddress("evm", `0x${"0".repeat(40)}`)).toBeNull();
    expect(checkAddress("evm", ` 0X${"0".repeat(40)} `)).toBeNull();
  });
});
