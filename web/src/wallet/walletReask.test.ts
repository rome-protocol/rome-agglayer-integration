// The automatic second ask (AGGLAYER_SOLANA_WALLET_FIXES): a wallet that refuses a request within 15 s is asked ONCE more with the identical bytes; a slow refusal, the visitor's own
// "no" and a second refusal are final and show the wallet's own reason; it composes with the blockhash re-ask (one re-ask for one action); OFF is today's single ask.
// the same ask-twice rule as another Rome app's askWalletTwice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, type AccountMeta } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";

const sdk = vi.hoisted(() => ({ emulateCallAccounts: vi.fn(), waitForReceipt: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), ...sdk }));

import type { StepView } from "../app/api";
import { stepHooks, type SigningState } from "../steps/run";
import { slowNote } from "../steps/stepText";
import { BLOCKHASH_EXPIRED, BLOCKHASH_YOUNG_MS } from "./oneSignature";
import { UserFacingError, WALLET_FLAGGED, WalletFailed, WalletRefused, friendlyError, isRejected } from "./errors";
import { prepareReceive, sendReceive } from "./receive";
import { FAST_REFUSAL_MS, REASK_PAUSE_MS, walletLaneSigner, type StandardWalletLike } from "./signer";
import { sendRomeCall, type LaneCtx } from "./solanaLane";
import { moveTokens } from "./moveStep.testutil";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const CHAIN = "solana:devnet";
const kp = Keypair.generate();
const programId = Keypair.generate().publicKey;
const CALL = { to: "0x00000000000000000000000000000000000000b1", data: "0xdeadbeef", value: "0" };
const PROXY: Record<string, unknown> = { eth_estimateGas: "0x15f90", eth_getBlockByNumber: { baseFeePerGas: "0x3" }, eth_maxPriorityFeePerGas: "0x1", eth_gasPrice: "0x4", eth_getTransactionCount: "0x5" };
const accounts = (): AccountMeta[] => [
  { pubkey: kp.publicKey, isSigner: true, isWritable: true },
  { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
  { pubkey: programId, isSigner: false, isWritable: false },
];
const FALSE_FLAG = "Transaction cancelled";

/** What the fake wallet does at its nth ask: refuse with this text (`after`: the page's clock moves this long first), or sign. */
type Answer = { refuse: string | Error | object; after?: number } | "sign";

interface Opts { answers?: Answer[]; fixes?: boolean; guards?: boolean; }

function setup(o: Opts = {}) {
  const answers = o.answers ?? [];
  const asked: { transaction: Uint8Array; chain: string | undefined; account: string | undefined }[] = [];
  const messages: Uint8Array[] = [];
  const sent: Uint8Array[] = [];
  const clock = { t: 1_000_000 };
  const reasks: number[] = [];
  const wallet: StandardWalletLike = {
    name: "Test wallet",
    accounts: [{ address: kp.publicKey.toBase58() }],
    features: {
      "solana:signTransaction": {
        signTransaction: async (...inputs: { transaction: Uint8Array; chain?: string; account?: { address: string } }[]) => {
          const i = inputs[0]!;
          asked.push({ transaction: new Uint8Array(i.transaction), chain: i.chain, account: i.account?.address });
          const answer = answers[asked.length - 1] ?? "sign";
          if (answer !== "sign") { clock.t += answer.after ?? 0; throw typeof answer.refuse === "string" ? new Error(answer.refuse) : answer.refuse; }
          const message = i.transaction.subarray(0, -64);
          const out = new Uint8Array(message.length + 64);
          out.set(message);
          out.set(ed25519.sign(message, kp.secretKey.slice(0, 32)), message.length);
          return [{ signedTransaction: out }];
        },
      },
      "solana:signMessage": {
        signMessage: async (...inputs: { message: Uint8Array }[]) => {
          messages.push(new Uint8Array(inputs[0]!.message));
          const answer = answers[messages.length - 1] ?? "sign";
          if (answer !== "sign") { clock.t += answer.after ?? 0; throw typeof answer.refuse === "string" ? new Error(answer.refuse) : answer.refuse; }
          return [{ signature: new Uint8Array(64).fill(7) }];
        },
      },
    },
  };
  const guards = o.guards ?? true;
  const signer = walletLaneSigner(wallet, kp.publicKey.toBase58(), CHAIN, {
    guards, ...(o.fixes === false ? {} : { fixes: true }), onReask: () => reasks.push(asked.length || messages.length), sleep: async (ms) => { clock.t += ms; }, now: () => clock.t,
  });
  const blockhashes: string[] = [];
  const connection = {
    rpcEndpoint: "http://localhost/rpc/solana",
    getLatestBlockhash: vi.fn(async () => { const blockhash = Keypair.generate().publicKey.toBase58(); blockhashes.push(blockhash); return { blockhash, lastValidBlockHeight: 1 }; }),
    sendRawTransaction: vi.fn(async (raw: Uint8Array) => { sent.push(raw); return "5sig"; }),
    getSignatureStatuses: vi.fn(async (...args: Any[]): Promise<{ value: ({ confirmationStatus: string; err: null } | null)[] }> => (void args, ({ value: [{ confirmationStatus: "confirmed", err: null }] }))),
    isBlockhashValid: vi.fn(async (...args: Any[]) => (void args, { value: true })),
    getTokenAccountBalance: vi.fn(async (...args: Any[]): Promise<Any> => { void args; throw new Error("could not find account"); }),
    getAccountInfo: vi.fn(async () => null),
  };
  const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    if (method === "simulateTransaction") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { err: null, unitsConsumed: 45_499 } } }), { status: 200 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: PROXY[method] }), { status: 200 });
  });
  const c: LaneCtx = {
    connection: connection as never, signer, programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: fetchImpl as never,
    ...(guards ? { walletGuards: true } : {}), ...(o.fixes === false ? {} : { walletFixes: true }),
  };
  return { c, signer, asked, messages, sent, connection, blockhashes, clock, reasks };
}

