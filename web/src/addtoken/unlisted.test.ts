import { describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { NotAToken } from "../newscreens/origin";
import type { SetupAnswer } from "../setup/api";
import type { MintFacts } from "./api";
import { checkUnlisted, type UnlistedDeps } from "./unlisted";

const chain = (networkId: number, name: string, kind: ChainView["kind"]): ChainView => ({ networkId, name, kind, nativeSymbol: null, etaSeconds: null, autoClaim: null, chainId: networkId });
const alpha = chain(7, "Rome Alpha", "rome");
const beta = chain(8, "Rome Beta", "rome");
const sepolia = chain(0, "Ethereum Sepolia", "ethereum");
const ADDR = `0x${"77".repeat(20)}`;
const at = (a: string): string => a;
const MINT = "So11111111111111111111111111111111111111112";

const answer = (net: number, over: Partial<Extract<SetupAnswer, { open: true }>> = {}): SetupAnswer => ({ open: true, wallet: "evm", factory: "0xf", state: "eligible", steps: [], costsAre: "", romeNetwork: net, romeToken: ADDR, origin: { network: 0, token: at(ADDR) }, meta: { name: "Rome ETH", symbol: "wETH", decimals: 18 }, ...over });
const notAToken = (net: number): SetupAnswer => answer(net, { state: "not_eligible", reason: "not_a_token", meta: undefined, origin: undefined });
const step = { id: "begin" as const, romeGasUsdc: "0.01" };

function deps(over: Partial<UnlistedDeps> = {}): UnlistedDeps {
  return {
    romes: [alpha], others: [sepolia], lane: "evm", from: null, where: "Rome Alpha",
    steps: vi.fn(async (q: { network: number }) => answer(q.network)),
    info: vi.fn(async () => { throw new NotAToken("none"); }),
    origin: vi.fn(async (network: number, address: string) => ({ network, token: at(address) })),
    copies: vi.fn(async () => ({ originNetwork: 0, originToken: ADDR, copies: [] })),
    ...over,
  } as UnlistedDeps;
}
const evm = { kind: "evm" as const, address: ADDR };
const facts = (over: Partial<MintFacts>): MintFacts => ({ mint: MINT, status: "can_add", reason: null, addedBy: null, decimals: 9, supply: "1", mintAuthority: null, freezeAuthority: null, extensions: null, name: "Wrapped SOL", symbol: "SOL", ...over }) as MintFacts;

describe("a pasted 0x address that is not in the list", () => {
  it("an eligible token is named, with no reason, and Add a token can take it", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => answer(q.network, { steps: [step] })) });
    expect(await checkUnlisted(evm, d)).toEqual({ kind: "known", head: "Rome ETH (wETH) is not on Solgate.", line: null, href: null, canCheck: true });
  });
  it("asks the steps once for a token on a Rome chain", async () => {
    const steps = vi.fn(async (q: { network: number }) => answer(q.network, { steps: [step] }));
    await checkUnlisted(evm, deps({ steps }));
    expect(steps).toHaveBeenCalledTimes(1);
  });
  it("a setup in progress that has steps left can be continued", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => answer(q.network, { state: "pending", steps: [step] })) });
    expect(await checkUnlisted(evm, d)).toMatchObject({ canCheck: true, line: null });
  });
  it("a token from another bridge: the Add page's reason, no way in", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => answer(q.network, { state: "owner_only", reason: "other_wrapper" })) });
    expect(await checkUnlisted(evm, d)).toEqual({ kind: "known", head: "Rome ETH (wETH) is not on Solgate.", line: "Rome Alpha holds wETH as another version. Only Rome can make it bridgeable to Solana.", href: null, canCheck: false });
  });
  it("an owner-only token with no other reason is not bridgeable: no way in", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => answer(q.network, { state: "owner_only", reason: "rome_native" })) });
    expect(await checkUnlisted(evm, d)).toMatchObject({ line: "wETH cannot be bridged to Solana yet.", canCheck: false });
  });
  it("a token that is not eligible gets the Add page's reason and no way in", async () => {
    const d = deps({ steps: vi.fn(async (q: { network: number }) => answer(q.network, { state: "not_eligible", reason: "supply" })) });
    expect(await checkUnlisted(evm, d)).toMatchObject({ line: "wETH has too large a supply to be made bridgeable to Solana.", canCheck: false });
  });
  it("with two Rome chains, the one that can set it up is shown", async () => {
    const d = deps({ romes: [alpha, beta], steps: vi.fn(async (q: { network: number }) => (q.network === 7 ? answer(7, { state: "owner_only", reason: "other_wrapper" }) : answer(8, { steps: [step] }))) });
    expect(await checkUnlisted(evm, d)).toMatchObject({ canCheck: true, line: null });
  });
  it("a token that waits for an EVM wallet keeps its way in (the Add page says so)", async () => {
    const d = deps({ lane: "solana", steps: vi.fn(async (q: { network: number }) => answer(q.network, { wallet: "solana", reason: "evm_wallet" })) });
    expect(await checkUnlisted(evm, d)).toMatchObject({ canCheck: true });
  });
  it("a token on its home chain that no Rome chain has: its line and no way in", async () => {
    const d = deps({
      steps: vi.fn(async (q: { network: number }) => notAToken(q.network)),
      info: vi.fn(async () => ({ name: "Chainlink", symbol: "LINK", decimals: 18 })),
    });
    expect(await checkUnlisted(evm, d)).toEqual({ kind: "known", head: "Chainlink (LINK) is not on Solgate.", line: "Not on Rome Alpha yet.", href: null, canCheck: false });
  });
  it("no token at the address", async () => {
    expect(await checkUnlisted(evm, deps({ steps: vi.fn(async (q: { network: number }) => notAToken(q.network)) }))).toEqual({ kind: "none" });
  });
  it("throws when Solgate cannot be asked", async () => {
    const down = vi.fn(async () => { throw new Error("down"); });
    await expect(checkUnlisted(evm, deps({ steps: down, info: down }))).rejects.toThrow();
  });
});

