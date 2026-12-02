import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import type { LaneSigner } from "@rome-protocol/sdk";

// The real SDK reads and the real message assembly, over a stubbed network where every read takes READ_MS: how long the page takes from the start of the
// call to the wallet being asked, and how many reads are in flight at once. Not a mock of the SDK: the proxy's JSON-RPC and Solana's blockhash are stubbed.
import { sendRomeCall, type LaneCtx } from "./solanaLane";

const READ_MS = 80;
const programId = Keypair.generate().publicKey;
const CALL = { to: "0x00000000000000000000000000000000000000b1", data: "0xdeadbeef", value: "0" };

function rig() {
  const kp = Keypair.generate();
  let inFlight = 0;
  let peak = 0;
  const started: string[] = [];
  const hold = async <T,>(name: string, value: T): Promise<T> => {
    started.push(name);
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, READ_MS));
    inFlight--;
    return value;
  };
  const answers: Record<string, unknown> = {
    eth_estimateGas: "0x15f90",
    eth_getBlockByNumber: { baseFeePerGas: "0x1" },
    eth_maxPriorityFeePerGas: "0x1",
    eth_gasPrice: "0x2",
    eth_getTransactionCount: "0x5",
    eth_getTransactionReceipt: { status: "0x1" },
    rome_emulateCallAccounts: [
      { pubkey: kp.publicKey.toBase58(), is_signer: true, is_writable: true },
      { pubkey: Keypair.generate().publicKey.toBase58(), is_signer: false, is_writable: true },
      { pubkey: programId.toBase58(), is_signer: false, is_writable: false },
    ],
  };
  const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: await hold(method, answers[method]) }), { status: 200 });
  });
  let askedAt = 0;
  let readsBefore = 0;
  const t0 = Date.now();
  const signer: LaneSigner = {
    payer: kp.publicKey,
    signAuthHash: async () => { throw new Error("signMessage must not be asked"); },
    signV1Wire: async () => { askedAt = Date.now() - t0; readsBefore = started.filter((n) => n !== "before").length; return new Uint8Array(64).fill(7); },
  };
  const connection = {
    getLatestBlockhash: () => hold("getLatestBlockhash", { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    sendRawTransaction: async () => "5sig",
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  };
  const c: LaneCtx = { connection: connection as never, signer, programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: fetchImpl as never };
  return { c, started, peak: () => peak, askedAt: () => askedAt, readsBefore: () => readsBefore };
}

describe("the time from the start of a one-signature call to the wallet being asked", () => {
  it("reads what does not depend on another read side by side: gas, fees, accounts, nonce and the blockhash", async () => {
    const r = rig();
    // the receipt is waited for after signing; it is not part of what is measured here
    await sendRomeCall(r.c, CALL, { path: "one-signature", before: async () => { r.started.push("before"); } }).catch(() => undefined);
    const asked = r.askedAt();
    console.info(`[timing] reads-before-the-wallet=${r.readsBefore()} read=${READ_MS}ms peak-in-flight=${r.peak()} wallet-asked-after=${asked}ms (one after another: ${r.readsBefore() * READ_MS}ms)`);
    expect(r.started[0]).toBe("before");
    expect(r.peak()).toBeGreaterThanOrEqual(5);
    // about two read times (the four fee reads and the others at once), not the sum of seven
    expect(asked).toBeLessThan(READ_MS * 3.5);
  });
});
