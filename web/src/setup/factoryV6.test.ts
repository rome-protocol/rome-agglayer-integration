// Factory v6 on the page (AGGLAYER_FACTORY_V6): `begin` and `beginFromSolana` send the SPL decimals the API picked, `metadata` the adapter's Metaplex metadata account and bump, and Solgate's attester verifies the origin's values (`verifyOrigin`, never the wallet's) first. The page follows the API's answer: without `meta.splDecimals` and `metadata` (the switch off) the calls are the earlier factory's, which the other tests of the setup keep.
import { decodeFunctionData, parseAbi, type Hex } from "viem";
import { PublicKey } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { evmEligible, FACTORY, solanaEligible, TOKEN } from "./fixtures";
import type { SetupAnswer } from "./api";
import { rowsOf, signaturesOf } from "./model";
import { buildStep, doRow, type RowDeps, type SetupCtx } from "./run";

type Open = Extract<SetupAnswer, { open: true }>;
const ABI = parseAbi([
  "function begin(uint32, address, string, string, uint8, uint8, bytes32) payable returns (address)",
  "function beginFromSolana(uint32, address, string, string, uint8, uint8, bytes32, bytes32, uint64) returns (address)",
  "function metadata(uint32, address, bytes32, uint8) returns (address)",
]);
const WALLET = new PublicKey(new Uint8Array(32).fill(3));
const ACCOUNT = `0x${"5a".repeat(32)}`;
const withSpl = (a: Open, splDecimals: number): Open => ({ ...a, meta: { ...(a.meta as NonNullable<Open["meta"]>), splDecimals } });
const ctx = (answer: Open, wallet = `0x${"11".repeat(20)}`): SetupCtx & { signers: { evmTx: ReturnType<typeof vi.fn>; romeCall: ReturnType<typeof vi.fn>; solanaInstructions: ReturnType<typeof vi.fn> } } => ({
  answer, wallet, token: { network: 0, address: TOKEN }, rome: { networkId: 1, name: "Rome Alpha", chainId: 100 },
  signers: { evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xrome"), solanaInstructions: vi.fn() }, random: (n: number) => new Uint8Array(n).fill(7),
}) as never;
const calls = (c: ReturnType<typeof ctx>) => [...c.signers.evmTx.mock.calls, ...c.signers.romeCall.mock.calls].map((x) => (x[0] as StepView).id);
beforeEach(() => vi.clearAllMocks());

describe("begin and beginFromSolana carry the SPL decimals", () => {
  it("is begin(origin, token, name, symbol, decimals, splDecimals, salt) when the answer carries the SPL decimals", async () => {
    const { step } = await buildStep(ctx(withSpl(evmEligible, 8)), "begin");
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: step.data as Hex });
    expect(functionName).toBe("begin");
    expect(args).toEqual([0, TOKEN, "Tether USD", "USDT", 6, 8, `0x${"07".repeat(32)}`]);
    expect(step).toMatchObject({ to: FACTORY, value: "10000000000000000" });
  });

  it("is beginFromSolana(..., decimals, splDecimals, salt, wallet, maxFeeLamports) from a Solana wallet, the fee bound as before", async () => {
    const { step } = await buildStep(ctx(withSpl(solanaEligible, 9), WALLET.toBase58()), "begin");
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: step.data as Hex });
    expect(functionName).toBe("beginFromSolana");
    expect(args).toEqual([0, TOKEN, "Tether USD", "USDT", 6, 9, `0x${"07".repeat(32)}`, `0x${Buffer.from(WALLET.toBytes()).toString("hex")}`, 10_000n]);
    expect(step.value).toBe("0");
  });

  it("is the earlier factory's begin when the answer has no SPL decimals (the switch off), and refuses a value a uint8 cannot hold before anything is signed", async () => {
    const { step } = await buildStep(ctx(evmEligible), "begin");
    expect(decodeFunctionData({ abi: parseAbi(["function begin(uint32, address, string, string, uint8, bytes32) payable returns (address)"]), data: step.data as Hex }).args).toEqual([0, TOKEN, "Tether USD", "USDT", 6, `0x${"07".repeat(32)}`]);
    await expect(buildStep(ctx(withSpl(evmEligible, 300)), "begin")).rejects.toThrow(/could not prepare this step/);
    await expect(buildStep(ctx(withSpl(evmEligible, -1)), "begin")).rejects.toThrow(/could not prepare this step/);
  });
});