beforeEach(() => {
  vi.resetAllMocks();
  sdk.emulateCallAccounts.mockImplementation(async () => accounts());
  sdk.waitForReceipt.mockResolvedValue({ status: "0x1" });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

const WIRE = (() => { const w = new Uint8Array(140); w[0] = 0x81; w.fill(3, 1, 76); return w; })();

describe("a fast refusal is asked once more, with the identical bytes", () => {
  it("the transaction: refused at once, asked again after a short pause with the same bytes, chain and account; the second answer is used", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG, after: 800 }, "sign"], guards: false });
    const signed = await t.signer.signWire!(WIRE);
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]!.transaction).toEqual(t.asked[0]!.transaction);
    expect(t.asked[1]!.transaction).toEqual(WIRE);
    expect([t.asked[1]!.chain, t.asked[1]!.account]).toEqual([CHAIN, kp.publicKey.toBase58()]);
    expect(t.reasks).toHaveLength(1);
    expect(signed.slice(0, -64)).toEqual(WIRE.slice(0, -64));
    // the pause was taken between the two asks
    expect(t.clock.t).toBe(1_000_000 + 800 + REASK_PAUSE_MS);
  });
  it("the authorization message of the two-signature way gets the same one re-ask, with the same bytes", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign"] });
    const message = new Uint8Array(Buffer.from("Rome authorization\n0x" + "ab".repeat(32)));
    expect(await t.signer.signAuthHash(message)).toHaveLength(64);
    expect(t.messages).toHaveLength(2);
    expect(t.messages[1]).toEqual(message);
    expect(t.reasks).toHaveLength(1);
  });
  it("the transaction of the two-signature way (signV1Wire, the SDK's) too", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign"], guards: false });
    expect(await t.signer.signV1Wire(WIRE)).toHaveLength(64);
    expect(t.asked.map((a) => a.transaction)).toEqual([WIRE, WIRE]);
  });
  it("a wallet that refuses with a plain object or a bare string (not an Error) is read and asked again as well", async () => {
    for (const refuse of [{ message: FALSE_FLAG }, FALSE_FLAG]) {
      const t = setup({ answers: [{ refuse }, "sign"], guards: false });
      await t.signer.signWire!(WIRE);
      expect(t.asked).toHaveLength(2);
    }
  });
});

