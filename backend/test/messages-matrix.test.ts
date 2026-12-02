import { syntheticAddress } from "@rome-protocol/sdk";
import { toFunctionSelector, zeroAddress, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createClaimService, type ClaimDeps } from "../src/api/claim.js";
import { ApiError } from "../src/api/errors.js";
import { stoppedError, type Guards } from "../src/api/guards.js";
import { CallReverted, createRouteReads } from "../src/routes/reader.js";
import type { TxReceipt } from "../src/routes/reader.js";
import type { Transfer } from "../src/transfers/types.js";
import { CHAINS, ETH_BRIDGE, OTHER, RECEIVER, ROME, ROME_BRIDGE, SENDER, SEPOLIA, TOKEN, bridgeLog, hash, makeService, receiptOf } from "./messages-helpers.js";
import { fakeReads, harness, leaf, ROME as WROME, transfer } from "./worker-helpers.js";

// The message cases that the backend settles: each test says what the code does now.
// Some cases are probe-kit cases (forge), one is an owner decision (the test says what is kept), one awaits a live read.

const message = (over: Partial<Transfer> = {}): Transfer => transfer({ leafType: 1, dataHash: hash(9), originNetwork: SEPOLIA, destinationNetwork: ROME, depositCount: 31, recipientAddress: RECEIVER, userAddress: RECEIVER, status: "ready_to_claim", amount: "0", ...over });
const tokenRow = (over: Partial<Transfer> = {}): Transfer => transfer({ originNetwork: SEPOLIA, destinationNetwork: ROME, depositCount: 30, tokenAddress: "0x00000000000000000000000000000000000000e1", tokenOriginNetwork: 0, status: "ready_to_claim", ...over });

function claimSetup(o: { claimed?: number[]; simulate?: (n: number, c: { to: Hex; data: Hex }) => Promise<void>; estimate?: (n: number, c: { to: Hex; data: Hex; from: Hex }) => Promise<bigint>; hasCode?: (n: number, a: Hex) => Promise<boolean>; guards?: Guards; ensure?: boolean; receive?: boolean; bridgeLeaf?: Parameters<typeof leaf>[0] } = {}) {
  const claimed = new Set(o.claimed ?? []);
  const simulate = vi.fn(o.simulate ?? (async () => undefined));
  const ensureClaimAccount = vi.fn(async () => undefined);
  const receive = vi.fn<(...a: unknown[]) => Promise<{ steps: never[] }>>(async () => ({ steps: [] }));
  const reads = fakeReads({ bridge: vi.fn(async () => leaf({ depositCount: 31, leafType: 1, originNetwork: SEPOLIA, destinationNetwork: ROME, destinationAddress: RECEIVER, amount: 0n, metadata: "0xdeadbeef", ...o.bridgeLeaf })) } as never);
  const read = vi.fn(async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]) => {
    if (fn === "isClaimed") return claimed.has(Number(args[0]));
    throw new Error(`unexpected read ${fn}`);
  });
  const deps = {
    cache: { getOrLoad: async (_k: string, _t: number, load: () => Promise<unknown>) => load() },
    romeNetworkId: ROME,
    chains: { get: async (n: number) => ({ chain: CHAINS.find((c) => c.networkId === n) ?? null, stale: false }) },
    bridgeAddress: async (n: number) => (n === ROME ? ROME_BRIDGE : ETH_BRIDGE) as Hex,
    readsFor: () => reads,
    read, route: vi.fn(), paused: async () => false,
    ...(o.guards && { guards: o.guards }),
    ...(o.ensure && { ensureClaimAccount }),
    ...(o.receive && { receive }),
    messages: { simulate, retryMs: 0, hasCode: o.hasCode ?? (async () => true), ...(o.estimate && { estimate: o.estimate }) },
  } as unknown as ClaimDeps;
  return { claims: createClaimService(deps), simulate, read, ensureClaimAccount, receive };
}
const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ApiError);
  const a = e as ApiError;
  return { status: a.status, code: a.code, extra: a.extra, message: a.message };
};

