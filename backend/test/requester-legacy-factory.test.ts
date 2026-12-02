// A token named through an earlier factory version keeps its token JSON after the configured factory moves on (the factory v3 replace): its Metaplex `uri` names an adapter the earlier factory made, and the new
// factory's isAdapter and Begun copy know nothing of it. Only the registry's legacy list is asked, and only for an address the configured factory does not know.
import { describe, expect, it } from "vitest";
import { createRequester } from "../src/api/requester.js";
import { CallReverted } from "../src/routes/reader.js";

const FACTORY = "0x00000000000000000000000000000000000000f5";
const LEGACY = "0x00000000000000000000000000000000000000f2";
const OTHER = "0x00000000000000000000000000000000000000f9";
const ADAPTER = "0x00000000000000000000000000000000000000d1";
const WRAPPER = "0x00000000000000000000000000000000000000b1";

function make(knownBy: string[], legacy: string[] | undefined, revertOn: string[] = []) {
  const asked: string[] = [];
  const cache = { getOrLoad: async <T>(_key: string, _ttl: number, load: () => Promise<T>) => load() };
  const read = async (_n: number, to: string, _abi: unknown, fn: string): Promise<unknown> => {
    if (fn === "isAdapter") {
      asked.push(to);
      if (revertOn.includes(to)) throw new CallReverted("reverted");
      return knownBy.includes(to);
    }
    if (fn === "name") return "Ether";
    if (fn === "symbol") return to === WRAPPER ? "roETH" : "ETH";
    if (fn === "wrapper") return WRAPPER;
    if (fn === "mintId") return `0x${"11".repeat(32)}`;
    throw new Error(`unexpected ${fn}`);
  };
  const requester = createRequester({
    factory: FACTORY, romeChainId: 1, romeNetworkId: 7, publicUrl: undefined, store: undefined,
    begun: { find: async () => null } as never,
    presentation: { originOf: async () => undefined, verifiedOf: async () => undefined, removed: async () => false } as never,
    cache: cache as never, read: read as never,
    ...(legacy && { legacyFactories: async () => legacy as never }),
  });
  return { requester, asked };
}

describe("the token JSON of an adapter an earlier factory made", () => {
  it("is served when a registry-listed earlier factory knows the adapter", async () => {
    const { requester } = make([LEGACY], [LEGACY]);
    expect(await requester.json(ADAPTER)).toMatchObject({ name: "Ether (Rome)", symbol: "roETH" });
  });

  it("is 404 (null) when no listed factory knows it, and an unlisted factory is never asked", async () => {
    const { requester, asked } = make([OTHER], [LEGACY]);
    expect(await requester.json(ADAPTER)).toBeNull();
    expect(asked).toEqual([FACTORY, LEGACY]);
  });

  it("is 404 when the registry lists no earlier factory, and the configured factory's own adapter does not ask the earlier ones", async () => {
    expect(await make([LEGACY], undefined).requester.json(ADAPTER)).toBeNull();
    const own = make([FACTORY], [LEGACY]);
    // The configured factory's own adapter has no "ro"; an earlier factory's adapter says what its wrapper holds (the tests above and below).
    expect(await own.requester.json(ADAPTER)).toMatchObject({ name: "Ether (Rome)", symbol: "ETH" });
    expect(own.asked).toEqual([FACTORY]);
  });

  it("skips an earlier factory that reverts the call and the configured factory listed as its own earlier one", async () => {
    const { requester, asked } = make([LEGACY], [FACTORY, OTHER, LEGACY], [OTHER]);
    expect(await requester.json(ADAPTER)).toMatchObject({ name: "Ether (Rome)", symbol: "roETH" });
    expect(asked).toEqual([FACTORY, OTHER, LEGACY]);
  });
});
