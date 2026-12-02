import { describe, expect, it } from "vitest";
import { AggkitError } from "../src/aggkit/client.js";
import { EVM_WALLET, RECIPIENT, emptyWorld, fakeReads } from "./routes-helpers.js";
import { AGGKIT_URL, OFF_SWITCHES, FEE_RECIPIENT, OTHER_CHAIN_URL, RECEIVE_ENV, REGISTRY_AGGLAYER, WETH_WRAPPER, WSOL_WRAPPER, fakeAggkit, fakeRegistry, makeApi } from "./api-helpers.js";

const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", token: WSOL_WRAPPER, destination: "0", amount: "1500000000", ...over });

/** The API with the chains' bridges answering (an inbound quote asks the source chain's bridge where the token was born). A token the world does not map as a copy was born on the source chain. */
const withChains = (patch: Partial<ReturnType<typeof emptyWorld>> = {}, extra: Parameters<typeof makeApi>[0] = {}) => {
  const chain = fakeReads({ ...emptyWorld(), ...patch });
  return { ...makeApi({ ...extra, reads: chain.reads, warmRoutes: true }), chain };
};

describe("outbound quote", () => {
  it("returns source gas, claim cost and the expected time", async () => {
    const api = makeApi();
    const { status, body } = await api.get(OUT());
    expect(status).toBe(200);
    expect(body).toMatchObject({
      direction: "out", amount: "1500000000", stale: false,
      token: { address: WSOL_WRAPPER, symbol: "roSOL", decimals: 9 },
      source: { networkId: 7, name: "Rome Hadrian" },
      destination: { networkId: 0, name: "Ethereum Sepolia" },
      sourceGas: { gasUnits: 250_000, cost: "4250000000000000", symbol: "USDC" },
      claimCost: { gasUnits: 110_000, cost: "1870000000000000", symbol: "ETH", applicable: "repeat_claim" },
      etaSeconds: 1200,
    });
  });

  it("asks our AggKit for the Rome source gas and for a claim on a network it serves", async () => {
    const api = makeApi();
    await api.get(OUT());
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 7, tokenAddress: WSOL_WRAPPER }]);
    expect(api.aggkit.state.claim).toEqual([{ networkId: 0, originNetwork: 7, originTokenAddress: WSOL_WRAPPER }]);
    expect(new Set(api.aggkit.state.urls)).toEqual(new Set([AGGKIT_URL]));
  });

  it("reads the claim cost of another chain from that chain's own bridge service", async () => {
    const api = makeApi();
    const { body } = await api.get(OUT({ destination: "9" }));
    expect(body.claimCost).toMatchObject({ symbol: "OC" });
    expect(api.aggkit.state.claim).toEqual([{ networkId: 9, originNetwork: 7, originTokenAddress: WSOL_WRAPPER }]);
    expect(api.aggkit.state.urls).toContain(OTHER_CHAIN_URL);
  });

  it("says so, and still quotes the rest, when a chain has no bridge service", async () => {
    const api = makeApi();
    const { status, body } = await api.get(OUT({ destination: "11" }));
    expect(status).toBe(200);
    expect(body.claimCost).toBeNull();
    expect(body.unavailable.claimCost).toMatch(/bridge service/i);
    expect(body.sourceGas).not.toBeNull();
    expect(body.etaSeconds).toBeNull();
  });

  it("caches a quote for 30 s by token, destination and amount size", async () => {
    const api = makeApi();
    await api.get(OUT({ amount: "1500000000" }));
    const calls = api.aggkit.state.calls;
    await api.get(OUT({ amount: "9999999999" })); // same size: same key
    expect(api.aggkit.state.calls).toBe(calls);
    expect(api.redis.ttls.get(`agglayer:quote:out:7:${WSOL_WRAPPER}:0:10`)).toBe(30);
    await api.get(OUT({ amount: "15000000000" })); // one digit longer: a new key
    expect(api.aggkit.state.calls).toBe(calls * 2);
    await api.get(OUT({ destination: "9" }));
    expect(api.aggkit.state.calls).toBeGreaterThan(calls * 2);
  });

  it("echoes the asked amount, not the cached one", async () => {
    const api = makeApi();
    await api.get(OUT({ amount: "1500000000" }));
    expect((await api.get(OUT({ amount: "9999999999" }))).body.amount).toBe("9999999999");
  });

  it("serves the last good quote, marked stale, when AggKit is down", async () => {
    const api = makeApi();
    await api.get(OUT());
    for (const k of [...api.redis.data.keys()].filter((k) => k.startsWith("agglayer:quote:") && !k.endsWith(":last"))) api.redis.data.delete(k);
    api.aggkit.state.fail = true;
    const { status, body } = await api.get(OUT());
    expect(status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.sourceGas.cost).toBe("4250000000000000");
  });

  it("answers 503 when AggKit is down and there is no earlier quote", async () => {
    const aggkit = fakeAggkit();
    aggkit.state.fail = true;
    const { status, body } = await makeApi({ aggkit }).get(OUT());
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
  });

  it("quotes a token that is not in the list (a wrapper just created, or made by someone else), with no symbol or decimals", async () => {
    const api = makeApi();
    const unlisted = "0x1111111111111111111111111111111111111111";
    const { status, body } = await api.get(OUT({ token: unlisted }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: unlisted, symbol: null, decimals: null });
    expect(body.sourceGas).not.toBeNull();
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 7, tokenAddress: unlisted }]);
  });

  it("keeps the last good copy of a quote for 10 minutes, not a day, because its key comes from the user", async () => {
    const api = makeApi();
    await api.get(OUT({ token: "0x1111111111111111111111111111111111111111" }));
    const last = [...api.redis.ttls].filter(([k]) => k.startsWith("agglayer:quote:") && k.endsWith(":last"));
    expect(last).toHaveLength(1);
    expect(last[0]![1]).toBe(600);
  });

  it("when only the claim estimate fails, the quote keeps the source gas and says why the claim cost is missing", async () => {
    const api = makeApi();
    api.aggkit.state.claimError = new AggkitError("bridge service answered 503: no samples for this token class", 503);
    const { status, body } = await api.get(OUT());
    expect(status).toBe(200);
    expect(body.sourceGas).toMatchObject({ gasUnits: 250_000 });
    expect(body.claimCost).toBeNull();
    // Solgate's own words: an outside service's explanation is never passed on (the model's rule on third-party words).
    expect(body.unavailable.claimCost).toBe("The claim cost could not be priced.");
    expect(body.unavailable.sourceGas).toBeUndefined();
  });

  it("when only the source estimate fails the other way round, and a network failure on one line does not hide the other", async () => {
    const api = makeApi();
    api.aggkit.state.bridgeError = new AggkitError("bridge service answered 400: unknown token", 400);
    const first = (await api.get(OUT())).body;
    expect(first.sourceGas).toBeNull();
    expect(first.unavailable.sourceGas).toBe("The network fee could not be priced.");
    expect(first.claimCost).not.toBeNull();
  });

  it("when both lines are answered with an error, the quote is still returned, each line with its reason", async () => {
    const api = makeApi();
    api.aggkit.state.bridgeError = new AggkitError("bridge service answered 503: no samples", 503);
    api.aggkit.state.claimError = new AggkitError("bridge service answered 503: no estimator", 503);
    const { status, body } = await api.get(OUT());
    expect(status).toBe(200);
    expect(body.sourceGas).toBeNull();
    expect(body.claimCost).toBeNull();
    expect(body.unavailable.sourceGas).toBe("The network fee could not be priced.");
    expect(body.unavailable.claimCost).toBe("The claim cost could not be priced.");
  });

  it("never serves AggKit's explanation or its label: ETH out of Rome is a lock on Ethereum and parked units on Rome, whatever the estimator says", async () => {
    const api = makeApi();
    api.aggkit.state.claimError = new AggkitError("bridge service answered 400: fee estimate bad request: origin_network 0 with origin_token_address 0x0 is the destination network's own gas token, which no bridge deposit can deliver", 400);
    const { body } = await api.get(OUT());
    expect(body.claimCost).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/no bridge deposit can deliver|own gas token|erc20_lock|bad request/);
    expect(body.unavailable.claimCost).toBe("The claim cost could not be priced.");
    // AggKit's figure for a send from Rome is the gas of recent sends, and says so
    expect(body.sourceGas.mechanism).toBe("recent_sends");
  });

  // a Rome call's gas is the proxy's estimate of that call. The send from a Rome chain is priced from the estimate of this very send from the signing wallet when it answers.
  describe("the send's network fee from the proxy's estimate", () => {
    const GWEI = 1_000_000_000n;
    const estimating = (answer: bigint | Error) => {
      const chain = fakeReads({ ...emptyWorld() });
      const asked: { to: string; data: string; from: string; value?: string }[] = [];
      const reads = { ...chain.reads, gasPrice: async () => 100n * GWEI, estimateGas: async (_n: number, call: { to: string; data: string; from?: string; value?: string }) => { asked.push(call as never); if (answer instanceof Error) throw answer; return answer; } };
      return { api: makeApi({ reads: reads as never, warmRoutes: true }), asked };
    };
    const sendOf = (steps: { id: string; to: string; data: string }[]) => steps.find((x) => x.id === "send")!;

    it("prices the send as eth_estimateGas of the send step from the account times eth_gasPrice, labelled estimate, and says nothing is unavailable", async () => {
      const { api, asked } = estimating(150_000n);
      const { body } = await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      const send = sendOf(body.steps);
      expect(body.sourceGas).toEqual({ gasUnits: 150_000, cost: (150_000n * 100n * GWEI).toString(), symbol: "USDC", mechanism: "estimate" });
      expect(body.unavailable.sourceGas).toBeUndefined();
      expect(asked).toEqual([{ to: send.to, data: send.data, from: EVM_WALLET }]);
    });

    it("keeps AggKit's figure, labelled recent sends, with no account, with no recipient yet (no send step), and when the estimate fails (an error answer: Rome answers an emulation that fails with an error, never with 21,000)", async () => {
      for (const [answer, over] of [[150_000n, {}], [150_000n, { account: EVM_WALLET }], [new Error("execution reverted"), { account: EVM_WALLET, recipient: RECIPIENT }]] as const) {
        const { api } = estimating(answer);
        const { body } = await api.get(OUT(over));
        expect(body.sourceGas, JSON.stringify(over)).toMatchObject({ gasUnits: 250_000, mechanism: "recent_sends" });
      }
    });

    it("prices a 21,000 answer like any estimate (the proxy's floor for an emulation that succeeded: no new account seen), labelled estimate, and keeps it for the quote's own time: the same send is not estimated again on every poll", async () => {
      const { api, asked } = estimating(21_000n);
      for (let i = 0; i < 3; i++) {
        const { body } = await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
        expect(body.sourceGas).toEqual({ gasUnits: 21_000, cost: (21_000n * 100n * GWEI).toString(), symbol: "USDC", mechanism: "estimate" });
        expect(body.unavailable.sourceGas).toBeUndefined();
      }
      expect(asked).toHaveLength(1);
      // another exact send is its own question
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT, amount: "1500000001" }));
      expect(asked).toHaveLength(2);
    });

    it("does not keep a failed estimate: the next quote asks again, the wallet may be able to make the call a moment later", async () => {
      const { api, asked } = estimating(new Error("execution reverted"));
      for (let i = 0; i < 2; i++) await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      expect(asked).toHaveLength(2);
    });

    it("estimates the send of the wallet that asked: another wallet's quote of the same send is its own question, asked from that wallet", async () => {
      const { api, asked } = estimating(150_000n);
      const OTHER = "0x00000000000000000000000000000000000000b7";
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      await api.get(OUT({ account: OTHER, recipient: RECIPIENT }));
      expect(asked.map((c) => c.from)).toEqual([EVM_WALLET, OTHER]);
    });

    it("never estimates an inbound quote on Rome's node: the send is on the source chain, whatever wallet and recipient are named", async () => {
      const chain = fakeReads({ ...emptyWorld() });
      const asked: unknown[] = [];
      const reads = { ...chain.reads, gasPrice: async () => 100n * GWEI, estimateGas: async (_n: number, call: unknown) => { asked.push(call); return 150_000n; } };
      const api = makeApi({ reads: reads as never, warmRoutes: true });
      const { status, body } = await api.get(IN({ account: EVM_WALLET, recipient: RECIPIENT }));
      expect(status).toBe(200);
      expect(body.steps.some((x: { id: string }) => x.id === "send")).toBe(true);
      expect(body.sourceGas?.mechanism).not.toBe("estimate");
      expect(asked).toEqual([]);
    });

    it("does not keep a failed estimate (a wallet that cannot make the call yet may be able to in a moment): it is asked again", async () => {
      const { api, asked } = estimating(new Error("execution reverted"));
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      expect(asked).toHaveLength(2);
    });

    it("estimates for the exact send, so another amount of the same size is estimated again; the same one is asked once", async () => {
      const { api, asked } = estimating(150_000n);
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT }));
      expect(asked).toHaveLength(1);
      await api.get(OUT({ account: EVM_WALLET, recipient: RECIPIENT, amount: "1500000001" }));
      expect(asked).toHaveLength(2);
    });
  });

  it("rejects what it cannot quote", async () => {
    const api = makeApi();
    const cases: [Record<string, string>, number, string][] = [
      [{ token: "nonsense" }, 400, "bad_token"],
      [{ destination: "99" }, 400, "unknown_chain"],
      [{ destination: "7" }, 400, "bad_destination"],
      [{ destination: "x" }, 400, "bad_destination"],
      [{ amount: "0" }, 400, "bad_amount"],
      [{ amount: "-5" }, 400, "bad_amount"],
      [{ amount: "1.5" }, 400, "bad_amount"],
      [{ amount: "1".repeat(79) }, 400, "bad_amount"],
      [{ direction: "sideways" }, 400, "bad_direction"],
    ];
    for (const [over, status, error] of cases) {
      const res = await api.get(OUT(over));
      expect([res.status, res.body.error], JSON.stringify(over)).toEqual([status, error]);
    }
    expect(api.aggkit.state.calls).toBe(0);
  });
});

