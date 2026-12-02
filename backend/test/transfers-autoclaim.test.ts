import { zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createTransferService } from "../src/api/transfers.js";
import { autoClaimScope } from "../src/worker/autoclaim.js";
import type { AutoClaimDepositSettings } from "../src/config.js";
import type { Transfer } from "../src/transfers/types.js";
import { ROME, transfer } from "./worker-helpers.js";

// AGGLAYER_AUTOCLAIM_DEPOSITS on a transfer row: `autoClaim: true` for exactly the deposit the worker will claim (the quote's test, worthClaiming), so the Arriving view drops its claim countdown for that row and for no other.

const EVM = "0x00000000000000000000000000000000000000c1";
const unlisted = `0x${"0".repeat(38)}da`;
/** A deposit of a token with no price row (a DAI or USDT deposit looks like this). */
const otherToken = (over: Partial<Transfer> = {}): Transfer => {
  const row = eth(over);
  row["tokenAddress"] = unlisted;
  return row;
};
const ETH = 10n ** 18n;
const chain = (networkId: number, name: string, kind: "rome" | "ethereum") => ({ networkId, name, kind, vm: "evm", nativeSymbol: null, nativeDecimals: null, etaSeconds: null, etaInSeconds: null, etaOutSeconds: null, autoClaim: null, claimOnChain: null, explorerUrl: null, chainId: null, publicRpcUrl: null });
const chains = [chain(0, "Ethereum Sepolia", "ethereum"), chain(ROME, "Rome Hadrian", "rome")];
const SETTINGS: AutoClaimDepositSettings = {
  minUsd: "2.00", prices: [{ network: 0, address: zeroAddress, usd: "3000" }], unpriced: false, unpricedMinUnits: undefined,
  maxPerHour: 10, maxPerDay: 60, maxPerRecipientPerDay: 5, maxGas: 3_000_000n, maxGasPrice: 150n * 10n ** 9n,
};
/** 0.01 ETH ($30) from Ethereum to an EVM wallet on Rome, recorded by the page. */
const eth = (over: Partial<Transfer> = {}): Transfer => transfer({ status: "settled", posted: true, recipientAddress: EVM, userAddress: EVM, amount: (ETH / 100n).toString(), ...over });

