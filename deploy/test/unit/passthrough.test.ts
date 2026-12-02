import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { ContractFunctionRevertedError, maxUint256, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { codeHasSelector, type AdapterProbe, type AssetBookConfig, type AssetBookOptions, type AssetBookOutput } from "../../src/assetbook.ts";
import { defaultAssetBookPath, defaultFactoryV2Path, loadAssetBook, loadFactoryV2 } from "../../src/artifacts.ts";
import { loadForeignEnv } from "../../src/env.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, associatedAccount, type SolanaAccount, type SolanaReader } from "../../src/escrow.ts";
import {
  classifyPassThrough, describePassThrough, ensurePassThrough, metadataPassThroughGate, passThroughRows, readCanonicalPassThroughs, readPassThrough, readTokenAccount, recordPassThrough, wireVerifyRows,
  type PassThroughTarget,
} from "../../src/passthrough.ts";

const WRAPPER = "0x00000000000000000000000000000000000000b1" as Address;
const ADAPTER = "0x00000000000000000000000000000000000000b2" as Address;
const P = "0x00000000000000000000000000000000000000b5" as Address;
const DEPLOYER = "0x00000000000000000000000000000000000000a1" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const U64_MAX = 18_446_744_073_709_551_615n;
const hexOf = (k: PublicKey): Hex => toHex(k.toBytes());

const mint = Keypair.generate().publicKey;
const pOwner = Keypair.generate().publicKey; // external_auth(P)
const wrapperPda = Keypair.generate().publicKey; // external_auth(wrapper): the delegate
const stranger = Keypair.generate().publicKey;
const target: PassThroughTarget = { label: "tkn", adapter: ADAPTER, wrapper: WRAPPER, mint: hexOf(mint) };
const ata = associatedAccount(mint, pOwner, TOKEN_PROGRAM_ID).toBase58();
const want = { splProgram: TOKEN_PROGRAM_ID.toBase58(), mint: mint.toBase58(), owner: pOwner.toBase58(), wrapperPda: wrapperPda.toBase58() };

function tokenAccount(over: { owner?: PublicKey; delegate?: PublicKey | null; delegated?: bigint; amount?: bigint; state?: number } = {}): Uint8Array {
  const d = new Uint8Array(165);
  const view = new DataView(d.buffer);
  d.set(mint.toBytes(), 0);
  d.set((over.owner ?? pOwner).toBytes(), 32);
  view.setBigUint64(64, over.amount ?? 0n, true);
  const delegate = over.delegate === undefined ? wrapperPda : over.delegate;
  if (delegate !== null) {
    view.setUint32(72, 1, true);
    d.set(delegate.toBytes(), 76);
  }
  d[108] = over.state ?? 1;
  view.setBigUint64(121, over.delegated ?? U64_MAX, true);
  return d;
}
const account = (data: Uint8Array): SolanaAccount => ({ owner: TOKEN_PROGRAM_ID.toBase58(), lamports: 2_039_280n, data });
const goodAccount = (): SolanaAccount => account(tokenAccount());
const mintAccount = (): SolanaAccount => ({ owner: TOKEN_PROGRAM_ID.toBase58(), lamports: 1_000_000n, data: new Uint8Array(82) });
const blocked = (): SolanaAccount => ({ owner: SystemProgram.programId.toBase58(), lamports: 890_880n, data: new Uint8Array(0) });

interface Chain {
  made: boolean;
  hasCode: boolean;
  allowance: bigint;
  /** The adapter answers no passThrough (an adapter from before pass-throughs). */
  noPassThrough?: boolean;
  /** The chain's ata disagrees with the real program's derivation. */
  wrongAta?: boolean;
  nonce: number;
  estimate?: bigint | undefined;
  accounts: Record<string, SolanaAccount | null>;
  sent: { to: string; data: string }[];
  /** What a send does to the chain. */
  onSend?: (c: Chain) => void;
  wrapperAnswer?: Address;
}

const newChain = (over: Partial<Chain> = {}): Chain => ({ made: false, hasCode: false, allowance: 0n, nonce: 7, estimate: 900_000n, accounts: { [mint.toBase58()]: mintAccount() }, sent: [], ...over });

/** The chain as the node answers it: P's views, the Helper (pda of P is its owner, pda of the wrapper the delegate, ata the derivation), the deployer's nonce and the send. */
function fakePub(c: Chain) {
  return {
    readContract: async ({ functionName, args, address }: { functionName: string; args?: unknown[]; address: string }) => {
      switch (functionName) {
        case "passThrough":
          if (c.noPassThrough) throw new ContractFunctionRevertedError({ abi: [], functionName: "passThrough" });
          return P;
        case "hasPassThrough": return c.made;
        case "allowance": return c.allowance;
        case "pda": return String(args?.[0]).toLowerCase() === P.toLowerCase() ? hexOf(pOwner) : hexOf(wrapperPda);
        case "ata": return hexOf(c.wrongAta ? Keypair.generate().publicKey : new PublicKey(ata));
        case "wrapper": return c.wrapperAnswer ?? WRAPPER;
        case "mintId": return hexOf(mint);
        default: throw new Error(`unexpected read ${functionName} ${address}`);
      }
    },
    getCode: async () => (c.hasCode ? "0x6001" : "0x"),
    getTransactionCount: async () => c.nonce,
    getGasPrice: async () => 0n,
    getBalance: async () => 10n ** 18n,
    estimateGas: async () => {
      if (c.estimate === undefined) throw new Error("reverted");
      return c.estimate;
    },
    waitForTransactionReceipt: async () => ({ status: "success", gasUsed: 356_312n }),
  } as never;
}

const reader = (c: Chain): SolanaReader => ({ getAccount: async (a) => c.accounts[a] ?? null });

function fakeWallet(c: Chain, address: Address = DEPLOYER) {
  return {
    account: { address },
    sendTransaction: async (tx: { to: string; data: string }) => {
      c.sent.push(tx);
      c.onSend?.(c);
      return "0xabc" as Hex;
    },
  } as never;
}

/** What a successful `ensurePassThrough` leaves. */
const makeReady = (c: Chain) => {
  c.made = true;
  c.allowance = maxUint256;
  c.accounts[ata] = goodAccount();
};

const log: string[] = [];
const o = { log: (l: string) => void log.push(l) };

describe("readTokenAccount", () => {
  it("reads the delegate, what is left of its delegation and the balance", () => {
    expect(readTokenAccount(tokenAccount({ amount: 5n, delegated: 77n }))).toEqual({ delegate: wrapperPda.toBase58(), delegatedAmount: 77n, amount: 5n });
    expect(readTokenAccount(tokenAccount({ delegate: null })).delegate).toBeNull();
  });
});

describe("classifyPassThrough", () => {
  const base = { made: true, hasCode: false, allowance: maxUint256, account: goodAccount(), want };

  it("ready: made, no code, the allowance at its maximum, the token account naming the wrapper's PDA as delegate", () => {
    expect(classifyPassThrough(base)).toEqual({ kind: "ready", amount: 0n, delegatedAmount: U64_MAX });
  });
  it("what the delegation lost to earlier claims is still ready; what is held is reported", () => {
    expect(classifyPassThrough({ ...base, account: account(tokenAccount({ delegated: U64_MAX - 500n, amount: 3n })) })).toEqual({ kind: "ready", amount: 3n, delegatedAmount: U64_MAX - 500n });
  });
  it("missing: not made and no token account; blocked: not made and lamports at its address", () => {
    expect(classifyPassThrough({ ...base, made: false, allowance: 0n, account: null })).toEqual({ kind: "missing" });
    expect(classifyPassThrough({ ...base, made: false, allowance: 0n, account: blocked() })).toEqual({ kind: "blocked", lamports: 890_880n });
  });
  it("missing (sendable): not made, but the token account is already there with the mint and owner P's creation would give it (Rome's cached create is idempotent)", () => {
    expect(classifyPassThrough({ ...base, made: false, allowance: 0n, account: goodAccount() })).toEqual({ kind: "missing" });
    expect(classifyPassThrough({ ...base, made: false, allowance: 0n, account: account(tokenAccount({ delegate: null })) })).toEqual({ kind: "missing" });
  });
  it("wrong: not made and a token account there of another owner, or a stray one that is no token account", () => {
    expect(classifyPassThrough({ ...base, made: false, allowance: 0n, account: account(tokenAccount({ owner: stranger })) })).toMatchObject({ kind: "wrong" });
    expect(classifyPassThrough({ ...base, made: false, allowance: 0n, account: { owner: TOKEN_PROGRAM_ID.toBase58(), lamports: 1n, data: new Uint8Array(10) } })).toMatchObject({ kind: "wrong" });
  });
  it("wrong: code at P, a made P with no account, a smaller allowance, another or no delegate, a used-up delegation", () => {
    const wrong = (i: Parameters<typeof classifyPassThrough>[0]) => classifyPassThrough(i);
    expect(wrong({ ...base, hasCode: true })).toMatchObject({ kind: "wrong", why: expect.stringContaining("has code") });
    expect(wrong({ ...base, account: null })).toMatchObject({ kind: "wrong", why: expect.stringContaining("missing") });
    expect(wrong({ ...base, allowance: maxUint256 - 1n })).toMatchObject({ kind: "wrong", why: expect.stringContaining("not the maximum") });
    expect(wrong({ ...base, account: account(tokenAccount({ delegate: stranger })) })).toMatchObject({ kind: "wrong", why: expect.stringContaining("not the wrapper's PDA") });
    expect(wrong({ ...base, account: account(tokenAccount({ delegate: null })) })).toMatchObject({ kind: "wrong", why: expect.stringContaining("none") });
    expect(wrong({ ...base, account: account(tokenAccount({ delegated: 0n })) })).toMatchObject({ kind: "wrong", why: expect.stringContaining("used up") });
    expect(wrong({ ...base, account: account(tokenAccount({ owner: stranger })) })).toMatchObject({ kind: "wrong" });
  });
});

describe("readPassThrough", () => {
  it("derives P's token account with the chain's Helper and the real program, and reads it", async () => {
    const c = newChain();
    makeReady(c);
    const f = await readPassThrough(fakePub(c), reader(c), target);
    expect(f.pAddress).toBe(P);
    expect(f.ata).toBe(ata);
    expect(f.owner).toBe(pOwner.toBase58());
    expect(f.wrapperPda).toBe(wrapperPda.toBase58());
    expect(f.state.kind).toBe("ready");
  });
  it("an adapter that answers no passThrough() is no adapter of this build", async () => {
    const c = newChain({ noPassThrough: true });
    await expect(readPassThrough(fakePub(c), reader(c), target)).rejects.toThrow(/answers no passThrough\(\)/);
  });
  it("refuses when the two derivations disagree, and a mint that is not there", async () => {
    const c = newChain({ wrongAta: true });
    await expect(readPassThrough(fakePub(c), reader(c), target)).rejects.toThrow(/derives/);
    const none = newChain({ accounts: {} });
    await expect(readPassThrough(fakePub(none), reader(none), target)).rejects.toThrow(/does not exist on Solana/);
  });
});

describe("ensurePassThrough", () => {
  const cfg = { deployer: DEPLOYER };

  it("sends nothing when P is in place", async () => {
    const c = newChain();
    makeReady(c);
    const r = await ensurePassThrough(fakePub(c), reader(c), fakeWallet(c), cfg, o, { send: true, expectNonce: 7n }, target);
    expect(r.sent).toBe(false);
    expect(c.sent).toHaveLength(0);
  });

  it("a dry run prints the call, the nonce and the --expect-nonce to send, and sends nothing", async () => {
    log.length = 0;
    const c = newChain();
    const r = await ensurePassThrough(fakePub(c), reader(c), undefined, cfg, o, { send: false }, target);
    expect(r.sent).toBe(false);
    expect(c.sent).toHaveLength(0);
    const text = log.join("\n");
    expect(text).toContain("ensurePassThrough()");
    expect(text).toContain("transaction count (nonce) 7");
    expect(text).toContain("--send --expect-nonce 7");
    expect(text).toContain("missing");
  });

  it("a send needs --expect-nonce, the nonce the dry run read, the deployer's key and an estimate the node accepted", async () => {
    const c = newChain();
    await expect(ensurePassThrough(fakePub(c), reader(c), fakeWallet(c), cfg, o, { send: true }, target)).rejects.toThrow(/--expect-nonce/);
    await expect(ensurePassThrough(fakePub(c), reader(c), fakeWallet(c), cfg, o, { send: true, expectNonce: 8n }, target)).rejects.toThrow(/dry run again/i);
    await expect(ensurePassThrough(fakePub(c), reader(c), fakeWallet(c, "0x00000000000000000000000000000000000000ee"), cfg, o, { send: true, expectNonce: 7n }, target)).rejects.toThrow(/not the deployer/);
    await expect(ensurePassThrough(fakePub(c), reader(c), undefined, cfg, o, { send: true, expectNonce: 7n }, target)).rejects.toThrow(/deployer's key/);
    const noEstimate = newChain({ estimate: undefined });
    await expect(ensurePassThrough(fakePub(noEstimate), reader(noEstimate), fakeWallet(noEstimate), cfg, o, { send: true, expectNonce: 7n }, target)).rejects.toThrow(/refused the gas estimate/);
    expect(c.sent).toHaveLength(0);
  });

  it("sends one call to the adapter and reads P back: made, no code, the allowance at its maximum, the wrapper's PDA delegate for u64 max, nothing in it", async () => {
    log.length = 0;
    const c = newChain({ onSend: makeReady });
    const r = await ensurePassThrough(fakePub(c), reader(c), fakeWallet(c), cfg, o, { send: true, expectNonce: 7n, waitMs: 0 }, target);
    expect(r.sent).toBe(true);
    expect(r.txHash).toBe("0xabc");
    expect(c.sent).toHaveLength(1);
    expect(c.sent[0]!.to).toBe(ADAPTER);
    expect(c.sent[0]!.data).toBe(toFunctionSelector("ensurePassThrough()"));
    expect(log.join("\n")).toContain("read back: P");
    expect(r.facts.state).toEqual({ kind: "ready", amount: 0n, delegatedAmount: U64_MAX });
  });

  it("fails when P does not read back after the send, holds something, or has less than u64 max delegated", async () => {
    const lost = newChain();
    await expect(ensurePassThrough(fakePub(lost), reader(lost), fakeWallet(lost), cfg, o, { send: true, expectNonce: 7n, waitMs: 0 }, target)).rejects.toThrow(/reads back as missing/);
    const holds = newChain({ onSend: (c) => { makeReady(c); c.accounts[ata] = account(tokenAccount({ amount: 4n })); } });
    await expect(ensurePassThrough(fakePub(holds), reader(holds), fakeWallet(holds), cfg, o, { send: true, expectNonce: 7n, waitMs: 0 }, target)).rejects.toThrow(/holds 4/);
    const less = newChain({ onSend: (c) => { makeReady(c); c.accounts[ata] = account(tokenAccount({ delegated: U64_MAX - 1n })); } });
    await expect(ensurePassThrough(fakePub(less), reader(less), fakeWallet(less), cfg, o, { send: true, expectNonce: 7n, waitMs: 0 }, target)).rejects.toThrow(/not u64 max/);
  });

  it("waits for the readback while the proxy and the Solana RPC lag", async () => {
    const c = newChain();
    let reads = 0;
    c.onSend = (x) => {
      // The state shows up only after a few reads of it.
      const real = x.accounts;
      x.made = true;
      x.allowance = maxUint256;
      x.accounts = new Proxy(real, { get: (t, k) => (k === ata && reads++ < 2 ? null : t[k as string] ?? (k === ata ? goodAccount() : undefined)) });
    };
    const r = await ensurePassThrough(fakePub(c), reader(c), fakeWallet(c), cfg, o, { send: true, expectNonce: 7n, waitMs: 5_000, pollMs: 1 }, target);
    expect(r.facts.state.kind).toBe("ready");
  });

  it("never sends over a wrong P", async () => {
    const w = newChain({ hasCode: true });
    await expect(ensurePassThrough(fakePub(w), reader(w), fakeWallet(w), cfg, o, { send: true, expectNonce: 7n }, target)).rejects.toThrow(/has code/);
    const other = newChain({ accounts: { [mint.toBase58()]: mintAccount(), [ata]: account(tokenAccount({ owner: stranger })) } });
    await expect(ensurePassThrough(fakePub(other), reader(other), fakeWallet(other), cfg, o, { send: true, expectNonce: 7n }, target)).rejects.toThrow(/wrong/);
    expect(w.sent).toHaveLength(0);
    expect(other.sent).toHaveLength(0);
  });

  it("a token account an outsider made at P's address (right mint and owner) is no dead end: the call is planned and sent, and P reads back ready", async () => {
    log.length = 0;
    const pre = newChain({ accounts: { [mint.toBase58()]: mintAccount(), [ata]: account(tokenAccount({ delegate: null })) }, onSend: (c) => { c.made = true; c.allowance = maxUint256; c.accounts[ata] = goodAccount(); } });
    const dry = await ensurePassThrough(fakePub(pre), reader(pre), undefined, cfg, o, { send: false }, target);
    expect(dry.facts.state.kind).toBe("missing");
    expect(log.join("\n")).toContain("--send --expect-nonce 7");
    const r = await ensurePassThrough(fakePub(pre), reader(pre), fakeWallet(pre), cfg, o, { send: true, expectNonce: 7n, waitMs: 0 }, target);
    expect(r.sent).toBe(true);
    expect(pre.sent).toHaveLength(1);
    expect(pre.sent[0]!.to).toBe(ADAPTER);
    expect(r.facts.state).toEqual({ kind: "ready", amount: 0n, delegatedAmount: U64_MAX });
  });

  describe("a blocked token address (a system account holding lamports) is adopted first", () => {
    const blockedChain = (over: Partial<Chain> = {}) => newChain({ accounts: { [mint.toBase58()]: mintAccount(), [ata]: blocked() }, ...over });
    const solanaSender = (c: Chain, sent: { ins: number; programs: string[]; data: string[] }[], adopt: boolean) => ({
      payer: Keypair.generate().publicKey,
      send: async (ins: { programId: PublicKey; data: Buffer }[]) => {
        sent.push({ ins: ins.length, programs: ins.map((i) => i.programId.toBase58()), data: ins.map((i) => i.data.toString("hex")) });
        if (adopt) c.accounts[ata] = account(tokenAccount({ delegate: null }));
        return "adoptSig";
      },
    });

    it("a dry run prints both steps and the --expect-escrow to send, and sends nothing on either chain", async () => {
      log.length = 0;
      const b = blockedChain();
      const solanaSent: { ins: number; programs: string[]; data: string[] }[] = [];
      const r = await ensurePassThrough(fakePub(b), reader(b), undefined, cfg, o, { send: false }, target, solanaSender(b, solanaSent, true));
      expect(r.sent).toBe(false);
      expect(b.sent).toHaveLength(0);
      expect(solanaSent).toHaveLength(0);
      const text = log.join("\n");
      expect(text).toContain("CreateIdempotent");
      expect(text).toContain(`--send --expect-nonce 7 --expect-escrow ${ata}`);
    });

    it("a send needs the Solana payer and the account the dry run printed, and sends nothing without them", async () => {
      const b = blockedChain();
      const solanaSent: { ins: number; programs: string[]; data: string[] }[] = [];
      await expect(ensurePassThrough(fakePub(b), reader(b), fakeWallet(b), cfg, o, { send: true, expectNonce: 7n, expectEscrow: ata }, target)).rejects.toThrow(/Solana payer/);
      await expect(ensurePassThrough(fakePub(b), reader(b), fakeWallet(b), cfg, o, { send: true, expectNonce: 7n }, target, solanaSender(b, solanaSent, true))).rejects.toThrow(/--expect-escrow is missing/);
      await expect(ensurePassThrough(fakePub(b), reader(b), fakeWallet(b), cfg, o, { send: true, expectNonce: 7n, expectEscrow: stranger.toBase58() }, target, solanaSender(b, solanaSent, true))).rejects.toThrow(/dry run again/);
      expect(solanaSent).toHaveLength(0);
      expect(b.sent).toHaveLength(0);
    });

    it("a send adopts it with the Associated Token Account program's CreateIdempotent, then sends the call and reads P back ready", async () => {
      const solanaSent: { ins: number; programs: string[]; data: string[] }[] = [];
      const b = blockedChain({ onSend: makeReady });
      const r = await ensurePassThrough(fakePub(b), reader(b), fakeWallet(b), cfg, o, { send: true, expectNonce: 7n, expectEscrow: ata, waitMs: 0 }, target, solanaSender(b, solanaSent, true));
      expect(solanaSent).toEqual([{ ins: 1, programs: [ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()], data: ["01"] }]);
      expect(b.sent).toHaveLength(1);
      expect(b.sent[0]!.to).toBe(ADAPTER);
      expect(r.sent).toBe(true);
      expect(r.adoptSignature).toBe("adoptSig");
      expect(r.facts.state).toEqual({ kind: "ready", amount: 0n, delegatedAmount: U64_MAX });
    });

    it("an adoption that does not read back stops the run before the call", async () => {
      const solanaSent: { ins: number; programs: string[]; data: string[] }[] = [];
      const b = blockedChain({ onSend: makeReady });
      await expect(
        ensurePassThrough(fakePub(b), reader(b), fakeWallet(b), cfg, o, { send: true, expectNonce: 7n, expectEscrow: ata, waitMs: 0 }, target, solanaSender(b, solanaSent, false)),
      ).rejects.toThrow(/after the adoption adoptSig.*blocked/);
      expect(solanaSent).toHaveLength(1);
      expect(b.sent).toHaveLength(0);
    });
  });

  it("a send is kept in the output file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pt-out-"));
    const outPath = join(dir, "out.json");
    const out = { txs: {}, gasUsed: {} } as unknown as AssetBookOutput;
    recordPassThrough(out, { outPath }, { sent: false, facts: { label: "tkn" } as never });
    expect(out.throughAccounts).toBeUndefined();
    recordPassThrough(out, { outPath }, { sent: true, txHash: "0xabc", facts: { label: "tkn", pAddress: P } as never });
    expect(out.throughAccounts).toEqual({ tkn: { address: P, txHash: "0xabc" } });
  });
});

