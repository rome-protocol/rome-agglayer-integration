import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { parseAssetBookConfig, type AdapterProbe } from "../../src/assetbook.ts";
import { loadForeignEnv } from "../../src/env.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, NO_WRAPPER_YET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, adapterTarget, associatedAccount, classifyEscrow, e1MintTarget, ensureEscrow, escrowRows, loadSolanaPayer, metadataEscrowGate, mintWrapperTarget, parseSolanaMint, readCanonicalEscrows, readEscrow, wsolWrapperEnsureRow,
  type EscrowSender, type EscrowTarget, type SolanaAccount, type SolanaReader,
} from "../../src/escrow.ts";

const WRAPPER = "0x00000000000000000000000000000000000000b1" as Address;
const ADAPTER = "0x00000000000000000000000000000000000000b2" as Address;
const E1 = "0x00000000000000000000000000000000000000b3" as Address;
const LEGACY = "0x00000000000000000000000000000000000000b4" as Address;
const ZERO = "0x0000000000000000000000000000000000000000";
const hexOf = (k: PublicKey): Hex => toHex(k.toBytes());

const mint = Keypair.generate().publicKey;
const owner = Keypair.generate().publicKey;
const stranger = Keypair.generate().publicKey;
const target: EscrowTarget = { label: "tkn", wrapper: WRAPPER, mint: hexOf(mint) };

function tokenAccount(m: PublicKey, o: PublicKey, over: { length?: number; state?: number } = {}): Uint8Array {
  const d = new Uint8Array(over.length ?? 165);
  d.set(m.toBytes(), 0);
  d.set(o.toBytes(), 32);
  d[108] = over.state ?? 1;
  return d;
}

/** The chain's Helper as the node answers it: pda is the owner, ata is the derivation of a given token program (the wrong one makes the two derivations disagree). */
function fakePub(opts: { program?: PublicKey; wrapperAnswer?: Address; wrappers?: Record<string, Address>; helperReads?: { fn: string; args: unknown[] }[] } = {}) {
  const program = opts.program ?? TOKEN_PROGRAM_ID;
  return {
    readContract: async ({ functionName, args, address }: { functionName: string; args?: unknown[]; address: string }) => {
      if (functionName === "token_by_mint") return opts.wrappers?.[address.toLowerCase()] ?? ZERO;
      if (functionName === "pda" || functionName === "ata") opts.helperReads?.push({ fn: functionName, args: args ?? [] });
      switch (functionName) {
        case "pda": return hexOf(owner);
        case "ata": return hexOf(associatedAccount(mint, owner, program));
        case "wrapper": return opts.wrapperAnswer ?? WRAPPER;
        case "mintId": return hexOf(mint);
        default: throw new Error(`unexpected read ${functionName} ${String(args)}`);
      }
    },
  } as never;
}

function fakeSolana(accounts: Record<string, SolanaAccount | null>): SolanaReader & { accounts: Record<string, SolanaAccount | null> } {
  return { accounts, getAccount: async (a) => accounts[a] ?? null };
}

const ata = (program: PublicKey = TOKEN_PROGRAM_ID) => associatedAccount(mint, owner, program).toBase58();
const mintAccount = (program: PublicKey = TOKEN_PROGRAM_ID): SolanaAccount => ({ owner: program.toBase58(), lamports: 1_000_000n, data: new Uint8Array(82) });
const good = (program: PublicKey = TOKEN_PROGRAM_ID): SolanaAccount => ({ owner: program.toBase58(), lamports: 2_039_280n, data: tokenAccount(mint, owner) });
const want = { splProgram: TOKEN_PROGRAM_ID.toBase58(), mint: mint.toBase58(), owner: owner.toBase58() };

