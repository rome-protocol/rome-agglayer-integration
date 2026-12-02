import { MAX_V1_ACCOUNTS, MAX_V1_WIRE_BYTES, balanceKeyPda, deriveAuthorityPda, ownerInfoPda, pubkeyToBytes32, syntheticAddress, treasureWallet } from "@rome-protocol/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { encodeFunctionData, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { HELPER_ADDRESS, bridgeAbi, helperAbi } from "../src/routes/abis.js";
import {
  PLACEHOLDER_FEE_FIELDS, RECEIVE_WORST_ACCOUNTS, RECEIVE_WORST_CLAIM_BYTES, RECEIVE_WORST_WIRE_BYTES, moveAccounts, receiveSteps, wireBytesBound, type ReceiveInput,
} from "../src/routes/receive.js";
import { outSteps, tokenAccountOf, type OutInput, type Step, type StepAccount } from "../src/routes/steps.js";
import { workerBridgeAbi } from "../src/worker/abis.js";
import { CLASSIC, PROGRAM_ID, SOLANA_ROME_ADDRESS, SOLANA_WALLET, TOKEN_2022 } from "./routes-helpers.js";
import { CHAIN_ACCOUNT, FEE_RECIPIENT, ROME_BRIDGE, WSOL, WSOL_WRAPPER } from "./api-helpers.js";

const FEE = { lamports: "200000", recipient: FEE_RECIPIENT };
const ROME = { networkId: 7, name: "Rome Hadrian" };
const ZERO32 = `0x${"00".repeat(32)}` as Hex;

/** A claimAsset call as the bridge service's proof makes it: two 32-entry proofs and `metadataBytes` of metadata (the measured worst case carries 224). */
function claimData(metadataBytes: number): Hex {
  const proof = Array.from({ length: 32 }, () => ZERO32) as unknown as readonly [Hex, ...Hex[]];
  return encodeFunctionData({
    abi: workerBridgeAbi, functionName: "claimAsset",
    args: [proof as never, proof as never, 1n, ZERO32, ZERO32, 0, WSOL_WRAPPER, 7, WSOL_WRAPPER, 1000n, `0x${"ab".repeat(metadataBytes)}`],
  });
}

const input = (over: Partial<ReceiveInput> = {}): ReceiveInput => ({
  rome: ROME, bridge: ROME_BRIDGE as Hex, claim: claimData(224), mint: WSOL, symbol: "roSOL", amount: 1000n, wallet: SOLANA_WALLET, tokenProgram:
    CLASSIC,
  programId: PROGRAM_ID, chainId: 200010, chainAccount: CHAIN_ACCOUNT, accountExists: true, fee: null, ...over,
});
const ids = (steps: Step[]) => steps.map((s) => s.id);

