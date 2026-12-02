import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { AddedToken, AddedTokenStore } from "../src/api/added.js";
import { DEVNET_USDC, MAINNET_USDC, WSOL, WSOL_WRAPPER, makeApi } from "./api-helpers.js";
import { fakeSolana, key, metaplexAccount, metaplexAddress, mintAccount, type MintSpec } from "./mint-helpers.js";
import { NEW_MINT, emptyWorld, fakeReads } from "./routes-helpers.js";

const FOO_WRAPPER = "0x00000000000000000000000000000000000000a9";
const MINT = `/v1/tokens/mint?mint=`;

/** The whole API over fake chains: Rome as the world says, Solana as a table of accounts. */
function setup(opts: { accounts?: Record<string, ReturnType<typeof mintAccount>>; world?: Partial<ReturnType<typeof emptyWorld>>; added?: AddedTokenStore; limit?: { max: number; windowMs: number; now?: () => number } } = {}) {
  const chain = fakeReads({ ...emptyWorld(), ...opts.world });
  const solana = fakeSolana(opts.accounts ?? {});
  const api = makeApi({ reads: chain.reads, solanaReads: solana.reads, warmRoutes: true, ...(opts.added && { added: opts.added }), ...(opts.limit && { addTokenLimit: opts.limit }) });
  return { ...api, chain, solana };
}

/** An in-memory stand-in for the added-tokens table. */
function memoryStore() {
  const rows = new Map<string, AddedToken>();
  const store: AddedTokenStore = {
    async list() { return [...rows.values()]; },
    async add(t) {
      // Postgres text refuses a NUL byte (22021).
      if ([t.name, t.symbol].some((v) => v.includes("\0"))) throw new Error('invalid byte sequence for encoding "UTF8": 0x00');
      // As the table does: one row per mint; the same wrapper is not stored again, another wrapper (a new factory) replaces the row.
      if (rows.get(t.mint)?.wrapper === t.wrapper.toLowerCase()) return false;
      rows.set(t.mint, { ...t, wrapper: t.wrapper.toLowerCase() });
      return true;
    },
  };
  return { rows, store };
}

