import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { syntheticAddress } from "@rome-protocol/sdk";
import { decodeFunctionData, toFunctionSelector, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import type { AggkitReads, BridgeLeaf, ClaimProof } from "../src/aggkit/client.js";
import { createClaimService } from "../src/api/claim.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { createTransferStore } from "../src/transfers/store.js";
import type { Transfer, TransferStatus } from "../src/transfers/types.js";
import { CLAIM_MESSAGE, workerBridgeAbi } from "../src/worker/abis.js";
import { ETH_BRIDGE, FEE_RECIPIENT, RECEIVE_ENV, REGISTRY_AGGLAYER, ROME_BRIDGE, WSOL, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";
import { HELPER_ADDRESS, helperAbi } from "../src/routes/abis.js";
import { RECEIVE_WORST_WIRE_BYTES } from "../src/routes/receive.js";
import { decode, emptyWorld, fakeReads, SOLANA_ROME_ADDRESS, SOLANA_WALLET, type World } from "./routes-helpers.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";

// A real transfer of 2026-10-30 (Rome deposit count 2, to Ethereum Sepolia) and the input of the claim that finished it.
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/claim-asset-2026-10-30.json", import.meta.url), "utf8")) as { input: Hex };
const claim = decodeFunctionData({ abi: workerBridgeAbi, data: FIXTURE.input });
const [proofLocal, proofRollup, globalIndex, mainnetExitRoot, rollupExitRoot, originNetwork, originAddress, destinationNetwork, destinationAddress, amount, metadata] = claim.args as unknown as [
  string[], string[], bigint, string, string, number, string, number, string, bigint, string,
];
const DEPOSIT = 2;
const INDEX = 31;

/** The bridge service of the recorded deposit, answering what it answered then. */
function recordedService(over: Partial<AggkitReads> = {}) {
  const leaf: BridgeLeaf = {
    depositCount: DEPOSIT, txHash: "0x01", blockTimestamp: 1, blockFinalized: true, leafType: 0, globalIndex, originNetwork, originAddress, destinationNetwork, destinationAddress, amount, metadata,
  };
  const proof: ClaimProof = { proofLocal, proofRollup, mainnetExitRoot, rollupExitRoot };
  const base = {
    bridge: vi.fn(async (): Promise<BridgeLeaf | undefined> => leaf),
    l1InfoTreeIndex: vi.fn(async (): Promise<number | undefined> => INDEX),
    injectedLeaf: vi.fn(async (q: { networkId: number; leafIndex: number }) => ({ index: q.networkId === 0 ? q.leafIndex : q.leafIndex + 2, blockNumber: 1, timestamp: 1, injectedAt: undefined })),
    claimProof: vi.fn(async (): Promise<ClaimProof | undefined> => proof),
    settlements: vi.fn(async () => []),
  };
  return { svc: { ...base, ...over } as typeof base, leaf };
}

describe.skipIf(!haveServices)("GET /v1/transfers/:id/claim", () => {
  const db = useTestDb();
  const setup = async (o: { world?: Partial<World>; svc?: Partial<AggkitReads>; env?: Record<string, string>; registry?: ReturnType<typeof fakeRegistry>; transferLimit?: { max: number; windowMs: number; now?: () => number } } = {}) => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    const chain = fakeReads({ ...emptyWorld(), ...o.world });
    const { svc, leaf } = recordedService(o.svc);
    const api = makeApi({ store, reads: chain.reads, readsFor: () => svc, warmRoutes: true, ...(o.env && { env: o.env }), ...(o.registry && { registry: o.registry }), ...(o.transferLimit && { transferLimit: o.transferLimit }) });
    let n = 90_000 + Math.floor(Math.random() * 1_000_000);
    /** The recorded transfer, or any row, moved to `status`. */
    const add = async (status: TransferStatus, over: Parameters<typeof newTransfer>[0] = {}) => {
      const { transfer } = await store.insert(newTransfer({
        direction: "out", originNetwork, destinationNetwork, depositCount: ++n, userAddress: "0x00000000000000000000000000000000000000c1", recipientAddress: destinationAddress,
        tokenOriginNetwork: originNetwork, tokenAddress: originAddress, amount: amount.toString(), ...over,
      }));
      if (status !== "sent") await store.advance(transfer.id, status);
      return transfer.id;
    };
    return { ...api, svc, leaf, chain, add, store };
  };

  it("ready_to_claim: one claim step whose calldata is byte-identical to the claim a real transfer made", async () => {
    // Both switches off: a claim finishes a transfer the person already started.
    const t = await setup({ env: { AGGLAYER_OUTBOUND_ENABLED: "false", AGGLAYER_INBOUND_ENABLED: "false" } });
    const id = await t.add("ready_to_claim", { depositCount: DEPOSIT });
    const { status, body } = await t.get(`/v1/transfers/${id}/claim`);
    expect(status).toBe(200);
    expect(body.transfer).toMatchObject({ id, status: "ready_to_claim", destination: { networkId: 0, name: "Ethereum Sepolia" } });
    expect(body.steps).toHaveLength(1);
    expect(body.steps[0]).toMatchObject({
      id: "claim", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: ETH_BRIDGE, value: "0", label: "Claim on Ethereum Sepolia", oneTime: false,
    });
    expect(body.steps[0].data).toBe(FIXTURE.input.toLowerCase());
    // The proof flow of the e2e claim: an Ethereum destination (network 0) answers at the index it was given, so the proof is asked at the deposit's own index.
    expect(t.svc.injectedLeaf).toHaveBeenCalledWith({ networkId: 0, leafIndex: INDEX });
    expect(t.svc.claimProof).toHaveBeenCalledWith({ networkId: originNetwork, leafIndex: INDEX, depositCount: DEPOSIT });
    expect(t.chain.calls.find((c) => c.fn === "isClaimed")).toMatchObject({ networkId: 0, to: ETH_BRIDGE, args: [DEPOSIT, originNetwork] });
  });

  it("a second request for the same transfer makes no bridge service call; the claim check on the chain stays live", async () => {
    const t = await setup();
    const id = await t.add("ready_to_claim", { depositCount: DEPOSIT });
    const first = await t.get(`/v1/transfers/${id}/claim`);
    const calls = () => [t.svc.bridge, t.svc.l1InfoTreeIndex, t.svc.injectedLeaf, t.svc.claimProof].map((f) => f.mock.calls.length);
    const after = calls();
    expect(after.every((n) => n > 0)).toBe(true);
    const second = await t.get(`/v1/transfers/${id}/claim`);
    expect(second.body.steps).toEqual(first.body.steps);
    expect(calls()).toEqual(after);
    // Two live claim checks (one for each request), and one read for the transfer's own status, kept for a few seconds so the second request makes none.
    expect(t.chain.calls.filter((c) => c.fn === "isClaimed")).toHaveLength(3);
  });

  it("a proof that is not ready is not kept: the next request asks again", async () => {
    const t = await setup();
    const id = await t.add("ready_to_claim");
    t.svc.l1InfoTreeIndex.mockResolvedValueOnce(undefined);
    expect((await t.get(`/v1/transfers/${id}/claim`)).body.error).toBe("proof_not_ready");
    expect((await t.get(`/v1/transfers/${id}/claim`)).status).toBe(200);
  });

  it("a message leaf is claimed with claimMessage", async () => {
    const t = await setup();
    t.svc.bridge.mockResolvedValue({ ...t.leaf, leafType: 1 });
    const { body } = await t.get(`/v1/transfers/${await t.add("ready_to_claim")}/claim`);
    expect(body.steps[0].data.slice(0, 10)).toBe(toFunctionSelector(CLAIM_MESSAGE));
  });

  it("already claimed on the chain: no steps, and it says so", async () => {
    const t = await setup({ world: { claimedOnChain: true } });
    const { status, body } = await t.get(`/v1/transfers/${await t.add("ready_to_claim")}/claim`);
    expect([status, body.steps, body.message]).toEqual([200, [], "This transfer was already claimed on Ethereum Sepolia."]);
    expect(t.svc.bridge).not.toHaveBeenCalled();
  });

  it("ready_to_claim on a chain whose bridge is not known: 409 not_claimable, with the code and fields the page words (the text is for Details)", async () => {
    const t = await setup();
    // Network 11 has no bridge address in the config and is neither Rome nor Ethereum.
    const id = await t.add("ready_to_claim", { destinationNetwork: 11 });
    const { status, body } = await t.get(`/v1/transfers/${id}/claim`);
    expect([status, body.error, body.message]).toEqual([409, "not_claimable", "Claims on No Service Chain are not available right now. Try again shortly."]);
    // Not a pause: the chain's settings are not loaded, so the page says Solgate is starting, not that the step is paused.
    expect(body.reason).toBe("not_loaded");
  });

  it("claimed for a Solana receiver whose token is not in the account: 409 not_in_account, and the screen shows this text word for word", async () => {
    // The bridge answers the zero address for this origin token: nothing was minted for the receiver on Rome.
    const t = await setup();
    const id = await t.add("claimed", {
      direction: "in", originNetwork: 9, destinationNetwork: 7, userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS, tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000e1", amount: "1000", toSolanaWallet: true,
    });
    const { status, body } = await t.get(`/v1/transfers/${id}/claim?solanaWallet=${SOLANA_WALLET}`);
    expect([status, body.error, body.message]).toEqual([409, "not_in_account", "There are no tokens ready to move to your wallet."]);
  });

  it("a proof the service cannot give yet is 409 proof_not_ready; a service that is down is 503", async () => {
    const t = await setup();
    const id = await t.add("ready_to_claim");
    t.svc.l1InfoTreeIndex.mockResolvedValueOnce(undefined);
    expect((await t.get(`/v1/transfers/${id}/claim`)).body.error).toBe("proof_not_ready");
    t.svc.claimProof.mockRejectedValueOnce(new Error("bridge service unreachable"));
    expect((await t.get(`/v1/transfers/${id}/claim`)).status).toBe(503);
  });

  it("claimed for a Solana receiver: the move-to-wallet steps for that token, amount and wallet, the same ones the route builds", async () => {
    const t = await setup({ world: { held: 5_000n, tokenAccountExists: false } });
    const id = await t.add("claimed", {
      direction: "in", originNetwork: 9, destinationNetwork: 7, userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS, tokenOriginNetwork: 7, tokenAddress: WSOL_WRAPPER, amount: "1000", toSolanaWallet: true,
    });
    const { status, body } = await t.get(`/v1/transfers/${id}/claim?solanaWallet=${SOLANA_WALLET}`);
    expect(status).toBe(200);
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["create-token-account", "move-to-wallet"]);
    expect(body.steps[1]).toMatchObject({ kind: "rome-call-from-solana", relayOnRefusal: false });
    expect(body.steps).toEqual((await t.get(`/v1/route?kind=move-to-wallet&solanaWallet=${SOLANA_WALLET}&token=${WSOL_WRAPPER}&amount=1000`)).body.steps);
    // The wallet is named by the person and must be the receiver the row holds.
    for (const q of ["", `?solanaWallet=${Keypair.generate().publicKey.toBase58()}`, "?solanaWallet=nope"]) {
      const res = await t.get(`/v1/transfers/${id}/claim${q}`);
      expect([q, res.status, res.body.error]).toEqual([q, 400, "bad_wallet"]);
    }
    expect(syntheticAddress(SOLANA_WALLET).toLowerCase()).toBe(SOLANA_ROME_ADDRESS);
  });

  it("ready_to_claim for a Solana receiver whose claim the chain already holds: no Move until the worker has recorded it as claimed (the account may hold other tokens of the same kind)", async () => {
    const t = await setup({ world: { claimedOnChain: true, held: 5_000n } });
    const row = Object.fromEntries([["direction", "in"], ["originNetwork", 9], ["destinationNetwork", 7], ["userAddress", SOLANA_ROME_ADDRESS], ["recipientAddress", SOLANA_ROME_ADDRESS], ["tokenOriginNetwork", 7], ["tokenAddress", WSOL_WRAPPER], ["amount", "1000"], ["toSolanaWallet", true]]);
    const id = await t.add("ready_to_claim", row);
    const { status, body } = await t.get(`/v1/transfers/${id}/claim?solanaWallet=${SOLANA_WALLET}`);
    expect([status, body.steps, body.state, body.message]).toEqual([200, [], "recording", "In your wallet."]);
  });

  it("any other status is 409 not_claimable, a Solana receiver's claim included until it is claimed", async () => {
    const t = await setup();
    const cases: [TransferStatus, boolean][] = [["sent", false], ["certified", false], ["settled", false], ["claimed", false], ["received", false], ["received", true], ["settled", true]];
    for (const [status, solana] of cases) {
      const res = await t.get(`/v1/transfers/${await t.add(status, { toSolanaWallet: solana, userAddress: solana ? SOLANA_ROME_ADDRESS : "0x00000000000000000000000000000000000000c1" })}/claim?solanaWallet=${SOLANA_WALLET}`);
      expect([status, solana, res.status, res.body.error]).toEqual([status, solana, 409, "not_claimable"]);
      expect(typeof res.body.message).toBe("string");
    }
  });

  it("an unknown id is 404, a malformed one too", async () => {
    const t = await setup();
    for (const id of ["00000000-0000-4000-8000-0000000000ff", "nope"]) {
      const res = await t.get(`/v1/transfers/${id}/claim`);
      expect([id, res.status, res.body.error]).toEqual([id, 404, "not_found"]);
    }
  });

  it("is rate-limited per client address, apart from the sends", async () => {
    let clock = 0;
    const t = await setup({ transferLimit: { max: 2, windowMs: 1000, now: () => clock } });
    const id = await t.add("sent");
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.get(`/v1/transfers/${id}/claim`)).status);
    expect(statuses).toEqual([409, 409, 429]);
    expect((await t.post("/v1/transfers", { networkId: 7, txHash: `0x${"1".repeat(64)}` })).status).not.toBe(429);
    clock = 1500;
    expect((await t.get(`/v1/transfers/${id}/claim`)).status).toBe(409);
  });
});

