import { describe, expect, it } from "vitest";
import { testConfig } from "./net-env.js";
import { CHAIN_ACCOUNT, OFF_SWITCHES, RECEIVE_ENV, makeApi } from "./api-helpers.js";

describe("loadConfig", () => {
  it("has every switch off by default", () => {
    expect(testConfig({}).switches).toEqual({ ...OFF_SWITCHES, outbound: false, inbound: false });
  });

  it("takes the largest requester logo from AGGLAYER_LOGO_MAX_BYTES: 256 KiB by default, lower when set, never above what the database holds, and a whole number above 0", () => {
    expect(testConfig({}).logoMaxBytes).toBe(262_144);
    expect(testConfig({ AGGLAYER_LOGO_MAX_BYTES: "65536" }).logoMaxBytes).toBe(65_536);
    expect(() => testConfig({ AGGLAYER_LOGO_MAX_BYTES: "262145" })).toThrow(/at most 262144/);
    expect(() => testConfig({ AGGLAYER_LOGO_MAX_BYTES: "0" })).toThrow(/above 0/);
  });

  it("turns a switch on only for the exact value true", () => {
    const config = testConfig({ AGGLAYER_OUTBOUND_ENABLED: "true", AGGLAYER_INBOUND_ENABLED: "1" });
    expect(config.switches).toEqual({ ...OFF_SWITCHES, outbound: true, inbound: false });
  });
});

describe("loadConfig: the Solana setup relay", () => {
  it("is off unless the setting says exactly true, independent of the setup by Solgate, published with the switches, and its try limit is a setting above 0", () => {
    expect(testConfig({}).switches.solanaSetupRelay).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false"]) expect(testConfig({ AGGLAYER_SOLANA_SETUP_RELAY: other }).switches.solanaSetupRelay, other).toBe(false);
    const on = testConfig({ AGGLAYER_SOLANA_SETUP_RELAY: "true" });
    expect(on.switches.solanaSetupRelay).toBe(true);
    expect(on.switches.setupBySolgate).toBe(false);
    expect(testConfig({ SETUP_BY_SOLGATE: "true" }).switches.solanaSetupRelay).toBe(false);
    expect(testConfig({}).solanaSetupRelayMaxAttempts).toBe(5);
    expect(testConfig({ AGGLAYER_SOLANA_SETUP_RELAY_MAX_ATTEMPTS: "3" }).solanaSetupRelayMaxAttempts).toBe(3);
    expect(() => testConfig({ AGGLAYER_SOLANA_SETUP_RELAY_MAX_ATTEMPTS: "0" })).toThrow(/above 0/);
  });
});

describe("loadConfig: the setup by Solgate", () => {
  it("is off unless the setting says exactly true, and the API publishes it with the other switches", () => {
    expect(testConfig({}).switches.setupBySolgate).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false"]) expect(testConfig({ SETUP_BY_SOLGATE: other }).switches.setupBySolgate, other).toBe(false);
    expect(testConfig({ SETUP_BY_SOLGATE: "true" }).switches.setupBySolgate).toBe(true);
  });
});

describe("loadConfig: the foreign switch and the retired screens switch", () => {
  it("reports the foreign switch for the exact value true only", () => {
    expect(testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true" }).switches.foreignSpl).toBe(true);
    for (const other of ["", "1", "TRUE", "false"]) expect(testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: other }).switches.foreignSpl).toBe(false);
  });

  it("AGGLAYER_SCREENS is gone: the app always shows the new screens, and a deployment that still sets it, to any value, starts and publishes nothing for it", () => {
    for (const v of ["", "old", "new", "newer", "1"]) expect(testConfig({ AGGLAYER_SCREENS: v }).switches, v).toEqual(testConfig({}).switches);
    expect(testConfig({ AGGLAYER_SCREENS: "new" }).switches).not.toHaveProperty("screens");
  });
});

