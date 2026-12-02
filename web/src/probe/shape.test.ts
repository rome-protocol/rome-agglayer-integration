import { describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { parseTransaction } from "viem";
import { treasureWallet } from "@rome-protocol/sdk";
import { parseV1Message } from "../wallet/walletRewrite";
import { IMPOSSIBLE_NONCE_OFFSET, ROME_READ_METHODS, SEND_METHOD, SOLANA_READ_METHODS, type Fetch } from "./net";
import { buildProbeTransaction } from "./shape";

import { REAL_NONCE, network, payer, program, recipient } from "./network.testutil";

const FUNDED = "0x2222222222222222222222222222222222222222";
const input = (f: Fetch, extra: Partial<Parameters<typeof buildProbeTransaction>[0]> = {}) => ({
  payer: payer.toBase58(), programId: program.toBase58(), chainId: 4242, proxyUrl: "https://rome.example/", solanaUrl: "http://127.0.0.1:1/rpc/solana",
  call: { to: "0x1111111111111111111111111111111111111111", data: "0xabcdef", value: "0" }, fee: { lamports: "5000", recipient: recipient.toBase58() }, emulateFrom: FUNDED, fetchImpl: f, ...extra,
});

describe("the probe's transaction", () => {
  it("is the app's one-signature send: DoTxUnsigned of the call, the flat fee after it, the 1-lamport fee, the flat limit, the heap", async () => {
    const { f } = network();
    const tx = await buildProbeTransaction(input(f));
    const m = parseV1Message(tx.message);
    expect(m.instructions).toHaveLength(2);
    expect(m.keys[0]).toBe(payer.toBase58());
    expect(m.header.numRequiredSignatures).toBe(1);
    expect(m.fee).toBe(1n);
    expect(m.computeUnitLimit).toBe(1_350_000);
    expect(m.heapBytes).toBe(262_144);
    expect(m.keys[m.instructions[0]!.program]).toBe(program.toBase58());
    expect(m.instructions[0]!.data[0]).toBe(17);
    expect(m.keys).toContain(treasureWallet(program.toBase58(), 4242, 0).toBase58());
    expect(m.keys[m.instructions[1]!.program]).toBe("11111111111111111111111111111111");
    expect(tx.shape).toMatchObject({ wireBytes: tx.message.length + 64, instructions: 2, computeUnitLimit: 1_350_000, priorityFeeLamports: "1", impossibleNonce: true, chainId: 4242, fundedAddress: true, estimatedGas: "21000" });
  });

  it("is the DoTxUnsigned alone when no flat fee is given (Rubicon's day-1 send)", async () => {
    const { f } = network();
    const { fee, ...noFee } = input(f);
    expect(fee).toBeDefined();
    const tx = await buildProbeTransaction(noFee);
    expect(tx.shape.instructions).toBe(1);
    expect(parseV1Message(tx.message).keys[parseV1Message(tx.message).instructions[0]!.program]).toBe(program.toBase58());
  });

  it("hands the wallet the message and one zero signature slot", async () => {
    const { f } = network();
    const tx = await buildProbeTransaction(input(f));
    expect(tx.sentWire.length).toBe(tx.message.length + 64);
    expect(Array.from(tx.sentWire.subarray(0, tx.message.length))).toEqual(Array.from(tx.message));
    expect(tx.sentWire.subarray(tx.message.length).every((b) => b === 0)).toBe(true);
    expect(tx.sentWire[0]).toBe(0x81);
  });

  it("carries an EVM nonce Rome refuses: the account's next nonce plus the offset", async () => {
    const { f } = network();
    const tx = await buildProbeTransaction(input(f));
    const data = parseV1Message(tx.message).instructions[0]!.data;
    const rlp = `0x02${Buffer.from(data.slice(1)).toString("hex")}` as const;
    expect(parseTransaction(rlp).nonce).toBe(Number(REAL_NONCE + IMPOSSIBLE_NONCE_OFFSET));
  });

  it("discovers the call's accounts as the funded address when one is given", async () => {
    const { f, requests } = network();
    await buildProbeTransaction(input(f));
    const emulate = requests.find((r) => r.method === "rome_emulateCallAccounts")!;
    expect((emulate.params[0] as { from: string }).from).toBe("0x2222222222222222222222222222222222222222");
    expect(emulate.params[1]).toBe(payer.toBase58());
  });

  it("makes only reads: every request is a listed read, none is a send, none a simulation", async () => {
    const { f, requests } = network();
    await buildProbeTransaction(input(f));
    expect(requests.length).toBeGreaterThan(4);
    for (const r of requests) {
      expect([...SOLANA_READ_METHODS, ...ROME_READ_METHODS]).toContain(r.method);
      expect(r.method).not.toMatch(SEND_METHOD);
      expect(r.method).not.toBe("simulateTransaction");
    }
  });

  it("says plainly when the proxy refuses to find the call's accounts, and signs nothing", async () => {
    const { f } = network({ emulateFails: true });
    await expect(buildProbeTransaction(input(f))).rejects.toThrow(/would not find this call's accounts.*execution reverted/);
  });

  it("estimates the call as the funded address and sizes the gas limit from that estimate", async () => {
    const { f, requests } = network();
    await buildProbeTransaction(input(f));
    const estimates = requests.filter((r) => r.method === "eth_estimateGas");
    expect(estimates.length).toBeGreaterThanOrEqual(2);
    for (const e of estimates) expect((e.params[0] as { from: string }).from).toBe(FUNDED);
  });

  it("stops with a plain line and builds nothing when the call reverts as the funded address", async () => {
    const { f, requests } = network({ estimateFails: true });
    await expect(buildProbeTransaction(input(f))).rejects.toThrow(/The call reverts as the funded address \(execution reverted: paused\): the bridge is paused.*Nothing was built/);
    expect(requests.map((r) => r.method)).not.toContain("rome_emulateCallAccounts");
    expect(requests.map((r) => r.method)).not.toContain("getLatestBlockhash");
  });

  it("reports a proxy that did not answer (HTTP 502 not JSON, or a refused connection) apart from a revert", async () => {
    const html: Fetch = (async () => new Response("<html>Bad gateway</html>", { status: 502 })) as Fetch;
    await expect(buildProbeTransaction(input(html))).rejects.toThrow(/did not answer the gas estimate \(HTTP 502, not a JSON-RPC answer\).*not a revert.*Nothing was built/);
    const down: Fetch = (async () => { throw new TypeError("fetch failed"); }) as Fetch;
    const e = await buildProbeTransaction(input(down)).catch((x: Error) => x);
    expect((e as Error).message).toMatch(/did not answer the gas estimate \(fetch failed\)/);
    expect((e as Error).message).not.toMatch(/reverts as the funded address/);
  });

  it("gives up on a proxy that never answers the estimate", async () => {
    vi.useFakeTimers();
    try {
      const hang: Fetch = (() => new Promise<Response>(() => {})) as Fetch;
      const p = buildProbeTransaction(input(hang)).catch((x: Error) => x);
      await vi.advanceTimersByTimeAsync(16_000);
      expect(((await p) as Error).message).toMatch(/did not answer the gas estimate \(timed out/);
    } finally { vi.useRealTimers(); }
  });

  it("requires a funded Rome address", async () => {
    const { f, requests } = network();
    await expect(buildProbeTransaction(input(f, { emulateFrom: "" }))).rejects.toThrow(/funded Rome address is required/);
    await expect(buildProbeTransaction(input(f, { emulateFrom: "0xabc" }))).rejects.toThrow(/funded Rome address is required/);
    expect(requests).toHaveLength(0);
  });

  it("refuses an address that is not a Solana address", async () => {
    const { f } = network();
    await expect(buildProbeTransaction(input(f, { payer: "nope" }))).rejects.toThrow(/not a Solana address/);
    expect(new PublicKey(program).toBase58()).toBe(program.toBase58());
  });
});