describe("the move to the wallet when Rome's bridge is not known", () => {
  // Rome's bridge always comes from the registry's facts, so no API setup can leave it unknown: the service is built over a lookup that does not know it.
  it("409 not_claimable, with the code and fields the page words (the text is for Details)", async () => {
    const claims = createClaimService({
      cache: {} as never, romeNetworkId: 7, chains: {} as never, readsFor: () => undefined, read: (async () => { throw new Error("no read expected"); }) as never, route: (async () => { throw new Error("no route expected"); }) as never,
      bridgeAddress: async () => null,
    });
    const t = { status: "claimed", toSolanaWallet: true, userAddress: SOLANA_ROME_ADDRESS, depositCount: 1, originNetwork: 9, destinationNetwork: 7, tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000e1", amount: "1000" } as unknown as Transfer;
    await expect(claims.steps(t, SOLANA_WALLET)).rejects.toMatchObject({ status: 409, code: "not_claimable", message: "Moving tokens to your Solana wallet is not available right now. Try again shortly.", extra: { reason: "not_loaded", step: "Moving tokens to your wallet", chain: "Network 7" } });
  });
});

// Receive: the claim and the move in one v1 transaction the Solana wallet signs, behind AGGLAYER_RECEIVE.
describe.skipIf(!haveServices)("GET /v1/transfers/:id/claim with Receive on", () => {
  const db = useTestDb();
  const RECEIVE = RECEIVE_ENV;
  const WITH_FEE = { env: { ...RECEIVE, AGGLAYER_FEE_LAMPORTS: "200000" }, registry: fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, feeRecipient: FEE_RECIPIENT } }) };
  const setup = async (o: { world?: Partial<World>; svc?: Partial<AggkitReads>; env?: Record<string, string>; registry?: ReturnType<typeof fakeRegistry> } = {}) => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    const chain = fakeReads({ ...emptyWorld(), ...o.world });
    const { svc, leaf } = recordedService(o.svc);
    const api = makeApi({ store, reads: chain.reads, solanaReads: chain.solana.reads, readsFor: () => svc, warmRoutes: true, env: o.env ?? RECEIVE, ...(o.registry && { registry: o.registry }) });
    let n = 190_000 + Math.floor(Math.random() * 1_000_000);
    /** A deposit to Rome for the Solana wallet (Rome's own roSOL, so the token is on the list), moved to `status`. */
    const add = async (status: TransferStatus, over: Parameters<typeof newTransfer>[0] = {}) => {
      const { transfer } = await store.insert(newTransfer({
        direction: "in", originNetwork: 0, destinationNetwork: 7, depositCount: ++n, userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS,
        tokenOriginNetwork: 7, tokenAddress: WSOL_WRAPPER, amount: "1000", toSolanaWallet: true, ...over,
      }));
      if (status !== "sent") await store.advance(transfer.id, status);
      return transfer.id;
    };
    return { ...api, svc, leaf, chain, add, store };
  };
  const receiveUrl = (id: string) => `/v1/transfers/${id}/claim?solanaWallet=${SOLANA_WALLET}`;
  type Part = { op: string; role?: string; to?: string; data?: string; accounts?: unknown; feeFields?: unknown };

  it("a Solana receiver at ready_to_claim gets ONE step: the wallet's token account if missing, the claim, the move", async () => {
    const t = await setup({ world: { tokenAccountExists: false } });
    const { status: code, body } = await t.get(receiveUrl(await t.add("ready_to_claim")));
    expect(code).toBe(200);
    expect(body.steps).toHaveLength(1);
    expect(body.steps[0]).toMatchObject({ id: "receive", kind: "solana-receive", label: "Claim roSOL on Solana", chain: "Solana" });
    expect(body.steps[0].receive.parts.map((p: Part) => p.op === "rome-call" ? p.role : p.op)).toEqual(["create-token-account", "claim", "move"]);
  });

  it("Receive is served only at ready_to_claim, as the page offers it: a Solana receiver at settled is 409 not_claimable, with nothing built and nothing read of the chain's claim", async () => {
    for (const account of [{ claimedOnChain: false }, { claimedOnChain: true, held: 6_000n }]) {
      const t = await setup({ world: account });
      const { status, body } = await t.get(receiveUrl(await t.add("settled")));
      expect([account.claimedOnChain, status, body.error]).toEqual([account.claimedOnChain, 409, "not_claimable"]);
      expect(body.steps).toBeUndefined();
      expect(t.svc.bridge).not.toHaveBeenCalled();
    }
  });

  it("the claim is the claim the bridge service's proof makes (byte for byte), to Rome's bridge; the move is transfer_spl_to_signer of the transfer's amount", async () => {
    const t = await setup({ world: { tokenAccountExists: true } });
    const { body } = await t.get(receiveUrl(await t.add("ready_to_claim")));
    const [claim, move] = body.steps[0].receive.parts as Part[];
    expect(claim).toMatchObject({ role: "claim", to: ROME_BRIDGE, data: FIXTURE.input.toLowerCase(), accounts: "emulate", feeFields: "proxy" });
    expect(move).toMatchObject({ role: "move", to: HELPER_ADDRESS });
    expect(decode(helperAbi, move!.data as Hex)).toMatchObject({ functionName: "transfer_spl_to_signer", args: [1000n, expect.any(String)] });
    expect(body.steps[0].receive.parts).toHaveLength(2);
    expect(body.steps[0].receive.limits).toMatchObject({ maxWireBytes: 4096, maxAccounts: 64, wireBytesAtMost: RECEIVE_WORST_WIRE_BYTES });
    // the proof flow is the worker's: asked at Rome's own network (7)
    expect(t.svc.injectedLeaf).toHaveBeenCalledWith({ networkId: 7, leafIndex: INDEX });
    // the move comes with its complete list (11 accounts, the wallet the one signer), the token's mint among them
    const list = (move as { accounts: { pubkey: string; isSigner: boolean }[] }).accounts;
    expect(list).toHaveLength(11);
    expect(list.filter((a) => a.isSigner).map((a) => a.pubkey)).toEqual([SOLANA_WALLET]);
    expect(list.map((a) => a.pubkey)).toContain(WSOL);
  });

  it("carries the two-approval fallback beside it: the claim, the token account if missing, the move, with no fee", async () => {
    const t = await setup({ world: { tokenAccountExists: false }, ...WITH_FEE });
    const { body } = await t.get(receiveUrl(await t.add("ready_to_claim")));
    expect(body.fallback.map((s: { id: string }) => s.id)).toEqual(["claim", "create-token-account", "move-to-wallet"]);
    expect(body.fallback.some((s: { fee?: unknown }) => s.fee)).toBe(false);
    expect(body.steps[0].fee).toEqual({ lamports: "200000", recipient: FEE_RECIPIENT });
  });

  it("with the fee off the step has no fee", async () => {
    const t = await setup();
    const { body } = await t.get(receiveUrl(await t.add("ready_to_claim")));
    expect("fee" in body.steps[0]).toBe(false);
  });

  it("a claim too big for one transaction is two approvals: the claim, then the token account, the move and the fee", async () => {
    const t = await setup({ world: { tokenAccountExists: false }, ...WITH_FEE });
    // 288 bytes of metadata: two 32-byte words more than the measured worst case fits
    t.svc.bridge.mockResolvedValue({ ...t.leaf, metadata: `0x${"ab".repeat(288)}` });
    const { body } = await t.get(receiveUrl(await t.add("ready_to_claim")));
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["claim", "receive"]);
    expect(body.steps[0].kind).toBe("rome-call-from-solana");
    expect(body.steps[1].receive.parts.map((p: Part) => p.op === "rome-call" ? p.role : p.op)).toEqual(["create-token-account", "move"]);
    expect(body.steps[1].fee).toEqual({ lamports: "200000", recipient: FEE_RECIPIENT });
    expect(body.steps[0].fee).toBeUndefined();
  });

  it("the row holds only the wallet's Rome address: the call names the wallet and it must be the receiver (400 bad_wallet)", async () => {
    const t = await setup();
    const id = await t.add("ready_to_claim");
    for (const q of ["", `?solanaWallet=${Keypair.generate().publicKey.toBase58()}`, "?solanaWallet=nope"]) {
      const res = await t.get(`/v1/transfers/${id}/claim${q}`);
      expect([q, res.status, res.body.error]).toEqual([q, 400, "bad_wallet"]);
    }
  });

  it("already claimed on Rome (by someone else, or an earlier Receive, from any page) while the record is below claimed: no Move, whatever the account holds, and nothing is built", async () => {
    for (const account of [{ held: 0n }, { held: 1_000n }, { held: 5_000n }]) {
      const t = await setup({ world: { claimedOnChain: true, ...account } });
      const { status: code, body } = await t.get(receiveUrl(await t.add("ready_to_claim")));
      expect([account.held, code, body.steps, body.state, body.message]).toEqual([account.held, 200, [], "recording", "In your wallet."]);
      expect(t.svc.bridge).not.toHaveBeenCalled();
    }
  });

  it("the worker's claimed row is what offers the Move: the account holds the amount, so the move for what it holds", async () => {
    const t = await setup({ world: { claimedOnChain: true, held: 5_000n, tokenAccountExists: false } });
    const { status, body } = await t.get(receiveUrl(await t.add("claimed")));
    expect(status).toBe(200);
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["create-token-account", "move-to-wallet"]);
  });

  it("the worker's claimed row of a Solana receiver with nothing left in the account says the same, with Receive on or off", async () => {
    for (const env of [RECEIVE, {}]) {
      const t = await setup({ env, world: { held: 0n } });
      const { status, body } = await t.get(receiveUrl(await t.add("claimed")));
      expect([JSON.stringify(env), status, body.steps, body.message]).toEqual([JSON.stringify(env), 200, [], "This transfer is already in your wallet."]);
    }
  });

  it("a part of the amount in the account is a real shortfall: 409 not_in_account, the amount in the token's units", async () => {
    const t = await setup({ world: { claimedOnChain: true, held: 10n } });
    const { status, body } = await t.get(receiveUrl(await t.add("claimed")));
    expect([status, body.error]).toEqual([409, "not_in_account"]);
    expect(body.message).toMatch(/^Only [\d.]+ \S+ is in your account to move\.$/);
    expect(body.message).not.toMatch(/Only 10 /);
  });

  it("a token Rome has not set up is 409 token_not_set_up: nothing is built, and the deposit waits in the bridge", async () => {
    const t = await setup();
    const id = await t.add("ready_to_claim", { tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000e9" });
    const { status, body } = await t.get(receiveUrl(id));
    expect([status, body.error]).toEqual([409, "token_not_set_up"]);
    expect(body.message).toBe("This token is not set up here yet, so it cannot be claimed yet. It waits safely in the bridge.");
  });

  it("a proof that is not ready is 409 proof_not_ready", async () => {
    const t = await setup();
    t.svc.l1InfoTreeIndex.mockResolvedValueOnce(undefined);
    expect((await t.get(receiveUrl(await t.add("ready_to_claim")))).body.error).toBe("proof_not_ready");
  });

  it("an EVM receiver claims from its own wallet and pays Rome gas: the claim step on Rome, with no fee, whatever the fee is", async () => {
    const t = await setup(WITH_FEE);
    const id = await t.add("settled", { userAddress: "0x00000000000000000000000000000000000000c1", recipientAddress: "0x00000000000000000000000000000000000000c1", toSolanaWallet: false });
    const { status, body } = await t.get(`/v1/transfers/${id}/claim`);
    expect(status).toBe(200);
    expect(body.steps).toHaveLength(1);
    expect(body.steps[0]).toMatchObject({ id: "claim", kind: "evm-tx", chain: "Rome Hadrian", networkId: 7, to: ROME_BRIDGE });
    expect("fee" in body.steps[0]).toBe(false);
    expect(body.fallback).toBeUndefined();
  });

  it("a transfer to another chain is what it was: the claim there, with nothing of Receive in it", async () => {
    const t = await setup(WITH_FEE);
    const id = await t.add("ready_to_claim", { direction: "out", originNetwork: 7, destinationNetwork: 0, userAddress: "0x00000000000000000000000000000000000000c1", recipientAddress: "0x00000000000000000000000000000000000000c1", toSolanaWallet: false });
    const { body } = await t.get(`/v1/transfers/${id}/claim`);
    expect(body.steps[0]).toMatchObject({ id: "claim", kind: "evm-tx", networkId: 0 });
    expect("fee" in body.steps[0]).toBe(false);
    expect(body.fallback).toBeUndefined();
  });

  it("other statuses are still 409 not_claimable: nothing to receive before the deposit is settled, and nothing after it is received", async () => {
    const t = await setup();
    for (const status of ["sent", "certified", "received"] as const) {
      const res = await t.get(receiveUrl(await t.add(status)));
      expect([status, res.status, res.body.error]).toEqual([status, 409, "not_claimable"]);
    }
  });
});