describe("loadConfig Solana call path", () => {
  it("is the two-signature path unless the environment says one-signature exactly", () => {
    expect(testConfig({}).switches.solanaCallPath).toBe("two-signature");
    expect(testConfig({ AGGLAYER_SOLANA_CALL_PATH: "one-signature" }).switches.solanaCallPath).toBe("one-signature");
    expect(testConfig({ AGGLAYER_SOLANA_CALL_PATH: "two-signature" }).switches.solanaCallPath).toBe("two-signature");
    for (const other of ["", "One-Signature", " one-signature", "one", "true", "1"]) {
      expect(testConfig({ AGGLAYER_SOLANA_CALL_PATH: other }).switches.solanaCallPath).toBe("two-signature");
    }
  });
});

describe("loadConfig data layer", () => {
  it("the wallet fixes are off unless the setting says exactly true, and the API publishes it with the other switches", () => {
    expect(testConfig({}).switches.solanaWalletFixes).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false"]) expect(testConfig({ AGGLAYER_SOLANA_WALLET_FIXES: other }).switches.solanaWalletFixes, other).toBe(false);
    expect(testConfig({ AGGLAYER_SOLANA_WALLET_FIXES: "true" }).switches.solanaWalletFixes).toBe(true);
    // It changes nothing else the switches say.
    expect({ ...testConfig({ AGGLAYER_SOLANA_WALLET_FIXES: "true" }).switches, solanaWalletFixes: false }).toEqual(testConfig({}).switches);
  });

  it("the wallet guards are off unless the setting says exactly true, and the API publishes it with the other switches", () => {
    expect(testConfig({}).switches.solanaWalletGuards).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false"]) expect(testConfig({ AGGLAYER_SOLANA_WALLET_GUARDS: other }).switches.solanaWalletGuards, other).toBe(false);
    expect(testConfig({ AGGLAYER_SOLANA_WALLET_GUARDS: "true" }).switches.solanaWalletGuards).toBe(true);
    // It changes nothing else the switches say.
    expect({ ...testConfig({ AGGLAYER_SOLANA_WALLET_GUARDS: "true" }).switches, solanaWalletGuards: false }).toEqual(testConfig({}).switches);
  });

  it("the Solana fold is off unless the setting says exactly true, and changes nothing else the switches say", () => {
    expect(testConfig({}).switches.solanaFold).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false"]) expect(testConfig({ AGGLAYER_SOLANA_FOLD: other }).switches.solanaFold, other).toBe(false);
    expect(testConfig({ AGGLAYER_SOLANA_FOLD: "true" }).switches.solanaFold).toBe(true);
    expect({ ...testConfig({ AGGLAYER_SOLANA_FOLD: "true" }).switches, solanaFold: false }).toEqual(testConfig({}).switches);
  });

  it("leaves the database and Redis URLs unset by default", () => {
    expect(testConfig({})).toMatchObject({ databaseUrl: undefined, redisUrl: undefined });
  });

  it("reads the URLs and the pool size", () => {
    const config = testConfig({ DATABASE_URL: "postgres://h/db", REDIS_URL: "redis://h", DATABASE_POOL_MAX: "6" });
    expect(config).toMatchObject({ databaseUrl: "postgres://h/db", redisUrl: "redis://h", databasePoolMax: 6 });
  });
});

describe("loadConfig transfer records", () => {
  it("trusts a proxy's client address only when asked, and reads a chain's explorer", () => {
    expect(testConfig({}).trustProxy).toBe(false);
    expect(testConfig({ TRUST_PROXY: "10.0.0.0/8, 127.0.0.1" }).trustProxy).toBe("10.0.0.0/8,127.0.0.1");
    expect(testConfig({ TRUST_PROXY: "::1,fd00::/8,loopback" }).trustProxy).toBe("::1,fd00::/8,loopback");
    // Trusting every hop lets a client write its own address, so it is never accepted.
    for (const bad of ["true", "false", "1", "0", "99", "10.0.0.0/33", "nope", "1.2.3.4/", "10.0.0.1,"]) expect(() => testConfig({ TRUST_PROXY: bad }), bad).toThrow(/TRUST_PROXY/);
    const chains = testConfig({ AGGLAYER_CHAINS_JSON: JSON.stringify([{ networkId: 9, name: "X", explorerUrl: "https://x.example/" }]) }).chains;
    expect(chains[0]?.explorerUrl).toBe("https://x.example");
    expect(() => testConfig({ AGGLAYER_CHAINS_JSON: JSON.stringify([{ networkId: 9, name: "X", explorerUrl: "nope" }]) })).toThrow(/explorerUrl/);
  });
});