describe("the program ids", () => {
  it("are the Token, Token-2022 and Associated Token Account programs", () => {
    expect(TOKEN_PROGRAM_ID.toBase58()).toBe("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(TOKEN_2022_PROGRAM_ID.toBase58()).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    expect(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()).toBe("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  });
});

describe("classifyEscrow", () => {
  it("exists: an initialised token account of the mint and owner", () => {
    expect(classifyEscrow(good(), want)).toEqual({ kind: "exists" });
  });
  it("missing: no account", () => {
    expect(classifyEscrow(null, want)).toEqual({ kind: "missing" });
  });
  it("blocked: a system-owned account holding lamports and no data", () => {
    expect(classifyEscrow({ owner: SystemProgram.programId.toBase58(), lamports: 890_880n, data: new Uint8Array(0) }, want)).toEqual({ kind: "blocked", lamports: 890_880n });
  });
  it("wrong: another owner, another mint, another program, not initialised, a wrong size, a system account with data", () => {
    const k = (a: SolanaAccount) => classifyEscrow(a, want);
    expect(k({ ...good(), data: tokenAccount(mint, stranger) })).toMatchObject({ kind: "wrong", why: "a token account of another owner" });
    expect(k({ ...good(), data: tokenAccount(stranger, owner) })).toMatchObject({ kind: "wrong", why: "a token account of another mint" });
    expect(k({ ...good(TOKEN_2022_PROGRAM_ID) })).toMatchObject({ kind: "wrong" });
    expect(k({ ...good(), data: tokenAccount(mint, owner, { state: 0 }) })).toMatchObject({ kind: "wrong", why: "a token account that is not initialised" });
    expect(k({ ...good(), data: tokenAccount(mint, owner, { length: 100 }) })).toMatchObject({ kind: "wrong" });
    expect(k({ owner: SystemProgram.programId.toBase58(), lamports: 5n, data: new Uint8Array(80) })).toMatchObject({ kind: "wrong" });
  });
  it("a Token-2022 account carries the account-type byte after 165 bytes", () => {
    const w = { ...want, splProgram: TOKEN_2022_PROGRAM_ID.toBase58() };
    const d = tokenAccount(mint, owner, { length: 170 });
    expect(classifyEscrow({ owner: w.splProgram, lamports: 1n, data: d }, w)).toMatchObject({ kind: "wrong" });
    d[165] = 2;
    expect(classifyEscrow({ owner: w.splProgram, lamports: 1n, data: d }, w)).toEqual({ kind: "exists" });
  });
});

describe("readEscrow", () => {
  it("derives the account with the chain's Helper and the real program, which agree, and reads it", async () => {
    const f = await readEscrow(fakePub(), fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: good() }), target);
    expect(f.ata).toBe(ata());
    expect(f.owner).toBe(owner.toBase58());
    expect(f.state.kind).toBe("exists");
  });
  it("uses the mint's own token program (Token-2022)", async () => {
    const f = await readEscrow(fakePub({ program: TOKEN_2022_PROGRAM_ID }), fakeSolana({ [mint.toBase58()]: mintAccount(TOKEN_2022_PROGRAM_ID) }), target);
    expect(f.ata).toBe(ata(TOKEN_2022_PROGRAM_ID));
    expect(f.state.kind).toBe("missing");
  });
  it("refuses when the two derivations disagree, a missing mint and a mint of another owner", async () => {
    await expect(readEscrow(fakePub({ program: TOKEN_2022_PROGRAM_ID }), fakeSolana({ [mint.toBase58()]: mintAccount() }), target)).rejects.toThrow(/derives/);
    await expect(readEscrow(fakePub(), fakeSolana({}), target)).rejects.toThrow(/does not exist on Solana/);
    await expect(readEscrow(fakePub(), fakeSolana({ [mint.toBase58()]: { ...mintAccount(), owner: stranger.toBase58() } }), target)).rejects.toThrow(/not a token program/);
  });
});

function sender(solana: ReturnType<typeof fakeSolana>, seen: TransactionInstruction[][], onSend?: () => void): EscrowSender {
  return {
    payer: Keypair.generate().publicKey,
    send: async (ixs) => {
      seen.push(ixs);
      onSend?.();
      solana.accounts[ata()] = good();
      return "SIG";
    },
  };
}