const U64 = 2n ** 64n;
const U256 = 2n ** 256n;

describe("amount bounds", () => {
  it("refuses above uint256 for every token, out or in, and quotes uint256 itself for a token with no SPL behind it", async () => {
    const api = withChains();
    const source = { source: "9", originNetwork: "9", originToken: "0x00000000000000000000000000000000000000aa" };
    for (const url of [OUT({ amount: String(U256) }), IN({ amount: String(U256) }), IN({ ...source, amount: String(U256) })]) {
      const res = await api.get(url);
      expect([res.status, res.body.error], url).toEqual([400, "bad_amount"]);
    }
    expect(api.aggkit.state.calls).toBe(0);
    expect((await api.get(IN({ amount: String(U256 - 1n) }))).status).toBe(200);
  });

  it("refuses above 2^64-1 for a listed wrapper going out, and quotes 2^64-1", async () => {
    const api = makeApi();
    for (const token of [WSOL_WRAPPER, WETH_WRAPPER]) {
      const res = await api.get(OUT({ token, amount: String(U64) }));
      expect([res.status, res.body.error]).toEqual([400, "bad_amount"]);
      expect((await api.get(OUT({ token, amount: String(U64 - 1n) }))).status).toBe(200);
    }
    expect(api.aggkit.state.calls).toBeGreaterThan(0);
  });

  it("refuses above 2^64-1 for a Rome-born token coming back in, not for one born elsewhere", async () => {
    // The source chain's bridge says the token is its copy of a Rome token.
    const api = withChains({ romeWrapped: { network: 7, token: WSOL_WRAPPER } });
    const res = await api.get(IN({ amount: String(U64) }));
    expect([res.status, res.body.error]).toEqual([400, "bad_amount"]);
    expect((await api.get(IN({ amount: String(U64 - 1n) }))).status).toBe(200);
    // Born on the source chain itself: no such limit.
    expect((await withChains().get(IN({ amount: String(U64) }))).status).toBe(200);
  });

  it("refuses zero", async () => {
    const api = makeApi();
    for (const url of [OUT({ amount: "0" }), OUT({ amount: "000" }), IN({ amount: "0" })]) expect((await api.get(url)).body.error).toBe("bad_amount");
  });
});

