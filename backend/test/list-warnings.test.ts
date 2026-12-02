// Two warnings that say a list is near what it can hold (once per process, never silent): the added-token list at its cap, and the factory's set-up list past 300 (docs: list paging, triggers for paging /v1/tokens).
import { zeroAddress, type Hex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import type { AddedToken } from "../src/api/added.js";
import type { RegistrySource } from "../src/api/registry.js";
import { createTokenService } from "../src/api/tokens.js";
import type { Cache } from "../src/db/cache.js";
import { SET_UPS_WARNING_AT, loadForeignTokens, resetSetUpsWarning, type ScanState } from "../src/routes/foreign.js";

const noCache: Cache = {
  getOrLoad: async (_k, _t, load) => load(),
  getOrLoadStale: async (_k, _t, load) => ({ value: await load(), stale: false }),
  copy: async (_k, load) => ({ value: await load(), stale: false }),
  peek: async () => null,
  refresh: async (_k, load) => load(),
  del: async () => undefined,
};
const registry = { tokens: () => Promise.resolve([]) } as unknown as RegistrySource;
const row = (n: number): AddedToken => ({ mint: `Mint${n}`, wrapper: `0x${n.toString(16).padStart(40, "0")}`, name: "Foo", symbol: "FOO", decimals: 6 });

describe("the added-token list at its cap", () => {
  const run = async (rows: AddedToken[], cap: number | undefined, lists = 3) => {
    const said: { event: string; fields?: Record<string, unknown> | undefined }[] = [];
    const service = createTokenService({
      registry, cache: noCache, romeChainId: 1, warn: (event, fields) => void said.push({ event, fields }),
      added: { ...(cap !== undefined && { cap }), list: async () => rows, add: async () => true },
    });
    for (let i = 0; i < lists; i++) await service.list();
    return said.filter((s) => s.event.startsWith("the list of added tokens"));
  };

  it("warns once per process when the list comes back as long as the cap, however often it is read", async () => {
    const said = await run([row(1), row(2), row(3)], 3);
    expect(said).toHaveLength(1);
    expect(said[0]?.fields).toEqual({ cap: 3 });
  });

  it("says nothing below the cap, and nothing when the store names no cap", async () => {
    expect(await run([row(1), row(2)], 3)).toEqual([]);
    expect(await run([row(1), row(2), row(3)], undefined)).toEqual([]);
  });
});

describe("the factory's set-up list past 300", () => {
  beforeEach(() => resetSetUpsWarning());
  const origins = (n: number) => Array.from({ length: n }, (_, i) => ({ network: 0, token: `0x${(i + 1).toString(16).padStart(40, "0")}` as Hex }));
  const load = (n: number, said: string[]) => {
    // A saved scan already at the chain's head: no log is read, and the factory knows none of the tokens, so none is listed.
    let saved: ScanState | null = { next: 1001, origins: origins(n) };
    return loadForeignTokens({
      read: (async () => zeroAddress) as never, reads: { blockNumber: async () => 1000, logs: async () => [] } as never, romeNetworkId: 74, bridge: zeroAddress, factory: zeroAddress, fromBlock: 0,
      scan: { load: async () => saved, save: async (s) => void (saved = s) }, facts: new Map(), log: (e) => void said.push(e), retryMs: 0,
    });
  };

  it("warns once per process when more than 300 set-ups are read, and not again on the next refresh", async () => {
    const said: string[] = [];
    await load(SET_UPS_WARNING_AT + 1, said);
    await load(SET_UPS_WARNING_AT + 1, said);
    expect(said.filter((e) => e.startsWith("foreign list: many set-ups"))).toHaveLength(1);
  });

  it("says nothing at 300 or fewer", async () => {
    const said: string[] = [];
    await load(SET_UPS_WARNING_AT, said);
    expect(said).toEqual([]);
  });
});
