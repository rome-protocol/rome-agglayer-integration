import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { fakeSolana, key, mintAccount } from "./mint-helpers.js";
import { solanaProgramsFileOf } from "../src/api/registry.js";
import { mintSignerOf } from "../src/api/wormhole.js";
import { LEGACY_WETH, LEGACY_WSOL, REGISTRY_CHAIN, REGISTRY_TOKENS, WETH_WRAPPER, WSOL, WSOL_WRAPPER, fakeRegistry, makeApi, registryOf } from "./api-helpers.js";

describe("token list", () => {
  it("comes from registry data: SPL wrappers only, with the mint, and never the gas token, a plain ERC-20 or USDC", async () => {
    const api = makeApi();
    const { status, body } = await api.get("/v1/tokens");
    expect(status).toBe(200);
    expect(body.stale).toBe(false);
    const symbols = body.tokens.map((t: { symbol: string }) => t.symbol);
    expect(symbols).toEqual(["roETH", "roSOL"]);
    expect(body.tokens.find((t: { symbol: string }) => t.symbol === "roSOL")).toEqual({ address: WSOL_WRAPPER, mint: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome" });
  });

  // Solgate lists and bridges only the ro forms. A registry row marked `legacy` (Rome's earlier wSOL wrapper, the Wormhole ETH wrapper) is never listed, in either mode, and its replacement is.
  it("never lists a registry row marked legacy, and lists the ro forms that replace them (SOL and ETH only as roSOL and roETH)", async () => {
    const api = makeApi();
    const { body } = await api.get("/v1/tokens");
    const symbols = body.tokens.map((t: { symbol: string }) => t.symbol);
    expect(symbols).toEqual(["roETH", "roSOL"]);
    expect(symbols).not.toContain("wSOL");
    expect(symbols).not.toContain("wETH");
    const addresses = body.tokens.map((t: { address: string }) => t.address);
    expect(addresses).not.toContain(LEGACY_WSOL);
    expect(addresses).not.toContain(LEGACY_WETH);
    expect(body.tokens.map((t: { name: string }) => t.name)).toEqual(["Ether (Rome)", "Wrapped SOL (Rome)"]);
    // the registry's own rows carry the legacy marks the fixture names, and the list does not
    expect(REGISTRY_TOKENS.filter((t) => "legacy" in t).map((t) => t.symbol)).toEqual(["wETH", "wSOL"]);
  });

  // A Rome test chain after the E1 wrapper factory move: E1'' made W''(SOL), and the three earlier SOL forms (E1', E1, the legacy factory) are legacy rows that chain to it. The catalog lists W''(SOL) once and first, whatever order the legacy rows come in.
  it("lists W''(SOL) once and first when the registry holds its three earlier forms as legacy rows", async () => {
    const W2 = "0x00000000000000000000000000000000000000d2";
    const W1 = "0x00000000000000000000000000000000000000d1";
    const W0 = "0x00000000000000000000000000000000000000d0";
    const E1_OLD = "0x00000000000000000000000000000000000000d3";
    const sol = (address: string, legacy?: { replacedBy: string; note: string }) => ({ address, mintId: WSOL, symbol: "SOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol", ...(legacy ? { legacy } : {}) });
    const eth = REGISTRY_TOKENS.filter((t) => t.symbol === "roETH");
    const gas = REGISTRY_TOKENS.filter((t) => t.kind === "gas");
    for (const order of [[W2, W1, W0, E1_OLD], [E1_OLD, W0, W1, W2]]) {
      const rows = order.map((a) => sol(a, a === W2 ? undefined : { replacedBy: a === E1_OLD ? W0 : a === W0 ? W1 : W2, note: "SOL (legacy)" }));
      const solFirst = order[0] === W2;
      const api = makeApi({ registry: registryOf([...gas, ...rows, ...eth]) });
      const tokens = (await api.get("/v1/tokens")).body.tokens as { address: string; mint: string; symbol: string }[];
      expect(tokens.filter((t) => t.mint === WSOL).map((t) => t.address), `order ${order.join(",")}`).toEqual([W2]);
      if (solFirst) expect(tokens[0]?.address).toBe(W2);
    }
  });

  it("a legacy row is not listed even when it is the only row of its mint (nothing of it is carried)", async () => {
    const only = REGISTRY_TOKENS.filter((t) => t.symbol !== "roSOL");
    const api = makeApi({ registry: registryOf(only) });
    expect(((await api.get("/v1/tokens")).body.tokens as { symbol: string }[]).map((t) => t.symbol)).toEqual(["roETH"]);
  });

  it("is read from the registry once and then only from Redis: the copy lives a day, so no request reloads it", async () => {
    const api = makeApi();
    await api.get("/v1/tokens");
    api.redis.advance(3600); // far past the old 5 minute TTL
    await api.get("/v1/tokens");
    await api.get("/v1/tokens");
    expect(api.registry.state.tokenCalls).toBe(1);
    expect(api.redis.ttls.get("agglayer:tokens:200010")).toBe(24 * 60 * 60);
  });

  it("a background refresh replaces the list, and a failed refresh keeps the last good list, marked stale", async () => {
    const api = makeApi();
    await api.get("/v1/tokens");
    await api.api.refresh();
    expect(api.registry.state.tokenCalls).toBe(2);
    expect((await api.get("/v1/tokens")).body.stale).toBe(false);
    api.registry.state.fail = true;
    await expect(api.api.refresh()).rejects.toThrow();
    const { status, body } = await api.get("/v1/tokens");
    expect(status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.tokens).toHaveLength(2);
    api.registry.state.fail = false;
    await api.api.refresh();
    expect((await api.get("/v1/tokens")).body.stale).toBe(false);
  });

  it("only a cold start with no copy waits on the registry, once, and answers 503 when it is down", async () => {
    const api = makeApi();
    api.registry.state.delayMs = 30;
    await Promise.all([api.get("/v1/tokens"), api.get("/v1/tokens"), api.get("/v1/tokens")]);
    expect(api.registry.state.tokenCalls).toBe(1);
    const dead = makeApi();
    dead.registry.state.fail = true;
    const { status, body } = await dead.get("/v1/tokens");
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
  });

  it("skips a registry entry that is missing its mint or its address", async () => {
    const api = makeApi({ registry: fakeRegistry({ tokens: [...REGISTRY_TOKENS, { symbol: "bad", kind: "spl_wrapper", decimals: 9, name: "x" }] }) });
    expect((await api.get("/v1/tokens")).body.tokens).toHaveLength(2);
  });
});

// A plain token that is a Wormhole copy: the one these tests mark. roETH is R(ETH)'s W(R) from Rome's own bridge, never a Wormhole token, so no ro row carries Wormhole's mint here.
const WORM = { address: "0x00000000000000000000000000000000000000aa", mintId: "6F5YWWrUMNpee8C6BDUc6DmRvYRMDDTgJHwKhbXuifWs", symbol: "wWORM", name: "Wormhole test token", decimals: 8, kind: "spl_wrapper" };
const WITH_WORM = [...REGISTRY_TOKENS, WORM];

describe("Wormhole copies", () => {
  const WETH_MINT = "6F5YWWrUMNpee8C6BDUc6DmRvYRMDDTgJHwKhbXuifWs";
  const PROGRAM = key(9);
  const authority = PublicKey.findProgramAddressSync([Buffer.from("mint_signer")], new PublicKey(PROGRAM))[0].toBase58();
  const apiWith = (accounts: Parameters<typeof fakeSolana>[0], env: Record<string, string> = { WORMHOLE_TOKEN_BRIDGE_PROGRAM: PROGRAM }) => {
    const solana = fakeSolana(accounts);
    return { solana, api: makeApi({ env, solanaReads: solana.reads, registry: fakeRegistry({ ["tokens"]: WITH_WORM }) }) };
  };
  const wormholeOf = (body: { tokens: { symbol: string; wormhole?: boolean }[] }) => Object.fromEntries(body.tokens.map((t) => [t.symbol, t.wormhole]));

  it("marks a token whose mint authority is the token bridge's mint_signer, and only that one", async () => {
    const { api } = apiWith({ [WETH_MINT]: mintAccount({ mintAuthority: authority }), [WSOL]: mintAccount({ mintAuthority: null }) });
    const { body } = await api.get("/v1/tokens");
    expect(wormholeOf(body)).toEqual({ wWORM: true, roSOL: undefined });
    expect(body.tokens.find((t: { symbol: string }) => t.symbol === "roSOL")).not.toHaveProperty("wormhole");
  });

  it("marks nothing and asks Solana nothing when the program is not set", async () => {
    const { api, solana } = apiWith({ [WETH_MINT]: mintAccount({ mintAuthority: authority }) }, {});
    const { body } = await api.get("/v1/tokens");
    expect(wormholeOf(body)).toEqual({ wWORM: undefined, roSOL: undefined });
    expect(solana.state.calls).toEqual([]);
  });

  it("takes the authority from the program in the setting, so another program's token is not a copy", async () => {
    const other = PublicKey.findProgramAddressSync([Buffer.from("mint_signer")], new PublicKey(key(10)))[0].toBase58();
    const { api } = apiWith({ [WETH_MINT]: mintAccount({ mintAuthority: other }) });
    expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBeUndefined();
  });

  it("reads each mint once, and a failed read marks nothing and is tried again at the next refresh", async () => {
    const { api, solana } = apiWith({ [WETH_MINT]: mintAccount({ mintAuthority: authority }) });
    solana.state.down = true;
    expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBeUndefined();
    solana.state.down = false;
    await api.api.refresh();
    expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBe(true);
    const asked = solana.state.calls.filter((c) => c === WETH_MINT).length;
    await api.api.refresh();
    expect(solana.state.calls.filter((c) => c === WETH_MINT).length).toBe(asked);
  });
});

describe("Wormhole copies: the token bridge program comes from the registry", () => {
  const WETH_MINT = "6F5YWWrUMNpee8C6BDUc6DmRvYRMDDTgJHwKhbXuifWs";
  // Addresses made at run time: the hooks refuse a base58 address in a committed file.
  const REGISTRY_PROGRAM = key(21);
  const OTHER_PROGRAM = key(22);
  const copyOf = (program: string) => mintAccount({ mintAuthority: mintSignerOf(program) });
  const withCluster = (cluster: string) => ({ ...REGISTRY_CHAIN, solana: { ...REGISTRY_CHAIN.solana, cluster } });
  const setup = (opts: { registry?: Parameters<typeof fakeRegistry>[0]; env?: Record<string, string>; program?: string } = {}) => {
    const solana = fakeSolana({ [WETH_MINT]: copyOf(opts.program ?? REGISTRY_PROGRAM), [WSOL]: mintAccount({ mintAuthority: null }) });
    const registry = fakeRegistry({ ["tokens"]: WITH_WORM, ...(opts.registry ?? { programs: { devnet: { wormholeTokenBridge: REGISTRY_PROGRAM, splToken: key(30) } } }) });
    const logs: { event: string; fields?: Record<string, unknown> }[] = [];
    const api = makeApi({ registry, solanaReads: solana.reads, ...(opts.env && { env: opts.env }), log: (event, fields) => logs.push({ event, ...(fields && { fields }) }) });
    return { api, solana, registry, logs };
  };
  const wormholeOf = (body: { tokens: { symbol: string; wormhole?: boolean }[] }) => Object.fromEntries(body.tokens.map((t) => [t.symbol, t.wormhole]));

  it("marks a copy when solana/programs/<cluster>.json carries wormholeTokenBridge and the setting is not set", async () => {
    const { api, registry } = setup();
    expect(wormholeOf((await api.get("/v1/tokens")).body)).toEqual({ wWORM: true, roSOL: undefined });
    expect(registry.state.programsCalls).toEqual(["devnet"]);
  });

  it("reads the file of the chain record's cluster: mainnet-beta is the file mainnet, testnet is testnet", async () => {
    const programs = { devnet: { wormholeTokenBridge: OTHER_PROGRAM }, mainnet: { wormholeTokenBridge: REGISTRY_PROGRAM }, testnet: { wormholeTokenBridge: OTHER_PROGRAM } };
    const main = setup({ registry: { programs, chain: withCluster("mainnet-beta") } });
    expect(wormholeOf((await main.api.get("/v1/tokens")).body).wWORM).toBe(true);
    expect(main.registry.state.programsCalls).toEqual(["mainnet"]);
    const test = setup({ registry: { programs, chain: withCluster("testnet") } });
    expect(wormholeOf((await test.api.get("/v1/tokens")).body).wWORM).toBeUndefined();
    expect(test.registry.state.programsCalls).toEqual(["testnet"]);
    expect(solanaProgramsFileOf("devnet")).toBe("devnet");
    expect(solanaProgramsFileOf("localnet")).toBeNull();
  });

  it("marks nothing, asks Solana nothing and logs once when the registry has no programs file", async () => {
    const { api, solana, logs } = setup({ registry: { programs: {} } });
    expect(wormholeOf((await api.get("/v1/tokens")).body)).toEqual({ wWORM: undefined, roSOL: undefined });
    await api.api.refresh();
    await api.api.refresh();
    expect(solana.state.calls).toEqual([]);
    expect(logs.filter((l) => l.event.startsWith("wormhole token bridge not known"))).toHaveLength(1);
    expect(logs[0]!.fields?.["reason"]).toMatch(/no solana\/programs\/devnet\.json/);
  });

  it("marks nothing and logs once when the file has no wormholeTokenBridge, or one that is not a Solana address", async () => {
    for (const programs of [{ devnet: { splToken: key(30) } }, { devnet: { wormholeTokenBridge: "" } }, { devnet: { wormholeTokenBridge: "0x0000000000000000000000000000000000000001" } }, { devnet: { wormholeTokenBridge: 7 } }]) {
      const { api, solana, logs } = setup({ registry: { programs } });
      expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBeUndefined();
      expect(solana.state.calls).toEqual([]);
      expect(logs).toHaveLength(1);
    }
  });

  it("marks nothing when the chain record names a cluster with no programs file", async () => {
    const { api, registry, logs } = setup({ registry: { programs: { devnet: { wormholeTokenBridge: REGISTRY_PROGRAM } }, chain: withCluster("localnet") } });
    expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBeUndefined();
    expect(registry.state.programsCalls).toEqual([]);
    expect(logs).toHaveLength(1);
  });

  it("reads the registry's chain record once for the chain config and the program together", async () => {
    const { api, registry } = setup();
    await Promise.all([api.get("/v1/tokens"), api.get("/v1/chains")]);
    expect(registry.state.chainCalls).toBe(1);
  });

  it("the setting wins over the registry, and with it set the programs file is never read", async () => {
    const { api, registry } = setup({ env: { WORMHOLE_TOKEN_BRIDGE_PROGRAM: OTHER_PROGRAM }, program: OTHER_PROGRAM });
    expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBe(true);
    expect(registry.state.programsCalls).toEqual([]);
    // A copy made by the registry's program is not one while the setting names another.
    const other = setup({ env: { WORMHOLE_TOKEN_BRIDGE_PROGRAM: OTHER_PROGRAM } });
    expect(wormholeOf((await other.api.get("/v1/tokens")).body).wWORM).toBeUndefined();
  });

  it("the setting works with no programs file at all", async () => {
    const { api } = setup({ registry: { programs: {} }, env: { WORMHOLE_TOKEN_BRIDGE_PROGRAM: REGISTRY_PROGRAM } });
    expect(wormholeOf((await api.get("/v1/tokens")).body).wWORM).toBe(true);
  });

  it("a registry outage keeps the last good program and the last good list, marked stale; a changed file is taken at the next refresh", async () => {
    const { api, registry } = setup();
    await api.get("/v1/tokens");
    registry.state.fail = true;
    await expect(api.api.refresh()).rejects.toThrow();
    const down = (await api.get("/v1/tokens")).body;
    expect(down.stale).toBe(true);
    expect(wormholeOf(down).wWORM).toBe(true);
    registry.state.fail = false;
    await api.api.refresh();
    const back = (await api.get("/v1/tokens")).body;
    expect(back.stale).toBe(false);
    expect(wormholeOf(back).wWORM).toBe(true);
  });

  it("a registry outage on a cold start is a 503, not an unmarked list", async () => {
    const { api, registry } = setup();
    registry.state.fail = true;
    expect((await api.get("/v1/tokens")).status).toBe(503);
  });
});

// AGGLAYER_ACTIVITY_FILTERS: which stored keys are one token, from the list and the registry's legacy rows (never from a symbol).
describe("token keys (the Activity filter)", () => {
  it("Rome's earlier wrapper of SOL is the listed SOL token's, and the Wormhole ETH wrapper is nobody's (legacy alone, MMMM); the list itself is unchanged", async () => {
    const api = makeApi();
    const before = (await api.get("/v1/tokens")).body;
    const keys = await api.api.tokens.keys(74);
    const sol = keys.of(74, LEGACY_WSOL);
    expect(sol.listed).toBe(`74:${WSOL_WRAPPER}`);
    expect(sol.keys.map((k) => k.address).sort()).toEqual([LEGACY_WSOL, WSOL_WRAPPER].sort());
    expect(keys.of(74, WSOL_WRAPPER)).toEqual(sol);
    expect(keys.of(74, LEGACY_WETH)).toMatchObject({ listed: null, legacy: true });
    expect(keys.of(74, WETH_WRAPPER).keys.map((k) => k.address)).not.toContain(LEGACY_WETH);
    // Another token that merely shares nothing but a name with SOL is its own.
    expect(keys.of(74, "0x00000000000000000000000000000000000000a3").keys).toHaveLength(1);
    expect((await api.get("/v1/tokens")).body).toEqual(before);
    // The registry is read once for the legacy rows and kept five minutes: a request inside that time never reads it.
    const reads = api.registry.state.tokenCalls;
    await api.api.tokens.keys(74);
    await api.api.tokens.keys(74);
    expect(api.registry.state.tokenCalls).toBe(reads);
  });

  it("a registry that cannot be read leaves the list's own keys (no legacy joins), never an error", async () => {
    const registry = fakeRegistry();
    const api = makeApi({ registry });
    await api.get("/v1/tokens");
    registry.state.fail = true;
    const keys = await api.api.tokens.keys(74);
    expect(keys.of(74, WSOL_WRAPPER).listed).toBe(`74:${WSOL_WRAPPER}`);
  });

  it("a legacy wrapper two steps from the listed one is its token's, whatever order the registry lists the rows in", async () => {
    const MID = "0x00000000000000000000000000000000000000b1";
    const row = (address: string, replacedBy: string) => ({ address, symbol: "wETH", name: "Rome ETH", decimals: 8, kind: "spl_wrapper", legacy: { replacedBy } });
    const rows = [row(LEGACY_WETH, MID), row(MID, WETH_WRAPPER)];
    for (const legacy of [rows, [...rows].reverse()]) {
      const listing = [...REGISTRY_TOKENS.filter((t) => !("legacy" in t && t.address === LEGACY_WETH)), ...legacy];
      const api = makeApi({ registry: registryOf(listing) });
      const keys = await api.api.tokens.keys(74);
      expect(keys.of(74, LEGACY_WETH).listed).toBe(`74:${WETH_WRAPPER}`);
      expect(keys.of(74, MID).listed).toBe(`74:${WETH_WRAPPER}`);
      expect(keys.of(74, WETH_WRAPPER).keys.map((k) => k.address).sort()).toEqual([LEGACY_WETH, MID, WETH_WRAPPER].sort());
    }
  });

  // The live registries' ETH shapes (2026-11-21), with fake addresses. Hadrian: the Wormhole wETH (its own Solana mint, `underlying`) is replaced by roETH, which Rome-minted ETH wrappers (a mint each, no `underlying`) follow up to the listed ETH; 0x09a0 is the owner's
  // first ETH setup, replaced by roETH. Rubicon: the Wormhole wETH is replaced by the listed ETH directly. The listed ETH's set holds the Rome-minted ones and never the Wormhole wETH.
  it("Hadrian shape: ETH's keys hold roETH, the Rome-minted predecessors and the owner's first ETH, never the Wormhole wETH", async () => {
    const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
    const [WORM, ROETH, P1, P2, OWNER] = [a(0x02ae), a(0x5757), a(0xb84a), a(0x685), a(0x09a0)];
    const row = (address: string, mintId: string, replacedBy: string, extra: object = {}) => ({ address, mintId, symbol: "ETH", name: "Ether (Rome)", decimals: 9, kind: "spl_wrapper", legacy: { replacedBy }, ...extra });
    const rows = [
      row(WORM, "WormholeWethMint", ROETH, { assetRef: "weth", underlying: { chain: "solana-devnet", asset: "ETH" } }),
      row(ROETH, "RoEthMint", P1, { assetRef: "eth" }),
      row(P1, "PredecessorOne", P2),
      row(P2, "PredecessorTwo", WETH_WRAPPER),
      row(OWNER, "OwnerEthMint", ROETH, { name: "Ether" }),
    ];
    for (const legacy of [rows, [...rows].reverse()]) {
      const api = makeApi({ registry: registryOf([...REGISTRY_TOKENS.filter((t) => !("legacy" in t && t.address === LEGACY_WETH)), ...legacy]) });
      const keys = await api.api.tokens.keys(74);
      for (const k of [ROETH, P1, P2, OWNER]) expect(keys.of(74, k).listed).toBe(`74:${WETH_WRAPPER}`);
      expect(keys.of(74, WETH_WRAPPER).keys.map((x) => x.address).sort()).toEqual([ROETH, P1, P2, OWNER, WETH_WRAPPER].sort());
      expect(keys.of(74, WORM)).toMatchObject({ listed: null, legacy: true });
    }
  });

  it("Rubicon shape: the Wormhole wETH replaced by the listed ETH directly is not ETH's; SOL's same-mint legacy wrapper still is", async () => {
    const WORM = "0x00000000000000000000000000000000000001e8";
    const rows = [
      { address: WORM, mintId: "WormholeWethMint", symbol: "wETH", name: "Rome Wrapped ETH", decimals: 8, kind: "spl_wrapper", assetRef: "weth", underlying: { chain: "solana", asset: "ETH" }, legacy: { replacedBy: WETH_WRAPPER, note: "ETH (Wormhole)" } },
    ];
    const api = makeApi({ registry: registryOf([...REGISTRY_TOKENS.filter((t) => !("legacy" in t && t.address === LEGACY_WETH)), ...rows]) });
    const keys = await api.api.tokens.keys(74);
    expect(keys.of(74, WORM)).toMatchObject({ listed: null, legacy: true });
    expect(keys.of(74, WETH_WRAPPER).keys.map((x) => x.address)).toEqual([WETH_WRAPPER]);
    expect(keys.of(74, LEGACY_WSOL).listed).toBe(`74:${WSOL_WRAPPER}`);
  });

  it("a token's set cut at its bound is said once per process, never silently", async () => {
    const extra = Array.from({ length: 20 }, (_, i) => ({ address: `0x00000000000000000000000000000000000000c${i.toString(16).padStart(2, "0")}`, mintId: WSOL, symbol: "wSOL", name: "Rome SOL", decimals: 9, kind: "spl_wrapper", legacy: { replacedBy: WSOL_WRAPPER } }));
    const logs: string[] = [];
    const listing = [...REGISTRY_TOKENS, ...extra];
    const registry = registryOf(listing);
    const api = makeApi({ registry, log: (event) => logs.push(event) });
    const keys = await api.api.tokens.keys(74);
    const asked = extra[19]!.address;
    expect(keys.of(74, asked).keys.map((k) => k.address)).toContain(asked);
    keys.of(74, WSOL_WRAPPER);
    expect(logs.filter((l) => l.includes("key set is cut"))).toHaveLength(1);
  });
});