describe("loadConfig foreign-token read start", () => {
  it("reads the factory's deploy block, empty when unset, and refuses what is not a whole number", () => {
    expect(testConfig({}).foreignSpl.fromBlock).toBeUndefined();
    expect(testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: " 123456 " }).foreignSpl.fromBlock).toBe(123456);
    expect(() => testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "-1" })).toThrow(/AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK/);
  });

  it("requires that block whenever the factory is set, naming the variable", () => {
    const factory = "0x00000000000000000000000000000000000000f4";
    expect(() => testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY: factory })).toThrow(/AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK is required/);
    expect(testConfig({ AGGLAYER_SPL_ADAPTER_FACTORY: factory, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "99" }).foreignSpl.fromBlock).toBe(99);
  });
});

describe("loadConfig bridge block of the index of tokens on a Rome chain", () => {
  it("reads Rome's bridge's deploy block, empty when unset, and refuses what is not a whole number", () => {
    expect(testConfig({}).foreignSpl.bridgeFromBlock).toBeUndefined();
    expect(testConfig({ AGGLAYER_ROME_BRIDGE_BLOCK: " 4242 " }).foreignSpl.bridgeFromBlock).toBe(4242);
    expect(testConfig({ AGGLAYER_ROME_BRIDGE_BLOCK: "" }).foreignSpl.bridgeFromBlock).toBeUndefined();
    for (const bad of ["-1", "1.5", "abc"]) expect(() => testConfig({ AGGLAYER_ROME_BRIDGE_BLOCK: bad }), bad).toThrow(/AGGLAYER_ROME_BRIDGE_BLOCK/);
  });
});

describe("loadConfig log window of the Rome chain's proxy", () => {
  it("is unset by default, trimmed when set, and refused unless it is a whole number of at least 1", () => {
    expect(testConfig({}).foreignSpl.bridgeLogWindow).toBeUndefined();
    expect(testConfig({ AGGLAYER_ROME_LOG_WINDOW: "" }).foreignSpl.bridgeLogWindow).toBeUndefined();
    expect(testConfig({ AGGLAYER_ROME_LOG_WINDOW: " 12000 " }).foreignSpl.bridgeLogWindow).toBe(12000);
    for (const bad of ["0", "-1", "1.5", "abc"]) expect(() => testConfig({ AGGLAYER_ROME_LOG_WINDOW: bad }), bad).toThrow(/AGGLAYER_ROME_LOG_WINDOW/);
  });
});

describe("loadConfig eth_getLogs in flight per process", () => {
  it("is 2 by default, set by AGGLAYER_LOGS_AT_ONCE, and refused unless it is a whole number of at least 1", () => {
    expect(testConfig({}).logsAtOnce).toBe(2);
    expect(testConfig({ AGGLAYER_LOGS_AT_ONCE: "3" }).logsAtOnce).toBe(3);
    for (const bad of ["0", "-1", "1.5", "abc"]) expect(() => testConfig({ AGGLAYER_LOGS_AT_ONCE: bad }), bad).toThrow(/AGGLAYER_LOGS_AT_ONCE/);
  });
});

