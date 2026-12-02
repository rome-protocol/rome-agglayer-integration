// The example checker (src/api/openapi/check-examples.ts) against a fake host that answers the way the testnet host does, with placeholder values:
// llms.txt's own examples all run and all fit the description; a wrong example, a wrong answer and a switch that is off are each caught.
import { describe, expect, it } from "vitest";
import { bindVariables, chainTable, checkChainTable, checkTexts, type Fetcher, type Options } from "../src/api/openapi/check-examples.js";
import { buildLlmsTxt } from "../src/api/openapi/llms.js";

const A = (n: number): string => `0x${n.toString(16).padStart(40, "0")}`;
const H = "https://host.test";
const net = (networkId: number, name: string) => ({ networkId, name });
const ROME = net(74, "Rome Test");
const SEPOLIA = net(0, "Chain Zero");
const row = (id: string, status: string, asToken = false) => ({
  id, direction: "in", source: SEPOLIA, destination: ROME, amount: "0", recipient: A(9), status, needsAttention: false, toSolanaWallet: false, fromSolanaWallet: false,
  stages: [{ status: "sent", txHash: null, at: "2026-11-01T00:00:00Z", explorerUrl: null }], createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
  ...(asToken && { token: { originNetwork: 0, address: A(3), symbol: "TKN", decimals: 6 } }),
});
const step = { id: "send", kind: "evm-tx", chain: "Chain Zero", networkId: 0, to: A(5), data: "0x", value: "0", label: "Send", oneTime: false, skipIf: null };
const message = { ...row("00000000-0000-4000-8000-000000000001", "received"), receiver: A(8), value: "0", dataHash: `0x${"1".repeat(64)}`, data: "0x", dataTooLarge: false, claimAfter: null, sourceTxHash: `0x${"2".repeat(64)}`, claimTxHash: null, sender: { networkId: 0, address: A(7), solanaWallet: false } };
const cost = { gasUnits: 1, cost: "1", symbol: "ETH" };
const quote = (direction: string, steps: unknown) => ({ direction, amount: "1000000", token: { address: A(3), originNetwork: 0, originToken: A(4) }, source: ROME, destination: SEPOLIA, sourceGas: cost, claimCost: cost, unavailable: {}, steps, etaSeconds: 300, stale: false, fee: null });