describe.skipIf(!haveServices)("GET /v1/transfers/:id/claim with Receive off (nothing changes from today)", () => {
  const db = useTestDb();
  it("a Solana receiver's settled transfer is 409 not_claimable, the worker claims it; a claimed one is the move; no fallback, no fee", async () => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    const chain = fakeReads({ ...emptyWorld(), held: 5_000n, tokenAccountExists: false });
    const { svc } = recordedService();
    const api = makeApi({ store, reads: chain.reads, solanaReads: chain.solana.reads, readsFor: () => svc, warmRoutes: true, env: { AGGLAYER_FEE_LAMPORTS: "200000" }, registry: fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, feeRecipient: FEE_RECIPIENT } }) });
    const row = (n: number) => newTransfer({ direction: "in", originNetwork: 0, destinationNetwork: 7, depositCount: 290_000 + n, userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS, tokenOriginNetwork: 7, tokenAddress: WSOL_WRAPPER, amount: "1000", toSolanaWallet: true });
    const settled = (await store.insert(row(Math.floor(Math.random() * 100_000)))).transfer;
    await store.advance(settled.id, "settled");
    const first = await api.get(`/v1/transfers/${settled.id}/claim?solanaWallet=${SOLANA_WALLET}`);
    expect([first.status, first.body.error]).toEqual([409, "not_claimable"]);
    const claimed = (await store.insert(row(200_000 + Math.floor(Math.random() * 100_000)))).transfer;
    await store.advance(claimed.id, "claimed");
    const { body } = await api.get(`/v1/transfers/${claimed.id}/claim?solanaWallet=${SOLANA_WALLET}`);
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["create-token-account", "move-to-wallet"]);
    expect(body.fallback).toBeUndefined();
    expect(body.steps.some((s: { fee?: unknown }) => s.fee)).toBe(false);
  });
});