describe("ensureEscrow", () => {
  const log: string[] = [];
  const o = { log: (l: string) => log.push(l) };

  it("sends nothing when the account exists", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: good() });
    const seen: TransactionInstruction[][] = [];
    const r = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, target);
    expect(r.sent).toBe(false);
    expect(seen).toHaveLength(0);
  });

  it("a dry run of a missing account prints the plan and the --expect-escrow to send, and sends nothing", async () => {
    log.length = 0;
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount() });
    const seen: TransactionInstruction[][] = [];
    const r = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: false }, target);
    expect(r.sent).toBe(false);
    expect(seen).toHaveLength(0);
    expect(log.join("\n")).toContain(`--send --expect-escrow ${ata()}`);
  });

  it("creates a missing account with the real program's CreateIdempotent and reads it back", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount() });
    const seen: TransactionInstruction[][] = [];
    const r = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, target);
    expect(r.sent).toBe(true);
    expect(r.signature).toBe("SIG");
    expect(seen).toHaveLength(1);
    const ix = seen[0]![0]!;
    expect(seen[0]).toHaveLength(1);
    expect(ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect([...ix.data]).toEqual([1]);
    expect(ix.keys[1]!.pubkey.toBase58()).toBe(ata());
    expect(ix.keys[2]!.pubkey.toBase58()).toBe(owner.toBase58());
    expect(ix.keys[3]!.pubkey.toBase58()).toBe(mint.toBase58());
    expect(ix.keys[5]!.pubkey.toBase58()).toBe(TOKEN_PROGRAM_ID.toBase58());
  });

  it("plans the same create for a blocked address (a system account holding lamports), which Rome's own creation refuses", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: { owner: SystemProgram.programId.toBase58(), lamports: 1n, data: new Uint8Array(0) } });
    const seen: TransactionInstruction[][] = [];
    log.length = 0;
    const r = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, target);
    expect(log.join("\n")).toContain("blocked");
    expect(log.join("\n")).toContain("adopt the blocked address");
    expect(r.sent).toBe(true);
    expect(seen[0]![0]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
  });

  it("stops on a token account of another owner and never overwrites it", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: { ...good(), data: tokenAccount(mint, stranger) } });
    const seen: TransactionInstruction[][] = [];
    await expect(ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, target)).rejects.toThrow(/never overwritten/);
    expect(seen).toHaveLength(0);
  });

  it("a send needs the account the dry run printed and the payer's sender", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount() });
    const seen: TransactionInstruction[][] = [];
    await expect(ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true }, target)).rejects.toThrow(/--expect-escrow is missing/);
    await expect(ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: stranger.toBase58() }, target)).rejects.toThrow(/run the dry run again/);
    await expect(ensureEscrow(fakePub(), solana, undefined, o, { send: true, expectEscrow: ata() }, target)).rejects.toThrow(/SOLANA_PAYER_KEYPAIR/);
    expect(seen).toHaveLength(0);
  });

  it("fails when the account does not read back after the send", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount() });
    const bad: EscrowSender = { payer: stranger, send: async () => "SIG" };
    await expect(ensureEscrow(fakePub(), solana, bad, o, { send: true, expectEscrow: ata() }, target)).rejects.toThrow(/reads back as missing/);
  });
});

