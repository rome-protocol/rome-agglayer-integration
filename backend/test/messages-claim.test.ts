import { decodeFunctionData, toFunctionSelector, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createClaimService, type ClaimDeps } from "../src/api/claim.js";
import { ApiError } from "../src/api/errors.js";
import { createMessageSteps } from "../src/api/messagesteps.js";
import { CallReverted } from "../src/routes/reader.js";
import type { Transfer } from "../src/transfers/types.js";
import { CLAIM_ASSET, CLAIM_MESSAGE, workerBridgeAbi } from "../src/worker/abis.js";
import { CHAINS, ROME, ROME_BRIDGE, ETH_BRIDGE, SEPOLIA, RECEIVER, hash } from "./messages-helpers.js";
import { fakeReads, leaf, transfer } from "./worker-helpers.js";

// The claim step of a message (AGGLAYER_MESSAGES on): simulated first, after its token, never the worker's.
const message = (over: Partial<Transfer> = {}): Transfer => transfer({ leafType: 1, dataHash: hash(9), originNetwork: SEPOLIA, destinationNetwork: ROME, depositCount: 31, recipientAddress: RECEIVER, userAddress: RECEIVER, status: "ready_to_claim", amount: "0", ...over });

function setup(o: { claimed?: number[]; paused?: boolean; messages?: boolean; simulate?: (n: number, c: { to: Hex; data: Hex }) => Promise<void>; chainsGet?: (n: number) => Promise<unknown>; bridgeLeaf?: Parameters<typeof leaf>[0] } = {}) {
  const claimed = new Set(o.claimed ?? []);
  const simulate = vi.fn(o.simulate ?? (async () => undefined));
  const reads = fakeReads({ bridge: vi.fn(async () => leaf({ depositCount: 31, leafType: 1, originNetwork: SEPOLIA, destinationNetwork: ROME, destinationAddress: RECEIVER, amount: 0n, metadata: "0xdeadbeef", ...o.bridgeLeaf })) } as never);
  const read = vi.fn(async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]) => {
    if (fn === "isClaimed") return claimed.has(Number(args[0]));
    throw new Error(`unexpected read ${fn}`);
  });
  const deps = {
    cache: { getOrLoad: async (_k: string, _t: number, load: () => Promise<unknown>) => load() },
    romeNetworkId: ROME,
    chains: { get: o.chainsGet ?? (async (n: number) => ({ chain: CHAINS.find((c) => c.networkId === n) ?? null, stale: false })) },
    bridgeAddress: async (n: number) => (n === ROME ? ROME_BRIDGE : ETH_BRIDGE) as Hex,
    readsFor: () => reads,
    read, route: vi.fn(), paused: async () => o.paused === true,
    ...(o.messages !== false && { messages: { simulate } }),
  } as unknown as ClaimDeps;
  return { claims: createClaimService(deps), simulate, read, reads };
}
const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ApiError);
  const a = e as ApiError;
  return { status: a.status, code: a.code, extra: a.extra, message: a.message };
};