describe("loadConfig Wormhole token bridge", () => {
  it("is unset by default, trimmed when set, and refused when it is not a Solana address", () => {
    expect(testConfig({}).wormholeTokenBridge).toBeUndefined();
    const program = "11111111111111111111111111111111";
    expect(testConfig({ WORMHOLE_TOKEN_BRIDGE_PROGRAM: ` ${program} ` }).wormholeTokenBridge).toBe(program);
    expect(() => testConfig({ WORMHOLE_TOKEN_BRIDGE_PROGRAM: "0x0000000000000000000000000000000000000001" })).toThrow(/WORMHOLE_TOKEN_BRIDGE_PROGRAM/);
  });
});

describe("loadConfig Receive and the bridge fee", () => {
  it("Receive is off unless the environment says true exactly", () => {
    expect(testConfig({}).switches.receive).toBe(false);
    expect(testConfig(RECEIVE_ENV).switches.receive).toBe(true);
    for (const other of ["", "1", "TRUE", "false", " true"]) expect(testConfig({ AGGLAYER_RECEIVE: other }).switches.receive).toBe(false);
  });

  it("Receive needs the chain account of the move's list: a Solana address, or the service stops at start; with Receive off it is not read", () => {
    expect(testConfig(RECEIVE_ENV).receiveChainAccount).toBe(CHAIN_ACCOUNT);
    for (const bad of [undefined, "", "nope", "0x00000000000000000000000000000000000000c1"]) {
      expect(() => testConfig({ AGGLAYER_RECEIVE: "true", ...(bad !== undefined && { AGGLAYER_RECEIVE_CHAIN_ACCOUNT: bad }) }), String(bad)).toThrow(/AGGLAYER_RECEIVE_CHAIN_ACCOUNT/);
    }
    expect(testConfig({}).receiveChainAccount).toBeNull();
    expect(testConfig({ AGGLAYER_RECEIVE_CHAIN_ACCOUNT: "nope" }).receiveChainAccount).toBeNull();
  });

  it("the fee is off when AGGLAYER_FEE_LAMPORTS is unset, empty or 0, and on for a whole number of lamports", () => {
    for (const off of [undefined, "", "0", "00"]) {
      const c = testConfig(off === undefined ? {} : { AGGLAYER_FEE_LAMPORTS: off });
      expect([c.fee.lamports, c.switches.fee]).toEqual(["0", false]);
    }
    const on = testConfig({ AGGLAYER_FEE_LAMPORTS: "200000" });
    expect([on.fee.lamports, on.switches.fee]).toEqual(["200000", true]);
  });

  it("has no fee cap in code (a fee is a deploy setting: 5 SOL and 10 SOL are fine), and refuses a setting that is not a whole number, at start", async () => {
    expect(testConfig({ AGGLAYER_FEE_LAMPORTS: "5000000" }).fee.lamports).toBe("5000000");
    expect(testConfig({ AGGLAYER_FEE_LAMPORTS: "5000000001" }).fee.lamports).toBe("5000000001");
    expect(testConfig({ AGGLAYER_FEE_LAMPORTS: "10000000000" }).fee.lamports).toBe("10000000000");
    // Every u64 a System transfer can take is accepted, past 2^53 too (the setting is a decimal string); one above refused.
    expect(testConfig({ AGGLAYER_FEE_LAMPORTS: "9007199254740992" }).fee.lamports).toBe("9007199254740992");
    expect(testConfig({ AGGLAYER_FEE_LAMPORTS: "18446744073709551615" }).fee.lamports).toBe("18446744073709551615");
    expect(testConfig({ AGGLAYER_FEE_LAMPORTS: "18446744073709551615" }).switches.fee).toBe(true);
    expect(() => testConfig({ AGGLAYER_FEE_LAMPORTS: "18446744073709551616" })).toThrow(/AGGLAYER_FEE_LAMPORTS/);
    for (const bad of ["99999999999999999999999999", "-1", "0.0002", "1e5", "0x10", "abc", "200 000"]) {
      expect(() => testConfig({ AGGLAYER_FEE_LAMPORTS: bad }), bad).toThrow(/AGGLAYER_FEE_LAMPORTS/);
    }
    const config = await import("../src/config.js");
    expect("FEE_CAP_LAMPORTS" in config).toBe(false);
  });

  it("AGGLAYER_MAX_ADDED_TOKENS is a deploy setting: 2000 unless set, a whole number above 0 otherwise", () => {
    expect(testConfig({}).maxAddedTokens).toBe(2000);
    expect(testConfig({ AGGLAYER_MAX_ADDED_TOKENS: " " }).maxAddedTokens).toBe(2000);
    expect(testConfig({ AGGLAYER_MAX_ADDED_TOKENS: "5000" }).maxAddedTokens).toBe(5000);
    for (const bad of ["0", "-1", "1.5", "abc", "1e3"]) {
      expect(() => testConfig({ AGGLAYER_MAX_ADDED_TOKENS: bad }), bad).toThrow(/AGGLAYER_MAX_ADDED_TOKENS/);
    }
  });
});

