import { decodeFunctionData, encodeFunctionResult, zeroAddress, type Abi, type Hex } from "viem";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOKUTO_ENV, WSOL, WSOL_WRAPPER, XLAYER_ENV, XL_WETH, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";
import { CLASSIC, SOLANA_ROME_ADDRESS, SOLANA_WALLET, TOKEN_2022, EVM_WALLET } from "./routes-helpers.js";
import { bridgeAbi, erc20Abi, helperAbi } from "../src/routes/abis.js";
import { createBalanceReads, type BalanceReads, type RouteReads } from "../src/routes/reader.js";
import { tokenAccountOf } from "../src/routes/steps.js";

const SEPOLIA_COPY = "0x00000000000000000000000000000000000000e2";
const SOURCE_BORN = "0x00000000000000000000000000000000000000e1";
const OTHER_COPY = "0x00000000000000000000000000000000000000e3";
const ROME_SIDE = "0x00000000000000000000000000000000000000a5";
const WETH = "0x00000000000000000000000000000000000000d9";
const ETH_NATIVE = 3_000_000_000_000_000_000n;

/** What the fake chains hold: balances by `network:token:owner` (token "native" is the chain's own coin), and what the bridges map. */
function world() {
  const w = {
    held: new Map<string, bigint>(),
    solana: new Map<string, bigint>(),
    /** Where Rome's bridge says a token was born; the zero address when it made none. */
    romeWrapped: { network: 0, token: zeroAddress as string },
    /** What each chain's bridge answers to getTokenWrappedAddress. */
    wrappedOn: new Map<number, string>(),
    /** What each chain's bridge says its coin is: Other Chain's coin is OC (born on Ethereum), with no WETH token; every other chain has ETH as its coin (Rome's WETH token is WETH). */
    coins: new Map<number, { gasNetwork: number; gasAddress: string; weth: string }>([[9, { gasNetwork: 0, gasAddress: "0x00000000000000000000000000000000000000c0", weth: zeroAddress }]]),
    down: new Set<number>(),
    solanaDown: false,
    tokenProgram: CLASSIC,
    asked: [] as string[],
  };
  const put = (network: number, token: string, owner: string, amount: bigint) => w.held.set(`${network}:${token}:${owner.toLowerCase()}`, amount);
  const abis: Abi[] = [bridgeAbi, erc20Abi, helperAbi];
  const reads: RouteReads = {
    async evmCall(networkId, call) {
      if (w.down.has(networkId)) throw new Error("the node did not answer");
      for (const abi of abis) {
        let d: { functionName: string; args?: readonly unknown[] | undefined };
        try {
          d = decodeFunctionData({ abi, data: call.data });
        } catch {
          continue;
        }
        const args = (d.args ?? []).map((a) => (typeof a === "string" ? a.toLowerCase() : a));
        w.asked.push(`${networkId}:${d.functionName}`);
        const answer = (value: unknown): Hex => encodeFunctionResult({ abi, functionName: d.functionName, result: value } as never);
        switch (d.functionName) {
          case "balanceOf": return answer(w.held.get(`${networkId}:${call.to.toLowerCase()}:${args[0]}`) ?? 0n);
          case "wrappedTokenToTokenInfo": return answer([w.romeWrapped.network, w.romeWrapped.token]);
          case "getTokenWrappedAddress": return answer(w.wrappedOn.get(networkId) ?? zeroAddress);
          case "WETHToken": return answer(w.coins.get(networkId)?.weth ?? (networkId === 7 ? WETH : zeroAddress));
          case "gasTokenMetadata": return answer("0x");
          case "gasTokenNetwork": return answer(w.coins.get(networkId)?.gasNetwork ?? 0);
          case "gasTokenAddress": return answer(w.coins.get(networkId)?.gasAddress ?? zeroAddress);
          case "mint_info": return answer([pubkeyToBytes32(w.tokenProgram), 9, `0x${"0".repeat(64)}`, 0, 0]);
          default: throw new Error(`unexpected read ${d.functionName}`);
        }
      }
      throw new Error("unexpected call");
    },
    async solanaAccountExists() {
      throw new Error("not read by balances");
    },
  };
  const balanceReads: BalanceReads = {
    async nativeBalance(networkId, address) {
      if (w.down.has(networkId)) throw new Error("the node did not answer");
      w.asked.push(`${networkId}:native`);
      return w.held.get(`${networkId}:native:${address.toLowerCase()}`) ?? 0n;
    },
    async solanaTokenBalance(account) {
      if (w.solanaDown) throw new Error("the node did not answer");
      w.asked.push("solana:account");
      return w.solana.get(account) ?? 0n;
    },
  };
  return { w, put, reads, balanceReads };
}