describe("inbound switch", () => {
  const off = { AGGLAYER_INBOUND_ENABLED: "false" };

  it("with inbound off, an inbound quote is refused before any other work, and nothing upstream is called", async () => {
    const api = makeApi({ env: off });
    for (const url of [IN(), IN({ amount: "0", token: "nonsense" })]) {
      const { status, body } = await api.get(url);
      expect([status, body.error, body.message]).toEqual([403, "inbound_disabled", "Sending in is switched off."]);
    }
    expect(api.aggkit.state.calls).toBe(0);
  });

  it("with inbound off, outbound is unaffected", async () => {
    expect((await makeApi({ env: off }).get(OUT())).status).toBe(200);
  });

  it("an inbound quote cached earlier is not served once the switch is off", async () => {
    const on = makeApi();
    await on.get(IN());
    const off2 = makeApi({ env: off, redis: on.redis, registry: on.registry });
    expect((await off2.get(IN())).status).toBe(403);
  });
});

describe("outbound switch", () => {
  const off = { AGGLAYER_OUTBOUND_ENABLED: "false" };

  it("with outbound off, an outbound quote is refused and nothing upstream is called", async () => {
    const api = makeApi({ env: off });
    const { status, body } = await api.get(OUT());
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: "outbound_disabled" });
    expect(body.quote).toBeUndefined();
    expect(api.aggkit.state.calls).toBe(0);
  });

  it("with outbound off, inbound is unaffected", async () => {
    const api = withChains({}, { env: off });
    const { status, body } = await api.get(IN());
    expect(status).toBe(200);
    expect(body.direction).toBe("in");
  });

  it("with outbound off, the token list, chains and the switch state still answer", async () => {
    const api = makeApi({ env: off });
    expect((await api.get("/v1/tokens")).status).toBe(200);
    expect((await api.get("/v1/chains")).status).toBe(200);
    expect((await api.get("/v1/switches")).body).toEqual({ ...OFF_SWITCHES, outbound: false, inbound: true, screens: "new", theme: "off" });
  });

  it("the switches answer carries the Solana call path: one-signature only when the environment says so", async () => {
    expect((await makeApi({ env: { AGGLAYER_SOLANA_CALL_PATH: "one-signature" } }).get("/v1/switches")).body).toEqual({ ...OFF_SWITCHES, outbound: true, inbound: true, solanaCallPath: "one-signature", screens: "new", theme: "off" });
    expect((await makeApi({ env: { AGGLAYER_SOLANA_CALL_PATH: "bogus" } }).get("/v1/switches")).body.solanaCallPath).toBe("two-signature");
    // The foreign-token switch is reported too. AGGLAYER_SCREENS is not read: `screens` is always "new", for a web build from before the screens switch went that still reads it.
    const on = (await makeApi({ env: { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true", AGGLAYER_SCREENS: "old" } }).get("/v1/switches")).body;
    expect(on.foreignSpl).toBe(true);
    expect(on.screens).toBe("new");
  });

  it("the switches answer carries solanaWalletFixes: false by default, true only for the exact value", async () => {
    expect((await makeApi().get("/v1/switches")).body.solanaWalletFixes).toBe(false);
    expect((await makeApi({ env: { AGGLAYER_SOLANA_WALLET_FIXES: "true" } }).get("/v1/switches")).body.solanaWalletFixes).toBe(true);
    expect((await makeApi({ env: { AGGLAYER_SOLANA_WALLET_FIXES: "yes" } }).get("/v1/switches")).body.solanaWalletFixes).toBe(false);
  });

  it("the switches answer carries solanaWalletGuards: false by default, true only for the exact value", async () => {
    expect((await makeApi().get("/v1/switches")).body.solanaWalletGuards).toBe(false);
    expect((await makeApi({ env: { AGGLAYER_SOLANA_WALLET_GUARDS: "true" } }).get("/v1/switches")).body.solanaWalletGuards).toBe(true);
    expect((await makeApi({ env: { AGGLAYER_SOLANA_WALLET_GUARDS: "yes" } }).get("/v1/switches")).body.solanaWalletGuards).toBe(false);
  });

  it("the switches answer carries solanaFold: false by default, true only for the exact value, and the steps it lists are the same either way", async () => {
    expect((await makeApi().get("/v1/switches")).body.solanaFold).toBe(false);
    expect((await makeApi({ env: { AGGLAYER_SOLANA_FOLD: "true" } }).get("/v1/switches")).body.solanaFold).toBe(true);
    expect((await makeApi({ env: { AGGLAYER_SOLANA_FOLD: "yes" } }).get("/v1/switches")).body.solanaFold).toBe(false);
  });

  it("the switches answer reports Receive and the fee, both off by default (the fee is on for an amount above 0)", async () => {
    const off0 = (await makeApi().get("/v1/switches")).body;
    expect([off0.receive, off0.fee]).toEqual([false, false]);
    const on = (await makeApi({ env: { ...RECEIVE_ENV, AGGLAYER_FEE_LAMPORTS: "200000" }, registry: fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, feeRecipient: FEE_RECIPIENT } }) }).get("/v1/switches")).body;
    expect([on.receive, on.fee]).toEqual([true, true]);
    // the amount itself is not published here: the quote carries it
    expect(JSON.stringify(on)).not.toContain("200000");
  });

  it("an outbound quote cached earlier is not served once the switch is off", async () => {
    const on = makeApi();
    await on.get(OUT());
    const off2 = makeApi({ env: off, redis: on.redis, registry: on.registry });
    expect((await off2.get(OUT())).status).toBe(403);
  });
});

