import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS, LIGHTHOUSE_PROGRAM_ID, checkWalletRewrite, describeRewrite, parseV1Message } from "./walletRewrite";
import { b58, encode, kp, ours, sorted, withLighthouse, wire, type IxSpec, type MsgSpec } from "./walletRewrite.fixtures";

const payerKp = kp();
const payer = payerKp.publicKey;
const P = payer.toBase58();
const sentOf = (m: MsgSpec) => wire(encode(m));
/** The wallet's answer: `m` signed by the payer. */
const answer = (m: MsgSpec, signer: Keypair = payerKp) => wire(encode(m), signer);
const verdict = (m: MsgSpec, base = ours(P)) => checkWalletRewrite(sentOf(base), answer(m), payer);
const refused = (m: MsgSpec, base = ours(P)) => { const v = verdict(m, base); if (v.ok) throw new Error("expected a refusal"); return v; };

describe("what the wallet may change (the known-safe list)", () => {
  it("accepts our own message back unchanged", () => {
    expect(verdict(ours(P))).toEqual({ ok: true, changed: false });
  });
  it("accepts Phantom's mainnet rewrite: two Lighthouse asserts (6 and 10) appended, Lighthouse added read-only, addresses reordered, our fee and limit kept", () => {
    expect(verdict(withLighthouse(ours(P)))).toEqual({ ok: true, changed: true });
  });
  it("accepts Phantom's 2026-11-19 mainnet rewrite: Lighthouse asserts before our instruction and after it (1 -> 5 instructions), Lighthouse added read-only", () => {
    const m = withLighthouse(ours(P));
    const [mine, a1, a2] = m.instructions as [IxSpec, IxSpec, IxSpec];
    const lead = { ...a1, data: [6, 7, 8] };
    const lead2 = { ...a2, data: [10, 7] };
    expect(verdict({ ...m, instructions: [lead, lead2, mine, a1, a2] })).toEqual({ ok: true, changed: true });
    expect(verdict({ ...m, instructions: [lead, mine, a1, a2] })).toEqual({ ok: true, changed: true });
  });
  it("accepts Lighthouse asserts only before our instruction", () => {
    const m = withLighthouse(ours(P));
    const [mine, a1, a2] = m.instructions as [IxSpec, IxSpec, IxSpec];
    expect(verdict({ ...m, instructions: [a1, a2, mine] })).toEqual({ ok: true, changed: true });
    expect(verdict({ ...m, instructions: [a1, mine] })).toEqual({ ok: true, changed: true });
  });
  it("accepts leading and trailing asserts around a call of several instructions of ours kept together and in order", () => {
    const base = ours(P);
    const [one] = base.instructions as [IxSpec];
    const two: IxSpec = { ...one, data: [17, 9, 9] };
    const b = { ...base, instructions: [one, two] };
    const m = withLighthouse(b);
    const [x, y, a1, a2] = m.instructions as [IxSpec, IxSpec, IxSpec, IxSpec];
    expect(verdict({ ...m, instructions: [a1, x, y, a2] }, b)).toEqual({ ok: true, changed: true });
  });
  it("accepts Solflare's mainnet rewrite: the same appended asserts and reordering, the fee 1 -> 20,000 and the limit raised 200,000 -> 240,000", () => {
    const base = ours(P, { cu: 200_000 });
    expect(verdict({ ...withLighthouse(base), fee: 20_000n, cu: 240_000 }, base)).toEqual({ ok: true, changed: true });
  });
  it("accepts every Lighthouse Assert number, 2 through 17", () => {
    for (let d = 2; d <= 17; d++) {
      const m = withLighthouse(ours(P));
      m.instructions[1]!.data = [d, 9];
      expect(verdict(m).ok, `disc ${d}`).toBe(true);
    }
  });
  it("accepts a rewrite with no reordering, and a transaction that came back with only a changed fee", () => {
    expect(verdict(withLighthouse(ours(P), { reorder: false })).ok).toBe(true);
    expect(verdict(ours(P, { fee: 5_000n })).ok).toBe(true);
  });
  it("accepts a fee that rose by exactly the cap, a lowered or dropped fee, and a limit raised to exactly 1,400,000", () => {
    expect(verdict(ours(P, { fee: 1n + MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS })).ok).toBe(true);
    expect(verdict(ours(P, { fee: 0n })).ok).toBe(true);
    const noFee = ours(P);
    delete noFee.fee;
    expect(verdict(noFee).ok).toBe(true);
    expect(verdict(ours(P, { cu: 1_400_000 }), ours(P, { cu: 1_350_000 })).ok).toBe(true);
  });
  it("accepts a wallet that adds a fee when we set none (Phantom with no fee in our config)", () => {
    const base = ours(P);
    delete base.fee;
    expect(verdict({ ...withLighthouse(base), fee: 20_000n }, base).ok).toBe(true);
  });
});