describe("what is not asked again", () => {
  it("a slow refusal (past 15 s): one ask, the person's choice stands, and the wallet's reason is shown with the next step", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG, after: FAST_REFUSAL_MS }] , guards: false });
    const err = await t.signer.signWire!(WIRE).catch((e: unknown) => e);
    expect(t.asked).toHaveLength(1);
    expect(t.reasks).toHaveLength(0);
    expect(err).toBeInstanceOf(WalletRefused);
    expect(friendlyError(err, () => {})).toBe("Your wallet refused this transaction. Nothing was sent. Retry or choose another wallet.");
  });
  it("a refusal just inside 15 s is fast", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG, after: FAST_REFUSAL_MS - 1 }, "sign"], guards: false });
    await t.signer.signWire!(WIRE);
    expect(t.asked).toHaveLength(2);
  });
  it("a second fast refusal stops with the wallet's own reason: two asks, no third", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, { refuse: "Network mismatch" }, "sign"], guards: false });
    const err = await t.signer.signWire!(WIRE).catch((e: unknown) => e);
    expect(t.asked).toHaveLength(2);
    expect(err).toBeInstanceOf(WalletRefused);
    expect((err as WalletRefused).reason).toBe("Network mismatch");
    expect(friendlyError(err, () => {})).toBe("Your wallet refused this transaction. Nothing was sent. Retry or choose another wallet.");
    expect(isRejected(err)).toBe(false);
  });
  it("the visitor's own no (rejected, denied, declined, code 4001) is final at once and stays a cancel", async () => {
    for (const refuse of ["User rejected the request.", "Request denied", "The user declined", Object.assign(new Error("closed"), { code: 4001 })]) {
      const t = setup({ answers: [{ refuse }], guards: false });
      const err = await t.signer.signWire!(WIRE).catch((e: unknown) => e);
      expect(t.asked, String(refuse)).toHaveLength(1);
      expect(err).toBeInstanceOf(WalletRefused);
      expect(isRejected(err)).toBe(true);
      expect(friendlyError(err, () => {})).toBe("You cancelled in your wallet. Nothing was sent.");
    }
  });
});

describe("composed with the blockhash re-ask: one re-ask for one action, never a double send", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("fast refusal, then the identical re-ask is approved: two asks and ONE send", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign"] });
    await sendRomeCall(t.c, CALL, { path: "one-signature" });
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]!.transaction).toEqual(t.asked[0]!.transaction);
    expect(t.sent).toHaveLength(1);
  });
  it("the identical re-ask is approved late (the blockhash died, never seen): one automatic re-ask per action, so it ends as expired with two asks and nothing sent", async () => {
    // ask 1 refused at once; ask 1b (identical, the one automatic re-ask) is held open past the blockhash's life and signed; no third prompt, nothing sent
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign", "sign"] });
    t.connection.isBlockhashValid.mockResolvedValue({ value: false });
    t.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => ({ value: [cfg?.searchTransactionHistory ? null : { confirmationStatus: "confirmed", err: null }] }));
    // the identical re-ask is answered after the blockhash's young window
    const realSign = (t.c.signer as Any).signWire;
    let n = 0;
    (t.c.signer as Any).signWire = async (wire: Uint8Array, o?: Any) => { const r = await realSign(wire, o); n++; if (n === 1) vi.setSystemTime(Date.now() + BLOCKHASH_YOUNG_MS + 5_000); return r; };
    const err = await sendRomeCall(t.c, CALL, { path: "one-signature" }).catch((e: unknown) => e);
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]!.transaction).toEqual(t.asked[0]!.transaction);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as Error).message).toBe(BLOCKHASH_EXPIRED);
    expect(t.sent).toHaveLength(0);
  });
  it("a first ask held open past the blockhash's life and answered late: rebuilt and asked once, no automatic identical re-ask on top", async () => {
    const t = setup({ answers: ["sign", "sign"] });
    t.connection.isBlockhashValid.mockImplementation(async (h: string) => ({ value: h !== t.blockhashes[0] }));
    t.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => ({ value: [cfg?.searchTransactionHistory ? null : { confirmationStatus: "confirmed", err: null }] }));
    const realSign = (t.c.signer as Any).signWire;
    let n = 0;
    (t.c.signer as Any).signWire = async (wire: Uint8Array, o?: Any) => { const r = await realSign(wire, o); n++; if (n === 1) vi.setSystemTime(Date.now() + BLOCKHASH_YOUNG_MS + 5_000); return r; };
    await sendRomeCall(t.c, CALL, { path: "one-signature" });
    expect(t.asked).toHaveLength(2);
    expect(t.reasks).toHaveLength(0);
    expect(t.sent).toHaveLength(1);
  });
});