// The refusal names the cause (the message is claimed after its token; a stopped token holds it), in words that are true whatever the token's direction or the switches: no wallet is named, since the claim service does not hold the token's row.
const names = async (p: Promise<unknown>) => {
  const r = await refusal(p);
  expect(r).toMatchObject({ status: 409, code: "claim_token_first" });
  expect(r.message).toMatch(/claimed after/);
  expect(r.message).toMatch(/stopped/);
  expect(r.message).not.toMatch(/wallet/);
};

// --- the node's answer to a claim the Rome program refuses (the one-track rule, CU or leg caps, AccountLocked) ---
describe("a program-level refusal that the node does not word as a revert", () => {
  // The words of the real answer are not observed yet (a probe will give them): these are the shapes the reader handles.
  const answers: [string, { code: number; message: string }, string][] = [
    ["a JSON-RPC error 3 that says 'cached'", { code: 3, message: "legacy CPI is refused after a cached CPI in the same transaction" }, "cached CPI"],
    ["a JSON-RPC error 3 that says 'Signer not found'", { code: 3, message: "Signer not found, or more than one signer was found" }, "Signer not found"],
    ["an ordinary node error", { code: -32000, message: "out of compute units" }, "out of compute units"],
  ];
  const simulateThrough = (error: { code: number; message: string }) => {
    const reads = createRouteReads({ rpcFor: async () => "https://node.example/rpc", solanaRpc: async () => "https://sol.example", fetch: (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error }))) as typeof fetch });
    return async (n: number, c: { to: Hex; data: Hex }) => void (await reads.evmCall(n, c));
  };

  for (const [name, error, words] of answers) {
    it(`${name} (asked twice, answered twice) is a 409 message_would_fail that gives the node's words, so the person stops retrying`, async () => {
      const simulate = vi.fn(simulateThrough(error));
      const s = claimSetup({ simulate });
      const r = await refusal(s.claims.steps(message()));
      expect(r).toMatchObject({ status: 409, code: "message_would_fail" });
      expect(r.message).toContain(words);
      expect(simulate).toHaveBeenCalledTimes(2);
    });
  }
  it("a node that fails once and then answers is not a refusal (the second try serves the step)", async () => {
    let n = 0;
    const s = claimSetup({ simulate: async (...a) => { if (++n === 1) await simulateThrough({ code: 3, message: "upstream request failed" })(...a); } });
    expect((await s.claims.steps(message())).steps).toHaveLength(1);
  });
  it("a rate limit (any provider's code), the node's own upstream failure (-32603) and an unanswered call stay an upstream failure (503): they say nothing about the claim", async () => {
    for (const error of [{ code: -32005, message: "rate limit exceeded" }, { code: -32007, message: "request limit reached" }, { code: -32603, message: "Solana client error" }]) {
      const limited = claimSetup({ simulate: simulateThrough(error) });
      expect(await refusal(limited.claims.steps(message()))).toMatchObject({ status: 503, code: "upstream_unavailable" });
    }
    const down = claimSetup({ simulate: async () => { throw new Error("eth_call: the node did not answer"); } });
    expect(await refusal(down.claims.steps(message()))).toMatchObject({ status: 503, code: "upstream_unavailable" });
  });
});

