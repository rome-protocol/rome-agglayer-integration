import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { LIGHTHOUSE_PROGRAM_ID, MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS, checkWalletRewrite } from "../wallet/walletRewrite";
import { b58, encode, kp, ours, withLighthouse, wire, type MsgSpec } from "../wallet/walletRewrite.fixtures";
import { makeBundle } from "./bundle";
import { runCli } from "./cli";
import { formatReport, runGuard } from "./guard";

const payerKp = kp();
const P = payerKp.publicKey.toBase58();
const sent = wire(encode(ours(P)));
const answer = (m: MsgSpec, signer: Keypair = payerKp) => wire(encode(m), signer);

describe("the per-check report", () => {
  it("our own message back: every check PASS, nothing added", () => {
    const r = runGuard(sent, answer(ours(P)));
    expect(r.verdict).toBe("PASS");
    expect(r.checks.map((c) => c.status)).toEqual(Array(11).fill("PASS"));
    expect(r.unchanged).toBe(true);
    expect(r.addedInstructions).toEqual([]);
    expect(r.agrees).toBe(true);
  });

  it("a mainnet rewrite (Lighthouse appended): PASS, with each added instruction and the added address named", () => {
    const r = runGuard(sent, answer(withLighthouse(ours(P))));
    expect(r.verdict).toBe("PASS");
    expect(r.unchanged).toBe(false);
    expect(r.addedAddresses).toEqual([LIGHTHOUSE_PROGRAM_ID]);
    expect(r.addedInstructions).toHaveLength(2);
    expect(r.addedInstructions[0]).toMatch(/instruction 2: Lighthouse Assert \(data\[0\]=6, 4 bytes, 1 accounts\) -> allowed/);
    expect(r.addedInstructions[1]).toMatch(/instruction 3: Lighthouse Assert \(data\[0\]=10/);
  });

  it("an instruction from another program: FAIL, the program named in full", () => {
    const other = b58(99);
    const m = withLighthouse(ours(P));
    m.entries = [...m.entries, { key: other, signer: false, writable: false }];
    m.instructions = [...m.instructions, { program: other, accounts: [P], data: [5, 5] }];
    const r = runGuard(sent, answer(m));
    expect(r.verdict).toBe("FAIL");
    const c7 = r.checks.find((c) => c.id === "C7")!;
    expect(c7.status).toBe("FAIL");
    expect(c7.detail).toContain("calls a program other than Lighthouse");
    expect(r.addedInstructions.some((l) => l.includes(other) && l.includes("NOT ALLOWED"))).toBe(true);
    expect(r.checks.find((c) => c.id === "C5")!.detail).toContain(other);
    expect(formatReport(r, "t")).toMatch(/FAIL C5/);
  });

  it("names every failing check in one run, not only the first", () => {
    const m = withLighthouse(ours(P), { reorder: false });
    m.instructions[1]!.data = [0, 1];
    const r = runGuard(sent, answer({ ...m, fee: 5_000_000n, cu: 1_500_000, heap: 131_072 }));
    const failed = r.checks.filter((c) => c.status === "FAIL").map((c) => c.id);
    expect(failed).toEqual(expect.arrayContaining(["C7", "C8", "C9", "C10"]));
    expect(r.checks.find((c) => c.id === "C7")!.detail).toContain("MemoryWrite");
  });

  it("a wrong signature, and a transaction the wallet returned that cannot be read", () => {
    expect(runGuard(sent, answer(ours(P), Keypair.generate())).checks.find((c) => c.id === "C11")!.status).toBe("FAIL");
    const r = runGuard(sent, Uint8Array.of(1, 2, 3));
    expect(r.verdict).toBe("FAIL");
    expect(r.checks[0]!.status).toBe("FAIL");
    expect(r.checks.slice(1).every((c) => c.status === "SKIP")).toBe(true);
  });

  it("--compute-need lets a lowered limit pass only down to the need", () => {
    const lowered = answer(ours(P, { cu: 600_000 }));
    expect(runGuard(sent, lowered).verdict).toBe("FAIL");
    expect(runGuard(sent, lowered, { computeNeed: 500_000 }).verdict).toBe("PASS");
    expect(runGuard(sent, lowered, { computeNeed: 700_000 }).verdict).toBe("FAIL");
  });

  it("the per-check list reaches the guard's own verdict across a set of rewrites", () => {
    const base = ours(P);
    const lh = () => withLighthouse(ours(P));
    const noFee = ours(P);
    delete noFee.fee;
    const wrongBlock = { ...ours(P), blockhash: Uint8Array.from({ length: 32 }, () => 7) };
    const extraAddr = (() => { const m = lh(); m.entries = [...m.entries, { key: b58(77), signer: false, writable: false }]; return m; })();
    const writableLh = (() => { const m = lh(); m.entries = m.entries.map((e) => (e.key === LIGHTHOUSE_PROGRAM_ID ? { ...e, writable: true } : e)); return m; })();
    const assertOutside = (() => { const m = lh(); m.entries = [...m.entries, { key: b58(78), signer: false, writable: false }]; m.instructions[1]!.accounts = [b58(78)]; return m; })();
    const dataChanged = { ...ours(P), instructions: [{ ...ours(P).instructions[0]!, data: [17, 9, 9, 9] }] };
    const cases: MsgSpec[] = [
      base, lh(), withLighthouse(ours(P), { reorder: false }), ours(P, { fee: 1n + MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS }), ours(P, { fee: 2n + MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS }),
      noFee, ours(P, { cu: 1_400_000 }), ours(P, { cu: 1_400_001 }), ours(P, { cu: 1_000_000 }), ours(P, { loaded: 1 }), ours(P, { heap: 1 }), wrongBlock, extraAddr, writableLh, assertOutside, dataChanged,
      { ...lh(), instructions: [lh().instructions[0]!, { ...lh().instructions[1]!, data: [18, 1] }, lh().instructions[2]!] },
      { ...lh(), instructions: [lh().instructions[0]!, { ...lh().instructions[1]!, data: [] }, lh().instructions[2]!] },
      { ...lh(), instructions: [lh().instructions[0]!] },
      { ...lh(), instructions: [lh().instructions[2]!, lh().instructions[0]!, lh().instructions[1]!] },
    ];
    for (const [i, m] of cases.entries()) {
      const back = answer(m);
      const guard = checkWalletRewrite(sent, back, payerKp.publicKey);
      const r = runGuard(sent, back);
      expect(r.verdict, `case ${i}`).toBe(guard.ok ? "PASS" : "FAIL");
      expect(r.agrees, `case ${i}: ${r.checks.filter((c) => c.status === "FAIL").map((c) => c.id).join(",")}`).toBe(true);
    }
  });
});

describe("the guard CLI over saved files", () => {
  const file = (back: Uint8Array) => JSON.stringify(makeBundle({ wallet: "Test wallet", chain: "solana:mainnet", sent, signed: back, now: new Date("2026-11-18T10:00:00Z") }));
  const run = (args: string[], files: Record<string, string>) => {
    const out: string[] = [];
    const code = runCli(args, { read: (p) => { if (!(p in files)) throw new Error(`cannot read ${p}`); return files[p]!; }, out: (l) => out.push(l) });
    return { code, text: out.join("\n") };
  };

  it("prints PASS or FAIL per check and exits 0 when the wallet's bytes pass", () => {
    const { code, text } = run(["phantom.json"], { "phantom.json": file(answer(withLighthouse(ours(P)))) });
    expect(code).toBe(0);
    expect(text).toContain("phantom.json: Test wallet on solana:mainnet");
    expect(text).toMatch(/PASS C7\s+appended instructions/);
    expect(text).toContain("RESULT PASS");
    expect(text).toContain("instruction 2: Lighthouse Assert");
  });

  it("prints PASS-UNCHANGED (inconclusive) when the wallet returned our message as it was, and the build's shape", () => {
    const shape = { addresses: 23, wireBytes: 1100, instructions: 1, chainId: 4242, fundedAddress: true, computeUnitLimit: 1_350_000, estimatedGas: "900000" };
    const withShape = JSON.stringify(makeBundle({ wallet: "Test wallet", chain: "solana:mainnet", sent, signed: answer(ours(P)), shape }));
    const { code, text } = run(["same.json", "lh.json"], { "same.json": withShape, "lh.json": file(answer(withLighthouse(ours(P)))) });
    expect(code).toBe(0);
    expect(text).toContain("GUARD VERDICT: PASS-UNCHANGED (INCONCLUSIVE");
    expect(text).toContain("RESULT PASS-UNCHANGED (inconclusive)");
    expect(text).toContain("build shape: 23 addresses, 1100 wire bytes, 1 instruction(s), chain id 4242, compute-unit limit 1350000, estimated gas 900000, funded address used");
    expect(text).toContain("build shape: not recorded in this file");
    expect(text.endsWith("RESULT PASS")).toBe(true);
  });

  it("prints PASS (no Lighthouse appended: partial) when the wallet changed the fee but appended no Lighthouse, and exits 0", () => {
    const { code, text } = run(["fee.json"], { "fee.json": file(answer(ours(P, { fee: 50_000n }))) });
    expect(code).toBe(0);
    expect(text).toContain("GUARD VERDICT: PASS (no Lighthouse appended: partial)");
    expect(text).toContain("partial evidence only");
    expect(text).toContain("RESULT PASS (no Lighthouse appended: partial)");
    expect(text).not.toContain("INCONCLUSIVE");
    const r = runGuard(sent, answer(ours(P, { fee: 50_000n })));
    expect(r.partial).toBe(true);
    expect(r.unchanged).toBe(false);
    expect(runGuard(sent, answer(withLighthouse(ours(P)))).partial).toBe(false);
    expect(runGuard(sent, answer(ours(P))).partial).toBe(false);
  });

  it("exits 1 and names the instruction the wallet added when it fails", () => {
    const m = withLighthouse(ours(P));
    m.instructions[1]!.data = [0, 1];
    const { code, text } = run(["solflare.json"], { "solflare.json": file(answer(m)) });
    expect(code).toBe(1);
    expect(text).toMatch(/FAIL C7/);
    expect(text).toContain("MemoryWrite");
    expect(text).toContain("RESULT FAIL");
  });

  it("runs several files, takes --compute-need, and exits 2 on a file it cannot read or a bad option", () => {
    const files = { a: file(answer(ours(P))), b: file(answer(ours(P, { cu: 600_000 }))) };
    expect(run(["a", "b"], files).code).toBe(1);
    expect(run(["--compute-need", "500000", "a", "b"], files).code).toBe(0);
    expect(run(["a", "missing"], files).code).toBe(2);
    expect(run(["--compute-need", "x", "a"], files).code).toBe(2);
    expect(run(["--nope", "a"], files).code).toBe(2);
    expect(run([], files).code).toBe(2);
    expect(run(["bad"], { bad: "{}" }).text).toContain("not a Solgate sign-probe file");
  });
});