describe("the send paths", () => {
  const step: StepView = {
    id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Receive", oneTime: false, skipIf: null,
    receive: { parts: [{ op: "rome-call", role: "move", to: "0x00000000000000000000000000000000000000b2", data: "0xdeadbeef", value: "0", accounts: accounts().map((a) => ({ pubkey: a.pubkey.toBase58(), isSigner: a.isSigner, isWritable: a.isWritable })), feeFields: { maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" } }] },
  };
  it("Receive: a false flag on the first ask is asked again with the same bytes and the Receive goes through once", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG, after: 1_200 }, "sign"] });
    await sendReceive(t.c, await prepareReceive(t.c, step));
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]!.transaction).toEqual(t.asked[0]!.transaction);
    expect(t.sent).toHaveLength(1);
  });
  it("Receive: a second refusal shows the wallet's reason, sends nothing, and the next try asks the wallet again", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, { refuse: FALSE_FLAG }, "sign"] });
    const built = await prepareReceive(t.c, step);
    const err = await sendReceive(t.c, built).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRefused);
    expect(t.sent).toHaveLength(0);
    // nothing is left held: the next click asks again and lands
    await sendReceive(t.c, await prepareReceive(t.c, step));
    expect(t.asked).toHaveLength(3);
    expect(t.sent).toHaveLength(1);
  });
  it("a move (plain instructions, the fund move): a false flag is asked again once", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign"] });
    await moveTokens(t.c, { mint: Keypair.generate().publicKey.toBase58(), amount: 5n });
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]!.transaction).toEqual(t.asked[0]!.transaction);
    expect(t.sent).toHaveLength(1);
  });
});

describe("the switch OFF is today's behaviour", () => {
  it("one ask, the wallet's error as a WalletFailed (not a WalletRefused), shown as it always was", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign"], fixes: false, guards: false });
    const err = await t.signer.signWire!(WIRE).catch((e: unknown) => e);
    expect(t.asked).toHaveLength(1);
    expect(err).toBeInstanceOf(WalletFailed);
    expect(err).not.toBeInstanceOf(WalletRefused);
    expect(friendlyError(err, () => {})).toBe("Your wallet could not sign this step. Nothing was sent. Retry or choose another wallet.");
  });
  it("the authorization message: one ask, the wallet's own rejection passes through unwrapped", async () => {
    const t = setup({ answers: [{ refuse: FALSE_FLAG }, "sign"], fixes: false });
    await expect(t.signer.signAuthHash(new Uint8Array(85))).rejects.toThrow(FALSE_FLAG);
    expect(t.messages).toHaveLength(1);
  });
});

describe("what the page says", () => {
  it("the second ask is said to the person: flagged is shown with its own line, and the slow timer starts again", () => {
    vi.useFakeTimers();
    const shown: SigningState[] = [];
    const { hooks, stop } = stepHooks({ index: 1, total: 1, label: "Receive" }, (s) => shown.push(s));
    hooks.walletAsked();
    hooks.walletAsked(false, true);
    const last = shown[shown.length - 1]!;
    expect(last).toMatchObject({ phase: "wallet", flagged: true });
    expect(slowNote(last)).toBe(WALLET_FLAGGED);
    stop();
    vi.useRealTimers();
  });
  it("a wallet refusal with no words still says the next step", () => {
    expect(friendlyError(new WalletRefused("", {}), () => {})).toBe("Your wallet refused this transaction. Nothing was sent. Retry or choose another wallet.");
  });
});