describe("a pasted Solana mint that is not in the list", () => {
  const mint = { kind: "mint" as const, mint: MINT };
  it("one that can be added has the way in", async () => {
    expect(await checkUnlisted(mint, deps({ facts: vi.fn(async () => facts({})) }))).toEqual({ kind: "known", head: "Wrapped SOL (SOL) is not on Solgate.", line: null, href: null, canCheck: true });
  });
  it("a refused one gets the Add page's reason and no way in", async () => {
    expect(await checkUnlisted(mint, deps({ facts: vi.fn(async () => facts({ status: "refused", reason: "wormhole_origin" })) }))).toMatchObject({ line: "This is a Wormhole copy of SOL. Bridge the original token instead.", canCheck: false });
  });
  it("an issuer's route links to the issuer's page", async () => {
    const f = facts({ status: "refused", reason: "moves_by_issuer", issuer: { reason: "x", url: "https://issuer.example/bridge" } });
    expect(await checkUnlisted(mint, deps({ facts: vi.fn(async () => f) }))).toMatchObject({ line: "SOL uses its issuer's bridge instead of Solgate.", href: "https://issuer.example/bridge", canCheck: false });
  });
  it("something that is not a mint says only that", async () => {
    expect(await checkUnlisted(mint, deps({ facts: vi.fn(async () => facts({ status: "refused", reason: "not_a_mint", name: null, symbol: null })) }))).toMatchObject({ head: "Enter a valid Solana token address.", line: null, canCheck: false });
  });
  it("one the list does not show but Solgate carries has no way in", async () => {
    expect(await checkUnlisted(mint, deps({ facts: vi.fn(async () => facts({ status: "listed" })) }))).toMatchObject({ head: "Wrapped SOL (SOL) is on Solgate.", canCheck: false });
  });
  it("throws when Solgate cannot be asked", async () => {
    await expect(checkUnlisted(mint, deps({ facts: vi.fn(async () => { throw new Error("down"); }) }))).rejects.toThrow();
  });
});