function setup(opts: Parameters<typeof makeApi>[0] = {}) {
  const chain = world();
  return { ...makeApi({ reads: chain.reads, balanceReads: chain.balanceReads, warmRoutes: true, ...opts }), chain };
}
const URL_FOR = (over: Record<string, string | undefined> = {}) =>
  "/v1/balances?" + new URLSearchParams(Object.entries({ token: WSOL_WRAPPER, evm: EVM_WALLET, solana: SOLANA_WALLET, ...over }).filter((e): e is [string, string] => e[1] !== undefined));
const by = (body: { balances: { chain: string; holder: string; amount: string | null }[] }, chain: string, holder: string) => body.balances.find((b) => b.chain === chain && b.holder === holder);

describe("balances of a token on every chain", () => {
  it("reads each (chain, holder): Rome for both wallets, the Solana token account, the wrapped copies, and says why a chain has none", async () => {
    const t = setup();
    t.chain.put(7, WSOL_WRAPPER, EVM_WALLET, 11n);
    t.chain.put(7, WSOL_WRAPPER, SOLANA_ROME_ADDRESS, 22n);
    t.chain.w.solana.set(tokenAccountOf(SOLANA_WALLET, WSOL, CLASSIC), 33n);
    t.chain.w.wrappedOn.set(0, SEPOLIA_COPY);
    t.chain.put(0, SEPOLIA_COPY, EVM_WALLET, 44n);
    // The other chain's bridge holds no copy yet; chain 11 has no bridge and no node.
    const { status, body } = await t.get(URL_FOR());
    expect(status).toBe(200);
    expect(body.token).toEqual({ symbol: "roSOL", decimals: 9 });
    expect(body.balances.map((b: { holder: string; chain: string }) => `${b.chain}/${b.holder}`)).toEqual([
      "Rome Hadrian/evm", "Rome Hadrian/solana-rome", "Solana/solana", "Ethereum Sepolia/evm", "Other Chain/evm", "No Service Chain/evm",
    ]);
    expect(body.balances.slice(0, 5)).toEqual([
      { networkId: 7, chain: "Rome Hadrian", holder: "evm", symbol: "roSOL", address: EVM_WALLET, amount: "11", asOf: expect.any(String) },
      { networkId: 7, chain: "Rome Hadrian", holder: "solana-rome", symbol: "roSOL", address: SOLANA_ROME_ADDRESS, amount: "22", asOf: expect.any(String) },
      { networkId: null, chain: "Solana", holder: "solana", symbol: "roSOL", address: SOLANA_WALLET, amount: "33", asOf: expect.any(String) },
      { networkId: 0, chain: "Ethereum Sepolia", holder: "evm", symbol: "roSOL", address: EVM_WALLET, amount: "44", asOf: expect.any(String) },
      { networkId: 9, chain: "Other Chain", holder: "evm", symbol: "roSOL", address: EVM_WALLET, amount: "0", asOf: expect.any(String) },
    ]);
    expect(Number.isNaN(Date.parse(body.balances[0].asOf))).toBe(false);
    expect(body.balances[5]).toMatchObject({ networkId: 11, amount: null, error: "unavailable" });
  });

  it("reads the Solana token account under the mint's own token program (Token-2022)", async () => {
    const t = setup();
    t.chain.w.tokenProgram = TOKEN_2022;
    t.chain.w.solana.set(tokenAccountOf(SOLANA_WALLET, WSOL, TOKEN_2022), 77n);
    t.chain.w.solana.set(tokenAccountOf(SOLANA_WALLET, WSOL, CLASSIC), 1n);
    const { body } = await t.get(URL_FOR({ evm: undefined }));
    expect(by(body, "Solana", "solana")?.amount).toBe("77");
  });

  it("finds a Rome-born token's copy on each chain through that chain's bridge, and a token born on a chain at its origin", async () => {
    const t = setup();
    t.chain.w.romeWrapped = { network: 0, token: SOURCE_BORN };
    t.chain.w.wrappedOn.set(9, OTHER_COPY);
    t.chain.put(0, SOURCE_BORN, EVM_WALLET, 5n);
    t.chain.put(9, OTHER_COPY, EVM_WALLET, 6n);
    const { body } = await t.get(URL_FOR({ token: WSOL_WRAPPER, solana: undefined }));
    expect(by(body, "Ethereum Sepolia", "evm")?.amount).toBe("5");
    expect(by(body, "Other Chain", "evm")?.amount).toBe("6");
    // The origin chain is read at the origin token itself: its bridge is not asked for a copy.
    expect(t.chain.w.asked.filter((a) => a === "0:getTokenWrappedAddress")).toEqual([]);
    expect(t.chain.w.asked).toContain("9:getTokenWrappedAddress");
  });

  it("answers ETH as the chain's own coin where it is ETH, and as Rome's WETH token on Rome", async () => {
    const t = setup();
    t.chain.put(0, "native", EVM_WALLET, ETH_NATIVE);
    t.chain.put(7, WETH, EVM_WALLET, 8n);
    t.chain.put(7, WETH, SOLANA_ROME_ADDRESS, 9n);
    const { status, body } = await t.get(URL_FOR({ token: zeroAddress }));
    expect(status).toBe(200);
    expect(body.token).toEqual({ symbol: "ETH", decimals: 18 });
    // No Solana token account for ETH, and no entry for a chain whose bridge says its coin is not ETH and that has no WETH token (Other Chain). A chain whose bridge is not known (No Service Chain) is unavailable.
    expect(body.balances.map((b: { chain: string; holder: string; amount: string }) => `${b.chain}/${b.holder}=${b.amount}`)).toEqual([
      "Rome Hadrian/evm=8", "Rome Hadrian/solana-rome=9", `Ethereum Sepolia/evm=${ETH_NATIVE}`, "No Service Chain/evm=null",
    ]);
  });

  it("omits the holders not given", async () => {
    const t = setup();
    const evm = (await t.get(URL_FOR({ solana: undefined }))).body.balances.map((b: { holder: string }) => b.holder);
    expect(evm).toEqual(["evm", "evm", "evm", "evm"]);
    const solana = (await t.get(URL_FOR({ evm: undefined }))).body.balances.map((b: { holder: string }) => b.holder);
    expect(solana).toEqual(["solana-rome", "solana"]);
    expect((await t.get(URL_FOR({ evm: undefined, solana: undefined }))).body).toEqual({ token: { symbol: "roSOL", decimals: 9 }, balances: [] });
  });

  it("answers the chains that can when one node fails, and does not keep the failure", async () => {
    const t = setup();
    t.chain.w.wrappedOn.set(0, SEPOLIA_COPY);
    t.chain.put(0, SEPOLIA_COPY, EVM_WALLET, 44n);
    t.chain.put(7, WSOL_WRAPPER, EVM_WALLET, 11n);
    t.chain.w.down.add(0);
    t.chain.w.solanaDown = true;
    const { status, body } = await t.get(URL_FOR());
    expect(status).toBe(200);
    expect(by(body, "Ethereum Sepolia", "evm")).toMatchObject({ amount: null, error: "unavailable" });
    expect(by(body, "Solana", "solana")).toMatchObject({ amount: null, error: "unavailable" });
    expect(by(body, "Rome Hadrian", "evm")).toMatchObject({ amount: "11" });
    expect(JSON.stringify(body)).not.toMatch(/example|node did not answer/);
    t.chain.w.down.clear();
    t.chain.w.solanaDown = false;
    expect(by((await t.get(URL_FOR())).body, "Ethereum Sepolia", "evm")).toMatchObject({ amount: "44" });
  });

  it("keeps each read 10 s under a key with the Rome chain id, so the same request again asks no node", async () => {
    const t = setup();
    t.chain.put(7, WSOL_WRAPPER, EVM_WALLET, 11n);
    const first = (await t.get(URL_FOR())).body;
    // The chain with no node is the one read that is not kept (it is asked again; the others are not).
    const reads = () => t.chain.w.asked.filter((a) => !a.endsWith("wrappedTokenToTokenInfo"));
    const asked = reads().length;
    const keys = [...t.redis.data.keys()].filter((k) => k.startsWith("agglayer:balance:"));
    expect(keys).toContain(`agglayer:balance:200010:7:evm:${WSOL_WRAPPER}:${EVM_WALLET}`);
    expect(keys).toContain(`agglayer:balance:200010:7:solana-rome:${WSOL_WRAPPER}:${SOLANA_ROME_ADDRESS}`);
    expect(keys).toContain(`agglayer:balance:200010:solana:solana:${WSOL_WRAPPER}:${SOLANA_WALLET}`);
    expect(keys.every((k) => t.redis.ttls.get(k) === 10)).toBe(true);
    const again = (await t.get(URL_FOR())).body;
    expect(reads().length).toBe(asked);
    expect(again.balances.slice(0, 5)).toEqual(first.balances.slice(0, 5));
    t.chain.put(7, WSOL_WRAPPER, EVM_WALLET, 12n);
    t.redis.advance(11);
    expect(by((await t.get(URL_FOR())).body, "Rome Hadrian", "evm")?.amount).toBe("12");
  });

  it("refuses an unknown token and a bad address before any read", async () => {
    const t = setup();
    for (const token of [undefined, "", "nope", "0x00000000000000000000000000000000000000ff", "0x00000000000000000000000000000000000000a4"]) {
      const r = await t.get(URL_FOR({ token }));
      expect([r.status, r.body.error]).toEqual([400, "unknown_token"]);
    }
    for (const evm of ["0x12", "not-an-address"]) expect((await t.get(URL_FOR({ evm }))).body.error).toBe("bad_wallet");
    for (const solana of ["0x00000000000000000000000000000000000000c1", "short"]) expect((await t.get(URL_FOR({ solana }))).body.error).toBe("bad_wallet");
    // A repeated key reaches the service as an array: a 400 by design, never a 500.
    const twice = (key: string, value: string) => `/v1/balances?token=${WSOL_WRAPPER}&evm=${EVM_WALLET}&solana=${SOLANA_WALLET}`.replace(new RegExp(`${key}=[^&]*`), `${key}=${value}&${key}=${value}`);
    for (const [key, value, error] of [["token", WSOL_WRAPPER, "unknown_token"], ["evm", EVM_WALLET, "bad_wallet"], ["solana", SOLANA_WALLET, "bad_wallet"]] as const) {
      const r = await t.get(twice(key, value));
      expect([r.status, r.body.error]).toEqual([400, error]);
    }
    expect(t.chain.w.asked).toEqual([]);
    expect((await t.get(URL_FOR({ evm: EVM_WALLET.toUpperCase().replace("0X", "0x") }))).status).toBe(200);
  });

  it("is not gated by the switches, and a token the list does not carry (ROME_SIDE) is unknown", async () => {
    const t = setup({ env: { AGGLAYER_OUTBOUND_ENABLED: "false", AGGLAYER_INBOUND_ENABLED: "false" } });
    expect((await t.get(URL_FOR())).status).toBe(200);
    expect((await t.get(URL_FOR({ token: ROME_SIDE }))).status).toBe(400);
  });

  it("rate-limits per client address, and the window reopens", async () => {
    let clock = 0;
    const t = setup({ balanceLimit: { max: 2, windowMs: 1000, now: () => clock } });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.get(URL_FOR())).status);
    expect(statuses).toEqual([200, 200, 429]);
    expect((await t.get(URL_FOR())).body.error).toBe("rate_limited");
    clock = 1500;
    expect((await t.get(URL_FOR())).status).toBe(200);
  });

  it("counts a request only when it reads a chain: an answer kept 10 s costs nothing, a request with nothing to read costs nothing", async () => {
    const t = setup({ balanceLimit: { max: 1, windowMs: 60_000, now: () => 0 } });
    const mine = URL_FOR({ evm: undefined });
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await t.get(mine)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
    for (let i = 0; i < 3; i++) expect((await t.get(URL_FOR({ evm: undefined, solana: undefined }))).status).toBe(200);
    // Another holder is a read the cache does not have: the second count of the window, over the limit of one.
    const other = await t.get(URL_FOR({ evm: undefined, solana: "11111111111111111111111111111112" }));
    expect([other.status, other.body.error]).toEqual([429, "rate_limited"]);
  });

  it("counts clients by the address the trusted proxy forwards", async () => {
    const t = setup({ env: { TRUST_PROXY: "10.0.0.0/8" }, balanceLimit: { max: 1, windowMs: 60_000, now: () => 0 } });
    // Each ask is for another holder, so it misses the cache and is counted (an answer from the cache is not).
    let n = 0;
    const hit = async (ip: string) => (await t.app.inject({ method: "GET", url: URL_FOR({ evm: `0x${(++n).toString(16).padStart(40, "0")}`, solana: undefined }), remoteAddress: "10.0.0.5", headers: { "x-forwarded-for": ip } })).statusCode;
    expect([await hit("203.0.113.1"), await hit("203.0.113.2"), await hit("203.0.113.2")]).toEqual([200, 200, 429]);
  });
});