describe("what is refused, each with the failed check named and the decoded difference", () => {
  const lh = () => withLighthouse(ours(P));
  const noun = (m: MsgSpec, check: RegExp, detail?: RegExp) => {
    const v = refused(m);
    expect(v.check).toMatch(check);
    if (detail) expect(v.detail).toMatch(detail);
    return v;
  };

  it("MemoryWrite (0) and MemoryClose (1), which write memory", () => {
    const w = lh(); w.instructions[1]!.data = [0, 1];
    noun(w, /is MemoryWrite, which writes memory/, /data\[0\]=0/);
    const c = lh(); c.instructions[2]!.data = [1];
    noun(c, /is MemoryClose/);
  });
  it("a Lighthouse number outside 2-17, and a Lighthouse instruction with no data", () => {
    const u = lh(); u.instructions[1]!.data = [18];
    noun(u, /unknown Lighthouse instruction \(18\)/);
    const e = lh(); e.instructions[1]!.data = [];
    noun(e, /has no data/);
  });
  it("an appended instruction of another program (System transfer, ComputeBudget)", () => {
    for (const program of [b58(40), "11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111"]) {
      const m = lh();
      m.entries = sorted([...m.entries, { key: program, signer: false, writable: false }]);
      m.instructions[1] = { program, accounts: [P], data: [2, 0, 0, 0] };
      const v = refused(m);
      // two addresses were added in these cases: the number of addresses is the first check to fail
      expect(v.check).toMatch(/number of addresses changed|other than Lighthouse/);
    }
    const sys = ours(P);
    const only = { ...sys, entries: sorted([...sys.entries, { key: LIGHTHOUSE_PROGRAM_ID, signer: false, writable: false }]), instructions: [...sys.instructions, { program: sys.entries[1]!.key, accounts: [P], data: [2] }] };
    noun(only, /calls a program other than Lighthouse/);
  });
  it("a Lighthouse instruction over an account that is not in our transaction, or over Lighthouse itself", () => {
    const m = lh();
    m.entries = sorted([...m.entries, { key: b58(50), signer: false, writable: false }]);
    m.instructions[1]!.accounts = [b58(50)];
    expect(refused(m).check).toMatch(/number of addresses changed/);
    const own = lh();
    own.instructions[1]!.accounts = [LIGHTHOUSE_PROGRAM_ID];
    noun(own, /uses an account that is not in the transaction/);
  });
  it("an instruction that is not Lighthouse before ours, or our instruction removed", () => {
    const other = b58(41);
    const m = lh();
    m.entries = sorted([...m.entries, { key: other, signer: false, writable: false }]);
    m.instructions = [{ program: other, accounts: [P], data: [2, 0] }, ...m.instructions];
    expect(refused(m).check).toMatch(/number of addresses changed|calls a different program \(or the instructions were reordered\)/);
    // the program is already in our message (our own first account is read-only there): a call to it ahead of ours is still not Lighthouse
    const own = lh();
    own.instructions = [{ program: b58(12), accounts: [P], data: [2, 0] }, ...own.instructions];
    noun(own, /instruction 1 calls a different program \(or the instructions were reordered\)/);
    const gone = lh();
    gone.instructions = [];
    noun(gone, /number of instructions changed/);
  });
  it("our instructions reordered, or split by an assert in the middle (an assert between two of ours is refused)", () => {
    const base = ours(P);
    const [one] = base.instructions as [IxSpec];
    const two: IxSpec = { ...one, accounts: [...one.accounts].reverse(), data: [17, 9, 9] };
    const b = { ...base, instructions: [one, two] };
    const m = withLighthouse(b);
    const [x, y, a1, a2] = m.instructions as [IxSpec, IxSpec, IxSpec, IxSpec];
    const swapped = refused({ ...m, instructions: [y, x, a1, a2] }, b);
    expect(swapped.check).toMatch(/instruction 1 (calls a different program|has a different account list|has different data)/);
    const split = refused({ ...m, instructions: [x, a1, y, a2] }, b);
    expect(split.check).toMatch(/instruction 2 (calls a different program|has a different account list|has different data)/);
    const splitLead = refused({ ...m, instructions: [a1, x, a2, y] }, b);
    expect(splitLead.check).toMatch(/instruction 2 (calls a different program|has a different account list|has different data)/);
    expect(refused({ ...m, instructions: [a1, x] }, b).check).toMatch(/number of instructions changed/);
  });
  it("MemoryWrite or MemoryClose before our instruction, an unknown Lighthouse number before it, and a leading assert over an account that is not ours", () => {
    const m = lh();
    const [mine, a1, a2] = m.instructions as [IxSpec, IxSpec, IxSpec];
    noun({ ...m, instructions: [{ ...a1, data: [0, 1] }, mine, a2] }, /added Lighthouse instruction 1 is MemoryWrite, which writes memory/, /instruction 1 added: Lighthouse data\[0\]=0/);
    noun({ ...m, instructions: [{ ...a1, data: [1] }, mine, a2] }, /added Lighthouse instruction 1 is MemoryClose/);
    noun({ ...m, instructions: [{ ...a1, data: [18, 1] }, mine, a2] }, /added Lighthouse instruction 1 is an unknown Lighthouse instruction \(18\)/);
    noun({ ...m, instructions: [{ ...a1, data: [] }, mine, a2] }, /added Lighthouse instruction 1 has no data/);
    noun({ ...m, instructions: [{ ...a1, accounts: [LIGHTHOUSE_PROGRAM_ID] }, mine, a2] }, /added Lighthouse instruction 1 uses an account that is not in the transaction/);
    // a good assert in front does not excuse a bad one behind ours
    noun({ ...m, instructions: [a1, mine, { ...a2, data: [0] }] }, /added Lighthouse instruction 3 is MemoryWrite/);
  });
  it("our instruction's data or accounts changed", () => {
    const d = lh(); d.instructions[0]!.data = [17, 9, 9];
    noun(d, /instruction 1 has different data/, /instruction 1 data changed/);
    const a = lh(); a.instructions[0]!.accounts = [...a.instructions[0]!.accounts].reverse();
    noun(a, /instruction 1 has a different account list/);
  });
  it("a new address that is not Lighthouse, a Lighthouse that is writable or a signer, and more than one new address", () => {
    const m = ours(P);
    const extra = { ...m, entries: sorted([...m.entries, { key: b58(60), signer: false, writable: false }]) };
    noun(extra, /adds an address other than the Lighthouse program/, /addresses added: .*\(read-only\)/);
    const w = lh(); w.entries = w.entries.map((e) => (e.key === LIGHTHOUSE_PROGRAM_ID ? { ...e, writable: true } : e));
    expect(refused(w).check).toMatch(/header changed|signer or writable/);
    const two = lh(); two.entries = sorted([...two.entries, { key: b58(61), signer: false, writable: false }]);
    noun(two, /number of addresses changed/);
  });
  it("a new signer or writable address, and an existing address whose flags changed", () => {
    const s = ours(P);
    const signer = { ...s, entries: sorted([...s.entries, { key: b58(62), signer: true, writable: false }]) };
    expect(refused(signer).check).toMatch(/could not be read|needs more than one signature|header changed|other than Lighthouse/);
    const flip = ours(P);
    flip.entries = sorted(flip.entries.map((e) => (e.key === b58(12) ? { ...e, writable: true } : e)));
    const v = refused(flip);
    expect(v.check).toMatch(/header changed|signer or writable/);
    expect(v.detail).toMatch(/header|signer\/writable/);
    // same header counts, different flags: an address swapped between writable and read-only
    const swap = ours(P);
    swap.entries = sorted(swap.entries.map((e) => (e.key === b58(12) ? { ...e, writable: true } : e.key === b58(11) ? { ...e, writable: false } : e)));
    noun(swap, /signer or writable status/, /signer\/writable changed on/);
  });
  it("a replaced address", () => {
    const m = ours(P);
    m.entries = m.entries.map((e) => (e.key === b58(10) ? { ...e, key: b58(70) } : e));
    m.instructions = [{ ...m.instructions[0]!, accounts: m.instructions[0]!.accounts.map((a) => (a === b58(10) ? b58(70) : a)) }];
    noun(m, /an address was replaced/, /addresses removed/);
  });
  it("the compute-unit limit lowered (the call needs the full budget), above 1,400,000, or removed", () => {
    noun(ours(P, { cu: 240_000 }), /compute-unit limit was lowered from 1350000 to 240000; our message set the limit this transaction needs/, /compute-unit limit 1350000 -> 240000/);
    noun(ours(P, { cu: 1_400_001 }), /raised to 1400001, above the 1400000 allowed/);
    const gone = ours(P); delete gone.cu;
    noun(gone, /compute-unit limit was removed/);
    // Phantom with no fee in our config would set the limit to 240,000: the case the 1-lamport fee avoids
    const phantom = { ...withLighthouse(ours(P)), fee: 20_000n, cu: 240_000 };
    noun(phantom, /lowered from 1350000 to 240000/, /priority fee 1 lamports -> 20000 lamports; compute-unit limit 1350000 -> 240000/);
  });
  it("the priority fee raised by more than 1,000,000 lamports", () => {
    noun(ours(P, { fee: 2n + MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS }), /priority fee of 1000001 lamports, above the 1000000 lamports allowed/);
  });
  it("a transaction that already lists 64 addresses and comes back with Lighthouse added (65)", () => {
    const base = ours(P);
    base.entries = sorted([...base.entries, ...Array.from({ length: 58 }, (_, i) => ({ key: b58(100 + i), signer: false, writable: false }))]);
    expect(base.entries).toHaveLength(64);
    const v = refused(withLighthouse(base), base);
    expect(v.check).toMatch(/lists 65 addresses, over the 64 a transaction may hold/);
  });
  it("the loaded-accounts limit or the heap size changed or dropped", () => {
    noun(ours(P, { loaded: 1_000 }), /loaded-accounts-data limit changed/);
    noun(ours(P, { heap: 32_768 }), /heap size changed/, /heap 262144 -> 32768/);
    const none = ours(P); delete none.heap;
    noun(none, /heap size changed/);
  });
  it("a changed blockhash and a changed payer", () => {
    noun(ours(P, { blockhash: new Uint8Array(32).fill(1) }), /recent blockhash changed/, /recent blockhash changed/);
    const other = Keypair.generate().publicKey.toBase58();
    const m = ours(other);
    const v = checkWalletRewrite(sentOf(ours(P)), answer(m), payer);
    expect(v.ok).toBe(false);
  });
  it("a signature that is not the payer's, or does not verify over the RETURNED message, or is empty", () => {
    const m = withLighthouse(ours(P));
    const wrongKey = checkWalletRewrite(sentOf(ours(P)), answer(m, Keypair.generate()), payer);
    expect(wrongKey).toMatchObject({ ok: false, check: "the signature is not the payer's over the returned message" });
    // signed over OUR message, then the wallet changed the message
    const overOurs = wire(encode(m), payerKp, encode(ours(P)));
    expect(checkWalletRewrite(sentOf(ours(P)), overOurs, payer).ok).toBe(false);
    expect(checkWalletRewrite(sentOf(ours(P)), wire(encode(m)), payer).ok).toBe(false);
  });
  it("two signatures, a wire that is not v1, junk bytes, and a wire over 4,096 bytes", () => {
    const m = encode(withLighthouse(ours(P)));
    const two = new Uint8Array(m.length + 128); two.set(m); two[1] = 2;
    expect(checkWalletRewrite(sentOf(ours(P)), two, payer)).toMatchObject({ ok: false });
    const legacy = answer(withLighthouse(ours(P))); legacy[0] = 0;
    expect(checkWalletRewrite(sentOf(ours(P)), legacy, payer)).toMatchObject({ ok: false, check: expect.stringMatching(/could not be read/) });
    expect(checkWalletRewrite(sentOf(ours(P)), new Uint8Array(110).fill(3), payer)).toMatchObject({ ok: false });
    const big = withLighthouse(ours(P));
    big.instructions[1]!.data = [6, ...new Array(4000).fill(1)];
    expect(refused(big).check).toMatch(/over the 4096 a transaction may hold/);
  });
  it("trailing bytes after the last instruction", () => {
    const m = encode(withLighthouse(ours(P)));
    const padded = new Uint8Array(m.length + 3); padded.set(m);
    const w = new Uint8Array(padded.length + 64); w.set(padded);
    expect(checkWalletRewrite(sentOf(ours(P)), w, payer)).toMatchObject({ ok: false, check: expect.stringMatching(/trailing byte/) });
  });
});

