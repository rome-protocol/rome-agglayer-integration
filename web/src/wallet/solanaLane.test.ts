import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { parseV1Message, toLaneSigner } from "@rome-protocol/sdk";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { friendlyError } from "./errors";
import { moveTokens } from "./moveStep.testutil";
import { SOL_FEE_RESERVE, solanaConnection, readOwnSol, readSolBalance, readWalletBalance, type LaneCtx } from "./solanaLane";

const programId = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;

function ctx(over: { account?: boolean; wallet?: bigint } = {}) {
  const kp = Keypair.generate();
  const sent: Uint8Array[] = [];
  const connection = {
    rpcEndpoint: "http://localhost/unused",
    getAccountInfo: async () => (over.account ? { lamports: 1 } : null),
    getTokenAccountBalance: async (ata: { toBase58(): string }) => {
      void ata;
      return { value: { amount: String(over.wallet ?? 0n) } };
    },
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    sendRawTransaction: async (raw: Uint8Array) => { sent.push(raw); return "sig"; },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  };
  const c: LaneCtx = { connection: connection as never, signer: toLaneSigner(kp), programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy" };
  return { c, sent, kp };
}

describe("readWalletBalance", () => {
  it("reads what the wallet holds of a token", async () => expect(await readWalletBalance(ctx({ wallet: 5_000_000n }).c, mint.toBase58())).toBe(5_000_000n));
  it("reads a missing token account as zero", async () => {
    const { c } = ctx();
    (c.connection as { getTokenAccountBalance: unknown }).getTokenAccountBalance = async () => { throw new Error("could not find account"); };
    expect(await readWalletBalance(c, mint.toBase58())).toBe(0n);
  });
});

describe("a Token-2022 mint", () => {
  it("is read from the wallet's account under that mint's own token program, found once per mint", async () => {
    const { c, kp } = ctx();
    const mint22 = Keypair.generate().publicKey;
    const asked: string[] = [];
    let infoCalls = 0;
    (c.connection as { getAccountInfo: unknown }).getAccountInfo = async () => { infoCalls++; return { owner: TOKEN_2022_PROGRAM_ID }; };
    (c.connection as { getTokenAccountBalance: unknown }).getTokenAccountBalance = async (a: { toBase58(): string }) => { asked.push(a.toBase58()); return { value: { amount: "42" } }; };
    expect(await readWalletBalance(c, mint22.toBase58())).toBe(42n);
    expect(await readWalletBalance(c, mint22.toBase58())).toBe(42n);
    expect(asked[0]).toBe(getAssociatedTokenAddressSync(mint22, kp.publicKey, true, TOKEN_2022_PROGRAM_ID).toBase58());
    expect(asked[0]).not.toBe(getAssociatedTokenAddressSync(mint22, kp.publicKey, true, TOKEN_PROGRAM_ID).toBase58());
    expect(infoCalls).toBe(1);
  });
});

describe("readOwnSol", () => {
  const withLamports = (lamports: number) => {
    const { c } = ctx();
    (c.connection as { getBalance?: unknown }).getBalance = async () => lamports;
    return c;
  };
  it("is the wallet's own SOL less the reserve", async () => {
    expect(await readOwnSol(withLamports(50_000_000))).toBe(50_000_000n - SOL_FEE_RESERVE);
  });
  it("never goes below zero", async () => {
    expect(await readOwnSol(withLamports(5_000))).toBe(0n);
    expect(await readOwnSol(withLamports(Number(SOL_FEE_RESERVE)))).toBe(0n);
  });
});

describe("readSolBalance", () => {
  it("is the wallet's own SOL as it holds it, the reserve not taken off (the Add a token card compares it with what a setup costs)", async () => {
    const { c } = ctx();
    (c.connection as { getBalance?: unknown }).getBalance = async () => 50_000_000;
    expect(await readSolBalance(c)).toBe(50_000_000n);
  });
});

describe("a fund move sent alone", () => {
  it("sends the move as one v1 transaction signed by the wallet, to the Rome program", async () => {
    const { c, sent, kp } = ctx();
    await moveTokens(c, { mint: mint.toBase58(), amount: 1_000_000n });
    expect(sent).toHaveLength(1);
    const wire = sent[0]!;
    expect(wire[0]).toBe(0x81);
    const parsed = parseV1Message(wire.subarray(0, wire.length - 64));
    expect(parsed.accountKeys[0]?.equals(kp.publicKey)).toBe(true);
    expect(parsed.accountKeys.some((k) => k.equals(programId))).toBe(true);
    expect(parsed.computeUnitLimit ?? 0).toBeLessThanOrEqual(1_350_000);
  });
  it("refuses a zero or negative amount before asking the wallet", async () => {
    const { c, sent } = ctx();
    await expect(moveTokens(c, { mint: mint.toBase58(), amount: 0n })).rejects.toThrow(/amount/);
    expect(sent).toHaveLength(0);
  });
});

describe("the connection to Solana", () => {
  it("gives up on a read that never answers, so a step cannot wait on Solana for ever, and says it in a line the screen maps", async () => {
    vi.useFakeTimers();
    try {
      const connection = solanaConnection("http://localhost/rpc/solana", (() => new Promise(() => {})) as never);
      const run = connection.getLatestBlockhash().catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(20_000);
      const e = await run;
      expect((e as Error).message).toMatch(/timed out/);
      expect(friendlyError(e, () => {})).toBe("Solana is not responding. Try again shortly.");
    } finally { vi.useRealTimers(); }
  });
  it("reads through the fetch it is given", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: { context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 9 } } }), { status: 200 }));
    expect((await solanaConnection("http://localhost/rpc/solana", f as never).getLatestBlockhash()).lastValidBlockHeight).toBe(9);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