describe("the Solana node of the balances", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** The API built as the server builds it (no balanceReads), with every node call going to a stubbed fetch that records its URL. */
  function served(env: Record<string, string>) {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      urls.push(url);
      const { method } = JSON.parse(init.body);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: method === "getTokenAccountBalance" ? { value: { amount: "55" } } : "0x0" }), { status: 200 });
    });
    const chain = world();
    return { urls, ...makeApi({ reads: chain.reads, warmRoutes: true, env }) };
  }
  const solanaOnly = URL_FOR({ evm: undefined });

  it("never asks the registry's Solana URL: with SOLANA_RPC_URL unset the Solana entry is unavailable", async () => {
    const t = served({});
    const { status, body } = await t.get(solanaOnly);
    expect(status).toBe(200);
    expect(by(body, "Solana", "solana")).toMatchObject({ amount: null, error: "unavailable" });
    expect(t.urls.filter((u) => u.includes("solana"))).toEqual([]);
  });

  it("reads SOLANA_RPC_URL when it is set", async () => {
    const t = served({ SOLANA_RPC_URL: "https://own-solana-node.example" });
    const { body } = await t.get(solanaOnly);
    expect(by(body, "Solana", "solana")?.amount).toBe("55");
    expect(t.urls).toEqual(["https://own-solana-node.example"]);
  });
});