describe("the decoded difference", () => {
  it("names the config fields, the appended instructions and the added address of a Solflare-shaped rewrite", () => {
    const base = ours(P, { cu: 200_000 });
    const text = describeRewrite(sentOf(base), answer({ ...withLighthouse(base), fee: 20_000n, cu: 240_000 }));
    expect(text).toContain("priority fee 1 lamports -> 20000 lamports");
    expect(text).toContain("compute-unit limit 200000 -> 240000");
    expect(text).toContain("addresses added: Lighthouse (read-only)");
    expect(text).toContain("instructions 1 -> 3");
    expect(text).toContain("instruction 2 added: Lighthouse data[0]=6");
    expect(text).toContain("instruction 3 added: Lighthouse data[0]=10");
  });
  it("lines up our instruction after leading asserts and names the leading ones as added", () => {
    const m = withLighthouse(ours(P));
    const [mine, a1, a2] = m.instructions as [IxSpec, IxSpec, IxSpec];
    const text = describeRewrite(sentOf(ours(P)), answer({ ...m, instructions: [a1, mine, a2] }));
    expect(text).toContain("instructions 1 -> 3");
    expect(text).toContain("instruction 1 added: Lighthouse data[0]=6");
    expect(text).toContain("instruction 3 added: Lighthouse data[0]=10");
    expect(text).not.toMatch(/instruction 1 (program|accounts|data) /);
    // the payer's address is never printed
    expect(text).not.toContain(P);
    expect(text).not.toContain(P.slice(0, 4) + "…");
  });
  it("says what it could not decode, and never throws", () => {
    expect(describeRewrite(sentOf(ours(P)), new Uint8Array(5))).toMatch(/could not be decoded/);
    expect(describeRewrite(new Uint8Array(5), new Uint8Array(5))).toMatch(/could not be decoded/);
    expect(describeRewrite(sentOf(ours(P)), answer(ours(P)))).toBe("no difference in the decoded fields");
  });
});

describe("the message decoder", () => {
  it("reads the fee, limits and instructions of a message back", () => {
    const m = parseV1Message(encode(ours(P)));
    expect([m.fee, m.computeUnitLimit, m.loadedAccountsDataSize, m.heapBytes]).toEqual([1n, 1_350_000, 67_108_864, 262_144]);
    expect(m.keys[0]).toBe(P);
    expect(new PublicKey(m.keys[0]!).equals(payer)).toBe(true);
    expect(m.instructions).toHaveLength(1);
  });
});