describe("loadConfig token details", () => {
  it("AGGLAYER_PUBLIC_API_URL is the API's own https address, as its origin; empty is unset; anything else stops the start", () => {
    expect(testConfig({}).publicApiUrl).toBeUndefined();
    expect(testConfig({ AGGLAYER_PUBLIC_API_URL: " " }).publicApiUrl).toBeUndefined();
    expect(testConfig({ AGGLAYER_PUBLIC_API_URL: "https://api.solgate.example/" }).publicApiUrl).toBe("https://api.solgate.example");
    for (const bad of ["api.solgate.example", "http://api.solgate.example", "https://api.solgate.example/v1", "https://user:pw@api.solgate.example", "https://api.solgate.example/?a=1", "https://api.solgate.example/#x"]) {
      expect(() => testConfig({ AGGLAYER_PUBLIC_API_URL: bad }), bad).toThrow(/AGGLAYER_PUBLIC_API_URL/);
    }
  });

  it("AGGLAYER_TOKEN_DETAILS is off unless the value is exactly true, and /v1/switches publishes it", () => {
    expect(testConfig({}).switches.tokenDetails).toBe(false);
    expect(testConfig({ AGGLAYER_TOKEN_DETAILS: "true" }).switches.tokenDetails).toBe(true);
    for (const other of ["", "1", "TRUE", "false", " true"]) expect(testConfig({ AGGLAYER_TOKEN_DETAILS: other }).switches.tokenDetails).toBe(false);
  });

  it("AGGLAYER_JUPITER_LOGOS (Jupiter's verified icon as a mint's logo, read by the API) is off unless the value is exactly true, and is not published", () => {
    expect(testConfig({}).jupiterLogos).toBe(false);
    expect(testConfig({ AGGLAYER_JUPITER_LOGOS: "true" }).jupiterLogos).toBe(true);
    for (const other of ["", "1", "TRUE", "false", " true"]) expect(testConfig({ AGGLAYER_JUPITER_LOGOS: other }).jupiterLogos).toBe(false);
    expect(Object.keys(testConfig({ AGGLAYER_JUPITER_LOGOS: "true" }).switches)).not.toContain("jupiterLogos");
  });
});