describe("balance node reads", () => {
  const rpcFetch = (answer: (method: string, params: unknown[]) => unknown): typeof fetch =>
    (async (_url: unknown, init: { body: string }) => {
      const { method, params } = JSON.parse(init.body);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(answer(method, params) as object) }), { status: 200 });
    }) as never;
  const reads = (fetch: typeof globalThis.fetch) => createBalanceReads({ rpcFor: async () => "https://node.example", solanaRpc: async () => "https://solana.example", fetch });

  it("reads a chain's coin with eth_getBalance", async () => {
    const seen: unknown[][] = [];
    const r = reads(rpcFetch((m, p) => (seen.push([m, ...p]), { result: "0x2a" })));
    expect(await r.nativeBalance(0, EVM_WALLET)).toBe(42n);
    expect(seen).toEqual([["eth_getBalance", EVM_WALLET, "latest"]]);
    await expect(reads(rpcFetch(() => ({ error: { code: -32000, message: "https://key.example/secret" } }))).nativeBalance(0, EVM_WALLET)).rejects.toThrow(/^eth_getBalance failed$/);
  });

  it("reads a token account's amount; an account that does not exist holds zero; an outage is an error", async () => {
    expect(await reads(rpcFetch(() => ({ result: { value: { amount: "123456789012345678901" } } }))).solanaTokenBalance("acct")).toBe(123456789012345678901n);
    expect(await reads(rpcFetch(() => ({ error: { code: -32602, message: "Invalid param: could not find account" } }))).solanaTokenBalance("acct")).toBe(0n);
    await expect(reads(rpcFetch(() => ({ error: { code: 429, message: "rate limited" } }))).solanaTokenBalance("acct")).rejects.toThrow();
    await expect(reads(rpcFetch(() => ({ result: { value: {} } }))).solanaTokenBalance("acct")).rejects.toThrow();
  });
});