type Reply = [number, unknown, string?];
const ok = (body: unknown): Reply => [200, body];
function host(over: Record<string, Reply | ((url: URL) => Reply)> = {}, calls: string[] = []): Fetcher {
  const routes: Record<string, Reply | ((url: URL) => Reply)> = {
    "/v1/switches": [200, { outbound: true, inbound: true, messages: true, agentAccess: true, foreignSpl: true }],
    "/v1/chains": [200, { chains: [{ networkId: 74, name: "Rome Test", kind: "rome", vm: "evm", nativeSymbol: "USDC", nativeDecimals: 18, chainId: 200010 }, { networkId: 0, name: "Chain Zero", kind: "ethereum", vm: "evm", nativeSymbol: "ETH", nativeDecimals: 18, chainId: 11155111, etaInSeconds: 130, etaOutSeconds: 300 }], stale: false }],
    "/v1/tokens": ok({ tokens: [
      { address: A(1), mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Wrapped SOL", decimals: 9 },
      { address: A(2), mint: "m", symbol: "DAI", name: "DAI", decimals: 18, splDecimals: 9, originNetwork: 0, originToken: A(6), evm: { "0": A(6) } },
      { address: A(3), mint: "m2", symbol: "TKN", name: "Token", decimals: 6, splDecimals: 6, originNetwork: 0, originToken: A(4), evm: { "0": A(4) } },
    ] }),
    "/v1/messages": [200, { items: [{ ...message, status: "ready_to_claim", id: "00000000-0000-4000-8000-000000000002" }, message], next: "c" }],
    "/v1/transfers": [200, { items: [row("00000000-0000-4000-8000-000000000003", "received", true)], next: null, transfers: [] }],
    "/v1/tokens/origin": ok({ network: 0, address: A(4), born: { network: 0, ["token"]: A(4) } }),
    "/v1/rome/copy": [200, { originNetwork: 0, originToken: A(4), copies: [{ romeNetworkId: 74, address: A(3), state: "set_up" }], stale: false }],
    "/v1/openapi.json": [200, { openapi: "3.1.0" }],
    "/v1/tokens/info": [200, { network: 0, address: A(4), name: "Token", symbol: "TKN", decimals: 6 }],
    "/v1/balances": [200, { token: { symbol: "TKN", decimals: 6 }, balances: [{ networkId: 0, chain: "Chain Zero", holder: "evm", address: A(1), symbol: "TKN", amount: "0", asOf: "2026-11-01T00:00:00Z" }] }],
    "/v1/quote": (u) => [200, quote(u.searchParams.get("direction")!, [step])],
    "/v1/transfers/00000000-0000-4000-8000-000000000003": [200, { transfer: row("00000000-0000-4000-8000-000000000003", "received", true) }],
    "/v1/transfers/00000000-0000-4000-8000-000000000003/claim": [409, { error: "not_claimable", message: "This transfer is already complete.", reason: "complete" }],
    "/v1/messages/00000000-0000-4000-8000-000000000001": [200, message],
    "/v1/messages/00000000-0000-4000-8000-000000000001/claim": [200, { steps: [], message: "Already claimed." }],
    ...over,
  };
  return async (url) => {
    calls.push(url);
    const u = new URL(url);
    const r = routes[u.pathname];
    if (!r) return { status: 404, contentType: "application/json", text: JSON.stringify({ error: "not_found", message: "x" }) };
    const [status, body, ct] = typeof r === "function" ? r(u) : r;
    return { status, contentType: ct ?? "application/json", text: JSON.stringify(body) };
  };
}

const opts = (fetcher: Fetcher): Options => ({ base: H, agent: "test-agent", fetcher, pauseMs: 0, sleep: async () => {} });

describe("bindVariables", () => {
  it("binds the host, the Rome chain, another chain, a token born there that moves in whole units, an amount, and real rows", async () => {
    const v = await bindVariables(opts(host()));
    expect(v).toMatchObject({ SOLGATE: H, AGENT: "test-agent", CHAIN_ROME: "74", OTHER_NET: "0", TOKEN: A(3), OTHER_TOKEN: A(4), AMOUNT: "1000000", MESSAGE: "00000000-0000-4000-8000-000000000001", TRANSFER: "00000000-0000-4000-8000-000000000003" });
    expect(v["ACCOUNT"]).toMatch(/^0x0{39}1$/);
  });

  it("refuses to guess: no suitable token, or no row to read, is an error", async () => {
    await expect(bindVariables(opts(host({ "/v1/tokens": ok({ tokens: [ ] }) })))).rejects.toThrow(/no token born on the other chain/);
    await expect(bindVariables(opts(host({ "/v1/messages": [200, { items: [], next: null }] })))).rejects.toThrow(/feed is empty/);
    await expect(bindVariables(opts(host({ "/v1/chains": [503, {}] })))).rejects.toThrow(/answered 503/);
  });
});

describe("llms.txt examples", () => {
  const llms = [{ source: "llms.txt", text: buildLlmsTxt() }];

  it("every read-only example runs against the host and fits the description; the write examples are not run", async () => {
    const calls: string[] = [];
    const out = await checkTexts(opts(host({}, calls)), llms);
    expect(out.filter((r) => r.result === "failed"), JSON.stringify(out.filter((r) => r.result === "failed"))).toEqual([]);
    expect(out.length).toBeGreaterThanOrEqual(10);
    expect(out.every((r) => r.result === "ok")).toBe(true);
    // nothing but GETs of the host were made: every call is to the host, none to a write route's path with a body (the fetcher has no method at all)
    expect(calls.every((c) => c.startsWith(H))).toBe(true);
  });

  it("reaches the routes the text names: chains, tokens, balances, both quotes, the transfer, its claim, the message and its claim", async () => {
    const calls: string[] = [];
    await checkTexts(opts(host({}, calls)), llms);
    const paths = new Set(calls.map((c) => new URL(c).pathname));
    for (const p of ["/v1/switches", "/v1/chains", "/v1/tokens", "/v1/balances", "/v1/quote", "/v1/tokens/info", "/v1/transfers", "/v1/transfers/00000000-0000-4000-8000-000000000003", "/v1/transfers/00000000-0000-4000-8000-000000000003/claim", "/v1/messages/00000000-0000-4000-8000-000000000001", "/v1/messages/00000000-0000-4000-8000-000000000001/claim"]) expect(paths.has(p), p).toBe(true);
    const quotes = calls.filter((c) => new URL(c).pathname === "/v1/quote").map((c) => new URL(c).searchParams.get("direction"));
    expect(quotes).toEqual(["out", "in"]);
  });
});

describe("what the checker catches", () => {
  const one = (block: string) => [{ source: "g", text: `\`\`\`bash\n${block}\n\`\`\`\n` }];

  it("an answer that does not fit the description", async () => {
    const out = await checkTexts(opts(host({ "/v1/tokens/info": [200, { network: "zero", address: A(4) }] })), one("curl -s \"$SOLGATE/v1/tokens/info?network=$OTHER_NET&address=$OTHER_TOKEN\""));
    expect(out[0]).toMatchObject({ result: "failed" });
    expect(out[0]!.detail).toMatch(/does not fit the description/);
  });

  it("a status other than the one the example shows, and a route the description does not have", async () => {
    const bad = await checkTexts(opts(host({ "/v1/tokens/info": [400, { error: "bad_address", message: "x" }] })), one("curl -s \"$SOLGATE/v1/tokens/info?network=$OTHER_NET&address=$OTHER_TOKEN\""));
    expect(bad[0]!.detail).toMatch(/answered 400, the example shows a success/);
    const nope = await checkTexts(opts(host()), one("curl -s \"$SOLGATE/v1/not-a-route\""));
    expect(nope[0]!.detail).toMatch(/not a route of the description/);
  });

  it("an example that shows an error: the status and the code must match, and the code must be in the error table with that status", async () => {
    const text = "# expect 400 bad_amount\ncurl -sG \"$SOLGATE/v1/quote\" --data-urlencode amount=0";
    const err = (code: string, status = 400): Reply => [status, { error: code, message: "x", reason: "zero" }];
    const good = (await checkTexts(opts(host({ "/v1/quote": err("bad_amount") })), one(text)))[0]!;
    expect(good, good.detail).toMatchObject({ result: "ok" });
    expect((await checkTexts(opts(host({ "/v1/quote": err("bad_direction") })), one(text)))[0]!.detail).toMatch(/the error code is bad_direction, the example says bad_amount/);
    expect((await checkTexts(opts(host({ "/v1/quote": err("bad_amount", 404) })), one(text)))[0]!.detail).toMatch(/answered 404, the example says 400/);
    const wrongTable = "# expect 403 bad_amount\ncurl -sG \"$SOLGATE/v1/quote\" --data-urlencode amount=0";
    expect((await checkTexts(opts(host({ "/v1/quote": err("bad_amount", 403) })), one(wrongTable)))[0]!.detail).toMatch(/error table has no bad_amount with status 403/);
  });

  it("a route behind a switch that is off, or that the host does not publish, is skipped and said so; one that is on is run", async () => {
    const off = await checkTexts(opts(host({ "/v1/switches": [200, { outbound: true, messages: false }] })), one("curl -s \"$SOLGATE/v1/messages/$MESSAGE\""));
    expect(off[0]).toMatchObject({ result: "skipped", detail: "the messages switch is off on this host" });
    const unknown = await checkTexts(opts(host({ "/v1/switches": [200, { outbound: true }] })), one("curl -s \"$SOLGATE/v1/messages/$MESSAGE\""));
    expect(unknown[0]).toMatchObject({ result: "skipped" });
    const on = await checkTexts(opts(host()), one("curl -s \"$SOLGATE/v1/messages/$MESSAGE\""));
    expect(on[0]).toMatchObject({ result: "ok" });
  });

  it("a command it cannot read, an unbound name, another host, and a write (which it never calls)", async () => {
    const calls: string[] = [];
    const out = await checkTexts(opts(host({}, calls)), one([
      "curl --proxy x \"$SOLGATE/v1/chains\"",
      "curl -s \"$SOLGATE/v1/$NOPE\"",
      "curl -s \"https://other.test/v1/chains\"",
      "curl -s -X POST \"$SOLGATE/v1/transfers\" -d '{}'",
    ].join("\n")));
    expect(out.map((r) => r.result)).toEqual(["failed", "failed", "failed", "shown"]);
    expect(out[0]!.detail).toMatch(/unsupported curl option/);
    expect(out[1]!.detail).toMatch(/unbound variable/);
    expect(out[2]!.detail).toMatch(/not the host under test/);
    expect(out[3]!.detail).toMatch(/never run/);
    expect(calls.some((c) => c.includes("other.test"))).toBe(false);
  });

  it("a busy answer is tried again", async () => {
    let n = 0;
    const f = host();
    const flaky: Fetcher = async (u, i) => (new URL(u).pathname === "/v1/chains" && n++ === 0 ? { status: 502, contentType: "text/plain", text: "bad gateway" } : f(u, i));
    expect((await checkTexts(opts(flaky), one("curl -s \"$SOLGATE/v1/chains\"")))[0]).toMatchObject({ result: "ok" });
  });
});

describe("the chain table", () => {
  const table = [
    "<!-- chains:begin -->",
    "| Chain | Network id | Chain id | Gas coin |",
    "|---|---|---|---|",
    "| Rome Test | 74 | 200010 | USDC |",
    "| Chain Zero | 0 | 11155111 | ETH |",
    "<!-- chains:end -->",
  ].join("\n");

  it("is read from between its markers, and absent when there are none", () => {
    expect(chainTable(table)).toEqual([{ name: "Rome Test", networkId: 74, chainId: 200010, coin: "USDC" }, { name: "Chain Zero", networkId: 0, chainId: 11155111, coin: "ETH" }]);
    expect(chainTable("no table")).toBeNull();
  });

  it("agrees with the host's chains, and names every difference otherwise", async () => {
    expect(await checkChainTable(opts(host()), chainTable(table)!)).toEqual([]);
    const wrong = chainTable(table.replace("11155111", "1").replace("| Rome Test | 74 | 200010 | USDC |\n", "| Other | 99 | 5 | X |\n"))!;
    const problems = await checkChainTable(opts(host()), wrong);
    expect(problems).toEqual([
      "the host serves network 74 (Rome Test) and the table lacks it",
      "network 0: the table says Chain Zero, 1, ETH; the host says Chain Zero, 11155111, ETH",
      "the table has network 99 (Other) and the host does not serve it",
    ]);
  });
});