describe("mint facts", () => {
  it("reads a classic mint: program, decimals, supply, authorities, no extensions, and the Metaplex name and symbol", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount({ decimals: 9, supply: 123_456n, mintAuthority: key(1), freezeAuthority: key(2) }), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    const { status, body } = await api.get(MINT + NEW_MINT);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      mint: NEW_MINT, status: "can_add", reason: null, addedBy: null, wrapper: null, token: null, add: { call: "with_metadata" },
      tokenProgram: "token", decimals: 9, supply: "123456", mintAuthority: key(1), freezeAuthority: key(2),
      extensions: { permanentDelegate: null, transferFee: null, transferHook: null, nonTransferable: false, metadataPointer: null },
      name: "Newcoin", symbol: "NEW", metadataSource: "metaplex",
    });
  });

  it("reads a Token-2022 mint with its metadata in the mint, and every extension it carries", async () => {
    const spec: MintSpec = {
      program: "token-2022", mintAuthority: null, permanentDelegate: key(3), transferFee: { bps: 250, max: 5_000n }, transferHook: new PublicKey(Buffer.alloc(32)).toBase58(),
      metadataPointer: NEW_MINT, metadata: { name: "Self Coin", symbol: "SELF", mint: NEW_MINT },
    };
    const api = setup({ accounts: { [NEW_MINT]: mintAccount(spec) } });
    const { body } = await api.get(MINT + NEW_MINT);
    expect(body).toMatchObject({
      status: "can_add", add: { call: "with_metadata" }, tokenProgram: "token-2022", mintAuthority: null, name: "Self Coin", symbol: "SELF", metadataSource: "mint",
      extensions: { permanentDelegate: key(3), transferFee: { basisPoints: 250, maximumFee: "5000" }, transferHook: { programId: null, armed: false }, nonTransferable: false, metadataPointer: { address: NEW_MINT } },
    });
    // The mint holds its own metadata, so Metaplex is not asked.
    expect(api.solana.state.calls).toEqual([NEW_MINT]);
  });

  it("asks E1 for the verdict: a mint it accepts is can_add with the metadata call; a mint with no name is refused (no_name), whatever its symbol", async () => {
    const named = setup({ accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    expect((await named.get(MINT + NEW_MINT)).body).toMatchObject({ status: "can_add", add: { call: "with_metadata" }, symbol: "NEW" });
    expect(named.chain.calls.filter((c) => c.fn === "preview")).toHaveLength(1);
    expect(named.chain.calls.map((c) => c.fn)).not.toContain("symbol-index getter");
    const none = setup({ accounts: { [NEW_MINT]: mintAccount() }, world: { preview: { error: "NoName" } } });
    expect((await none.get(MINT + NEW_MINT)).body).toMatchObject({ status: "refused", reason: "no_name", add: null, name: null, symbol: null, metadataSource: null });
  });

  it("each of E1's errors is a refusal with its reason; AlreadyRegistered re-reads token_by_mint and says added; any other revert, or no answer, is a 503", async () => {
    const accounts = { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") };
    for (const [error, reason] of [["NoName", "no_name"], ["ExternalPointer", "external_pointer"], ["BadName", "bad_name"], ["BadSymbol", "bad_symbol"], ["Grandfathered", "grandfathered"]]) {
      const r = (await setup({ accounts, world: { preview: { error: error! } } }).get(MINT + NEW_MINT)).body;
      expect([r.status, r.reason, r.add], error).toEqual(["refused", reason, null]);
    }
    const held = setup({ accounts, world: { preview: { error: "AlreadyRegistered" }, factoryWrapper: FOO_WRAPPER } });
    expect((await held.get(MINT + NEW_MINT)).body).toMatchObject({ status: "added", addedBy: "user", wrapper: FOO_WRAPPER });
    for (const preview of ["unknown-revert", "down"] as const) {
      const res = await setup({ accounts, world: { preview } }).get(MINT + NEW_MINT);
      expect(res.status, preview).toBe(503);
      expect(res.body.status).toBeUndefined();
    }
  });

  it("a mint whose Metaplex read fails (E1's preview reverts MetaplexUnreadable) is a retry message with its own code, never a 503 and never a refusal", async () => {
    const accounts = { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") };
    const res = await setup({ accounts, world: { preview: { error: "MetaplexUnreadable" } } }).get(MINT + NEW_MINT);
    expect(res.status).not.toBe(503);
    expect([res.status, res.body.error]).toEqual([409, "metadata_unreadable"]);
    expect(res.body.message).toBe("Contract error MetaplexUnreadable.");
    expect(res.body.revert).toBe("MetaplexUnreadable");
    expect(res.body.status).toBeUndefined();
  });

  it("a Token-2022 mint whose pointer names another account, and that has a Metaplex account, is external_pointer, never can_add", async () => {
    const metadata = { name: "Self Coin", symbol: "SELF", mint: NEW_MINT };
    const api = setup({
      accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadata, metadataPointer: key(4) }), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") },
      world: { preview: { error: "ExternalPointer" } },
    });
    const body = (await api.get(MINT + NEW_MINT)).body;
    expect(body).toMatchObject({ status: "refused", reason: "external_pointer", add: null });
    // The display parse follows the wrapper factory: behind an external pointer it shows no name at all, never Metaplex's.
    expect(body).toMatchObject({ name: null, symbol: null, metadataSource: null });
  });

  it("reads the mint's own entry only when the pointer names the mint and the entry names this mint; Metaplex only with no pointer or a pointer at its own account (E1's rule)", async () => {
    const metadata = { name: "Self Coin", symbol: "SELF", mint: NEW_MINT };
    const noPointer = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadata }), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    expect((await noPointer.get(MINT + NEW_MINT)).body).toMatchObject({ name: "Newcoin", symbol: "NEW", metadataSource: "metaplex" });
    const own = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadata, metadataPointer: metaplexAddress(NEW_MINT) }), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    expect((await own.get(MINT + NEW_MINT)).body).toMatchObject({ name: "Newcoin", symbol: "NEW", metadataSource: "metaplex" });
    const self = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadata, metadataPointer: NEW_MINT }) } });
    expect((await self.get(MINT + NEW_MINT)).body).toMatchObject({ name: "Self Coin", symbol: "SELF", metadataSource: "mint" });
    const other = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadata, metadataPointer: key(4) }), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    expect((await other.get(MINT + NEW_MINT)).body).toMatchObject({ name: null, symbol: null, metadataSource: null });
    const noEntry = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadataPointer: NEW_MINT }), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    expect((await noEntry.get(MINT + NEW_MINT)).body).toMatchObject({ name: null, symbol: null, metadataSource: null });
    const wrongMint = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadata: { ...metadata, mint: key(5) }, metadataPointer: NEW_MINT }) } });
    expect((await wrongMint.get(MINT + NEW_MINT)).body).toMatchObject({ name: null, symbol: null, metadataSource: null });
  });

  it("a Metaplex account that fails a check shows no name: another owner, another mint, a wrong key byte, a name over 32 bytes, a symbol over 10, a length past the end", async () => {
    const good = metaplexAccount(NEW_MINT, "Newcoin", "NEW");
    const cases: Record<string, ReturnType<typeof metaplexAccount>> = {
      "wrong owner": { ...good, owner: key(6) },
      "wrong mint": metaplexAccount(key(5), "Newcoin", "NEW"),
      "key byte": { ...good, data: Buffer.concat([Buffer.from([5]), good.data.subarray(1)]) },
      "name over 32": { ...good, data: Buffer.concat([good.data.subarray(0, 65), Buffer.from([33, 0, 0, 0]), good.data.subarray(69)]) },
      "symbol over 10": { ...good, data: Buffer.concat([good.data.subarray(0, 101), Buffer.from([11, 0, 0, 0]), good.data.subarray(105)]) },
      "length past the end": { ...good, data: good.data.subarray(0, 80) },
    };
    for (const [what, acct] of Object.entries(cases)) {
      const api = setup({ accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: acct } });
      expect((await api.get(MINT + NEW_MINT)).body, what).toMatchObject({ name: null, symbol: null, metadataSource: null });
    }
  });

  it("strings are decoded fatally: bad UTF-8 shows no name and is never replaced by U+FFFD, and a control character shows no name either", async () => {
    const withName = (bytes: Buffer) => {
      const good = metaplexAccount(NEW_MINT, "x", "NEW");
      return { ...good, data: Buffer.concat([good.data.subarray(0, 65), Buffer.from([32, 0, 0, 0]), Buffer.concat([bytes, Buffer.alloc(32 - bytes.length)]), good.data.subarray(101)]) };
    };
    const bad: Record<string, ReturnType<typeof metaplexAccount>> = {
      "stray continuation byte": withName(Buffer.from([0x41, 0x80, 0x42])),
      "bidi override U+202E": withName(Buffer.from("A‮B")),
      "C1 U+0085": withName(Buffer.from("A\u0085B")),
    };
    for (const [what, acct] of Object.entries(bad)) {
      const api = setup({ accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: acct } });
      const body = (await api.get(MINT + NEW_MINT)).body;
      expect(body, what).toMatchObject({ name: null, symbol: null, metadataSource: null });
      expect(JSON.stringify(body), what).not.toContain("\\ufffd");
    }
    const g = metaplexAccount(NEW_MINT, "Newcoin", "N");
    const symbolBad = { ...g, data: Buffer.concat([g.data.subarray(0, 101), Buffer.from([10, 0, 0, 0]), Buffer.concat([Buffer.from("N\u0085EW"), Buffer.alloc(5)]), g.data.subarray(115)]) };
    const api = setup({ accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: symbolBad } });
    expect((await api.get(MINT + NEW_MINT)).body).toMatchObject({ name: null, symbol: null });
  });

  it("an armed transfer hook is refused, an unarmed one is not", async () => {
    const armed = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", transferHook: key(9) }) } });
    expect((await armed.get(MINT + NEW_MINT)).body).toMatchObject({ status: "refused", reason: "armed_hook", add: null, extensions: { transferHook: { programId: key(9), armed: true } } });
  });

  it("a non-transferable mint is refused", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", nonTransferable: true }) } });
    expect((await api.get(MINT + NEW_MINT)).body).toMatchObject({ status: "refused", reason: "non_transferable" });
  });

  it("an account that is not a mint, or does not exist, is refused as not_a_mint", async () => {
    const api = setup({ accounts: { [WSOL]: { owner: key(5), data: Buffer.alloc(82) }, [NEW_MINT]: { owner: mintAccount().owner, data: Buffer.alloc(10) } } });
    for (const mint of [WSOL, NEW_MINT, "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]) {
      expect((await api.get(MINT + mint)).body, mint).toMatchObject({ status: "refused", reason: "not_a_mint", tokenProgram: null, decimals: null });
    }
  });

  it("USDC is refused, on devnet and on mainnet", async () => {
    const api = setup({ accounts: { [DEVNET_USDC]: mintAccount({ decimals: 6 }), [MAINNET_USDC]: mintAccount({ decimals: 6 }) } });
    for (const mint of [DEVNET_USDC, MAINNET_USDC]) expect((await api.get(MINT + mint)).body, mint).toMatchObject({ status: "refused", reason: "usdc" });
  });

  it("USDC is refused without a Solana read, so it still answers refused when Solana is down", async () => {
    const api = setup();
    api.solana.state.down = true;
    for (const mint of [DEVNET_USDC, MAINNET_USDC]) expect((await api.get(MINT + mint)).body, mint).toMatchObject({ status: "refused", reason: "usdc" });
    expect(api.solana.state.calls).toEqual([]);
  });

  it("an armed hook or a non-transferable mint is refused even when a wrapper for it already exists, and stays refused when recorded", async () => {
    for (const [spec, reason] of [[{ program: "token-2022", transferHook: key(9) }, "armed_hook"], [{ program: "token-2022", nonTransferable: true }, "non_transferable"]] as const) {
      const { store } = memoryStore();
      const made = setup({ accounts: { [NEW_MINT]: mintAccount(spec) }, world: { factoryWrapper: FOO_WRAPPER }, added: store });
      expect((await made.get(MINT + NEW_MINT)).body, reason).toMatchObject({ status: "refused", reason, wrapper: FOO_WRAPPER, addedBy: "user", add: null });
      await store.add({ mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo coin", symbol: "FOO", decimals: 6 });
      const recorded = setup({ accounts: { [NEW_MINT]: mintAccount(spec) }, world: { factoryWrapper: FOO_WRAPPER }, added: store });
      expect((await recorded.get(MINT + NEW_MINT)).body, reason).toMatchObject({ status: "refused", reason, wrapper: FOO_WRAPPER, addedBy: "user", token: { address: FOO_WRAPPER, addedBy: "user" } });
    }
  });

  it("a mint on Rome's list is listed, addedBy rome, with its list entry", async () => {
    const api = setup({ accounts: { [WSOL]: mintAccount({ decimals: 9 }) } });
    const { body } = await api.get(MINT + WSOL);
    expect(body).toMatchObject({ status: "listed", addedBy: "rome", wrapper: WSOL_WRAPPER, token: { address: WSOL_WRAPPER, symbol: "roSOL", addedBy: "rome" }, add: null, decimals: 9 });
  });

  it("a mint the factory holds a wrapper for, that is not on Rome's list, is added, addedBy user", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, world: { factoryWrapper: FOO_WRAPPER.toUpperCase().replace("0X", "0x") } });
    const { body } = await api.get(MINT + NEW_MINT);
    expect(body).toMatchObject({ status: "added", addedBy: "user", wrapper: FOO_WRAPPER, add: null, reason: null });
  });

  it("a recorded user token is added, with its list entry", async () => {
    const { store } = memoryStore();
    await store.add({ mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo coin", symbol: "FOO", decimals: 6 });
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, world: { factoryWrapper: FOO_WRAPPER }, added: store });
    expect((await api.get(MINT + NEW_MINT)).body).toMatchObject({ status: "added", addedBy: "user", token: { symbol: "FOO", addedBy: "user" } });
  });

  it("rejects text that is not a Solana address with 400 invalid_mint, and reads nothing", async () => {
    const api = setup();
    for (const bad of ["", "hello", "0x39f36444fcb79b3e691544aee2a832ebef54ca9f", "So1111"]) {
      const { status, body } = await api.get(MINT + bad);
      expect(status, bad).toBe(400);
      expect(body.error).toBe("invalid_mint");
    }
    expect((await api.get("/v1/tokens/mint")).body.error).toBe("invalid_mint");
    expect(api.solana.state.calls).toEqual([]);
  });

  it("reads Solana from the SOLANA_RPC_URL node only, never the registry's", async () => {
    const seen: string[] = [];
    const doFetch = (async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: null } }));
    }) as typeof fetch;
    const { createSolanaReads } = await import("../src/routes/reader.js");
    const reads = createSolanaReads({ solanaRpc: async () => "https://own-node.example/?api-key=SECRETKEY", fetch: doFetch });
    expect(await reads.account(NEW_MINT)).toBeNull();
    expect(seen).toEqual(["https://own-node.example/?api-key=SECRETKEY"]);
    const failing = createSolanaReads({ solanaRpc: async () => "https://own-node.example/?api-key=SECRETKEY", fetch: (async () => { throw new Error("connect https://own-node.example/?api-key=SECRETKEY"); }) as typeof fetch });
    await expect(failing.account(NEW_MINT)).rejects.toThrow(/did not answer/);
    await expect(failing.account(NEW_MINT)).rejects.not.toThrow(/SECRETKEY/);
    // With no SOLANA_RPC_URL configured the API has no Solana node to ask: 503, not a read of the registry's URL.
    const bare = makeApi({ reads: fakeReads().reads, warmRoutes: true });
    expect((await bare.get(MINT + NEW_MINT)).status).toBe(503);
  });

  it("is answered 503 when Solana is down and nothing is cached", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() } });
    api.solana.state.down = true;
    const { status, body } = await api.get(MINT + NEW_MINT);
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
  });

  it("is kept 60 seconds in Redis: a second read asks nothing, and a read a minute later asks again", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() } });
    await api.get(MINT + NEW_MINT);
    const asked = api.solana.state.calls.length;
    expect(asked).toBeGreaterThan(0);
    await api.get(MINT + NEW_MINT);
    expect(api.solana.state.calls.length).toBe(asked);
    expect(api.redis.ttls.get(`agglayer:mint-facts:200010:${NEW_MINT}`)).toBe(60);
    api.redis.advance(61);
    await api.get(MINT + NEW_MINT);
    expect(api.solana.state.calls.length).toBe(asked * 2);
  });

  it("is rate limited like the other reads: 429 past the limit, per client, and the window frees it", async () => {
    let clock = 0;
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, limit: { max: 2, windowMs: 1000, now: () => clock } });
    expect((await api.get(MINT + NEW_MINT)).status).toBe(200);
    expect((await api.get(MINT + NEW_MINT)).status).toBe(200);
    const limited = await api.get(MINT + NEW_MINT);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("rate_limited");
    clock = 1001;
    expect((await api.get(MINT + NEW_MINT)).status).toBe(200);
  });

  it("is never kept by a browser or a cache", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() } });
    expect((await api.app.inject({ method: "GET", url: MINT + NEW_MINT })).headers["cache-control"]).toBe("no-store");
  });

  it("the path form /v1/tokens/mint/:mint is gone: the page reads /v1/tokens/mint?mint=", async () => {
    const api = setup();
    expect((await api.app.inject({ method: "GET", url: `/v1/tokens/mint/${WSOL}` })).statusCode).toBe(404);
  });
});