describe("ETH on a chain whose coin is not ETH", () => {
  const multi = () => {
    const t = setup({ registry: fakeRegistry(), env: multiChainEnv(XLAYER_ENV, BOKUTO_ENV) });
    // X Layer's coin is OKB (born on Ethereum) and ETH there is its WETH token; Katana Bokuto's coin is ETH.
    t.chain.w.coins.set(39, { gasNetwork: 0, gasAddress: "0x00000000000000000000000000000000000000c9", weth: XL_WETH });
    return t;
  };

  it("is the WETH token's balance where the coin is OKB, and the coin's where the coin is ETH", async () => {
    const t = multi();
    t.chain.put(39, XL_WETH, EVM_WALLET, 12n);
    t.chain.put(39, "native", EVM_WALLET, 999n); // OKB: never counted as ETH
    t.chain.put(37, "native", EVM_WALLET, 34n);
    const { body } = await t.get(URL_FOR({ token: zeroAddress, solana: undefined }));
    expect(by(body, "X Layer testnet", "evm")?.amount).toBe("12");
    expect(by(body, "Bokuto", "evm")?.amount).toBe("34");
    expect(t.chain.w.asked).not.toContain("39:native");
    // A chain with neither ETH as its coin nor a WETH token (Other Chain's OC) shows no ETH balance at all.
    expect(by(body, "Other Chain", "evm")).toBeUndefined();
  });

  it("keeps a chain whose bridge cannot be read as an unavailable entry, and the others answer", async () => {
    const t = multi();
    t.chain.w.down.add(39);
    const { body } = await t.get(URL_FOR({ token: zeroAddress, solana: undefined }));
    expect(by(body, "X Layer testnet", "evm")).toMatchObject({ amount: null, error: "unavailable" });
    expect(by(body, "Bokuto", "evm")?.amount).not.toBeNull();
  });
});
