// AGGLAYER_ATA_REPAIR: a token account someone blocked with lamports is made by the real Associated Token Account program before a claim is offered or an out-leg quote is built.
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { accountStateOf, createAtaRepair } from "../src/routes/atarepair.js";
import type { SolanaAccount } from "../src/routes/reader.js";

const TOKEN = TOKEN_PROGRAM_ID.toBase58();
const SYSTEM = SystemProgram.programId.toBase58();
const key = (n: number): string => new PublicKey(new Uint8Array(32).fill(n)).toBase58();
const ADDRESS = key(1);
const OWNER = key(2);
const MINT = key(3);

const tokenAccount: SolanaAccount = { owner: TOKEN, data: Buffer.alloc(165) };
const blocked: SolanaAccount = { owner: SYSTEM, data: Buffer.alloc(0) };

/** The chain as the repair sees it: the account at ADDRESS now, and a send that (by default) makes it the token account. */
function world(start: SolanaAccount | null, o: { sendFails?: boolean; stillBlocked?: boolean; readFails?: boolean } = {}) {
  const state = { account: start, sent: [] as TransactionInstruction[], reads: 0, clock: 1_000_000, logs: [] as { event: string; fields?: Record<string, unknown> }[] };
  const payer = Keypair.generate();
  const repair = createAtaRepair({
    account: async () => {
      state.reads += 1;
      if (o.readFails) throw new Error("getAccountInfo failed");
      return state.account;
    },
    payer: async () => payer,
    send: async (ix) => {
      if (o.sendFails) throw new Error("the node refused the transaction");
      state.sent.push(ix);
      if (!o.stillBlocked) state.account = tokenAccount;
    },
    addressCooldownMs: 600_000, maxPerWindow: 2, windowMs: 3_600_000, now: () => state.clock, log: (event, fields) => state.logs.push({ event, ...(fields && { fields }) }),
  });
  return { state, repair, payer };
}
const ask = (r: ReturnType<typeof world>["repair"], address = ADDRESS) => r.ensure({ address, mint: MINT, owner: OWNER, programId: TOKEN });

describe("the state of a token-account address", () => {
  it("is a token account, nothing, or blocked (system-owned with no data); any other account is not guessed at", () => {
    expect(accountStateOf(tokenAccount, TOKEN)).toBe("token");
    expect(accountStateOf(null, TOKEN)).toBe("missing");
    expect(accountStateOf(blocked, TOKEN)).toBe("blocked");
    expect(() => accountStateOf({ owner: SYSTEM, data: Buffer.alloc(1) }, TOKEN)).toThrow();
    expect(() => accountStateOf({ owner: key(9), data: Buffer.alloc(0) }, TOKEN)).toThrow();
  });
});