// --- a claim between about 1.25M and 1.35M CU passes eth_call and is refused by eth_estimateGas ---
describe("the claim step is handed out only when the estimate accepts it too", () => {
  // The estimate goes through the real reader, with the node's real words: Rome's proxy answers an estimate over the atomic compute with -32000 "Rome-EVM SDK error: Too many CU for atomic transaction are needed: N".
  const TOO_MANY = { code: -32000, message: "Rome-EVM SDK error: Too many CU for atomic transaction are needed: 1400000" };
  const throughNode = (answer: (req: { method: string; params: unknown[] }) => { result?: unknown; error?: { code: number; message: string } }) => {
    const seen: { method: string; params: { from?: string; to?: string; data?: string }[] }[] = [];
    const reads = createRouteReads({
      rpcFor: async () => "https://node.example/rpc", solanaRpc: async () => "https://sol.example",
      fetch: (async (_u: unknown, init: { body: string }) => {
        const req = JSON.parse(init.body) as { method: string; params: { from?: string; to?: string; data?: string }[] };
        seen.push(req);
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...answer(req) }));
      }) as unknown as typeof fetch,
    });
    return { seen, simulate: async (n: number, c: { to: Hex; data: Hex }) => void (await reads.evmCall(n, c)), estimate: (n: number, c: { to: Hex; data: Hex; from: Hex }) => reads.estimateGas!(n, c) };
  };
  it("the estimate request carries a `from` (Rome's node refuses one without), and the simulation does not", async () => {
    const node = throughNode((req) => (req.method === "eth_estimateGas" && !(req.params[0] as { from?: string } | undefined)?.from ? { error: { code: -32000, message: "Rome-EVM SDK error: Incorrect request" } } : { result: req.method === "eth_call" ? "0x" : "0x124f80" }));
    const s = claimSetup({ simulate: node.simulate, estimate: node.estimate });
    expect((await s.claims.steps(message())).steps).toHaveLength(1);
    const est = node.seen.find((r) => r.method === "eth_estimateGas")!;
    expect(est.params[0]?.from).toMatch(/^0x[0-9a-f]{40}$/);
    expect(BigInt(est.params[0]!.from!)).not.toBe(0n);
    expect(node.seen.find((r) => r.method === "eth_call")!.params[0]).not.toHaveProperty("from");
  });
  it("the node's real compute refusal is a 409 that says one transaction cannot carry it, with the node's words, after two asks", async () => {
    const node = throughNode((req) => (req.method === "eth_estimateGas" ? { error: TOO_MANY } : { result: "0x" }));
    const s = claimSetup({ simulate: node.simulate, estimate: node.estimate });
    const r = await refusal(s.claims.steps(message()));
    expect(r).toMatchObject({ status: 409, code: "message_would_fail" });
    expect(r.message).toMatch(/more than one transaction can carry/);
    expect(r.message).toContain("Too many CU");
    expect(node.seen.filter((x) => x.method === "eth_estimateGas")).toHaveLength(2);
  });
  it("any other refusal of the estimate gets the plain words, never 'more than one transaction can carry'", async () => {
    const reverted = throughNode((req) => (req.method === "eth_estimateGas" ? { error: { code: 3, message: "execution reverted: AlreadyClaimed" } } : { result: "0x" }));
    const a = await refusal(claimSetup({ simulate: reverted.simulate, estimate: reverted.estimate }).claims.steps(message()));
    expect(a).toMatchObject({ status: 409, code: "message_would_fail" });
    expect(a.message).toMatch(/^The claim would fail/);
    expect(a.message).not.toMatch(/more than one transaction/);
    const program = throughNode((req) => (req.method === "eth_estimateGas" ? { error: { code: -32000, message: "AccountLocked" } } : { result: "0x" }));
    const b = await refusal(claimSetup({ simulate: program.simulate, estimate: program.estimate }).claims.steps(message()));
    expect(b).toMatchObject({ status: 409, code: "message_would_fail" });
    expect(b.message).toContain("AccountLocked");
    expect(b.message).not.toMatch(/more than one transaction/);
  });
  it("an estimate that recovers on the second try serves the step", async () => {
    let n = 0;
    const node = throughNode((req) => (req.method === "eth_estimateGas" ? (++n === 1 ? { error: { code: 3, message: "upstream request failed" } } : { result: "0x124f80" }) : { result: "0x" }));
    const s = claimSetup({ simulate: node.simulate, estimate: node.estimate });
    expect((await s.claims.steps(message())).steps).toHaveLength(1);
  });
  it("a claim the estimate accepts is served; an estimate that cannot answer (a rate limit, no answer) is a 503, never a refusal", async () => {
    const ok = claimSetup({ estimate: async () => 1_200_000n });
    expect((await ok.claims.steps(message())).steps).toHaveLength(1);
    const limited = throughNode((req) => (req.method === "eth_estimateGas" ? { error: { code: -32005, message: "rate limit exceeded" } } : { result: "0x" }));
    expect(await refusal(claimSetup({ simulate: limited.simulate, estimate: limited.estimate }).claims.steps(message()))).toMatchObject({ status: 503, code: "upstream_unavailable" });
    const down = claimSetup({ estimate: async () => { throw new Error("eth_estimateGas: the node did not answer"); } });
    expect(await refusal(down.claims.steps(message()))).toMatchObject({ status: 503, code: "upstream_unavailable" });
  });
});