describe("the claim step of a message", () => {
  it("serves one claimMessage step to the Rome bridge, and simulated it first with the very same calldata", async () => {
    const s = setup();
    const { steps } = await s.claims.steps(message());
    expect(steps).toHaveLength(1);
    const step = steps[0] as unknown as { kind?: string; tx?: { to: string; data: Hex } } & Record<string, unknown>;
    const json = JSON.stringify(step);
    expect(json).toContain(ROME_BRIDGE);
    const data = /0x[0-9a-fA-F]{200,}/.exec(json)?.[0] as Hex;
    expect(data.slice(0, 10)).toBe(toFunctionSelector(CLAIM_MESSAGE));
    expect(data.slice(0, 10)).not.toBe(toFunctionSelector(CLAIM_ASSET));
    expect(decodeFunctionData({ abi: workerBridgeAbi, data }).functionName).toBe("claimMessage");
    expect(s.simulate).toHaveBeenCalledTimes(1);
    expect(s.simulate).toHaveBeenCalledWith(ROME, { to: ROME_BRIDGE, data });
  });

  it("serves a message to Rome from settled too (the worker leaves it there only briefly), but not one that has not settled", async () => {
    const s = setup();
    expect((await s.claims.steps(message({ status: "settled" }))).steps).toHaveLength(1);
    for (const status of ["sent", "certified"] as const) expect(await refusal(s.claims.steps(message({ status })))).toMatchObject({ status: 409, code: "not_claimable" });
    expect(s.simulate).toHaveBeenCalledTimes(1);
  });

  it("says nothing is left to sign when the leaf is already claimed (and does not simulate)", async () => {
    const s = setup({ claimed: [31] });
    const res = await s.claims.steps(message());
    expect(res.steps).toEqual([]);
    expect(res.message).toMatch(/already claimed/);
    expect(s.simulate).not.toHaveBeenCalled();
  });

  it("answers one 200 'already claimed' whatever the stored row says: ready_to_claim with the chain claimed, claimed, or received", async () => {
    for (const status of ["ready_to_claim", "claimed", "received"] as const) {
      const s = setup({ claimed: [31] });
      const res = await s.claims.steps(message({ status }));
      expect(res).toMatchObject({ steps: [], state: "claimed", message: expect.stringMatching(/^This message was already claimed on /) });
      expect(s.simulate).not.toHaveBeenCalled();
    }
  });

  it("the stored status claimed or received answers the same 200 even when the chain read is not needed, and not_ready stays 409", async () => {
    const s = setup();
    for (const status of ["claimed", "received"] as const) expect(await s.claims.steps(message({ status }))).toMatchObject({ steps: [], state: "claimed" });
    expect(await refusal(s.claims.steps(message({ status: "sent" })))).toMatchObject({ status: 409, code: "not_claimable", extra: { reason: "not_ready" } });
  });

  it("a message that is not ready is 409 not_ready without reading the chain copy: it stays 409 when that read fails", async () => {
    const deps = { chainsGet: vi.fn(async () => { throw new Error("redis down"); }) };
    const s = setup({ chainsGet: deps.chainsGet });
    expect(await refusal(s.claims.steps(message({ status: "sent" })))).toMatchObject({ status: 409, code: "not_claimable", extra: { reason: "not_ready" } });
    expect(deps.chainsGet).not.toHaveBeenCalled();
    expect(await refusal(s.claims.steps(message({ status: "claimed" })))).toMatchObject({ status: 503, code: "upstream_unavailable" });
  });

  it("a claim the receiver would revert is 409 message_would_fail with the node's words and data, and nothing to sign", async () => {
    const s = setup({ simulate: async () => { throw new CallReverted("execution reverted: not the trusted sender", "0x08c379a0") ; } });
    const r = await refusal(s.claims.steps(message()));
    expect(r).toMatchObject({ status: 409, code: "message_would_fail", extra: { data: "0x08c379a0", reason: "would_fail", chain: expect.any(String) } });
    expect(r.message).toContain("not the trusted sender");
    expect(r.message).not.toMatch(/https?:/);
  });

  it("the bridge's MessageFailed is blamed on the receiver; any other revert is 'The claim would fail', with the node's words scrubbed", async () => {
    const failed = toFunctionSelector("MessageFailed()");
    const a = await refusal(setup({ simulate: async () => { throw new CallReverted("execution reverted: MessageFailed", failed); } }).claims.steps(message()));
    expect(a).toMatchObject({ status: 409, code: "message_would_fail", extra: { data: failed } });
    expect(a.message).toMatch(/^The receiver would reject this message/);
    for (const data of [toFunctionSelector("AlreadyClaimed()"), undefined]) {
      const b = await refusal(setup({ simulate: async () => { throw new CallReverted("execution reverted at https://node.example/rpc?key=1", data); } }).claims.steps(message()));
      expect(b).toMatchObject({ status: 409, code: "message_would_fail" });
      expect(b.message).toMatch(/^The claim would fail/);
      expect(b.message).not.toMatch(/receiver would reject/);
      expect(b.message).not.toMatch(/https?:/);
      expect(b.message).toContain("execution reverted");
    }
  });

  it("MessageFailed on a message that carries value into Rome is the claim's failure, not the receiver's: no receiver named, reason receiver_call_failed (the call failed after the payout's mint, by its own revert or Rome's one-track rule)", async () => {
    const failed = toFunctionSelector("MessageFailed()");
    const s = setup({ simulate: async () => { throw new CallReverted("execution reverted: MessageFailed", failed); } });
    const r = await refusal(s.claims.steps(message({ amount: "1000000000000000" })));
    expect(r).toMatchObject({ status: 409, code: "message_would_fail", extra: { reason: "receiver_call_failed", data: failed, chain: expect.any(String) } });
    expect(r.message).toMatch(/^The claim on .+ would fail, so nothing was sent\./);
    expect(r.message).not.toMatch(/receiver/i);
    // No value, or a destination other than Rome: the receiver's own call is all that can have failed.
    const none = await refusal(setup({ simulate: async () => { throw new CallReverted("execution reverted: MessageFailed", failed); } }).claims.steps(message({ amount: "0" })));
    expect(none.extra).toMatchObject({ reason: "receiver_rejects" });
    expect(none.message).toMatch(/^The receiver would reject this message/);
  });

  it("a node that fails (not a revert) is an upstream failure, never 'would fail'", async () => {
    const s = setup({ simulate: async () => { throw new Error("socket hang up"); } });
    expect(await refusal(s.claims.steps(message()))).toMatchObject({ status: 503, code: "upstream_unavailable" });
  });

  it("a message sent with a token waits for the token's claim: 409 claim_token_first, no proof read, no simulation; after the token is claimed it is served", async () => {
    const before = setup();
    expect(await refusal(before.claims.steps(message({ claimAfter: 30 })))).toMatchObject({ status: 409, code: "claim_token_first", extra: { claimAfter: 30 } });
    expect(before.simulate).not.toHaveBeenCalled();
    expect(before.reads.bridge).not.toHaveBeenCalled();
    // the token's own deposit count is asked, on the same source network
    expect(before.read).toHaveBeenCalledWith(ROME, ROME_BRIDGE, expect.anything(), "isClaimed", [30, SEPOLIA]);
    const after = setup({ claimed: [30] });
    expect((await after.claims.steps(message({ claimAfter: 30 }))).steps).toHaveLength(1);
  });

  it("a paused bridge stops it before anything is simulated", async () => {
    const s = setup({ paused: true });
    expect(await refusal(s.claims.steps(message()))).toMatchObject({ status: 409, code: "bridge_paused" });
    expect(s.simulate).not.toHaveBeenCalled();
  });

  it("a message sent out of Rome is claimed on the other chain (ready_to_claim), simulated there", async () => {
    const s = setup({ bridgeLeaf: { originNetwork: ROME, destinationNetwork: SEPOLIA } });
    const { steps } = await s.claims.steps(message({ direction: "out", originNetwork: ROME, destinationNetwork: SEPOLIA, status: "ready_to_claim" }));
    expect(steps).toHaveLength(1);
    expect(s.simulate).toHaveBeenCalledWith(SEPOLIA, expect.objectContaining({ to: ETH_BRIDGE }));
    // but a settled message to another chain is not ready: the worker moves it to ready_to_claim first
    expect(await refusal(s.claims.steps(message({ direction: "out", originNetwork: ROME, destinationNetwork: SEPOLIA, status: "settled" })))).toMatchObject({ status: 409, code: "not_claimable" });
  });

  it("with AGGLAYER_MESSAGES off a message row's claim is 403 messages_disabled, and nothing is read", async () => {
    const s = setup({ messages: false });
    expect(await refusal(s.claims.steps(message()))).toMatchObject({ status: 403, code: "messages_disabled" });
    expect(s.read).not.toHaveBeenCalled();
    expect(s.reads.bridge).not.toHaveBeenCalled();
  });

  it("a token's claim is what it was: switch on or off, no simulation, the claimAsset step", async () => {
    for (const messages of [true, false]) {
      const s = setup({ messages, bridgeLeaf: { leafType: 0, depositCount: 4 } });
      const { steps } = await s.claims.steps(transfer({ status: "ready_to_claim", depositCount: 4 }));
      expect(JSON.stringify(steps[0])).toContain(toFunctionSelector(CLAIM_ASSET).slice(2));
      expect(s.simulate).not.toHaveBeenCalled();
    }
  });
});