const IN = (over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "in", source: "9", token: "0x00000000000000000000000000000000000000aa", originNetwork: "9", originToken: "0x00000000000000000000000000000000000000aa", amount: "5000000", ...over });

describe("inbound quote", () => {
  it("quotes source gas on the source chain and the claim cost on Rome", async () => {
    const api = withChains();
    const { status, body } = await api.get(IN());
    expect(status).toBe(200);
    expect(body).toMatchObject({
      direction: "in", source: { networkId: 9, name: "Other Chain" }, destination: { networkId: 7, name: "Rome Hadrian" },
      sourceGas: { gasUnits: 250_000, symbol: "OC" }, claimCost: { gasUnits: 110_000, symbol: "USDC" }, etaSeconds: 900,
    });
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 9, tokenAddress: "0x00000000000000000000000000000000000000aa" }]);
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 9, originTokenAddress: "0x00000000000000000000000000000000000000aa" }]);
    expect(api.aggkit.state.urls.filter((u) => u === OTHER_CHAIN_URL)).toHaveLength(1);
    expect(api.aggkit.state.urls.filter((u) => u === AGGKIT_URL)).toHaveLength(1);
  });

  it("with only the origin network given, the origin token is the token itself", async () => {
    const api = withChains();
    const q = new URLSearchParams({ direction: "in", source: "9", token: "0x00000000000000000000000000000000000000aa", originNetwork: "9", amount: "5" });
    await api.get("/v1/quote?" + q);
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 9, originTokenAddress: "0x00000000000000000000000000000000000000aa" }]);
  });

  it("rejects Rome as the source and an unknown source chain", async () => {
    const api = makeApi();
    expect((await api.get(IN({ source: "7" }))).body.error).toBe("bad_source");
    expect((await api.get(IN({ source: "99" }))).body.error).toBe("unknown_chain");
    expect((await api.get(IN({ token: "zzz" }))).body.error).toBe("bad_token");
  });

  it("a token on Rome that is not wrapped SPL does not need to be listed for an inbound quote", async () => {
    const api = withChains();
    expect((await api.get(IN({ token: WETH_WRAPPER }))).status).toBe(200);
  });
});