// --- claim_token_first ties a message to a token that may never be claimable through the API ---
describe("a message waits for a token that the same API refuses, and says why", () => {
  const stopped = { assertOriginOpen: async () => { throw stoppedError({ reason: "issuer-native", url: null }); }, originStop: async () => null } as unknown as Guards;
  it("the token's own claim is 409 token_stopped, and the message that waits for it is 409 claim_token_first that names the stopped token and the wallet", async () => {
    const s = claimSetup({ guards: stopped });
    expect(await refusal(s.claims.steps(tokenRow()))).toMatchObject({ status: 409, code: "token_stopped" });
    await names(s.claims.steps(message({ claimAfter: 30 })));
    expect(await refusal(s.claims.steps(message({ claimAfter: 30 })))).toMatchObject({ extra: { claimAfter: 30 } });
    expect(s.simulate).not.toHaveBeenCalled();
  });
});

describe("a token to a Solana wallet with Receive on, NOT stopped: only that wallet can claim it, and the message says so", () => {
  // The token's step is served by `receive` to the receiving Solana wallet alone (`receiverWallet`: 400 bad_wallet for anyone else). The message's claimer is anyone (a Rome EVM wallet, the sender).
  const WALLET = "So11111111111111111111111111111111111111112";
  const ANOTHER = "Vote111111111111111111111111111111111111111";
  const toWallet = () => tokenRow({ toSolanaWallet: true, userAddress: syntheticAddress(WALLET).toLowerCase() });
  it("the token's step goes to the receiving wallet only (400 bad_wallet for anyone else), and the message names that wallet to a claimer who cannot claim the token", async () => {
    const s = claimSetup({ receive: true });
    expect(await refusal(s.claims.steps(toWallet()))).toMatchObject({ status: 400, code: "bad_wallet" });
    expect(await refusal(s.claims.steps(toWallet(), ANOTHER))).toMatchObject({ status: 400, code: "bad_wallet" });
    expect(await s.claims.steps(toWallet(), WALLET)).toEqual({ steps: [] });
    expect(s.receive).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(s.receive.mock.calls[0], (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).toContain(WALLET);
    await names(s.claims.steps(message({ claimAfter: 30 })));
    expect(s.simulate).not.toHaveBeenCalled();
  });
});

describe("the stop reaches a Solana wallet with Receive on as well (the guard runs inside receive())", () => {
  // claim.ts sends a deposit to Rome with Receive on to `receive` for a Solana receiver; only that wallet can sign it. The origin guard runs inside it, so a stopped token is refused there as well.
  const WALLET = "So11111111111111111111111111111111111111112";
  const stopped = { assertOriginOpen: async () => { throw stoppedError({ reason: "issuer-native", url: null }); }, originStop: async () => null } as unknown as Guards;
  const toWallet = () => tokenRow({ toSolanaWallet: true, userAddress: syntheticAddress(WALLET).toLowerCase() });
  it("the receiver's Receive of the token is 409 token_stopped, and the message that waits for it names the stopped token", async () => {
    const s = claimSetup({ guards: stopped, receive: true });
    expect(await refusal(s.claims.steps(toWallet(), WALLET))).toMatchObject({ status: 409, code: "token_stopped" });
    await names(s.claims.steps(message({ claimAfter: 30 })));
    expect(s.simulate).not.toHaveBeenCalled();
  });
});

describe("a token the bridge has never seen (first claim left to the sender): a wait on the sender, not a deadlock", () => {
  it("a token the bridge has never seen: the worker leaves its first claim to the sender, so the message waits for the sender's own claim of the token", async () => {
    // The worker half: needsSendersFirstClaim is true, so with Receive off and the in switch on the worker sends no claim and flags nothing.
    const h = harness([tokenRow({ id: "00000000-0000-4000-8000-000000000003", originNetwork: 0, destinationNetwork: WROME, depositCount: 30, status: "ready_to_claim" })], { destination: { isClaimed: vi.fn(async () => false), romeBalance: vi.fn(async () => 0n), needsSendersFirstClaim: vi.fn(async () => true) } });
    await h.worker.tick();
    await h.worker.tick();
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(h.calls.attention).toEqual([]);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    // The API half: until the sender has made that claim, the token is not claimed on the chain, so the message is refused with claim_token_first (the way forward is the sender's claim, which the API serves).
    const s = claimSetup({ claimed: [] });
    expect((await s.claims.steps(tokenRow())).steps).toHaveLength(1);
    expect(await refusal(s.claims.steps(message({ claimAfter: 30 })))).toMatchObject({ status: 409, code: "claim_token_first" });
    const after = claimSetup({ claimed: [30] });
    expect((await after.claims.steps(message({ claimAfter: 30 }))).steps).toHaveLength(1);
  });
});

// --- a value message into Rome is checked by the same guard as a token claim ---
describe("a value message while the book refuses ETH", () => {
  const ethStopped = { assertOriginOpen: vi.fn(async () => { throw stoppedError({ reason: "book refuses ETH", url: "https://book.example/eth" }); }), originStop: async () => null } as unknown as Guards;
  const routeNotOpen = async () => { throw new CallReverted("execution reverted: RouteNotOpen", toFunctionSelector("RouteNotOpen(uint8)")); };
  it("409 token_stopped with the book's reason and link, for ETH, and no simulation", async () => {
    const s = claimSetup({ guards: ethStopped, simulate: routeNotOpen });
    const r = await refusal(s.claims.steps(message({ amount: "1000000000" })));
    expect(r).toMatchObject({ status: 409, code: "token_stopped", extra: { reason: "book refuses ETH", url: "https://book.example/eth" } });
    expect(ethStopped.assertOriginOpen).toHaveBeenCalledWith(0, zeroAddress);
    expect(s.simulate).not.toHaveBeenCalled();
  });
  it("a zero-value message is not a token claim: the stopped ETH route must not stop it (the bridge lets it land)", async () => {
    const s = claimSetup({ guards: ethStopped });
    expect((await s.claims.steps(message())).steps).toHaveLength(1);
  });
});

// --- a message to an address with no code ---
describe("a claim step for a receiver that has no code", () => {
  it("is refused (409 receiver_has_no_code) before any value is sent, whether or not the message carries value, and nothing is simulated", async () => {
    for (const amount of ["2000000000", "0"]) {
      const s = claimSetup({ hasCode: async () => false });
      expect(await refusal(s.claims.steps(message({ amount })))).toMatchObject({ status: 409, code: "receiver_has_no_code" });
      expect(s.simulate).not.toHaveBeenCalled();
    }
  });
  it("asks the destination chain about the row's receiver, and serves a receiver that has code", async () => {
    const hasCode = vi.fn(async () => true);
    const s = claimSetup({ hasCode });
    expect((await s.claims.steps(message({ amount: "2000000000" }))).steps).toHaveLength(1);
    expect(hasCode).toHaveBeenCalledWith(ROME, RECEIVER);
  });
});

// --- the ETH token account repair before a value message ---
describe("a value message into Rome makes the receiver's ETH token account first", () => {
  it("repairs for a message with value, and only then", async () => {
    const withValue = claimSetup({ ensure: true });
    await withValue.claims.steps(message({ amount: "1000000000" }));
    expect(withValue.ensureClaimAccount).toHaveBeenCalledWith({ originNetwork: 0, originToken: zeroAddress }, RECEIVER);
    const zero = claimSetup({ ensure: true });
    await zero.claims.steps(message());
    expect(zero.ensureClaimAccount).not.toHaveBeenCalled();
    const out = claimSetup({ ensure: true, bridgeLeaf: { originNetwork: ROME, destinationNetwork: SEPOLIA } });
    await out.claims.steps(message({ direction: "out", originNetwork: ROME, destinationNetwork: SEPOLIA, amount: "1000000000" }));
    expect(out.ensureClaimAccount).not.toHaveBeenCalled();
  });
});

// --- the worker ---
describe("unclaimed message rows crowd out a real row", () => {
  const messages = (n: number) => Array.from({ length: n }, (_, i) => message({ id: `00000000-0000-4000-8000-${String(i + 100).padStart(12, "0")}`, depositCount: 100 + i, originNetwork: 0, destinationNetwork: WROME }));
  const token = () => transfer({ id: "00000000-0000-4000-8000-000000000002", status: "ready_to_claim" });
  it("a token row is visited within its own idle time however many message rows wait: tokens and messages are read in a batch each", async () => {
    const h = harness([...messages(500), token()]);
    for (let i = 0; i < 2; i++) await h.worker.tick();
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
  });
  it("the message rows are still visited, a batch of 50 a pass, none is claimed by the worker, and none is written by a look that moves nothing (the feed shows a row once per change)", async () => {
    const h = harness([...messages(500), token()]);
    await h.worker.tick();
    const readMessages = h.calls.workQueue.filter((c) => c.leafType === 1 && c.status === "ready_to_claim");
    expect(readMessages).toEqual([{ status: "ready_to_claim", limit: 50, leafType: 1 }]);
    expect(h.calls.touch).toEqual([]);
    expect(h.claimer.claim).toHaveBeenCalledTimes(1); // the token's, not a message's
  });
  it("the walk goes on after the last row of the batch, ten ticks read all 500 rows, a short batch ends the lap, and the next tick starts again from the oldest", async () => {
    const h = harness([...messages(500), token()]);
    for (let i = 0; i < 12; i++) await h.worker.tick();
    const reads = h.calls.workQueue.filter((c) => c.leafType === 1 && c.status === "ready_to_claim");
    expect(reads).toHaveLength(12);
    expect(reads[0]!.after).toBeUndefined();
    for (const r of reads.slice(1, 11)) expect(r.after).toBeDefined(); // the eleventh is past the last row: empty, which ends the lap
    expect(reads[11]!.after).toBeUndefined();
    const asked = new Set(h.destination.isClaimed.mock.calls.map(([q]) => q.depositCount));
    for (let i = 0; i < 500; i++) expect(asked.has(100 + i), `row ${i}`).toBe(true);
    expect(h.calls.touch.every((id) => id === token().id)).toBe(true);
  });
});

describe("a message claimed by someone else", () => {
  const CLAIM_TX = hash(0xc2);
  const claimedByOther = async (claimTx?: () => Promise<string | undefined>) => {
    const h = harness([message({ status: "ready_to_claim", originNetwork: 0, destinationNetwork: WROME })]);
    if (claimTx) (h.deps.destination as { claimTx?: unknown }).claimTx = vi.fn(claimTx);
    await h.worker.tick();
    h.claimed.add(`${WROME}/0/31`);
    await h.worker.tick();
    await h.worker.tick();
    return h;
  };
  it("the claim transaction hash is looked up from the destination's claim event (the leaf's global index) and kept, so Activity can link it", async () => {
    const h = await claimedByOther(async () => CLAIM_TX);
    expect(h.rows[0]!.status).toBe("received");
    expect(h.rows[0]!.claimTxHash).toBe(CLAIM_TX);
    expect((h.deps.destination as unknown as { claimTx: ReturnType<typeof vi.fn> }).claimTx).toHaveBeenCalledWith({ networkId: WROME, globalIndex: 4n });
  });
  it("a claim the chain shows no event for (or a lookup that fails) leaves the hash out and the row still moves on", async () => {
    for (const claimTx of [async () => undefined, async () => { throw new Error("eth_getLogs: the node refused the call"); }]) {
      const h = await claimedByOther(claimTx);
      expect(h.rows[0]!.status).toBe("received");
      expect(h.rows[0]!.claimTxHash).toBeNull();
    }
  });
  it("a token row claimed by someone else is not looked up (messages only)", async () => {
    const claimTx = vi.fn(async () => CLAIM_TX);
    const h = harness([transfer({ status: "ready_to_claim" })]);
    (h.deps.destination as { claimTx?: unknown }).claimTx = claimTx;
    h.claimed.add(`${WROME}/0/4`);
    await h.worker.tick();
    expect(claimTx).not.toHaveBeenCalled();
  });
});

describe("an inbound message is ready to claim before Rome has a covering GER", () => {
  const noInjection = () => harness([message({ status: "settled", originNetwork: 0, destinationNetwork: WROME })], { readsFor: () => fakeReads({ injectedLeaf: vi.fn(async () => undefined) } as never) });
  it("the row stays settled until Rome has injected a root that covers it", async () => {
    const h = noInjection();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });
  it("once Rome has injected a covering root the row is ready to claim", async () => {
    const h = harness([message({ status: "settled", originNetwork: 0, destinationNetwork: WROME })]);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.reads.injectedLeaf).toHaveBeenCalled();
  });
});