describe("the pass-through rows of verify", () => {
  const probe = (over: Partial<AdapterProbe> = {}): AdapterProbe => ({ label: "(origin 0/x)", adapter: ADAPTER, hasCode: true, book: undefined, isSplAdapter: true, isBridgeDefault: false, ...over });

  it("pass for a ready P and FAIL for a missing one, a wrong one, an adapter with no passThrough() and an unfinished adapter", async () => {
    const ready = newChain();
    makeReady(ready);
    const okRows = passThroughRows(await readCanonicalPassThroughs(fakePub(ready), reader(ready), [probe()]));
    expect(okRows.every((r) => r.ok)).toBe(true);
    const missing = newChain();
    const missingRows = passThroughRows(await readCanonicalPassThroughs(fakePub(missing), reader(missing), [probe()]));
    expect(missingRows[0]!.ok).toBe(false);
    expect(missingRows[0]!.check).toContain("make it with ensure-passthrough before the unfreeze");
    expect(missingRows[0]!.got).toBe("missing");
    const bad = newChain();
    makeReady(bad);
    bad.accounts[ata] = account(tokenAccount({ delegate: stranger }));
    expect(passThroughRows(await readCanonicalPassThroughs(fakePub(bad), reader(bad), [probe()]))[0]!.ok).toBe(false);
    const old = newChain({ noPassThrough: true });
    const oldRows = passThroughRows(await readCanonicalPassThroughs(fakePub(old), reader(old), [probe()]));
    expect(oldRows[0]!.ok).toBe(false);
    expect(oldRows[0]!.check).toContain("passThrough()");
    const unfinished = newChain({ wrapperAnswer: ZERO });
    const unfinishedRows = passThroughRows(await readCanonicalPassThroughs(fakePub(unfinished), reader(unfinished), [probe()]));
    expect(unfinishedRows[0]!.ok).toBe(false);
  });

  it("covers the ETH adapter too, and skips what is no SPL adapter (no code, the bridge's own default wrapper)", async () => {
    const c = newChain();
    makeReady(c);
    const found = await readCanonicalPassThroughs(fakePub(c), reader(c), [probe({ weth: true, label: "(the WETH slot)" }), probe({ hasCode: false, isSplAdapter: false }), probe({ isSplAdapter: false, isBridgeDefault: true })]);
    expect(found).toHaveLength(1);
    expect(found[0]!.label).toContain("the ETH adapter");
  });

  it("the row count is stated, so an empty list cannot read as a pass without saying how many were read", () => {
    const rows = passThroughRows([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.check).toContain("0 adapter(s) read");
  });
});

describe("the metadata gate", () => {
  it("plans ahead of the finish, and holds a finished token without its P", async () => {
    const lines: string[] = [];
    const say = (l: string) => void lines.push(l);
    const unfinished = newChain({ wrapperAnswer: ZERO });
    await metadataPassThroughGate(fakePub(unfinished), reader(unfinished), "usdt", ADAPTER, say);
    expect(lines[0]).toMatch(/finish has not executed.*ensure-passthrough --token usdt/);
    const none = newChain();
    await expect(metadataPassThroughGate(fakePub(none), reader(none), "usdt", ADAPTER, say)).rejects.toThrow(/run ensure-passthrough --token usdt first/);
    const ready = newChain();
    makeReady(ready);
    await metadataPassThroughGate(fakePub(ready), reader(ready), "usdt", ADAPTER, say);
    expect(lines.at(-1)).toMatch(/is in place/);
    await expect(metadataPassThroughGate(fakePub(ready), reader(ready), "usdt", undefined, say)).rejects.toThrow(/no adapter is recorded/);
  });
});

describe("the PASS_THROUGH switch", () => {
  const dir = mkdtempSync(join(tmpdir(), "pt-env-"));
  const env = (text: string) => {
    const p = join(dir, `env-${Math.random()}`);
    writeFileSync(p, `RPC_URL=http://x.invalid\nSOLANA_RPC_URL=http://y.invalid\n${text}`);
    return loadForeignEnv(p, false);
  };
  it("defaults off and takes on or off only", () => {
    expect(env("").passThrough).toBe(false);
    expect(env("PASS_THROUGH=on\n").passThrough).toBe(true);
    expect(env("PASS_THROUGH=off\n").passThrough).toBe(false);
    expect(() => env("PASS_THROUGH=yes\n")).toThrow(/"on" or "off"/);
  });
});

describe("verify wires the escrow and pass-through rows with both switches absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "pt-verify-env-"));
  const cfg = { romeSplFactory: "0x00000000000000000000000000000000000000e1", legacySplFactory: "0x00000000000000000000000000000000000000e2" } as unknown as AssetBookConfig;
  const probe = (): AdapterProbe => ({ label: "(origin 0/x)", adapter: ADAPTER, hasCode: true, book: undefined, isSplAdapter: true, isBridgeDefault: false });

  it("ESCROW_ATA and PASS_THROUGH absent: both are off for the commands that send, and verify still reads both and fails closed on a missing P and a missing escrow account", async () => {
    const p = join(dir, "env");
    writeFileSync(p, "RPC_URL=http://x.invalid\nSOLANA_RPC_URL=http://y.invalid\n");
    const env = loadForeignEnv(p, false);
    expect(env.passThrough).toBe(false);
    expect(env.escrowAta).toBe(false);
    const c = newChain();
    const o = { log: () => undefined } as unknown as AssetBookOptions;
    wireVerifyRows(o, fakePub(c) as never, reader(c), cfg);
    expect(o.throughRows).toBeDefined();
    expect(o.escrowRows).toBeDefined();
    const through = await o.throughRows!([probe()]);
    expect(through[0]!.ok).toBe(false);
    expect(through[0]!.check).toContain("pass-through account of adapter");
    const escrow = await o.escrowRows!([probe()]);
    expect(escrow.some((r) => !r.ok && r.check.includes("escrow account of adapter"))).toBe(true);
    expect(escrow.some((r) => !r.ok && r.check.includes("wSOL wrapper"))).toBe(true);
  });

  it("a ready P passes in the same wiring", async () => {
    const c = newChain();
    makeReady(c);
    const o = { log: () => undefined } as unknown as AssetBookOptions;
    wireVerifyRows(o, fakePub(c) as never, reader(c), cfg);
    expect((await o.throughRows!([probe()])).every((r) => r.ok)).toBe(true);
  });
});

