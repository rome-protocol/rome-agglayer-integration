// Book mode, the setup preflight: an origin the bridge maps to a wrapper that is neither its default proxy nor the book's canonical adapter is refused before any step (begin would book the fee, finish would revert AlreadyMapped).
import { zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createSetupSteps } from "../src/api/setupsteps.js";
import { createCache } from "../src/db/cache.js";
import { CallReverted } from "../src/routes/reader.js";
import { fakeRedis } from "./api-helpers.js";

const A = (n: number): Hex => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const FACT = A(0xf2);
const ORIGIN = A(0xe1);
const PROXY = A(0xb2);
const CANONICAL = A(0xc4);
const OTHER = A(0xaa);

function world(o: { mapped: Hex; canonical?: Hex; pending?: boolean; book?: boolean }) {
  const asked: string[] = [];
  const read = async <T,>(_n: number, to: string, _abi: unknown, fn: string): Promise<T> => {
    asked.push(fn);
    if (to === FACT) {
      if (fn === "openSetup") return true as T;
      if (fn === "adapterOf") return zeroAddress as T;
      if (fn === "pending") return (o.pending ? A(0xd1) : zeroAddress) as T;
      if (fn === "setupFeePaid" || fn === "pendingOverride") return false as T;
      if (fn === "setupFeeUsdc" || fn === "setupFeeLamports") return 0n as T;
      throw new CallReverted("execution reverted");
    }
    if (fn === "metadataCreated") return false as T;
    if (fn === "tokenInfoToWrappedToken" || fn === "getTokenWrappedAddress") return o.mapped as T;
    if (fn === "computeTokenProxyAddress") return PROXY as T;
    throw new Error(`unexpected ${fn}`);
  };
  return {
    asked,
    api: createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => A(0xb1),
      ...(o.book !== false && { book: true, route: { routeOf: async () => null, admits: async () => true, canonicalOf: async () => o.canonical ?? zeroAddress } }),
    }),
  };
}
const ask = (api: ReturnType<typeof world>["api"], wallet: "evm" | "solana") => api.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet });

describe("the setup preflight refuses an origin the bridge maps to another wrapper", () => {
  for (const wallet of ["evm", "solana"] as const) {
    it(`${wallet}: a mapping that is not the default proxy or the book's canonical adapter is owner_only other_wrapper, with no step`, async () => {
      const res = await ask(world({ mapped: OTHER, canonical: CANONICAL }).api, wallet);
      expect(res).toMatchObject({ open: true, state: "owner_only", reason: "other_wrapper", steps: [] });
    });
  }

  it("a setup already begun for such an origin is refused too (finish could not end)", async () => {
    expect(await ask(world({ mapped: OTHER, canonical: CANONICAL, pending: true }).api, "evm")).toMatchObject({ state: "owner_only", reason: "other_wrapper", steps: [] });
  });

  it("the bridge's default proxy is offered", async () => {
    expect(await ask(world({ mapped: PROXY, canonical: CANONICAL }).api, "evm")).toMatchObject({ state: "new" });
  });

  it("the book's canonical adapter is offered", async () => {
    expect(await ask(world({ mapped: CANONICAL, canonical: CANONICAL }).api, "evm")).toMatchObject({ state: "new" });
  });

  it("no mapping is offered, and no further read is made", async () => {
    const w = world({ mapped: zeroAddress, canonical: CANONICAL });
    expect(await ask(w.api, "evm")).toMatchObject({ state: "new" });
    expect(w.asked).not.toContain("computeTokenProxyAddress");
  });

  it("with no book the preflight is not made (v1 mode answers as it did)", async () => {
    const w = world({ mapped: OTHER, book: false });
    expect(await ask(w.api, "evm")).toMatchObject({ state: "new" });
    expect(w.asked).not.toContain("tokenInfoToWrappedToken");
  });

  it("a read that fails is a 503, never an unchecked offer", async () => {
    const api = createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), romeBridge: async () => A(0xb1), book: true,
      read: (async (_n: number, to: string, _a: unknown, fn: string) => {
        if (to === FACT) return fn === "openSetup" ? true : fn === "setupFeePaid" ? false : fn === "setupFeeUsdc" || fn === "setupFeeLamports" ? 0n : zeroAddress;
        if (fn === "tokenInfoToWrappedToken") throw new Error("the node did not answer");
        return PROXY;
      }) as never,
      route: { routeOf: async () => null, admits: async () => true, canonicalOf: async () => CANONICAL },
    });
    await expect(ask(api, "evm")).rejects.toMatchObject({ status: 503, code: "upstream_unavailable" });
  });
});