// A MessageFailed on a message that carries value INTO Rome is the claim's failure (the payout may have minted on the cached track), so no receiver is named; everywhere else it is the receiver's. The multi-claim route says the same.
describe("what a refused claim says of the receiver, one message and many", () => {
  const FAILED = toFunctionSelector("MessageFailed()");
  const ALREADY = toFunctionSelector("AlreadyClaimed()");
  const VALUE = "1000000000000000";
  const reverting = (data: Hex) => async () => { throw new CallReverted("execution reverted", data); };
  /** The messages API's multi-claim over the real claim service's checks. */
  const multi = (s: ReturnType<typeof setup>, rows: Transfer[]) => createMessageSteps({
    romeNetworkId: ROME, chains: { get: async (n: number) => ({ chain: CHAINS.find((c) => c.networkId === n) ?? null, stale: false }) } as never, bridgeAddress: async (n: number) => (n === ROME ? ROME_BRIDGE : ETH_BRIDGE) as Hex,
    read: s.read as never, reads: { evmCall: async () => "0x" as Hex }, claim: { messageLeaf: s.claims.messageLeaf }, store: { get: async (id: string) => rows.find((r) => r.id === id) ?? null } as never, switches: { inbound: true, outbound: true },
  });
  const toSepolia = (over: Partial<Transfer> = {}) => message({ originNetwork: ROME, destinationNetwork: SEPOLIA, ...over });
  const bridgeLeaf = { originNetwork: ROME, destinationNetwork: SEPOLIA };

  it("POST /v1/messages/claims: a MessageFailed on a value message into Rome is receiver_call_failed, naming the message and no receiver", async () => {
    const m = message({ amount: VALUE });
    const r = await refusal(multi(setup({ simulate: reverting(FAILED) }), [m]).claims({ ids: [m.id] }));
    expect(r).toMatchObject({ status: 409, code: "message_would_fail", extra: { reason: "receiver_call_failed", id: m.id, data: FAILED } });
    expect(r.message).toMatch(/^Message .+: The claim on .+ would fail, so nothing was sent\./);
    expect(r.message).not.toMatch(/receiver/i);
  });

  it("POST /v1/messages/claims: several value messages into Rome are each its own claim, and the one that fails is named with the same reason", async () => {
    const a = message({ id: "00000000-0000-4000-8000-0000000000a1", amount: VALUE, depositCount: 31 });
    const b = message({ id: "00000000-0000-4000-8000-0000000000a2", amount: VALUE, depositCount: 32 });
    const r = await refusal(multi(setup({ simulate: reverting(FAILED) }), [a, b]).claims({ ids: [a.id, b.id] }));
    expect(r).toMatchObject({ status: 409, extra: { reason: "receiver_call_failed", id: a.id } });
  });

  it("keeps receiver_rejects where only the receiver's own call can have failed: no value into Rome, or value to a chain that is not Rome", async () => {
    const none = message({ amount: "0" });
    expect(await refusal(multi(setup({ simulate: reverting(FAILED) }), [none]).claims({ ids: [none.id] }))).toMatchObject({ extra: { reason: "receiver_rejects", id: none.id } });
    const out = toSepolia({ amount: VALUE });
    const r = await refusal(multi(setup({ simulate: reverting(FAILED), bridgeLeaf }), [out]).claims({ ids: [out.id] }));
    expect(r).toMatchObject({ status: 409, extra: { reason: "receiver_rejects", id: out.id } });
    expect(r.message).toMatch(/^Message .+: The receiver would reject this message/);
    // and the single claim of the same message says the same
    expect(await refusal(setup({ simulate: reverting(FAILED), bridgeLeaf }).claims.steps(out))).toMatchObject({ extra: { reason: "receiver_rejects" } });
  });

  it("any other revert of a value message into Rome stays the claim's own would_fail (an AlreadyClaimed race, a root the node does not have yet), one message and many", async () => {
    const m = message({ amount: VALUE });
    expect(await refusal(setup({ simulate: reverting(ALREADY) }).claims.steps(m))).toMatchObject({ extra: { reason: "would_fail" } });
    expect(await refusal(multi(setup({ simulate: reverting(ALREADY) }), [m]).claims({ ids: [m.id] }))).toMatchObject({ extra: { reason: "would_fail", id: m.id } });
  });
});
