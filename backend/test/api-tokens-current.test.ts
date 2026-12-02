import { describe, expect, it } from "vitest";
import type { Cache } from "../src/db/cache.js";
import { createTokenService } from "../src/api/tokens.js";
import type { RegistrySource } from "../src/api/registry.js";
import type { AddedToken } from "../src/api/added.js";

const FACTORY_A = "0x00000000000000000000000000000000000000a1";
const FACTORY_B = "0x00000000000000000000000000000000000000b2";
const WRAPPER_A = "0x00000000000000000000000000000000000000a9";
const WRAPPER_B = "0x00000000000000000000000000000000000000b9";
const MINT = "So11111111111111111111111111111111111111112";
const OTHER_MINT = "Vote111111111111111111111111111111111111111";

/** A cache that always loads: nothing is kept between calls, so each list runs loadAdded again. */
const noCache: Cache = {
  getOrLoad: async (_k, _t, load) => load(),
  getOrLoadStale: async (_k, _t, load) => ({ value: await load(), stale: false }),
  copy: async (_k, load) => ({ value: await load(), stale: false }),
  peek: async () => null,
  refresh: async (_k, load) => load(),
  del: async () => undefined,
};
const registry = { tokens: () => Promise.resolve([]) } as unknown as RegistrySource;
const row = (wrapper: string, mint = MINT): AddedToken => ({ mint, wrapper, name: "Foo", symbol: "FOO", decimals: 6 });

/** Two factories: A names WRAPPER_A for the mint, B names WRAPPER_B. `now.factory` is what the route facts say at the time of a load. */
function setup(rows: AddedToken[]) {
  const now = { factory: FACTORY_A };
  let reads = 0;
  const byFactory: Record<string, string> = { [FACTORY_A]: WRAPPER_A, [FACTORY_B]: WRAPPER_B };
  const service = createTokenService({
    registry, cache: noCache, romeChainId: 1,
    added: { list: async () => rows, add: async () => true },
    live: { factory: async () => now.factory, wrapperAt: async (_mint, factory) => { reads++; return byFactory[factory] ?? null; } },
  });
  return { now, service, reads: () => reads };
}
const listed = async (s: ReturnType<typeof setup>) => (await s.service.list()).tokens.map((t) => t.address);

describe("the added-tokens list keeps a row only when the live factory names its wrapper", () => {
  it("a row confirmed under factory A is dropped once the facts name factory B, and the row a re-add writes for B is listed", async () => {
    const rows = [row(WRAPPER_A)];
    const s = setup(rows);
    expect(await listed(s)).toEqual([WRAPPER_A]);
    s.now.factory = FACTORY_B;
    expect(await listed(s)).toEqual([]);
    rows[0] = row(WRAPPER_B);
    expect(await listed(s)).toEqual([WRAPPER_B]);
  });

  it("an answer read while the facts still named the earlier factory is never taken for the new factory's", async () => {
    const rows = [row(WRAPPER_B)];
    const s = setup(rows);
    // Early read: the facts still name A, which does not name WRAPPER_B.
    expect(await listed(s)).toEqual([]);
    s.now.factory = FACTORY_B;
    expect(await listed(s)).toEqual([WRAPPER_B]);
  });

  it("a pair is asked once under a factory", async () => {
    const s = setup([row(WRAPPER_A)]);
    await listed(s);
    await listed(s);
    expect(s.reads()).toBe(1);
  });

  it("forgetAdded drops the cached 'not current' answers (a node that lagged right after an add) and keeps the current ones", async () => {
    const lagging = { on: true };
    let reads = 0;
    const service = createTokenService({
      registry, cache: noCache, romeChainId: 1,
      added: { list: async () => [row(WRAPPER_A), row(WRAPPER_B, OTHER_MINT)], add: async () => true },
      live: { factory: async () => FACTORY_A, wrapperAt: async (mint) => { reads++; return mint === MINT ? WRAPPER_A : lagging.on ? null : WRAPPER_B; } },
    });
    expect((await service.list()).tokens.map((t) => t.address)).toEqual([WRAPPER_A]);
    lagging.on = false;
    expect((await service.list()).tokens.map((t) => t.address)).toEqual([WRAPPER_A]);
    const before = reads;
    await service.forgetAdded();
    expect((await service.list()).tokens.map((t) => t.address)).toEqual([WRAPPER_A, WRAPPER_B]);
    expect(reads - before).toBe(1);
  });
});