describe("the wrappers of a chain", () => {
  it("an adapter with no wrapper yet is a problem, a finished one is a target", async () => {
    expect(await adapterTarget(fakePub({ wrapperAnswer: ZERO as Address }), "a", ADAPTER)).toBe(NO_WRAPPER_YET);
    expect(await adapterTarget(fakePub(), "a", ADAPTER)).toEqual({ label: "a", wrapper: WRAPPER, mint: hexOf(mint) });
  });
  it("the wSOL wrapper is E1's, then the earlier factory's, else a problem", async () => {
    expect(await mintWrapperTarget(fakePub({ wrappers: { [E1.toLowerCase()]: WRAPPER } }), "wSOL", E1, LEGACY, hexOf(mint))).toMatchObject({ wrapper: WRAPPER });
    expect(await mintWrapperTarget(fakePub({ wrappers: { [LEGACY.toLowerCase()]: WRAPPER } }), "wSOL", E1, LEGACY, hexOf(mint))).toMatchObject({ wrapper: WRAPPER });
    expect(await mintWrapperTarget(fakePub(), "wSOL", E1, LEGACY, hexOf(mint))).toMatch(/neither E1/);
  });

  const probe = (over: Partial<AdapterProbe>): AdapterProbe => ({ label: "(origin 0/x)", adapter: ADAPTER, hasCode: true, book: undefined, isSplAdapter: true, isBridgeDefault: false, ...over });

  const WSOL = { e1: E1, legacy: LEGACY, mint: hexOf(mint) };

  it("the metadata gate plans ahead of the finish, and holds a finished token without its escrow account", async () => {
    const lines: string[] = [];
    const log = (l: string) => void lines.push(l);
    await metadataEscrowGate(fakePub({ wrapperAnswer: ZERO as Address }), fakeSolana({}), "usdt", ADAPTER, log);
    expect(lines[0]).toMatch(/finish has not executed.*ensure-escrow --token usdt/);
    await expect(metadataEscrowGate(fakePub(), fakeSolana({ [mint.toBase58()]: mintAccount() }), "usdt", ADAPTER, log)).rejects.toThrow(/run ensure-escrow --token usdt first/);
    await metadataEscrowGate(fakePub(), fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: good() }), "usdt", ADAPTER, log);
    expect(lines.at(-1)).toMatch(/escrow account .* exists/);
    await expect(metadataEscrowGate(fakePub(), fakeSolana({}), "usdt", undefined, log)).rejects.toThrow(/no adapter is recorded/);
  });

  it("verify FAILs for a missing or wrong escrow account, an unfinished adapter and a missing wSOL wrapper, and passes for a good one", async () => {
    const pub = fakePub();
    const pubWithWsol = fakePub({ wrappers: { [E1.toLowerCase()]: WRAPPER } });
    const okRows = escrowRows(await readCanonicalEscrows(pubWithWsol, fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: good() }), [probe({})], WSOL));
    expect(okRows.every((r) => r.ok)).toBe(true);
    expect(okRows.some((r) => r.check.includes("the wSOL wrapper"))).toBe(true);
    const missing = escrowRows(await readCanonicalEscrows(pubWithWsol, fakeSolana({ [mint.toBase58()]: mintAccount() }), [probe({})], WSOL));
    expect(missing.filter((r) => !r.ok)).toHaveLength(2);
    expect(missing[0]!.got).toBe("missing");
    const wrongOwner = escrowRows(await readCanonicalEscrows(pub, fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: { ...good(), data: tokenAccount(mint, stranger) } }), [probe({})], WSOL));
    expect(wrongOwner[0]!.ok).toBe(false);
    const unfinished = escrowRows(await readCanonicalEscrows(fakePub({ wrapperAnswer: ZERO as Address }), fakeSolana({}), [probe({})], WSOL));
    expect(unfinished[0]!.ok).toBe(false);
    const noWsol = escrowRows(await readCanonicalEscrows(pub, fakeSolana({}), [], WSOL));
    expect(noWsol[0]!.ok).toBe(false);
    const unreadable = escrowRows(await readCanonicalEscrows(pub, fakeSolana({}), [probe({})], WSOL));
    expect(unreadable[0]!.check).toContain("could not be read");
    expect(unreadable[0]!.ok).toBe(false);
  });

  it("a config without wsolMint is a FAIL row, never a skipped wSOL wrapper", async () => {
    const rows = escrowRows(await readCanonicalEscrows(fakePub(), fakeSolana({}), [], { e1: E1, legacy: LEGACY }));
    expect(rows[0]!.ok).toBe(false);
    expect(rows[0]!.check).toContain("wsolMint");
  });

  it("the wSOL wrapper row needs ensure_account(address) in the wrapper's code (E1 at fef8cc6 or later)", async () => {
    const selector = toFunctionSelector("ensure_account(address)").slice(2);
    const pubWith = (wrapper: Address, code: string | undefined) =>
      ({ readContract: async () => wrapper, getCode: async () => code }) as never;
    const m = hexOf(mint);
    expect((await wsolWrapperEnsureRow(pubWith(WRAPPER, `0x6080${"63"}${selector}14`), E1, m)).ok).toBe(true);
    const old = await wsolWrapperEnsureRow(pubWith(WRAPPER, "0x608063aabbccdd14"), E1, m);
    expect(old.ok).toBe(false);
    expect(old.got).toBe("absent");
    expect((await wsolWrapperEnsureRow(pubWith(ZERO as Address, undefined), E1, m)).got).toBe("no wrapper");
    expect((await wsolWrapperEnsureRow(pubWith(WRAPPER, undefined), E1, m)).ok).toBe(false);
    const noMint = await wsolWrapperEnsureRow(pubWith(WRAPPER, `0x63${selector}`), E1, undefined);
    expect(noMint.ok).toBe(false);
    expect(noMint.check).toContain("wsolMint");
  });

  it("skips what is no SPL adapter: no code, the bridge's default wrapper", async () => {
    const found = await readCanonicalEscrows(fakePub(), fakeSolana({}), [probe({ hasCode: false, isSplAdapter: false }), probe({ isSplAdapter: false, isBridgeDefault: true })], WSOL);
    expect(found).toHaveLength(1);
    expect(found[0]!.label).toBe("the wSOL wrapper");
  });
});

