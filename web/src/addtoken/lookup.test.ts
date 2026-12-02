import { describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { NotAToken } from "../newscreens/origin";
import { CLOSED, type SetupAnswer } from "../setup/api";
import { lookupAddress, type LookupDeps } from "./lookup";

const chain = (networkId: number, name: string, kind: ChainView["kind"]): ChainView => ({ networkId, name, kind, nativeSymbol: null, etaSeconds: null, autoClaim: null, chainId: networkId });
const alpha = chain(7, "Rome Alpha", "rome");
const beta = chain(8, "Rome Beta", "rome");
const sepolia = chain(0, "Ethereum Sepolia", "ethereum");
const bokuto = chain(9, "Katana Bokuto", "agglayer");
const ADDR = `0x${"77".repeat(20)}`;
const COPY = `0x${"c0".repeat(20)}`;
const ORIGIN = { network: 0, token: ADDR };

const token = (net: number, address = COPY, over: Partial<Extract<SetupAnswer, { open: true }>> = {}): SetupAnswer => ({ open: true, wallet: "evm", factory: "0xf", state: "eligible", steps: [], costsAre: "", romeNetwork: net, romeToken: address, origin: ORIGIN, meta: { name: "Chainlink", symbol: "LINK", decimals: 18 }, ...over });
const notAToken = (net: number): SetupAnswer => ({ open: true, wallet: "evm", factory: "0xf", state: "not_eligible", steps: [], costsAre: "", romeNetwork: net, romeToken: ADDR, reason: "not_a_token" });

function deps(over: Partial<LookupDeps> = {}): LookupDeps & { steps: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn>; origin: ReturnType<typeof vi.fn>; copies: ReturnType<typeof vi.fn> } {
  const d = {
    romes: [alpha], others: [sepolia, bokuto], lane: "evm" as const, from: null,
    steps: vi.fn(async (q: { network: number }) => notAToken(q.network)),
    info: vi.fn(async () => { throw new NotAToken("none"); }),
    origin: vi.fn(async (network: number, address: string) => ({ network, token: address })),
    copies: vi.fn(async () => ({ originNetwork: 0, originToken: ADDR, copies: [] })),
    ...over,
  };
  return d as never;
}

describe("a pasted 0x address: the Rome copy, or the token's own address on its home chain", () => {
  it("is the token on a Rome chain when that chain's steps say it is one: no other read is made", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => token(q.network, ADDR)) });
    const r = await lookupAddress(ADDR, d);
    expect(r).toEqual({ kind: "found", rome: [{ networkId: 7, address: ADDR, symbol: "LINK", name: "Chainlink", originNetwork: 0 }], notYet: [] });
    expect(d.info).not.toHaveBeenCalled();
    expect(d.copies).not.toHaveBeenCalled();
  });
  it("asks the steps of every Rome chain for the connected wallet's kind, and gives one row for each chain that has the token", async () => {
    const d = deps({ romes: [alpha, beta], lane: "solana", steps: vi.fn(async (q: { network: number }) => (q.network === 7 ? token(7, ADDR, { wallet: "solana" }) : token(8, ADDR, { wallet: "solana", meta: { name: "Chainlink", symbol: "LINK", decimals: 18 } }))) });
    const r = await lookupAddress(ADDR, d);
    expect(d.steps.mock.calls.map((c) => [c[0].network, c[0].token, c[0].wallet])).toEqual([[7, ADDR.toLowerCase(), "solana"], [8, ADDR.toLowerCase(), "solana"]]);
    expect(r.kind === "found" && r.rome.map((x) => x.networkId)).toEqual([7, 8]);
  });
  it("is not a token on a Rome chain when the steps say not a token there, and then asks each other chain what the address is", async () => {
    const d = deps();
    await lookupAddress(ADDR, d);
    expect(d.info.mock.calls.map((c) => c[0])).toEqual([0, 9]);
  });
  it("finds the Rome copy of a token pasted by its address on its home chain, read by where it was born", async () => {
    const d = deps({
      info: vi.fn(async (net: number) => { if (net === 0) return { name: "Chainlink", symbol: "LINK", decimals: 18 }; throw new NotAToken("none"); }),
      copies: vi.fn(async () => ({ originNetwork: 0, originToken: ADDR, copies: [{ romeNetworkId: 7, address: COPY, state: "eligible" as const }] })),
    });
    const r = await lookupAddress(ADDR, d);
    expect(d.copies).toHaveBeenCalledWith({ network: 0, token: ADDR });
    expect(r).toEqual({ kind: "found", rome: [{ networkId: 7, address: COPY, symbol: "LINK", name: "Chainlink", originNetwork: 0 }], notYet: [] });
  });
  it("leaves out a copy on a chain that is not a Rome chain of the list", async () => {
    const d = deps({
      info: vi.fn(async (net: number) => { if (net === 0) return { name: "Chainlink", symbol: "LINK", decimals: 18 }; throw new NotAToken("none"); }),
      copies: vi.fn(async () => ({ originNetwork: 0, originToken: ADDR, copies: [{ romeNetworkId: 99, address: COPY, state: "eligible" as const }] })),
    });
    const r = await lookupAddress(ADDR, d);
    expect(r.kind === "found" && r.rome).toEqual([]);
    expect(r.kind === "found" && r.notYet).toHaveLength(1);
  });
  it("is Not yet on Rome when the token is on its home chain and no Rome chain has a copy: with what the chain says of it and where it was born", async () => {
    const d = deps({ info: vi.fn(async (net: number) => { if (net === 0) return { name: "Chainlink", symbol: "LINK", decimals: 18 }; throw new NotAToken("none"); }) });
    const r = await lookupAddress(ADDR, d);
    expect(r).toEqual({ kind: "found", rome: [], notYet: [{ found: { address: ADDR, name: "Chainlink", symbol: "LINK", decimals: 18, balance: null }, chain: sepolia, origin: { network: 0, token: ADDR } }] });
  });
  it("gives one row for each chain that answers, with its chain", async () => {
    const d = deps({ info: vi.fn(async () => ({ name: "Chainlink", symbol: "LINK", decimals: 18 })) });
    const r = await lookupAddress(ADDR, d);
    expect(r.kind === "found" && r.notYet.map((x) => x.chain.networkId)).toEqual([0, 9]);
  });
  it("is no token when no chain has one at the address", async () => {
    expect(await lookupAddress(ADDR, deps())).toEqual({ kind: "none" });
  });
  it("is a failed check, never no token, when the API could not be asked", async () => {
    expect(await lookupAddress(ADDR, deps({ steps: vi.fn(async () => { throw new Error("down"); }), info: vi.fn(async () => { throw new Error("down"); }) }))).toEqual({ kind: "failed" });
    expect(await lookupAddress(ADDR, deps({ info: vi.fn(async () => { throw new Error("down"); }) }))).toEqual({ kind: "failed" });
  });
  it("does not let a closed setup (the API's open: false) hide a token on its home chain", async () => {
    const d = deps({ steps: vi.fn(async () => CLOSED), info: vi.fn(async (net: number) => { if (net === 0) return { name: "Chainlink", symbol: "LINK", decimals: 18 }; throw new NotAToken("none"); }) });
    const r = await lookupAddress(ADDR, d);
    expect(r.kind === "found" && r.notYet).toHaveLength(1);
  });
  it("takes a token on a Rome chain that is not makeable (set up, owned by Rome) as found: the card says why", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => token(q.network, ADDR, { state: "set_up" })) });
    const r = await lookupAddress(ADDR, d);
    expect(r.kind === "found" && r.rome).toHaveLength(1);
  });
  it("treats a copy the index has not confirmed (state null) as a copy: the card asks the steps", async () => {
    const d = deps({
      info: vi.fn(async (net: number) => { if (net === 0) return { name: "Chainlink", symbol: "LINK", decimals: 18 }; throw new NotAToken("none"); }),
      copies: vi.fn(async () => ({ originNetwork: 0, originToken: ADDR, copies: [{ romeNetworkId: 7, address: COPY, state: null }] })),
    });
    const r = await lookupAddress(ADDR, d);
    expect(r.kind === "found" && r.rome.map((x) => x.address)).toEqual([COPY]);
  });
  it("asks the copies once for a token that two chains both show", async () => {
    const d = deps({ info: vi.fn(async () => ({ name: "Chainlink", symbol: "LINK", decimals: 18 })), origin: vi.fn(async () => ORIGIN) });
    await lookupAddress(ADDR, d);
    expect(d.copies).toHaveBeenCalledTimes(1);
  });
});