// A token pasted from the source chain (the page names it by its address there): the quote uses where it was truly born, asked of the source chain's own bridge, whatever the request claims.
describe("the Rome chain the page names", () => {
  const PASTED = "0x00000000000000000000000000000000000000e1";
  it("quotes a send in or out for the Rome chain this service bridges when the page names it, and the same as when it does not", async () => {
    const api = withChains();
    const plain = await api.get(IN());
    const named = await api.get(IN({ destination: "7" }));
    expect([named.status, named.body.destination]).toEqual([200, plain.body.destination]);
    const out = await makeApi().get(OUT({ source: "7" }));
    expect(out.status).toBe(200);
  });
  it("refuses a Rome chain it does not bridge, in or out, and never prices it as its own", async () => {
    const api = withChains();
    const asked = api.aggkit.state.bridge.length;
    for (const res of [await api.get(IN({ destination: "99" })), await api.get(OUT({ source: "99" }))]) expect([res.status, res.body.error]).toEqual([400, "unknown_chain"]);
    expect(api.aggkit.state.bridge.length).toBe(asked);
  });
  it("keeps an inbound quote and the origin read per Rome chain: the keys name it", async () => {
    const api = withChains();
    await api.get(IN({ token: PASTED, originNetwork: "9", originToken: PASTED }));
    const keys = [...api.redis.data.keys()];
    expect(keys.some((k) => k.startsWith("agglayer:quote:in:9:") && k.endsWith(":7:7"))).toBe(true);
    expect(keys.some((k) => k.startsWith("agglayer:origin:7:9:"))).toBe(true);
  });
});