describe("the switches and the payer key", () => {
  const dir = mkdtempSync(join(tmpdir(), "escrow-env-"));
  const env = (text: string) => {
    const p = join(dir, `env-${Math.random()}`);
    writeFileSync(p, `RPC_URL=http://x.invalid\nSOLANA_RPC_URL=http://y.invalid\n${text}`);
    return loadForeignEnv(p, false);
  };
  it("both switches default off", () => {
    const e = env("");
    expect(e.escrowAta).toBe(false);
    expect(e.headroomDivisor).toBeUndefined();
  });
  it("ESCROW_ATA and HEADROOM_CHECK take on or off only; the divisor is required, with no default", () => {
    expect(env("ESCROW_ATA=on\n").escrowAta).toBe(true);
    expect(() => env("ESCROW_ATA=yes\n")).toThrow(/"on" or "off"/);
    expect(() => env("HEADROOM_CHECK=on\n")).toThrow(/HEADROOM_DIVISOR/);
    expect(() => env("HEADROOM_CHECK=on\nHEADROOM_DIVISOR=0\n")).toThrow(/positive whole number/);
    expect(env("HEADROOM_CHECK=on\nHEADROOM_DIVISOR=100\n").headroomDivisor).toBe(100n);
    expect(env("HEADROOM_DIVISOR=100\n").headroomDivisor).toBeUndefined();
  });
  it("origin RPC URLs are read per network", () => {
    expect(env("ORIGIN_RPC_URL_0=http://eth.invalid\nORIGIN_RPC_URL_7=http://o.invalid\n").originRpcUrls).toEqual({ 0: "http://eth.invalid", 7: "http://o.invalid" });
  });
  it("the Solana payer key comes only from the process env, as 64 bytes", () => {
    const kp = Keypair.generate();
    expect(loadSolanaPayer({ SOLANA_PAYER_KEYPAIR: JSON.stringify([...kp.secretKey]) }).keypair.publicKey.equals(kp.publicKey)).toBe(true);
    expect(() => loadSolanaPayer({})).toThrow(/not set in the process env/);
    expect(() => loadSolanaPayer({ SOLANA_PAYER_KEYPAIR: "[1,2,3]" })).toThrow(/64 bytes/);
    expect(() => loadSolanaPayer({ SOLANA_PAYER_KEYPAIR: "nope" })).toThrow(/64 bytes/);
    const redactions = loadSolanaPayer({ SOLANA_PAYER_KEYPAIR: JSON.stringify([...kp.secretKey]) }).redactions;
    expect(redactions.length).toBeGreaterThan(0);
  });
  it("the config's wsolMint is base58 or hex, and optional", () => {
    const base = { bridge: "0x00000000000000000000000000000000000000c5", romeSplFactory: E1, legacySplFactory: LEGACY, homeNetwork: 74, deployer: "0x00000000000000000000000000000000000000a1", adminSafe: "0x00000000000000000000000000000000000000aa", fastSafe: "0x00000000000000000000000000000000000000ff", timelockDelaySeconds: 3600 };
    expect(parseAssetBookConfig(base).wsolMint).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, wsolMint: mint.toBase58() }).wsolMint).toBe(hexOf(mint));
    expect(() => parseAssetBookConfig({ ...base, wsolMint: "0" })).toThrow(/wsolMint/);
  });
  it("the config's expect block (the settings a timelock may change) is optional and checked", () => {
    const base = { bridge: "0x00000000000000000000000000000000000000c5", romeSplFactory: E1, legacySplFactory: LEGACY, homeNetwork: 74, deployer: "0x00000000000000000000000000000000000000a1", adminSafe: "0x00000000000000000000000000000000000000aa", fastSafe: "0x00000000000000000000000000000000000000ff", timelockDelaySeconds: 3600 };
    expect(parseAssetBookConfig(base).expect).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, expect: { minOpenSplDecimals: 6, mintReader: E1 } }).expect).toEqual({ minOpenSplDecimals: 6, mintReader: E1 });
    expect(() => parseAssetBookConfig({ ...base, expect: { minOpenSplDecimals: 256 } })).toThrow(/expect\.minOpenSplDecimals/);
    expect(() => parseAssetBookConfig({ ...base, expect: { mintReader: "nope" } })).toThrow(/expect\.mintReader/);
    expect(() => parseAssetBookConfig({ ...base, expect: [] })).toThrow(/expect must be an object/);
  });
});