describe("an outbound message to a carried chain with no bridge service", () => {
  const stuck = () => harness([message({ direction: "out", originNetwork: WROME, destinationNetwork: 9, status: "settled" })], { readsFor: (n: number) => (n === 9 ? undefined : fakeReads({ bridge: async () => leaf({ originNetwork: WROME, destinationNetwork: 9, leafType: 1 }) } as never)) });
  it("it waits at settled, flagged once with the reason: the row says it is not served for this chain", async () => {
    const h = stuck();
    for (let i = 0; i < 6; i++) await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(h.rows[0]!.needsAttention).toBe(true);
    expect(h.rows[0]!.attentionReason).toMatch(/No bridge service covers the destination chain/);
    expect(h.calls.attention).toHaveLength(1);
  });
  it("a token to such a chain is left as it was (no flag)", async () => {
    const h = harness([transfer({ direction: "out", originNetwork: WROME, destinationNetwork: 9, status: "settled" })], { readsFor: (n: number) => (n === 9 ? undefined : fakeReads({ bridge: async () => leaf({ originNetwork: WROME, destinationNetwork: 9 }) } as never)) });
    for (let i = 0; i < 6; i++) await h.worker.tick();
    expect(h.calls.attention).toEqual([]);
  });
});

// --- the switch turned off while message rows are open ---
describe("AGGLAYER_MESSAGES switched off with message rows open", () => {
  it("the claim is 403, the rows are still read and listed, and the worker (which has no switch input) keeps advancing them", async () => {
    // a message row recorded while the switch was on
    const t = makeService({ messages: false });
    await t.store.insert({ direction: "in", originNetwork: SEPOLIA, destinationNetwork: ROME, depositCount: 31, userAddress: RECEIVER, recipientAddress: RECEIVER, tokenOriginNetwork: SEPOLIA, tokenAddress: "0x0000000000000000000000000000000000000000", amount: "0", sourceTxHash: hash(7), leafType: 1, dataHash: hash(9) } as never);
    const id = t.store.rows[0]!.id;
    // Activity: the row is listed under its receiver and can be read by id
    const listed = await t.service.list(RECEIVER, undefined);
    expect(listed.items.map((i) => i.id)).toEqual([id]);
    expect((await t.service.get(id)).id).toBe(id);
    // no claim step (messages_disabled), whatever the row's status
    t.store.rows[0]!.status = "ready_to_claim";
    expect(await refusal(t.service.claim(id))).toMatchObject({ status: 403, code: "messages_disabled" });
    // the worker: no switch in its deps, so a message row goes on to the end
    const h = harness([message({ status: "sent", originNetwork: 0, destinationNetwork: WROME })]);
    for (let i = 0; i < 4; i++) await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    h.claimed.add(`${WROME}/0/31`);
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(Object.keys(h.deps)).not.toContain("messages");
  });
});