describe("metadata carries the adapter's metadata account and bump", () => {
  it("is metadata(origin, token, account, bump) when the answer carries them, and the earlier form when it does not", async () => {
    const answer: Open = { ...evmEligible, state: "pending", adapter: `0x${"ad".repeat(20)}`, metadata: { account: ACCOUNT, bump: 254 } };
    const { step } = await buildStep(ctx(answer), "metadata");
    expect(decodeFunctionData({ abi: ABI, data: step.data as Hex })).toEqual({ functionName: "metadata", args: [0, TOKEN, ACCOUNT, 254] });
    const old = await buildStep(ctx({ ...answer, metadata: undefined }), "metadata");
    expect(decodeFunctionData({ abi: parseAbi(["function metadata(uint32, address) returns (address)"]), data: old.step.data as Hex }).args).toEqual([0, TOKEN]);
  });

  it("refuses an account that is not 32 bytes and a bump a uint8 cannot hold, before anything is signed", async () => {
    const make = (metadata: { account: string; bump: number }): Open => ({ ...evmEligible, metadata });
    await expect(buildStep(ctx(make({ account: "0x12", bump: 1 })), "metadata")).rejects.toThrow(/could not prepare this step/);
    await expect(buildStep(ctx(make({ account: ACCOUNT, bump: 256 })), "metadata")).rejects.toThrow(/could not prepare this step/);
  });
});

describe("Solgate's attester verifies the origin's values before begin (factory v8)", () => {
  const verifyStep = { id: "verify" as const, romeGasUsdc: "0", by: "solgate" as const };
  const asked = (a: Open): Open => ({ ...withSpl(a, 9), steps: [verifyStep, ...a.steps] });
  const cleared = (a: Open): Open => ({ ...withSpl(a, 9), steps: a.steps });
  const begun = (a: Open): Open => ({ ...cleared(a), state: "pending", adapter: `0x${"ad".repeat(20)}`, steps: a.steps.filter((s) => s.id !== "begin") });
  const deps = (c: ReturnType<typeof ctx>, reads: Open[]): RowDeps => ({ ctx: () => c, reload: vi.fn(async () => reads.shift() ?? reads[reads.length - 1] ?? (undefined as never)), sleep: async () => {}, alive: () => true, pollMs: 0, signed: new Set() });

  it("is not a row of the card and costs the wallet no signature", () => {
    for (const a of [evmEligible, solanaEligible]) {
      expect(rowsOf(asked(a))).toEqual(rowsOf(cleared(a)));
      expect(signaturesOf(asked(a), false)).toBe(signaturesOf(cleared(a), false));
    }
  });

  it("an EVM wallet signs nothing for it: the page reads the API until the verify is gone, then signs begin", async () => {
    const a = asked(evmEligible);
    const c = ctx(a);
    const d = deps(c, [a, a, a, cleared(evmEligible), cleared(evmEligible), begun(evmEligible)]);
    await doRow("begin", d, a);
    expect(calls(c)).toEqual(["setup-begin"]);
    expect(vi.mocked(d.reload).mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it("a Solana wallet likewise: the attester is Solgate's, so there is nothing for the wallet to sign", async () => {
    const a = asked(solanaEligible);
    const c = ctx(a, WALLET.toBase58());
    const d = deps(c, [a, a, a, cleared(solanaEligible), cleared(solanaEligible), begun(solanaEligible)]);
    await doRow("begin", d, a);
    expect(calls(c)).toEqual(["setup-begin"]);
  });

  it("a verify that never clears says Solgate is on it and signs no begin", async () => {
    const a = asked(evmEligible);
    const c = ctx(a);
    await expect(doRow("begin", { ...deps(c, []), reload: vi.fn(async () => a) }, a)).rejects.toThrow(/Solgate is on it/);
    expect(calls(c)).toEqual([]);
  });

  it("an answer with no verify step goes straight to begin", async () => {
    const c = ctx(withSpl(evmEligible, 9));
    await doRow("begin", deps(c, [withSpl(evmEligible, 9), begun(evmEligible)]), withSpl(evmEligible, 9));
    expect(calls(c)).toEqual(["setup-begin"]);
  });
});