describe("POST /v1/tokens/added", () => {
  const post = (api: ReturnType<typeof setup>, body: unknown) => api.post("/v1/tokens/added", body);

  it("verifies on chain, reads the wrapper's name, symbol and decimals from Rome, stores it once, and the list shows it addedBy user", async () => {
    const { rows, store } = memoryStore();
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, world: { factoryWrapper: FOO_WRAPPER, wrapperMint: NEW_MINT, wrapperSymbol: "FOO", wrapperName: "Foo coin", wrapperDecimals: 7 }, added: store });
    const first = await post(api, { mint: NEW_MINT });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ created: true, token: { address: FOO_WRAPPER, mint: NEW_MINT, symbol: "FOO", name: "Foo coin", decimals: 7, addedBy: "user" } });
    expect(rows.get(NEW_MINT)).toEqual({ mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo coin", symbol: "FOO", decimals: 7 });
    const list = (await api.get("/v1/tokens")).body.tokens as { symbol: string; addedBy: string; mint: string }[];
    expect(list.map((t) => [t.symbol, t.addedBy])).toEqual([["roETH", "rome"], ["roSOL", "rome"], ["FOO", "user"]]);
    expect(list.find((t) => t.symbol === "FOO")?.mint).toBe(NEW_MINT);
    // Idempotent: the same mint again is answered, not stored twice.
    const again = await post(api, { mint: NEW_MINT });
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect(rows.size).toBe(1);
  });

  it("refuses a mint the factory has no wrapper for, and stores nothing: no unverified entry reaches the list", async () => {
    const { rows, store } = memoryStore();
    const api = setup({ added: store });
    const { status, body } = await post(api, { mint: NEW_MINT });
    expect(status).toBe(409);
    expect(body.error).toBe("no_wrapper");
    expect(rows.size).toBe(0);
    expect((await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL"]);
  });

  it("stores a Metaplex name and symbol as a person reads them: the wrapper's NUL padding is stripped, and the database never sees a NUL", async () => {
    const { rows, store } = memoryStore();
    const world = { factoryWrapper: FOO_WRAPPER, wrapperMint: NEW_MINT, wrapperSymbol: "NEW".padEnd(10, "\0"), wrapperName: "Newcoin".padEnd(32, "\0") };
    const api = setup({ accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") }, world, added: store });
    const { status, body } = await post(api, { mint: NEW_MINT });
    expect(status).toBe(201);
    expect(body.token).toMatchObject({ name: "Newcoin", symbol: "NEW" });
    expect(rows.get(NEW_MINT)).toMatchObject({ name: "Newcoin", symbol: "NEW" });
  });

  it("refuses a mint with an armed hook or that is non-transferable, even with a wrapper made, and stores nothing", async () => {
    for (const spec of [{ program: "token-2022", transferHook: key(9) }, { program: "token-2022", nonTransferable: true }] as const) {
      const { rows, store } = memoryStore();
      const api = setup({ accounts: { [NEW_MINT]: mintAccount(spec) }, world: { factoryWrapper: FOO_WRAPPER, wrapperMint: NEW_MINT, wrapperSymbol: "FOO" }, added: store });
      const { status, body } = await post(api, { mint: NEW_MINT });
      expect(status).toBe(409);
      expect(body.error).toBe("token_not_supported");
      // A refusal after the wrapper exists says so: the page words it as a token that is no longer supported, and offers no Retry.
      expect(body.reason).toBe(spec.transferHook ? "armed_hook" : "recorded");
      expect(rows.size).toBe(0);
      expect((await api.get("/v1/tokens")).body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL"]);
    }
  });

  it("refuses a wrapper that does not say it wraps this mint", async () => {
    const { rows, store } = memoryStore();
    const other = setup({ world: { factoryWrapper: FOO_WRAPPER, wrapperMint: WSOL }, added: store });
    expect((await post(other, { mint: NEW_MINT })).body.error).toBe("no_wrapper");
    const notWrapper = setup({ world: { factoryWrapper: FOO_WRAPPER, wrapperMint: "none" }, added: store });
    expect((await post(notWrapper, { mint: NEW_MINT })).status).toBe(409);
    expect(rows.size).toBe(0);
  });

  it("refuses bad input: not a mint, no body, USDC", async () => {
    const { store } = memoryStore();
    const api = setup({ added: store });
    for (const body of [{ mint: "nope" }, {}, { mint: 5 }, { mint: ["x"] }]) {
      const r = await post(api, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error).toBe("invalid_mint");
    }
    expect((await api.app.inject({ method: "POST", url: "/v1/tokens/added" })).statusCode).toBe(400);
    expect((await post(api, { mint: DEVNET_USDC })).body.error).toBe("usdc_not_supported");
  });

  it("a mint on Rome's own list is answered as listed and never stored", async () => {
    const { rows, store } = memoryStore();
    const api = setup({ added: store });
    const r = await post(api, { mint: WSOL });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ created: false, token: { symbol: "roSOL", addedBy: "rome" } });
    expect(rows.size).toBe(0);
  });

  it("is answered 503 when Rome does not answer, and stores nothing", async () => {
    const { rows, store } = memoryStore();
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, world: { factoryWrapper: FOO_WRAPPER, wrapperMint: NEW_MINT, down: true }, added: store });
    expect((await post(api, { mint: NEW_MINT })).status).toBe(503);
    expect(rows.size).toBe(0);
  });

  it("is rate limited, and the add makes the mint's cached facts read again", async () => {
    const clock = 0;
    const { store } = memoryStore();
    const world = { factoryWrapper: "0x0000000000000000000000000000000000000000", wrapperMint: NEW_MINT, wrapperSymbol: "FOO" };
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, world, added: store, limit: { max: 3, windowMs: 1000, now: () => clock } });
    expect((await api.get(MINT + NEW_MINT)).body.status).toBe("can_add");
    // The person adds on chain; the page then records it.
    api.chain.world.factoryWrapper = FOO_WRAPPER;
    expect((await post(api, { mint: NEW_MINT })).status).toBe(201);
    expect((await api.get(MINT + NEW_MINT)).body).toMatchObject({ status: "added", addedBy: "user", token: { symbol: "FOO" } });
    const limited = await post(api, { mint: NEW_MINT });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("rate_limited");
  });

  it("a token recorded for an earlier factory is not listed, and a re-add on the live factory replaces the row (no claim step, the person adds the token again)", async () => {
    const OLD_WRAPPER = "0x00000000000000000000000000000000000000b1";
    const { rows, store } = memoryStore();
    await store.add({ mint: NEW_MINT, wrapper: OLD_WRAPPER, name: "Old coin", symbol: "OLD", decimals: 6 });
    // The live factory holds no wrapper of the mint yet: the old row is not listed, and the mint's facts offer the add again.
    const api = setup({ accounts: { [NEW_MINT]: mintAccount() }, world: { factoryWrapper: "0x0000000000000000000000000000000000000000", wrapperMint: NEW_MINT, wrapperSymbol: "NEW", wrapperName: "New coin", wrapperDecimals: 6 }, added: store });
    expect(((await api.get("/v1/tokens")).body.tokens as { symbol: string }[]).map((t) => t.symbol)).toEqual(["roETH", "roSOL"]);
    expect((await api.get(MINT + NEW_MINT)).body).toMatchObject({ status: "can_add" });
    // The person adds the token on the live factory; the page records it: the row is replaced, and the list shows the live wrapper.
    api.chain.world.factoryWrapper = FOO_WRAPPER;
    const re = await post(api, { mint: NEW_MINT });
    expect(re.status).toBe(201);
    expect(re.body).toMatchObject({ created: true, token: { address: FOO_WRAPPER, symbol: "NEW" } });
    expect(rows.get(NEW_MINT)).toMatchObject({ wrapper: FOO_WRAPPER, symbol: "NEW", name: "New coin" });
    expect(rows.size).toBe(1);
    expect(((await api.get("/v1/tokens")).body.tokens as { symbol: string; address: string }[]).filter((t) => t.address === FOO_WRAPPER).map((t) => t.symbol)).toEqual(["NEW"]);
  });

  it("a row whose wrapper the live factory confirms stays listed", async () => {
    const { store } = memoryStore();
    await store.add({ mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo coin", symbol: "FOO", decimals: 6 });
    const api = setup({ added: store, world: { factoryWrapper: FOO_WRAPPER } });
    expect(((await api.get("/v1/tokens")).body.tokens as { symbol: string }[]).map((t) => t.symbol)).toEqual(["roETH", "roSOL", "FOO"]);
  });

  it("has no POST route without the data layer, and the list is Rome's alone", async () => {
    const api = setup();
    expect((await api.app.inject({ method: "POST", url: "/v1/tokens/added", payload: { mint: NEW_MINT } })).statusCode).toBe(404);
    expect((await api.get("/v1/tokens")).body.tokens.every((t: { addedBy: string }) => t.addedBy === "rome")).toBe(true);
  });
});