describe("loadConfig: book mode and the open-listing switch", () => {
  it("both switches are off unless the setting says exactly true, and the API publishes them with the other switches", () => {
    expect(testConfig({}).switches).toMatchObject({ assetBook: false, openListing: false });
    for (const other of ["", "1", "TRUE", "yes", "false"]) {
      expect(testConfig({ AGGLAYER_ASSET_BOOK: other }).switches.assetBook, other).toBe(false);
      expect(testConfig({ AGGLAYER_OPEN_LISTING: other, AGGLAYER_ASSET_BOOK: "true" }).switches.openListing, other).toBe(false);
    }
    expect(testConfig({ AGGLAYER_ASSET_BOOK: "true" }).switches).toMatchObject({ assetBook: true, openListing: false });
    expect(testConfig({ AGGLAYER_OPEN_LISTING: "true", AGGLAYER_ASSET_BOOK: "true" }).switches).toMatchObject({ assetBook: true, openListing: true });
  });

  it("book mode needs no v1 factory: Rubicon has none, and a book mode start reads the book, never a factory that does not exist", () => {
    const config = testConfig({ AGGLAYER_ASSET_BOOK: "true" });
    expect(config.switches.assetBook).toBe(true);
    expect(config.foreignSpl.factory).toBeUndefined();
  });

  it("v1 mode refuses to start with the foreign switch on and no factory to read: that is a start in v1 mode without one", () => {
    expect(() => testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true" })).toThrow(/AGGLAYER_SPL_ADAPTER_FACTORY/);
    // with a factory (and its block) v1 mode is what it was; with book mode on, no factory is needed
    expect(() => testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: "0x00000000000000000000000000000000000000f1", AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "5" })).not.toThrow();
    expect(() => testConfig({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true" })).not.toThrow();
    // the foreign switch off and no factory is today's plain deployment, in either mode
    expect(() => testConfig({})).not.toThrow();
  });

  it("open listing cannot be on without book mode: it gates the book's list, and v1 mode has none", () => {
    expect(() => testConfig({ AGGLAYER_OPEN_LISTING: "true" })).toThrow(/AGGLAYER_ASSET_BOOK/);
    expect(() => testConfig({ AGGLAYER_OPEN_LISTING: "true", AGGLAYER_ASSET_BOOK: "true" })).not.toThrow();
  });
});

describe("loadConfig: the message auto-claim", () => {
  const A = "0x00000000000000000000000000000000000000a1";
  const B = "0x00000000000000000000000000000000000000B2";
  const list = (...entries: object[]) => JSON.stringify(entries);
  const on = { AGGLAYER_MESSAGE_AUTOCLAIM: "true", AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: list({ receiver: A, keyPath: "/run/secrets/a" }), AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: "1500000" };

  it("is off, with no receivers, no cap and a day's idle time, by default", () => {
    const c = testConfig({});
    expect(c.switches.messageAutoClaim).toBe(false);
    expect(c.messageAutoClaim).toEqual({ receivers: [], maxGas: undefined, idleAfterHours: 24 });
  });

  it("the switch is on only for the exact value true, and moves no other switch", () => {
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM: other }).switches.messageAutoClaim, other).toBe(false);
    const c = testConfig(on);
    expect(c.switches.messageAutoClaim).toBe(true);
    expect({ ...c.switches, messageAutoClaim: false }).toEqual(testConfig({}).switches);
  });

  it("reads the receivers (lower case), the cap and the idle time", () => {
    const c = testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: list({ receiver: A, keyPath: "/run/secrets/a" }, { receiver: B, keyPath: " /run/secrets/b " }), AGGLAYER_MESSAGE_IDLE_AFTER_HOURS: "6" });
    expect(c.messageAutoClaim).toEqual({ receivers: [{ receiver: A, keyPath: "/run/secrets/a" }, { receiver: B.toLowerCase(), keyPath: "/run/secrets/b" }], maxGas: 1_500_000n, idleAfterHours: 6 });
  });

  it("with the switch on, the receivers must not be empty and the cap is required", () => {
    expect(() => testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: "" })).toThrow(/must list at least one receiver/);
    expect(() => testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: "[]" })).toThrow(/must list at least one receiver/);
    expect(() => testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: "" })).toThrow(/AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS is required/);
    expect(() => testConfig({ AGGLAYER_MESSAGE_AUTOCLAIM: "true" })).toThrow();
  });

  it("refuses bad JSON, a list that is not a list, an entry that is not an object, a bad address, no key path and a receiver twice", () => {
    const receivers = (v: string) => testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: v });
    expect(() => receivers("{not json")).toThrow(/not valid JSON/);
    expect(() => receivers(JSON.stringify({ receiver: A, keyPath: "/k" }))).toThrow(/must be a list/);
    expect(() => receivers(JSON.stringify(["0x1"]))).toThrow(/\[0\] must be/);
    expect(() => receivers(JSON.stringify([null]))).toThrow(/\[0\] must be/);
    expect(() => receivers(list({ receiver: "0x123", keyPath: "/k" }))).toThrow(/\[0\]\.receiver must be a 0x address/);
    expect(() => receivers(list({ receiver: `${A}0`, keyPath: "/k" }))).toThrow(/receiver must be a 0x address/);
    expect(() => receivers(list({ keyPath: "/k" }))).toThrow(/receiver must be a 0x address/);
    expect(() => receivers(list({ receiver: A }))).toThrow(/\[0\]\.keyPath must be/);
    expect(() => receivers(list({ receiver: A, keyPath: "  " }))).toThrow(/keyPath must be/);
    expect(() => receivers(list({ receiver: A, keyPath: 5 }))).toThrow(/keyPath must be/);
    expect(() => receivers(list({ receiver: A, keyPath: "/a" }, { receiver: A.toUpperCase().replace("0X", "0x"), keyPath: "/b" }))).toThrow(/\[1\]\.receiver is listed twice/);
  });

  it("a bad list stops the start with the switch off too, so a wrong setting shows before the switch goes on", () => {
    expect(() => testConfig({ AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: "nope" })).toThrow(/not valid JSON/);
    expect(testConfig({ AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: list({ receiver: A, keyPath: "/k" }) }).switches.messageAutoClaim).toBe(false);
  });

  it("the cap is a whole number above 0", () => {
    for (const bad of ["0", "-1", "1.5", "abc", "1e6", "12345678901234567"]) expect(() => testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: bad }), bad).toThrow(/MAX_GAS must be a whole number/);
    expect(() => testConfig({ AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: "0" })).toThrow(/MAX_GAS must be a whole number/);
    expect(testConfig({ ...on, AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: "1" }).messageAutoClaim.maxGas).toBe(1n);
  });

  it("the claim hash window is a whole number of seconds, at least 0, and 0 (today's behaviour) by default", () => {
    expect(testConfig({}).claimHashWindowSeconds).toBe(0);
    expect(testConfig({ AGGLAYER_CLAIM_HASH_WINDOW_SECONDS: "" }).claimHashWindowSeconds).toBe(0);
    expect(testConfig({ AGGLAYER_CLAIM_HASH_WINDOW_SECONDS: "0" }).claimHashWindowSeconds).toBe(0);
    expect(testConfig({ AGGLAYER_CLAIM_HASH_WINDOW_SECONDS: " 120 " }).claimHashWindowSeconds).toBe(120);
    for (const bad of ["-1", "1.5", "abc", "2m", "1e3", "1234567"]) expect(() => testConfig({ AGGLAYER_CLAIM_HASH_WINDOW_SECONDS: bad }), bad).toThrow(/CLAIM_HASH_WINDOW_SECONDS must be a whole number of at least 0/);
  });

  it("the idle time is a whole number of hours, at least 1, 24 by default", () => {
    expect(testConfig({ AGGLAYER_MESSAGE_IDLE_AFTER_HOURS: "" }).messageAutoClaim.idleAfterHours).toBe(24);
    expect(testConfig({ AGGLAYER_MESSAGE_IDLE_AFTER_HOURS: "1" }).messageAutoClaim.idleAfterHours).toBe(1);
    for (const bad of ["0", "-3", "1.5", "abc", "1h"]) expect(() => testConfig({ AGGLAYER_MESSAGE_IDLE_AFTER_HOURS: bad }), bad).toThrow(/IDLE_AFTER_HOURS must be a whole number of at least 1/);
  });

  it("GET /v1/switches publishes the switch: false by default, true when on", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.json().messageAutoClaim).toBe(false);
    const published = await makeApi({ env: on }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(published.json().messageAutoClaim).toBe(true);
  });
});
