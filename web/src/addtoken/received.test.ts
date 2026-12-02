import { describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { receivedOrigins, resolveReceived } from "./received";
import type { SetupAnswer } from "../setup/api";

const chain = (networkId: number, name: string, kind: ChainView["kind"]): ChainView => ({ networkId, name, kind, nativeSymbol: null, etaSeconds: null, autoClaim: null, chainId: networkId });
const alpha = chain(7, "Rome Alpha", "rome");
const beta = chain(8, "Rome Beta", "rome");
const sepolia = chain(0, "Ethereum Sepolia", "ethereum");
const chains = [alpha, beta, sepolia];
const o = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const into = (id: string, to: number, n: number, over: Partial<TransferView> = {}): TransferView => ({
  id, status: "claimed", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: to, name: "Rome" }, token: { symbol: `T${n}`, decimals: 18, originNetwork: 0, address: o(n) }, ...over,
});

describe("what a wallet received on a Rome chain through Solgate (its recorded transfers: not its holdings)", () => {
  it("is the tokens of the claimed or received transfers into that Rome chain, newest first, each once, by where each was born", () => {
    const list = [into("a", 7, 1), into("b", 7, 2), into("c", 7, 1), into("d", 8, 3)];
    expect(receivedOrigins(list, chains, 7).map((x) => [x.origin.token, x.symbol])).toEqual([[o(1), "T1"], [o(2), "T2"]]);
  });
  it("leaves out what is still on its way, what goes out, what goes to another kind of chain, to a Solana wallet, and a token the record does not give the origin of", () => {
    const list = [into("a", 7, 1, { status: "ready_to_claim" }), into("b", 7, 2, { direction: "out" }), into("c", 0, 3), into("d", 7, 4, { toSolanaWallet: true }), into("e", 7, 5, { token: { symbol: "X", decimals: 18 } })];
    expect(receivedOrigins(list, chains, 7)).toEqual([]);
  });
  it("is at most ten tokens", () => {
    const list = Array.from({ length: 14 }, (_, i) => into(`t${i}`, 7, i + 1));
    expect(receivedOrigins(list, chains, 7)).toHaveLength(10);
  });
  it("is nothing with no transfers or no chain list", () => {
    expect(receivedOrigins([], chains, 7)).toEqual([]);
    expect(receivedOrigins(null, chains, 7)).toEqual([]);
    expect(receivedOrigins([into("a", 7, 1)], null, 7)).toEqual([]);
  });
});

const answer = (token: string, state: "eligible" | "pending" | "set_up" | "owner_only", n: number): SetupAnswer => ({
  open: true, wallet: "evm", factory: "0xf", state, steps: [], costsAre: "", romeNetwork: 7, romeToken: token, origin: { network: 0, token: o(n) }, meta: { name: `Token ${n}`, symbol: `T${n}`, decimals: 18 },
});

describe("the received tokens that can still be made bridgeable to Solana", () => {
  it("finds each one's copy on the Rome chain, asks its steps, and keeps the ones the API says are to make (eligible or begun), named as the Rome chain names them", async () => {
    const copy = vi.fn(async (origin: { network: number; token: string }) => ({ romeNetworkId: 7, address: `0xc${origin.token.slice(-3)}`.padEnd(42, "0") }));
    const steps = vi.fn(async (q: { token: string }) => answer(q.token, q.token.includes("001") ? "eligible" : "set_up", q.token.includes("001") ? 1 : 2));
    const got = await resolveReceived([{ origin: { network: 0, token: o(1) }, symbol: "T1" }, { origin: { network: 0, token: o(2) }, symbol: "T2" }], { rome: alpha, lane: "evm", from: null, copy: copy as never, steps: steps as never, pace: (f) => f() });
    expect(got.map((t) => [t.symbol, t.name, t.romeNetworkId, t.originNetwork, t.state])).toEqual([["T1", "Token 1", 7, 0, "eligible"]]);
    expect(got[0]!.address).toBe("0xc001".padEnd(42, "0"));
  });
  it("leaves out a token with no copy yet, and one whose steps cannot be read", async () => {
    const copy = vi.fn(async (origin: { token: string }) => (origin.token === o(1) ? null : { romeNetworkId: 7, address: `0x${"a".repeat(40)}` }));
    const steps = vi.fn(async () => { throw new Error("down"); });
    expect(await resolveReceived([{ origin: { network: 0, token: o(1) }, symbol: "T1" }, { origin: { network: 0, token: o(2) }, symbol: "T2" }], { rome: alpha, lane: "evm", from: null, copy: copy as never, steps: steps as never, pace: (f) => f() })).toEqual([]);
  });
  it("asks for the Rome chain's own copy only: a copy on another Rome chain is another token", async () => {
    const copy = vi.fn(async (_o: unknown, ids: readonly number[]) => ({ romeNetworkId: ids[0]!, address: `0x${"b".repeat(40)}` }));
    await resolveReceived([{ origin: { network: 0, token: o(1) }, symbol: "T1" }], { rome: beta, lane: "evm", from: null, copy: copy as never, steps: (async () => answer("x", "eligible", 1)) as never, pace: (f) => f() });
    expect(copy.mock.calls[0]![1]).toEqual([8]);
  });
  it("keeps the order of the transfers", async () => {
    const copy = vi.fn(async (origin: { token: string }) => ({ romeNetworkId: 7, address: origin.token }));
    const steps = vi.fn(async (q: { token: string }) => answer(q.token, "eligible", Number.parseInt(q.token.slice(2), 16)));
    const got = await resolveReceived([2, 1, 3].map((n) => ({ origin: { network: 0, token: o(n) }, symbol: `T${n}` })), { rome: alpha, lane: "evm", from: null, copy: copy as never, steps: steps as never, pace: (f) => f() });
    expect(got.map((t) => t.symbol)).toEqual(["T2", "T1", "T3"]);
  });
});