describe("ensure-escrow --e1-mint: any classic SPL mint registered in E1", () => {
  const log: string[] = [];
  const o = { log: (l: string) => log.push(l) };
  const e1Pub = (over: { legacyOnly?: boolean; none?: boolean } = {}) =>
    fakePub({ wrappers: over.none ? {} : { [(over.legacyOnly ? LEGACY : E1).toLowerCase()]: WRAPPER } });
  const OTHER = "0x00000000000000000000000000000000000000c7" as Address;
  const blocked: SolanaAccount = { owner: SystemProgram.programId.toBase58(), lamports: 890_880n, data: new Uint8Array(0) };

  it("parses a mint as base58 or 32 bytes of hex and refuses the zero key, a short key and a non-key", () => {
    expect(parseSolanaMint(mint.toBase58())).toBe(hexOf(mint));
    expect(parseSolanaMint(` ${hexOf(mint).toUpperCase().replace("0X", "0x")} `)).toBe(hexOf(mint));
    expect(() => parseSolanaMint(`0x${"00".repeat(32)}`)).toThrow(/--e1-mint.*zero key/);
    expect(() => parseSolanaMint("1".repeat(32))).toThrow(/--e1-mint/);
    expect(() => parseSolanaMint("abc")).toThrow(/--e1-mint/);
    expect(() => parseSolanaMint("0OIl")).toThrow(/--e1-mint.*base58/);
    expect(() => parseSolanaMint("")).toThrow(/--e1-mint/);
  });

  it("resolves W as E1's wrapper of the mint, labelled by the mint", async () => {
    expect(await e1MintTarget(e1Pub(), E1, mint.toBase58())).toEqual({ label: `e1:${mint.toBase58()}`, wrapper: WRAPPER, mint: hexOf(mint) });
    expect(await e1MintTarget(e1Pub(), E1, hexOf(mint))).toMatchObject({ label: `e1:${mint.toBase58()}`, wrapper: WRAPPER });
  });

  it("a wrapper in the earlier factory only is a refusal, and E1's wrapper wins over a different one in the earlier factory", async () => {
    expect(await e1MintTarget(e1Pub({ legacyOnly: true }), E1, hexOf(mint))).toMatch(/E1 has no wrapper of the mint: register it in E1 first/);
    const both = fakePub({ wrappers: { [E1.toLowerCase()]: WRAPPER, [LEGACY.toLowerCase()]: OTHER } });
    expect(await e1MintTarget(both, E1, mint.toBase58())).toMatchObject({ wrapper: WRAPPER });
  });

  it("the escrow is derived from the resolved W: the Helper reads receive that wrapper", async () => {
    const helperReads: { fn: string; args: unknown[] }[] = [];
    const t = (await e1MintTarget(e1Pub(), E1, mint.toBase58())) as EscrowTarget;
    await ensureEscrow(fakePub({ helperReads }), fakeSolana({ [mint.toBase58()]: mintAccount() }), undefined, { log: () => undefined }, { send: false }, t);
    expect(helperReads.length).toBeGreaterThan(0);
    for (const r of helperReads) expect(r.args[0]).toBe(WRAPPER);
  });

  it("a mint E1 has no wrapper of is a refusal, never a target (register it in E1 first)", async () => {
    expect(await e1MintTarget(e1Pub({ none: true }), E1, mint.toBase58())).toMatch(/E1 has no wrapper of the mint/);
  });

  it("a dry run of a missing escrow prints the account to expect and sends nothing", async () => {
    log.length = 0;
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount() });
    const seen: TransactionInstruction[][] = [];
    const t = (await e1MintTarget(e1Pub(), E1, mint.toBase58())) as EscrowTarget;
    const r = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: false }, t);
    expect(r.sent).toBe(false);
    expect(seen).toHaveLength(0);
    expect(log.join("\n")).toContain(`e1:${mint.toBase58()}: wrapper ${WRAPPER}`);
    expect(log.join("\n")).toContain(`--send --expect-escrow ${ata()}`);
  });

  it("a pre-blocked escrow address (lamports already sent to the predictable account) is adopted with CreateIdempotent, never skipped", async () => {
    log.length = 0;
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: blocked });
    const seen: TransactionInstruction[][] = [];
    const t = (await e1MintTarget(e1Pub(), E1, mint.toBase58())) as EscrowTarget;
    const dry = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: false }, t);
    expect(dry.sent).toBe(false);
    expect(dry.facts.state).toEqual({ kind: "blocked", lamports: 890_880n });
    expect(seen).toHaveLength(0);
    const r = await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, t);
    expect(log.join("\n")).toContain("adopt the blocked address");
    expect(r.sent).toBe(true);
    expect(r.facts.state.kind).toBe("exists");
    expect(seen).toHaveLength(1);
    const ix = seen[0]![0]!;
    expect(ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect([...ix.data]).toEqual([1]);
    expect(ix.keys[1]!.pubkey.toBase58()).toBe(ata());
    expect(ix.keys[3]!.pubkey.toBase58()).toBe(mint.toBase58());
  });

  it("a blocked address sends nothing without the exact --expect-escrow, and a wrong account is never overwritten", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: blocked });
    const seen: TransactionInstruction[][] = [];
    const t = (await e1MintTarget(e1Pub(), E1, mint.toBase58())) as EscrowTarget;
    await expect(ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true }, t)).rejects.toThrow(/--expect-escrow is missing/);
    await expect(ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: stranger.toBase58() }, t)).rejects.toThrow(/run the dry run again/);
    solana.accounts[ata()] = { ...good(), data: tokenAccount(mint, stranger) };
    await expect(ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, t)).rejects.toThrow(/never overwritten/);
    expect(seen).toHaveLength(0);
  });

  it("an escrow that already exists sends nothing", async () => {
    const solana = fakeSolana({ [mint.toBase58()]: mintAccount(), [ata()]: good() });
    const seen: TransactionInstruction[][] = [];
    const t = (await e1MintTarget(e1Pub(), E1, mint.toBase58())) as EscrowTarget;
    expect((await ensureEscrow(fakePub(), solana, sender(solana, seen), o, { send: true, expectEscrow: ata() }, t)).sent).toBe(false);
    expect(seen).toHaveLength(0);
  });
});