describe("Receive: the claim and the move in one v1 transaction", () => {
  it("is one step: the claim, then the move, each Rome call listing only its own accounts", () => {
    const { steps } = receiveSteps(input());
    expect(steps).toHaveLength(1);
    const [step] = steps as [Step];
    expect(step).toMatchObject({ id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Claim roSOL on Solana", oneTime: false, skipIf: null });
    const parts = step.receive!.parts;
    expect(parts.map((p) => (p.op === "rome-call" ? `call:${p.role}` : p.op))).toEqual(["call:claim", "call:move"]);
    const [claim, move] = parts as [Extract<(typeof parts)[number], { op: "rome-call" }>, Extract<(typeof parts)[number], { op: "rome-call" }>];
    expect(claim).toMatchObject({ to: ROME_BRIDGE, data: input().claim, value: "0", accounts: "emulate", feeFields: "proxy" });
    expect(move).toMatchObject({ to: HELPER_ADDRESS, value: "0", feeFields: PLACEHOLDER_FEE_FIELDS });
    expect(move.data).toBe(encodeFunctionData({ abi: helperAbi, functionName: "transfer_spl_to_signer", args: [1000n, pubkeyToBytes32(WSOL)] }));
  });

  it("composes the move with the placeholder fee fields as measured: 1 wei, no priority fee, a gas limit of 1,500,000", () => {
    expect(PLACEHOLDER_FEE_FIELDS).toEqual({ maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" });
  });

  it("gives the move's complete account list with its flags: the proxy cannot list the move before the claim has landed, so the page has nothing else to build it from", () => {
    const [move] = receiveSteps(input()).steps[0]!.receive!.parts.filter((p) => p.op === "rome-call" && p.role === "move") as { accounts: StepAccount[] }[];
    const list = move!.accounts;
    expect(list).toHaveLength(11);
    const mint = new PublicKey(WSOL);
    const synthetic = syntheticAddress(SOLANA_WALLET);
    const romeAccount = deriveAuthorityPda(synthetic, PROGRAM_ID);
    const flags = new Map(list.map((a) => [a.pubkey, `${a.isSigner ? "S" : ""}${a.isWritable ? "W" : "R"}`]));
    expect(flags.size).toBe(11);
    expect(Object.fromEntries(flags)).toEqual({
      [SystemProgram.programId.toBase58()]: "R", [CLASSIC]: "R", [romeAccount.toBase58()]: "R", [balanceKeyPda(PROGRAM_ID, 200010, synthetic).toBase58()]: "W", [ownerInfoPda(PROGRAM_ID).toBase58()]: "R",
      [CHAIN_ACCOUNT]: "W", [SOLANA_WALLET]: "SW", [WSOL]: "R", [getAssociatedTokenAddressSync(mint, romeAccount, true, new PublicKey(CLASSIC)).toBase58()]: "W",
      [tokenAccountOf(SOLANA_WALLET, WSOL, CLASSIC)]: "W", [treasureWallet(PROGRAM_ID, 200010, 0).toBase58()]: "W",
    });
    expect(syntheticAddress(SOLANA_WALLET).toLowerCase()).toBe(SOLANA_ROME_ADDRESS);
  });

  it("lists the token program of a Token-2022 mint, and the token accounts under it", () => {
    const list = moveAccounts({ mint: WSOL, tokenProgram: TOKEN_2022, wallet: SOLANA_WALLET, programId: PROGRAM_ID, chainId: 200010, chainAccount: CHAIN_ACCOUNT }).map((a) => a.pubkey);
    expect(list).toContain(TOKEN_2022);
    expect(list).not.toContain(CLASSIC);
    expect(list).toContain(tokenAccountOf(SOLANA_WALLET, WSOL, TOKEN_2022));
  });

  it("carries the wallet's first token account as the first part when it has none, and nothing for it when it has one", () => {
    const first = receiveSteps(input({ accountExists: false })).steps[0]!.receive!.parts;
    expect(first[0]).toEqual({ op: "create-token-account", mint: WSOL, wallet: SOLANA_WALLET, tokenProgram: CLASSIC });
    expect(first.map((p) => p.op)).toEqual(["create-token-account", "rome-call", "rome-call"]);
    expect(receiveSteps(input({ accountExists: true })).steps[0]!.receive!.parts.map((p) => p.op)).toEqual(["rome-call", "rome-call"]);
    // a Token-2022 mint's account is made under its own token program
    expect(receiveSteps(input({ accountExists: false, tokenProgram: TOKEN_2022 })).steps[0]!.receive!.parts[0]).toMatchObject({ tokenProgram: TOKEN_2022 });
  });

  it("carries the fee on the step, never as a part: one System Program transfer the wallet adds after the calls", () => {
    expect(receiveSteps(input({ fee: FEE })).steps[0]!.fee).toEqual(FEE);
    expect("fee" in receiveSteps(input()).steps[0]!).toBe(false);
  });

  it("states the limits it was fitted to: at most 4,096 bytes and 64 accounts, from the SDK, with the worst case measured", () => {
    const { receive } = receiveSteps(input()).steps[0]!;
    expect(receive!.limits).toEqual({ maxWireBytes: MAX_V1_WIRE_BYTES, maxAccounts: MAX_V1_ACCOUNTS, wireBytesAtMost: RECEIVE_WORST_WIRE_BYTES, accountsAtMost: RECEIVE_WORST_ACCOUNTS });
    expect([MAX_V1_WIRE_BYTES, MAX_V1_ACCOUNTS]).toEqual([4096, 64]);
    // The measured worst case, a fresh wallet with a new adapter token: 4,056 bytes, 34 accounts, 915,550 CU
    expect([RECEIVE_WORST_WIRE_BYTES, RECEIVE_WORST_ACCOUNTS]).toEqual([4056, 34]);
  });
});

describe("Receive: the byte limit", () => {
  it("the claim as measured (a name and a symbol of at most 32 characters each, 224 bytes of metadata) is the worst case, and its call data is 2,596 bytes", () => {
    expect((claimData(224).length - 2) / 2).toBe(RECEIVE_WORST_CLAIM_BYTES);
    expect(RECEIVE_WORST_CLAIM_BYTES).toBe(2596);
    expect(wireBytesBound(claimData(224))).toBe(4056);
  });

  it("a smaller claim is bounded by the worst case, never below it", () => {
    expect(wireBytesBound(claimData(0))).toBe(RECEIVE_WORST_WIRE_BYTES);
  });

  it("one more 32-byte word of metadata still fits (4,088 bytes); two do not (4,120), so the plan is two approvals", () => {
    expect(wireBytesBound(claimData(256))).toBe(4088);
    expect(receiveSteps(input({ claim: claimData(256) })).steps).toHaveLength(1);
    expect(wireBytesBound(claimData(288))).toBe(4120);
    const over = receiveSteps(input({ claim: claimData(288) }));
    expect(over.steps).toHaveLength(2);
  });

  it("two approvals when the claim does not fit: the claim alone, then the token account, the move and the fee (both transactions measured)", () => {
    const { steps } = receiveSteps(input({ claim: claimData(288), accountExists: false, fee: FEE }));
    expect(ids(steps)).toEqual(["claim", "receive"]);
    expect(steps[0]).toMatchObject({ kind: "rome-call-from-solana", relayOnRefusal: false, to: ROME_BRIDGE, data: claimData(288), label: "Claim roSOL" });
    expect("fee" in steps[0]!).toBe(false);
    expect(steps[1]).toMatchObject({ id: "receive", kind: "solana-receive", fee: FEE });
    expect(steps[1]!.receive!.parts.map((p) => (p.op === "rome-call" ? p.role : p.op))).toEqual(["create-token-account", "move"]);
  });

  it("the move of the second approval carries the same complete list: the proxy lists only a part of it for a wallet with no token account yet", () => {
    const [one] = receiveSteps(input()).steps[0]!.receive!.parts.filter((p) => p.op === "rome-call" && p.role === "move");
    const { steps } = receiveSteps(input({ claim: claimData(288) }));
    expect(steps[1]!.receive!.parts[0]).toMatchObject({ role: "move", accounts: (one as { accounts: StepAccount[] }).accounts });
    expect((steps[1]!.receive!.parts[0] as { accounts: StepAccount[] }).accounts).toHaveLength(11);
  });
});

describe("Receive: the fallback for a wallet whose one-signature preparation fails", () => {
  it("is the claim, the token account if missing, and the move, each in its own approval, with no fee (the two-signature path carries none in v1)", () => {
    const plan = receiveSteps(input({ accountExists: false, fee: FEE }));
    expect(ids(plan.fallback)).toEqual(["claim", "create-token-account", "move-to-wallet"]);
    expect(plan.fallback[0]).toMatchObject({ kind: "rome-call-from-solana", relayOnRefusal: false, to: ROME_BRIDGE, data: input().claim });
    expect(plan.fallback[2]).toMatchObject({ kind: "rome-call-from-solana", to: HELPER_ADDRESS });
    for (const s of plan.fallback) expect("fee" in s).toBe(false);
  });

  it("skips the token account when the wallet has one, and is the same when the claim is too big for one transaction", () => {
    expect(ids(receiveSteps(input()).fallback)).toEqual(["claim", "move-to-wallet"]);
    expect(ids(receiveSteps(input({ claim: claimData(288) })).fallback)).toEqual(["claim", "move-to-wallet"]);
  });

  it("uses only step kinds the page already signs, so it works on either call path", () => {
    for (const s of receiveSteps(input({ accountExists: false })).fallback) expect(["rome-call-from-solana", "solana-instructions"]).toContain(s.kind);
  });
});

describe("the fee on a send out", () => {
  const out = (over: Partial<OutInput> = {}): OutInput => ({
    rome: ROME, wrapper: WSOL_WRAPPER as Hex, mint: WSOL, symbol: "roSOL", bridge: ROME_BRIDGE as Hex, destinationNetwork: 0, recipient: "0x00000000000000000000000000000000000000c2",
    amount: 1000n, owner: SOLANA_ROME_ADDRESS, solana: { wallet: SOLANA_WALLET, programId: PROGRAM_ID, chainId: 200010, held: 0n, tokenProgram: CLASSIC }, splAllowance: 0n, bridgeAllowance: 0n, ...over,
  });

  it("rides on the send step of a Solana wallet and on no other step", () => {
    const steps = outSteps(out({ fee: FEE }));
    expect(ids(steps)).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    expect(steps.filter((s) => "fee" in s).map((s) => s.id)).toEqual(["send"]);
    expect(steps.find((s) => s.id === "send")!.fee).toEqual(FEE);
  });

  it("names the fund-move step for what it does: it moves the token to the wallet's Rome account", () => {
    expect(outSteps(out()).find((s) => s.id === "fund-move")!.label).toBe("Move roSOL to your Rome account");
  });

  it("is not on an EVM wallet's send: it pays Rome gas, as on any EVM chain", () => {
    const steps = outSteps(out({ fee: FEE, solana: null }));
    expect(steps.some((s) => "fee" in s)).toBe(false);
  });

  it("is absent when there is no fee, so the steps are what they were", () => {
    const steps = outSteps(out());
    expect(steps.some((s) => "fee" in s)).toBe(false);
    expect(decodeSend(steps)).toBe(true);
  });
});

function decodeSend(steps: Step[]): boolean {
  const send = steps.find((s) => s.id === "send")!;
  return send.data!.slice(0, 10) === encodeFunctionData({ abi: bridgeAbi, functionName: "bridgeAsset", args: [0, "0x00000000000000000000000000000000000000c2", 1000n, WSOL_WRAPPER as Hex, false, "0x"] }).slice(0, 10);
}

// The lists of a measured landing: the move of a wallet's Receive for two tokens, as the proxy listed them. Keys are hex so that no address literal sits in this file.
describe("Receive: the move's list is the list that landed", () => {
  const key = (hex: string) => new PublicKey(Buffer.from(hex, "hex"));
  const WALLET = key("8ac6e737b6ca3b669d33f229e761f325ad88528d9cbdfdc5e0ac32d7ce0245b0").toBase58();
  const PROGRAM = key("063f54f28bb4a78ab425ef0fd1bd70c91124059a38150ce5765d4bcad916b62c").toBase58();
  const CHAIN = key("c7e1319096db0168414039185d2bc7c50f8ca669984e7cc471b1d4949a89222b").toBase58();
  const LANDED: Record<string, { mint: string; list: [string, string][] }> = {
    GATE: {
      mint: "cc1d6543d48d4795137377f6300b7e8c3050bbfd21737946e8fd97ad429a3264",
      list: [
        ["0000000000000000000000000000000000000000000000000000000000000000", "R"], ["06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9", "R"],
        ["2a1c84eb8b0d455f2ca23f2c32b2d01aa6de85a4a3675126602ba4c682acff72", "R"], ["393670299eedf9008d685c70eb10cc7435c061717f6853a224194291e384e865", "W"],
        ["3e2f3ffb8960ec34b3950f1762ad46f135173fa6aac5c0cf0272e1a114db3e20", "R"], ["701c8fbcc98fabe440bbc472c6df13dab9a21a99aaf0bba90547dc039d39e44e", "W"],
        ["8ac6e737b6ca3b669d33f229e761f325ad88528d9cbdfdc5e0ac32d7ce0245b0", "SW"], ["c7e1319096db0168414039185d2bc7c50f8ca669984e7cc471b1d4949a89222b", "W"],
        ["cc1d6543d48d4795137377f6300b7e8c3050bbfd21737946e8fd97ad429a3264", "R"], ["e2f26b9b61c0a68d85ca6b99b333edaed6c0ac2bd6f0167e0b019241c3e2f47a", "W"],
        ["4e46bbe5d659620a6b59a6090020aa64970b0f8235396fc155a65c4efed7513f", "W"],
      ],
    },
    wJUP: {
      mint: "8e32039bbdbe13197c91cf95b70d40a0648abdff6a28ac6ae38775984e508085",
      list: [
        ["0000000000000000000000000000000000000000000000000000000000000000", "R"], ["06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9", "R"],
        ["2a1c84eb8b0d455f2ca23f2c32b2d01aa6de85a4a3675126602ba4c682acff72", "R"], ["2be8935f7350173485fe3bde26fee546d2948c34e41fa40738c555fde500cebc", "W"],
        ["393670299eedf9008d685c70eb10cc7435c061717f6853a224194291e384e865", "W"], ["3e2f3ffb8960ec34b3950f1762ad46f135173fa6aac5c0cf0272e1a114db3e20", "R"],
        ["5f42af0d190ed414ae88609a9b45bc3b570387beca86c93f47a7e94a0e7935e5", "W"], ["8ac6e737b6ca3b669d33f229e761f325ad88528d9cbdfdc5e0ac32d7ce0245b0", "SW"],
        ["8e32039bbdbe13197c91cf95b70d40a0648abdff6a28ac6ae38775984e508085", "R"], ["c7e1319096db0168414039185d2bc7c50f8ca669984e7cc471b1d4949a89222b", "W"],
        ["4e46bbe5d659620a6b59a6090020aa64970b0f8235396fc155a65c4efed7513f", "W"],
      ],
    },
  };

  for (const [symbol, landed] of Object.entries(LANDED)) {
    it(`built from the wallet, the mint and the chain's two settings, it is the list the proxy gave for ${symbol}: the same 11 accounts, flags and order`, () => {
      const built = moveAccounts({ mint: key(landed.mint).toBase58(), tokenProgram: CLASSIC, wallet: WALLET, programId: PROGRAM, chainId: 200010, chainAccount: CHAIN });
      expect(built.map((a) => [new PublicKey(a.pubkey).toBuffer().toString("hex"), `${a.isSigner ? "S" : ""}${a.isWritable ? "W" : "R"}`])).toEqual(landed.list);
    });
  }
});