function setup(rows: Transfer[], over: { on?: boolean; settings?: AutoClaimDepositSettings; mapped?: boolean | "throws"; stop?: boolean | "throws"; inbound?: boolean; noBook?: boolean } = {}) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const mapped = vi.fn(async () => { if (over.mapped === "throws") throw new Error("node down"); return over.mapped !== false; });
  const stopped = vi.fn(async () => { if (over.stop === "throws") throw new Error("book down"); return over.stop === true; });
  const service = createTransferService({
    store: { get: async (id: string) => byId.get(id) ?? null, history: async () => ({ items: [...byId.values()], nextCursor: null }), claimablePage: async () => ({ items: [...byId.values()], nextCursor: null }), markSolanaWallet: vi.fn(), markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), insert: vi.fn(), bySourceTx: vi.fn() },
    receipts: {} as never,
    bridgeAddress: async () => "0x00000000000000000000000000000000000000b1",
    chains: { list: async () => ({ chains }), get: async (id: number) => ({ chain: chains.find((c) => c.networkId === id) }) } as never,
    coins: { coinOf: (async () => null) as never },
    tokens: { list: async () => ({ tokens: [] }), byOrigin: async (_n: number, a: string) => (a.toLowerCase() === unlisted ? { decimals: 18 } : null) } as never,
    romeNetworkId: ROME,
    switches: { outbound: true, inbound: over.inbound !== false, messages: false } as never,
    claim: { cache: { getOrLoad: async (_k: string, _ttl: number, load: () => Promise<unknown>) => load() } as never, readsFor: () => undefined, read: (async () => false) as never, route: vi.fn() as never },
    ...(over.on !== false ? { autoClaim: { settings: over.settings ?? SETTINGS, mapped, ...(over.noBook ? {} : { stopped }) } } : {}),
    rateLimit: { max: 1000, windowMs: 60_000 },
  });
  return Object.assign(service, { mapped, stopped });
}
const ID = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, "0")}`;

describe("a transfer row's autoClaim", () => {
  it("is true for ETH over the floor to an EVM wallet, at sent, certified and settled", async () => {
    for (const [i, status] of (["sent", "certified", "settled"] as const).entries()) {
      const row = eth({ id: ID(i + 1), status });
      expect(await setup([row]).get(row.id), status).toMatchObject({ autoClaim: true });
    }
  });
  it("is absent for ETH below the floor ($2.00 is 0.000666... ETH)", async () => {
    const under = eth({ amount: "666666666666666" });
    const over = eth({ id: ID(2), amount: "666666666666667" });
    const s = setup([under, over]);
    expect(await s.get(under.id)).not.toHaveProperty("autoClaim");
    expect(await s.get(over.id)).toMatchObject({ autoClaim: true });
  });
  it("is absent for DAI or any token with no price row (unpriced tokens are not auto-claimed)", async () => {
    const dai = otherToken({ amount: (10n ** 30n).toString() });
    expect(await setup([dai]).get(dai.id)).not.toHaveProperty("autoClaim");
  });
  it("is absent with the switch off, whatever the amount", async () => {
    const row = eth({ amount: (10n ** 21n).toString() });
    expect(await setup([row], { on: false }).get(row.id)).not.toHaveProperty("autoClaim");
  });
  it("is absent for a Solana wallet's deposit, another chain's, a message, an outbound row, and a row the page did not post", async () => {
    const rows = [
      eth({ id: ID(1), toSolanaWallet: true }),
      eth({ id: ID(2), originNetwork: 9, tokenOriginNetwork: 9 }),
      eth({ id: ID(3), leafType: 1 }),
      eth({ id: ID(4), direction: "out", originNetwork: ROME, destinationNetwork: 0 }),
      eth({ id: ID(5), posted: false }),
    ];
    const s = setup(rows);
    for (const r of rows) expect(await s.get(r.id), r.id).not.toHaveProperty("autoClaim");
  });
  it("is absent once the row is Ready to claim or later (the person claims), for a stopped token, an unmapped token and a read that fails", async () => {
    for (const status of ["ready_to_claim", "claimed", "received"] as const) {
      const row = eth({ status });
      expect(await setup([row]).get(row.id), status).not.toHaveProperty("autoClaim");
    }
    const row = eth();
    expect(await setup([row], { stop: true }).get(row.id)).not.toHaveProperty("autoClaim");
    expect(await setup([row], { mapped: false }).get(row.id)).not.toHaveProperty("autoClaim");
    expect(await setup([row], { mapped: "throws" }).get(row.id)).not.toHaveProperty("autoClaim");
  });
  it("a list marks each row by itself", async () => {
    const a = eth({ id: ID(1) });
    const b = otherToken({ id: ID(2) });
    const { items } = await setup([a, b]).list(EVM, undefined);
    expect(items.find((x) => x.id === a.id)).toMatchObject({ autoClaim: true });
    expect(items.find((x) => x.id === b.id)).not.toHaveProperty("autoClaim");
  });
  it("a stop read that fails marks nothing: the row keeps its countdown (the worker leaves it to its person too)", async () => {
    const row = eth();
    expect(await setup([row], { stop: "throws" }).get(row.id)).not.toHaveProperty("autoClaim");
    expect(await setup([row], { stop: false }).get(row.id)).toMatchObject({ autoClaim: true });
  });
  it("with no book to ask, nothing is stopped: the row is marked", async () => {
    const row = eth();
    expect(await setup([row], { noBook: true }).get(row.id)).toMatchObject({ autoClaim: true });
  });
  it("is absent with the In switch off: the worker claims nothing then", async () => {
    const row = eth();
    expect(await setup([row], { inbound: false }).get(row.id)).not.toHaveProperty("autoClaim");
  });
  it("asks no chain about a row the worker would never take: only rows in its scope, before Ready to claim, reach the mapping read", async () => {
    const rows = [
      eth({ id: ID(1), toSolanaWallet: true }), eth({ id: ID(2), originNetwork: 9, tokenOriginNetwork: 9 }), eth({ id: ID(3), leafType: 1 }), eth({ id: ID(4), posted: false }),
      eth({ id: ID(5), status: "ready_to_claim" }), eth({ id: ID(6), status: "claimed" }), eth({ id: ID(7), direction: "out", originNetwork: ROME, destinationNetwork: 0 }),
    ];
    const s = setup(rows);
    await s.list(EVM, undefined);
    expect(s.mapped).not.toHaveBeenCalled();
    expect(s.stopped).not.toHaveBeenCalled();
    const one = setup([eth({ id: ID(8) })]);
    await one.get(ID(8));
    expect(one.mapped).toHaveBeenCalledTimes(1);
  });
});

describe("autoClaimScope, the worker's own test the API asks", () => {
  const row = (over: Partial<Transfer> = {}) => eth(over);
  it("passes a token deposit from Ethereum to an EVM wallet on Rome that the page posted", () => {
    expect(autoClaimScope(row(), ROME)).toBeNull();
  });
  it("names why a row is not the worker's", () => {
    expect(autoClaimScope(row({ leafType: 1 }), ROME)).toBe("out_of_scope");
    expect(autoClaimScope(row({ originNetwork: 9 }), ROME)).toBe("out_of_scope");
    expect(autoClaimScope(row({ destinationNetwork: 0 }), ROME)).toBe("out_of_scope");
    expect(autoClaimScope(row({ toSolanaWallet: true }), ROME)).toBe("solana_wallet");
    expect(autoClaimScope(row({ posted: false }), ROME)).toBe("recorder_only");
  });
});