// --- the record service ---
describe("a token and a message of one transaction with AGGLAYER_MESSAGES off", () => {
  const tokenIn = bridgeLog(ETH_BRIDGE, { origin: SEPOLIA, from: TOKEN, destination: ROME, to: SENDER, amount: 500n, count: 12 });
  const msgIn = bridgeLog(ETH_BRIDGE, { leafType: 1, origin: SEPOLIA, from: SENDER, destination: ROME, to: RECEIVER, amount: 0n, metadata: "0xdeadbeef", count: 13 });
  const setup = () => makeService({ messages: false, receipts: new Map<string, TxReceipt>([[`${SEPOLIA}:${hash(2)}`, receiptOf(hash(2), [tokenIn, msgIn])]]) });
  it("the token is recorded (so the worker claims it) and only the message is left out", async () => {
    const t = setup();
    const res = await t.service.create({ networkId: SEPOLIA, txHash: hash(2) });
    expect(res.created).toBe(true);
    expect(t.store.inserts.map((i) => i.leafType ?? 0)).toEqual([0]);
    expect(t.store.rows).toHaveLength(1);
    expect(Object.keys(res).sort()).toEqual(["created", "transfer"]);
  });
  it("a message alone, and a transaction of two messages or two tokens, are still refused with the words they always had", async () => {
    const msg = (count: number) => bridgeLog(ETH_BRIDGE, { leafType: 1, origin: SEPOLIA, from: SENDER, destination: ROME, to: RECEIVER, amount: 0n, metadata: "0x01", count });
    const tok = (count: number) => bridgeLog(ETH_BRIDGE, { origin: SEPOLIA, from: TOKEN, destination: ROME, to: SENDER, amount: 5n, count });
    const t = makeService({ messages: false, receipts: new Map<string, TxReceipt>([[`${SEPOLIA}:${hash(3)}`, receiptOf(hash(3), [msg(20)])], [`${SEPOLIA}:${hash(4)}`, receiptOf(hash(4), [msg(21), msg(22)])], [`${SEPOLIA}:${hash(5)}`, receiptOf(hash(5), [tok(23), tok(24)])]]) });
    for (const [n, words] of [[3, "Only token transfers are recorded."], [4, "That transaction is not one deposit into Sepolia's bridge."], [5, "That transaction is not one deposit into Sepolia's bridge."]] as const) {
      const e = await t.service.create({ networkId: SEPOLIA, txHash: hash(n) }).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status, String(n)).toBe(400);
      expect((e as ApiError).message, String(n)).toBe(words);
    }
    expect(t.store.inserts).toEqual([]);
  });
});