describe("token list labels", () => {
  it("labels Rome's tokens rome and a person's user, never lists USDC, and Rome's entry wins for the same mint", async () => {
    const { store } = memoryStore();
    await store.add({ mint: WSOL, wrapper: "0x00000000000000000000000000000000000000b5", name: "Imposter", symbol: "wSOL2", decimals: 9 });
    await store.add({ mint: DEVNET_USDC, wrapper: "0x00000000000000000000000000000000000000b6", name: "USDC", symbol: "USDC2", decimals: 6 });
    await store.add({ mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo coin", symbol: "FOO", decimals: 6 });
    const api = setup({ added: store, world: { factoryWrapper: FOO_WRAPPER } });
    const { body } = await api.get("/v1/tokens");
    expect(body.tokens.map((t: { symbol: string; addedBy: string }) => `${t.symbol}:${t.addedBy}`)).toEqual(["roETH:rome", "roSOL:rome", "FOO:user"]);
  });

  it("serves Rome's tokens, marked stale, when the database is down and nothing earlier is cached", async () => {
    const down: AddedTokenStore = { async list() { throw new Error("db down"); }, async add() { throw new Error("db down"); } };
    const api = setup({ added: down });
    const { status, body } = await api.get("/v1/tokens");
    expect(status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.tokens.map((t: { symbol: string }) => t.symbol)).toEqual(["roETH", "roSOL"]);
  });

  it("reads the database once per half minute, not per request", async () => {
    let reads = 0;
    const { store } = memoryStore();
    const counted: AddedTokenStore = { list: async () => { reads += 1; return store.list(); }, add: store.add };
    const api = setup({ added: counted });
    await api.get("/v1/tokens");
    await api.get("/v1/tokens");
    expect(reads).toBe(1);
    api.redis.advance(31);
    await api.get("/v1/tokens");
    expect(reads).toBe(2);
  });

  it("lets a browser keep the list half a minute, so a new add shows at once", async () => {
    const api = setup();
    expect((await api.app.inject({ method: "GET", url: "/v1/tokens" })).headers["cache-control"]).toBe("public, max-age=30");
  });
});