// The CLI loads the forge artifacts at start, so these run where contracts/out is built (the deploy job's forge build); the generic unit job has none.
const forgeBuilt = existsSync(fileURLToPath(new URL("../../../contracts/out/MintReader.sol/MintReader.json", import.meta.url)));

describe.skipIf(!forgeBuilt)("assetbook-cli ensure-escrow modes", () => {
  const cli = fileURLToPath(new URL("../../src/assetbook-cli.ts", import.meta.url));
  const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  const cfgJson = { bridge: addr(0xc5), romeSplFactory: E1, legacySplFactory: LEGACY, homeNetwork: 74, deployer: addr(0xa1), adminSafe: addr(0xaa), fastSafe: addr(0xff), timelockDelaySeconds: 3600 };

  /** A node that answers eth_chainId and every eth_call with a zero word (no wrapper anywhere); it counts the calls so a test can tell nothing was sent. */
  async function withRpc<T>(fn: (url: string, methods: string[]) => Promise<T>): Promise<T> {
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const one = (j: { id: number; method: string }) => {
          methods.push(j.method);
          return { jsonrpc: "2.0", id: j.id, result: j.method === "eth_chainId" ? "0x4a" : `0x${"00".repeat(32)}` };
        };
        const j = JSON.parse(body) as { id: number; method: string } | { id: number; method: string }[];
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(Array.isArray(j) ? j.map(one) : one(j)));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, methods);
    } finally {
      server.close();
    }
  }

  function run(url: string, args: string[], escrowSwitch = "on"): Promise<{ status: number | null; stdout: string; stderr: string }> {
    const dir = mkdtempSync(join(tmpdir(), "ensure-escrow-cli-"));
    const config = join(dir, "config.json");
    const envFile = join(dir, "env");
    const out = join(dir, "out.json");
    writeFileSync(config, JSON.stringify(cfgJson));
    writeFileSync(envFile, `RPC_URL=${url}\nSOLANA_RPC_URL=${url}\nESCROW_ATA=${escrowSwitch}\n`);
    writeFileSync(out, JSON.stringify({ chainId: 74 }));
    return new Promise((resolve) => {
      const p = spawn(process.execPath, [cli, "ensure-escrow", "--config", config, "--env-file", envFile, "--out", out, ...args], { env: { PATH: process.env["PATH"] ?? "" } });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (c) => (stdout += c));
      p.stderr.on("data", (c) => (stderr += c));
      p.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  }

  it("takes exactly one mode, and the usage names --e1-mint", async () => {
    await withRpc(async (url) => {
      for (const args of [[], ["--e1-mint", mint.toBase58(), "--wsol"], ["--e1-mint", mint.toBase58(), "--eth"], ["--e1-mint", mint.toBase58(), "--token", "usdt"], ["--wsol", "--eth"]]) {
        const r = await run(url, args);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/exactly one of --token <label> \(with --tokens <json>\), --eth, --wsol, --e1-mint <mint>/);
      }
    });
  }, 60_000);

  it("is gated by ESCROW_ATA like the other modes", async () => {
    await withRpc(async (url) => {
      const r = await run(url, ["--e1-mint", mint.toBase58()], "off");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/ensure-escrow is off: set ESCROW_ATA=on/);
    });
  }, 60_000);

  it("refuses a bad mint and a mint with no wrapper in E1, and sends nothing", async () => {
    await withRpc(async (url, methods) => {
      const bad = await run(url, ["--e1-mint", "abc"]);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toMatch(/--e1-mint must be a Solana mint/);
      const none = await run(url, ["--e1-mint", mint.toBase58()]);
      expect(none.status).toBe(1);
      expect(none.stderr).toMatch(/no wrapper to give an escrow account yet: E1 has no wrapper of the mint: register it in E1 first/);
      expect(methods.filter((m) => m === "eth_sendRawTransaction" || m === "eth_sendTransaction" || m === "sendTransaction")).toEqual([]);
    });
  }, 60_000);
});