describe("describePassThrough", () => {
  it("says what each state is", () => {
    expect(describePassThrough({ kind: "missing" })).toBe("missing");
    expect(describePassThrough({ kind: "blocked", lamports: 5n })).toContain("5 lamports");
    expect(describePassThrough({ kind: "wrong", why: "x" })).toBe("wrong: x");
    expect(describePassThrough({ kind: "ready", amount: 1n, delegatedAmount: 2n })).toContain("holds 1");
  });
});

// The verify rows read the deployed code for the day-one functions by their selectors: the build's own artifacts must carry them.
describe.skipIf(!existsSync(defaultAssetBookPath()) || !existsSync(defaultFactoryV2Path()))("the day-one build's selectors", () => {
  it("the book's code has setMintReader, the factory's has updateMetadataUri and setMinOpenSplDecimals", () => {
    const book = loadAssetBook().deployedBytecode;
    const factory = loadFactoryV2().deployedBytecode;
    expect(codeHasSelector(book, "setMintReader(address)")).toBe(true);
    expect(codeHasSelector(factory, "updateMetadataUri(uint32,address,string)")).toBe(true);
    expect(codeHasSelector(factory, "setMinOpenSplDecimals(uint8)")).toBe(true);
    expect(codeHasSelector(factory, "begin(uint32,address,string,string,uint8,uint8,bytes32)")).toBe(true);
    expect(codeHasSelector(factory, "beginFromSolana(uint32,address,string,string,uint8,uint8,bytes32,bytes32,uint64)")).toBe(true);
    expect(codeHasSelector(factory, "begin(uint32,address,string,string,uint8,bytes32)")).toBe(false);
    expect(codeHasSelector(book, "updateMetadataUri(uint32,address,string)")).toBe(false);
    expect(codeHasSelector(undefined, "setMintReader(address)")).toBe(false);
  });
});