describe("inbound quote of a token pasted from the source chain", () => {
  const PASTED = "0x00000000000000000000000000000000000000e1";
  const THIRD = "0x00000000000000000000000000000000000000e9";
  const claimed = (over: Record<string, string> = {}) => IN({ token: PASTED, originNetwork: "9", originToken: PASTED, account: EVM_WALLET, recipient: RECIPIENT, ...over });
  const setup = (patch: Partial<ReturnType<typeof emptyWorld>> = {}) => {
    const chain = fakeReads({ ...emptyWorld(), ...patch });
    // a loop of 121 reads is the point of the origin limit below: the quote's own limit (per window, api/quote.ts) is set out of its way
    return { ...makeApi({ reads: chain.reads, warmRoutes: true, quoteLimit: { max: 100_000, windowMs: 60_000 } }), chain };
  };

  it("a token never seen before, born on the source chain, is quoted with that chain as its origin, and sent as a deposit", async () => {
    const api = setup();
    const { status, body } = await api.get(claimed());
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: PASTED, originNetwork: 9, originToken: PASTED });
    expect(body.receives).toBeUndefined();
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["grant-bridge", "send"]);
    expect(api.chain.calls.find((c) => c.fn === "wrappedTokenToTokenInfo")).toMatchObject({ networkId: 9 });
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 9, originTokenAddress: PASTED }]);
  });

  it("an AggLayer copy is quoted with its true origin, though the request names the source chain, and the bridge burns it", async () => {
    const api = setup({ romeWrapped: { network: 0, token: THIRD }, wrappedOnSource: PASTED });
    const { status, body } = await api.get(claimed());
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: PASTED, originNetwork: 0, originToken: THIRD });
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["send"]);
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 9, tokenAddress: PASTED }]);
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 0, originTokenAddress: THIRD }]);
  });

  it("a copy of a Rome token is quoted as born on Rome, which carries the 2^64-1 limit", async () => {
    const api = setup({ romeWrapped: { network: 7, token: THIRD } });
    const res = await api.get(claimed({ amount: String(U64) }));
    expect([res.status, res.body.error]).toEqual([400, "bad_amount"]);
    expect((await api.get(claimed({ amount: String(U64 - 1n) }))).body.token).toMatchObject({ originNetwork: 7, originToken: THIRD });
  });

  it("a request that names only an origin network gets the same true origin", async () => {
    const api = setup({ romeWrapped: { network: 0, token: THIRD }, wrappedOnSource: PASTED });
    const q = new URLSearchParams({ direction: "in", source: "9", token: PASTED, originNetwork: "9", amount: "5000000" });
    expect((await api.get("/v1/quote?" + q)).body.token).toMatchObject({ originNetwork: 0, originToken: THIRD });
  });

  it("asks the source bridge once: the same token again is answered from the kept reads", async () => {
    const api = setup();
    await api.get(claimed());
    const asked = api.chain.calls.length;
    await api.get(claimed());
    expect(api.chain.calls.length).toBe(asked);
  });

  it("limits the origin reads one address can cause, like the origin endpoint, and leaves a listed token's quote alone", async () => {
    const api = setup();
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await api.get(claimed())).status;
    expect(last).toBe(429);
    // The page's other way (the token as Rome lists it) reads no origin and is not counted.
    expect((await api.get(IN({ originNetwork: "7" }))).status).not.toBe(429);
  });

  it("says the chain could not be asked (503), never guesses an origin", async () => {
    const api = setup({ down: true });
    const { status, body } = await api.get(claimed());
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
  });
});