describe("ensure", () => {
  it("exists: nothing is sent", async () => {
    const w = world(tokenAccount);
    expect(await ask(w.repair)).toBe("token");
    expect(w.state.sent).toHaveLength(0);
    expect(w.repair.counts()).toEqual({ blocked: 0, repaired: 0, provisioned: 0, failed: 0, limited: 0, capped: 0 });
  });

  it("missing: nothing is sent (Rome's own creation makes it)", async () => {
    const w = world(null);
    expect(await ask(w.repair)).toBe("missing");
    expect(w.state.sent).toHaveLength(0);
  });

  it("blocked: one transaction of the real Associated Token Account program (CreateIdempotent), paid by the service key, then the account is read again", async () => {
    const w = world(blocked);
    expect(await ask(w.repair)).toBe("token");
    expect(w.state.sent).toHaveLength(1);
    const ix = w.state.sent[0] as TransactionInstruction;
    expect(ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect([...ix.data]).toEqual([1]);
    expect(ix.keys.map((k) => k.pubkey.toBase58())).toEqual([w.payer.publicKey.toBase58(), ADDRESS, OWNER, MINT, SYSTEM, TOKEN]);
    expect(ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())).toEqual([w.payer.publicKey.toBase58()]);
    expect(w.repair.counts()).toEqual({ blocked: 1, repaired: 1, provisioned: 0, failed: 0, limited: 0, capped: 0 });
    // The event is logged with the address masked.
    const line = JSON.stringify(w.state.logs);
    expect(line).toContain("token account repaired");
    expect(line).not.toContain(ADDRESS);
  });

  it("a failed read of the account fails closed: nothing is sent and the step is not offered", async () => {
    const w = world(blocked, { readFails: true });
    await expect(ask(w.repair)).rejects.toThrow("getAccountInfo failed");
    expect(w.state.sent).toHaveLength(0);
  });

  it("a send that fails, or leaves the account blocked, is a 503 and is counted failed", async () => {
    const down = world(blocked, { sendFails: true });
    await expect(ask(down.repair)).rejects.toMatchObject({ status: 503, code: "account_repair_failed" });
    expect(down.repair.counts().failed).toBe(1);
    expect(JSON.stringify(down.state.logs)).not.toContain(ADDRESS);
    const still = world(blocked, { stillBlocked: true });
    await expect(ask(still.repair)).rejects.toBeInstanceOf(ApiError);
    expect(still.repair.counts()).toMatchObject({ blocked: 1, repaired: 0, failed: 1 });
  });

  it("a payer key that cannot be read fails closed", async () => {
    const repair = createAtaRepair({ account: async () => blocked, payer: async () => { throw new Error("the repair key could not be read"); }, send: async () => undefined, addressCooldownMs: 1, maxPerWindow: 1, windowMs: 1, log: () => undefined });
    await expect(ask(repair)).rejects.toMatchObject({ status: 503, code: "account_repair_failed" });
  });

  it("is rate-limited per address and overall: a second repair of one address inside the cooldown, and a third repair inside the window, are held back (429) with nothing sent", async () => {
    const w = world(blocked);
    await ask(w.repair);
    w.state.account = blocked;
    await expect(ask(w.repair)).rejects.toMatchObject({ status: 429, code: "account_repair_busy" });
    expect(w.state.sent).toHaveLength(1);
    // Other addresses are repaired until the window's budget (2) is used.
    w.state.account = blocked;
    await ask(w.repair, key(4));
    w.state.account = blocked;
    await expect(ask(w.repair, key(5))).rejects.toMatchObject({ status: 429 });
    expect(w.repair.counts()).toMatchObject({ limited: 2, capped: 1 });
    expect(JSON.stringify(w.state.logs)).toContain("token account repair cap reached");
    // After the cooldown and the window, the address is repaired again.
    w.state.clock += 3_600_001;
    w.state.account = blocked;
    await ask(w.repair);
    expect(w.state.sent).toHaveLength(3);
  });

  it("two requests for one blocked address share one repair", async () => {
    const w = world(blocked);
    await Promise.all([ask(w.repair), ask(w.repair)]);
    expect(w.state.sent).toHaveLength(1);
  });

  it("a request whose read was taken before another request's repair finished is not held back by the cooldown: the account is read again and is fine", async () => {
    const reads: (SolanaAccount | null)[] = [blocked, blocked, tokenAccount];
    const sent: TransactionInstruction[] = [];
    const repair = createAtaRepair({ account: async () => reads.shift() ?? tokenAccount, payer: async () => Keypair.generate(), send: async (ix) => void sent.push(ix), addressCooldownMs: 600_000, maxPerWindow: 5, windowMs: 3_600_000, now: () => 1, log: () => undefined });
    // The first request repairs (read 1 blocked, read 2 after the send is the token account by the stub's third answer).
    reads.splice(0, reads.length, blocked, tokenAccount);
    expect(await ask(repair)).toBe("token");
    expect(sent).toHaveLength(1);
    // A second request read the account as blocked before that repair finished: inside the cooldown, the re-read shows the token account.
    reads.splice(0, reads.length, blocked, tokenAccount);
    expect(await ask(repair)).toBe("token");
    expect(sent).toHaveLength(1);
    expect(repair.counts().limited).toBe(0);
  });
});

describe("provision (a new canonical adapter's accounts)", () => {
  const provision = (r: ReturnType<typeof world>["repair"], address = ADDRESS) => r.provision({ address, mint: MINT, owner: OWNER, programId: TOKEN });

  it("exists: nothing is sent; missing or blocked: one CreateIdempotent of the real program, paid by the service key, counted as provisioned", async () => {
    const there = world(tokenAccount);
    await provision(there.repair);
    expect(there.state.sent).toHaveLength(0);
    for (const start of [null, blocked]) {
      const w = world(start);
      await provision(w.repair);
      expect(w.state.sent).toHaveLength(1);
      expect((w.state.sent[0] as TransactionInstruction).programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      expect(w.repair.counts()).toMatchObject({ provisioned: 1, repaired: 0, blocked: 0 });
      expect(JSON.stringify(w.state.logs)).not.toContain(ADDRESS);
    }
  });

  it("is not held back by the cooldown or the hourly budget, and fails closed on a failed read, an unexpected account or a failed send", async () => {
    const w = world(blocked);
    for (let i = 0; i < 4; i++) {
      w.state.account = blocked;
      await provision(w.repair, key(10 + i));
    }
    expect(w.state.sent).toHaveLength(4);
    expect(w.repair.counts().limited).toBe(0);
    await expect(provision(world(blocked, { readFails: true }).repair)).rejects.toThrow("getAccountInfo failed");
    await expect(provision(world({ owner: key(9), data: Buffer.alloc(0) }).repair)).rejects.toThrow();
    await expect(provision(world(null, { sendFails: true }).repair)).rejects.toMatchObject({ status: 503, code: "account_repair_failed" });
  });
});