describe("whose row an outbound message is", () => {
  const CLAIMER = "0x00000000000000000000000000000000000000f1";
  const PDA = "0x00000000000000000000000000000000000000a9";
  it("kept (an owner decision, not a bug): the row belongs to the receipt's sender, so a reply sent inside someone else's claim belongs to the claimer, who signed and paid, and the reply's recipient finds it by address", async () => {
    const reply = bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: RECEIVER, destination: OTHER, to: SENDER, amount: 0n, metadata: "0x01", count: 14 });
    const t = makeService({ messages: true, receipts: new Map([[`${ROME}:${hash(5)}`, receiptOf(hash(5), [reply], { from: CLAIMER })]]) });
    const rows = await t.service.create({ networkId: ROME, txHash: hash(5) }).then((r) => ("transfers" in r && r.transfers ? r.transfers : [r.transfer]));
    expect(rows).toHaveLength(1);
    expect(t.store.rows[0]!.userAddress).toBe(CLAIMER);
    expect(t.store.rows[0]!.userAddress).not.toBe(RECEIVER);
  });
  it("a message sent by a Solana program belongs to the PDA's Rome address (the receipt's sender), and is not a Solana wallet's row", async () => {
    const send = bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: PDA, destination: SEPOLIA, to: SENDER, amount: 0n, metadata: "0x02", count: 15 });
    const t = makeService({ messages: true, receipts: new Map([[`${ROME}:${hash(6)}`, receiptOf(hash(6), [send], { from: PDA })]]) });
    await t.service.create({ networkId: ROME, txHash: hash(6) });
    expect(t.store.rows[0]).toMatchObject({ userAddress: PDA, leafType: 1, fromSolanaWallet: false, direction: "out" });
    expect(t.store.rows[0]!.tokenAddress).toBe(PDA);
  });
});
