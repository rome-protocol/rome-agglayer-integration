import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TIMELOCK_ARTIFACT_SHA256, defaultTimelockPath, loadTimelock } from "../../src/artifacts.ts";
import { buildDirectPlan, buildSafePlan, requireNonceForSend, runAssetBook, warnEmptyUriBase, type AssetBookArtifacts, type AssetBookOutput } from "../../src/assetbook.ts";
import { parseAbi, type Hex } from "viem";
import { fakeRequest, type FakeNode } from "../helpers/rome.ts";
import { base58ToBytes32, grandfatherHash, parseAssetBookConfig, transferFeeMintBytes, uriBaseRows } from "../../src/assetbook.ts";

const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const BRIDGE = "0x00000000000000000000000000000000000000c3";
const ROME = "0x00000000000000000000000000000000000000d4";
const WRAPPER = "0x00000000000000000000000000000000000000e5";
const MINT = "So11111111111111111111111111111111111111112";

const LEGACY = "0x00000000000000000000000000000000000000d9";
const SAFE_A = "0x00000000000000000000000000000000000000aa";
const SAFE_F = "0x00000000000000000000000000000000000000ff";
const HOUR = 3600;
const THREE_DAYS = 259_200;
const base = { bridge: BRIDGE, romeSplFactory: ROME, legacySplFactory: LEGACY, homeNetwork: 74, deployer: A, adminSafe: SAFE_A, fastSafe: SAFE_F, timelockDelaySeconds: HOUR };

describe("base58ToBytes32", () => {
  it("decodes the known Solana programs and the wrapped SOL mint", () => {
    expect(base58ToBytes32("11111111111111111111111111111111")).toBe(`0x${"00".repeat(32)}`);
    // The Token program and Token-2022: the constants of the MintReader.
    expect(base58ToBytes32("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")).toBe(
      "0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9",
    );
    expect(base58ToBytes32("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")).toBe(
      "0x06ddf6e1ee758fde18425dbce46ccddab61afc4d83b90d27febdf928d8a18bfc",
    );
    expect(base58ToBytes32(MINT)).toBe("0x069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001");
  });

  it("refuses a wrong length, a character outside the alphabet and an empty string", () => {
    expect(() => base58ToBytes32("")).toThrow(/32 bytes/);
    expect(() => base58ToBytes32("abc")).toThrow(/32 bytes/);
    expect(() => base58ToBytes32("0OIl".padEnd(44, "1"))).toThrow(/base58/);
  });
});

describe("grandfatherHash", () => {
  it("is the keccak256 of abi.encode of the list, as the book computes it", () => {
    expect(grandfatherHash([])).toBe("0x569e75fc77c1a856f6daaf9e69d8a9566ca34aa47f9133711ce065a571af0cfd");
    const list = [
      { network: 74, mint: `0x${"00".repeat(31)}01` as const, wrapper: "0x000000000000000000000000000000000000000a" as const },
      { network: 74, mint: `0x${"00".repeat(31)}02` as const, wrapper: "0x000000000000000000000000000000000000000b" as const },
    ];
    expect(grandfatherHash(list)).toBe("0xdd5c7248eb2c8ba78f3ab0af62822bba719bdbd8db58aaccda76af9a6ed9399f");
  });
});

describe("parseAssetBookConfig", () => {
  it("defaults to a testnet, no uri base and an empty grandfather list; the Safes are the config's, the fast Safe is the refuser", () => {
    const c = parseAssetBookConfig(base);
    expect(c.network).toBe("testnet");
    expect(c.timelockDelaySeconds).toBe(HOUR);
    expect(c.adminSafe).toBe(SAFE_A);
    expect(c.fastSafe).toBe(SAFE_F);
    expect(c.legacySplFactory).toBe(LEGACY);
    expect(c.uriBase).toBe("");
    expect(c.grandfather).toEqual([]);
    expect(c.homeNetwork).toBe(74);
  });

  it("reads a grandfather list with a base58 mint or a 32-byte hex mint, on the home network", () => {
    const c = parseAssetBookConfig({
      ...base,
      grandfather: [
        { mint: MINT, wrapper: WRAPPER },
        { mint: `0x${"00".repeat(31)}09`, wrapper: B },
      ],
    });
    expect(c.grandfather).toEqual([
      { network: 74, mint: "0x069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001", wrapper: WRAPPER },
      { network: 74, mint: `0x${"00".repeat(31)}09`, wrapper: B },
    ]);
  });

  it("names every problem at once: placeholders, zero addresses, a bad network id", () => {
    expect(() =>
      parseAssetBookConfig({ bridge: "REPLACE_WITH_ADDRESS", romeSplFactory: "0x0000000000000000000000000000000000000000", homeNetwork: 0, deployer: "nope" }),
    ).toThrow(/bridge[\s\S]*romeSplFactory[\s\S]*legacySplFactory[\s\S]*homeNetwork[\s\S]*deployer[\s\S]*adminSafe[\s\S]*fastSafe/);
  });

  it("refuses a repeated mint, a bad mint and a wrapper that is not an address", () => {
    expect(() => parseAssetBookConfig({ ...base, grandfather: [{ mint: MINT, wrapper: WRAPPER }, { mint: MINT, wrapper: B }] })).toThrow(/twice/);
    expect(() => parseAssetBookConfig({ ...base, grandfather: [{ mint: "abc", wrapper: WRAPPER }] })).toThrow(/grandfather\[0\]\.mint/);
    expect(() => parseAssetBookConfig({ ...base, grandfather: [{ mint: MINT, wrapper: "0x12" }] })).toThrow(/grandfather\[0\]\.wrapper/);
  });

  it("reads an optional predecessor (a successor book) and refuses a zero or malformed one; none means the first book", () => {
    expect(parseAssetBookConfig(base).predecessor).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, predecessor: "" }).predecessor).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, predecessor: WRAPPER }).predecessor).toBe(WRAPPER);
    expect(() => parseAssetBookConfig({ ...base, predecessor: "0x0000000000000000000000000000000000000000" })).toThrow(/predecessor must be a non-zero address/);
    expect(() => parseAssetBookConfig({ ...base, predecessor: "0x12" })).toThrow(/predecessor must be a non-zero address/);
  });

  it("needs the deployer and the two Safes to be three different addresses", () => {
    expect(() => parseAssetBookConfig({ ...base, fastSafe: SAFE_A })).toThrow(/three different addresses/);
    expect(() => parseAssetBookConfig({ ...base, adminSafe: A })).toThrow(/three different addresses/);
  });

  // The timelock's delay is the deploy's parameter : no default and no minimum is built in.
  it.each([HOUR, THREE_DAYS, 60, 7 * 86_400])("takes a delay of %i seconds on a testnet and on mainnet: nothing is built in", (delay) => {
    expect(parseAssetBookConfig({ ...base, timelockDelaySeconds: delay }).timelockDelaySeconds).toBe(delay);
    expect(parseAssetBookConfig({ ...base, network: "mainnet", timelockDelaySeconds: delay }).timelockDelaySeconds).toBe(delay);
  });

  it("refuses a config with no delay (there is no default), on a testnet as on mainnet, and says the mainnet value has to be chosen", () => {
    const noDelay: Record<string, unknown> = { ...base };
    delete noDelay["timelockDelaySeconds"];
    expect(() => parseAssetBookConfig(noDelay)).toThrow(/timelockDelaySeconds must be a positive whole number[\s\S]*no default/);
    expect(() => parseAssetBookConfig({ ...noDelay, network: "mainnet" })).toThrow(/the mainnet value has to be chosen/);
    for (const bad of [0, -5, 1.5, "3600", null]) expect(() => parseAssetBookConfig({ ...base, timelockDelaySeconds: bad })).toThrow(/timelockDelaySeconds/);
    expect(() => parseAssetBookConfig({ ...base, network: "devnet" })).toThrow(/network/);
  });

  it("keeps the uri base within Metaplex's 200 bytes with the adapter's address", () => {
    expect(parseAssetBookConfig({ ...base, uriBase: "https://example.com/t/" }).uriBase).toBe("https://example.com/t/");
    expect(() => parseAssetBookConfig({ ...base, uriBase: "x".repeat(160) })).toThrow(/200 bytes/);
  });

  // The mainnet uri base, written out here in full on purpose (a test that read it from the config would pass a typo in the config).
  const RULED = "https://solgate.romeprotocol.xyz/v1/token-json/";

  it("expect.uriBase: the config is refused unless uriBase EQUALS it, and a typo in either fails", () => {
    expect(parseAssetBookConfig({ ...base, uriBase: RULED, expect: { uriBase: RULED } }).expect?.uriBase).toBe(RULED);
    for (const typo of [RULED.replace("solgate", "solgat"), RULED.replace("https", "http"), RULED.slice(0, -1), RULED.toUpperCase(), `${RULED} `, "https://solgate.example.test/v1/token-json/", ""]) {
      expect(() => parseAssetBookConfig({ ...base, uriBase: typo, expect: { uriBase: RULED } }), typo).toThrow(/not the expected uri base/);
    }
    expect(() => parseAssetBookConfig({ ...base, uriBase: RULED, expect: { uriBase: "not a url" } })).toThrow(/expect\.uriBase must be the expected https uri base/);
    expect(parseAssetBookConfig({ ...base, uriBase: "https://other.example/t/" }).expect).toBeUndefined();
  });

  it("the committed Rubicon config template carries the expected uri base in uriBase and in expect.uriBase", () => {
    const text = readFileSync(new URL("../../assetbook.rubicon.example.json", import.meta.url), "utf8");
    const raw = JSON.parse(text) as Record<string, unknown>;
    expect(raw["uriBase"]).toBe(RULED);
    expect((raw["expect"] as Record<string, unknown>)["uriBase"]).toBe(RULED);
    expect(raw["homeNetwork"]).toBe(31);
    const filled = {
      ...raw, bridge: BRIDGE, romeSplFactory: ROME, legacySplFactory: LEGACY, deployer: A, adminSafe: SAFE_A, fastSafe: SAFE_F,
      bridgeDeploymentBlock: 123, bridgeCreationTx: `0x${"ab".repeat(32)}`, wsolMint: MINT, grandfather: [{ mint: MINT, wrapper: WRAPPER }],
    };
    expect(parseAssetBookConfig(filled).uriBase).toBe(RULED);
    // every REPLACE_ value of the template is one that `filled` overrides, so no placeholder is left to trip over unnoticed
    expect(Object.keys(raw).filter((k) => JSON.stringify(raw[k]).includes("REPLACE_")).sort()).toEqual(
      ["adminSafe", "bridge", "bridgeCreationTx", "bridgeDeploymentBlock", "deployer", "fastSafe", "grandfather", "legacySplFactory", "romeSplFactory", "wsolMint"],
    );
  });
});

describe("uriBaseRows", () => {
  const RULED = "https://solgate.romeprotocol.xyz/v1/token-json/";
  const cfg = parseAssetBookConfig({ ...base, uriBase: RULED, expect: { uriBase: RULED } });

  it("passes only when the live uri base EQUALS the expected string", () => {
    expect(uriBaseRows(RULED, cfg).every((r) => r.ok)).toBe(true);
  });

  it("a live typo fails the equality row (the config row fails too: the chain differs from the config)", () => {
    for (const typo of [RULED.replace("solgate", "solgat"), RULED.slice(0, -1), RULED.toUpperCase(), "", "https://solgate.example.test/v1/token-json/"]) {
      const rows = uriBaseRows(typo, cfg);
      expect(rows.find((r) => /EQUALS the expected uri base/.test(r.check) && /factory\.uriBase/.test(r.check))?.ok, typo).toBe(false);
    }
  });

  it("a typo in the config that matches the chain still fails the expected-string rows (a config built past the parser)", () => {
    const typo = RULED.replace("solgate", "solgat");
    const rows = uriBaseRows(typo, { uriBase: typo, expect: { uriBase: RULED } });
    expect(rows[0]?.ok).toBe(true);
    expect(rows.filter((r) => !r.ok).length).toBe(2);
  });

  it("without expect.uriBase only the config row is there (Hadrian's config, unchanged)", () => {
    const rows = uriBaseRows("https://solgate.example.test/v1/token-json/", { uriBase: "https://solgate.example.test/v1/token-json/" });
    expect(rows.length).toBe(1);
    expect(rows[0]?.ok).toBe(true);
  });
});

describe("--send needs --expect-nonce", () => {
  it("refuses a send with no nonce, and a dry run needs none", () => {
    expect(() => requireNonceForSend(true, undefined)).toThrow(/--send needs --expect-nonce/);
    expect(() => requireNonceForSend(true, 5n)).not.toThrow();
    expect(() => requireNonceForSend(false, undefined)).not.toThrow();
  });
});

describe("the Admin Safe's plan", () => {
  const cfg = parseAssetBookConfig(base);
  // The unit job has no forge build: the two calls of the plan come from a fragment of the factory's ABI, never from contracts/out (the anvil suite proves the fragment against the compiled factory).
  const arts = { timelock: loadTimelock(), factory: { abi: parseAbi(["function finishEth(address adapter)", "function metadataEth(bytes32 metadataAccount, uint8 bump) returns (address adapter)"]) } } as unknown as AssetBookArtifacts;
  const out = { timelock: "0x00000000000000000000000000000000000000c1", factory: "0x00000000000000000000000000000000000000c2", ethPrepare: { salt: `0x${"11".repeat(32)}`, adapter: "0x00000000000000000000000000000000000000c3" } } as unknown as AssetBookOutput;

  const ethMeta = { account: `0x${"ab".repeat(32)}` as Hex, bump: 254 };

  it("schedules finishEth(adapter) then metadataEth(account, bump) chained to it, and executes them in the same order, each to the timelock", () => {
    const plan = buildSafePlan(cfg, arts, out, ethMeta);
    expect(plan.map((s) => s.name)).toEqual(["schedule:finishEth", "schedule:metadataEth", "execute:finishEth", "execute:metadataEth"]);
    expect(plan.every((s) => s.safe === "admin" && s.to === out.timelock)).toBe(true);
    const [fin, meta] = [plan[0]?.operation, plan[1]?.operation];
    expect(fin?.predecessor).toBe(`0x${"00".repeat(32)}`);
    expect(meta?.predecessor).toBe(fin?.id);
    expect(plan[0]?.decoded).toMatch(/finishEth\(0x0+c3\)/i);
    expect(plan[1]?.decoded).toMatch(/metadataEth\(0xabab[0-9a-f]+, 254\)/i);
    expect(plan[0]?.decoded).toContain(`delay ${HOUR} s`);
    // The delay is the config's, whatever it is.
    const three = buildSafePlan(parseAssetBookConfig({ ...base, timelockDelaySeconds: THREE_DAYS }), arts, out, ethMeta);
    expect(three[0]?.decoded).toContain(`delay ${THREE_DAYS} s`);
    // No salt of the mint is in the plan: the schedule names an adapter whose mint already exists.
    expect(plan.map((s) => s.data).join("")).not.toContain("11".repeat(32));
  });

  it("calls metadataEth directly from a funded key first; the Safe's schedule and execute of it stay as the fallback", () => {
    const direct = buildDirectPlan(arts, out, ethMeta);
    expect(direct.map((s) => s.name)).toEqual(["metadataEth"]);
    expect(direct[0]?.to).toBe(out.factory);
    expect(direct[0]?.decoded).toMatch(/metadataEth\(0xabab[0-9a-f]+, 254\)/i);
    const plan = buildSafePlan(cfg, arts, out, ethMeta);
    expect(plan.some((s) => s.name === "schedule:metadataEth") && plan.some((s) => s.name === "execute:metadataEth")).toBe(true);
  });
});

describe("warnEmptyUriBase", () => {
  it("warns for an empty base, because a direct metadata call then reverts UriBaseEmpty, and is silent with one", () => {
    const lines: string[] = [];
    warnEmptyUriBase(parseAssetBookConfig(base), (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/uriBase is empty.*UriBaseEmpty/);
    warnEmptyUriBase(parseAssetBookConfig({ ...base, uriBase: "https://solgate.example/t/" }), (l) => lines.push(l));
    expect(lines).toHaveLength(1);
  });
});

describe("the pinned TimelockController artifact", () => {
  it("loads, and its sha256 is the pinned one", () => {
    const a = loadTimelock();
    expect(a.bytecode).toMatch(/^0x[0-9a-f]+$/);
    expect(a.abi.some((x) => x.type === "constructor")).toBe(true);
    expect(TIMELOCK_ARTIFACT_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is refused when one byte of it changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "timelock-"));
    const path = join(dir, "TimelockController.json");
    writeFileSync(path, `${readFileSync(defaultTimelockPath(), "utf8")} `);
    expect(() => loadTimelock(path)).toThrow(/not the pinned one/);
  });
});

// A creation on a Rome chain takes no --gas-limit (foreign.ts's rule, in the asset book deploy too). Rome is what the node says it is; an undecided node counts as Rome.
describe("the deploy and --gas-limit", () => {
  class Stop extends Error {}
  const art = { abi: [], bytecode: "0x60", deployedBytecode: "0x60" };
  const arts = { mintReader: art, timelock: art, book: art, factory: art } as unknown as AssetBookArtifacts;
  const cfg = parseAssetBookConfig(base);

  function chain(node: FakeNode, chainId = 7531) {
    const st = { sent: [] as Array<{ gas?: bigint }>, requests: [] as string[] };
    const pub = {
      request: fakeRequest(node, st.requests),
      getChainId: async () => chainId,
      getCode: async () => "0x60",
      getTransactionCount: async () => 3,
      getGasPrice: async () => 0n,
      getBalance: async () => 10n ** 20n,
      estimateGas: async () => 21_000n,
      readContract: async ({ functionName }: { functionName: string }) => {
        switch (functionName) {
          case "networkID": return 74;
          case "gasTokenNetwork": return 0;
          case "gasTokenAddress": return "0x00000000000000000000000000000000000000f9";
          case "grandfatherHash": return grandfatherHash([]);
          default: throw new Error(`unexpected read ${functionName}`);
        }
      },
    };
    // The mintReader is the first creation (no code at its address in the output file): a send is the first creation, and it stops the run.
    const wallet = { account: { address: A }, sendTransaction: async (a: { gas?: bigint }) => { st.sent.push(a); throw new Stop("stop at the first creation"); } };
    return { st, pub: pub as never, wallet: wallet as never };
  }
  // No code at the reader's address: the first step is its creation.
  const noCode = <T extends { pub: unknown }>(c: T): T => { (c.pub as Record<string, unknown>)["getCode"] = async ({ address }: { address: string }) => (/^0x0+(c3|d4|d9)$/i.test(address) ? "0x60" : "0x"); return c; };
  const o = (gasLimit?: bigint) => ({ log: () => undefined, readRent: async () => 0n, readMetadataRent: async () => 0n, ...(gasLimit === undefined ? {} : { gasLimit }) });
  const send = { send: true, expectNonce: 3n };

  it.each([7531, 200010, 987654])("is refused on a Rome proxy (chain %i) before anything is sent", async (chainId) => {
    const c = noCode(chain("rome", chainId));
    await expect(runAssetBook(c.pub, c.wallet, cfg, arts, o(30_000_000n), send)).rejects.toThrow(/mintReader: --gas-limit is refused for a creation on a Rome chain.*nothing sent/);
    expect(c.st.sent).toEqual([]);
  });

  it.each(["unreachable", "refuses"] as const)("is refused when the probe cannot decide (%s): fail closed", async (node) => {
    const c = noCode(chain(node, 1));
    await expect(runAssetBook(c.pub, c.wallet, cfg, arts, o(30_000_000n), send)).rejects.toThrow(/--gas-limit is refused for a creation on a Rome chain/);
    expect(c.st.sent).toEqual([]);
  });

  it("takes the node's estimate on a Rome chain without --gas-limit: the creation is sent with no gas of its own", async () => {
    const c = noCode(chain("rome"));
    await expect(runAssetBook(c.pub, c.wallet, cfg, arts, o(), send)).rejects.toThrow(/stop at the first creation/);
    expect(c.st.sent).toHaveLength(1);
    expect(c.st.sent[0]).not.toHaveProperty("gas");
  });

  it("keeps --gas-limit on a chain that is not Rome, even one that borrows a Rome chain's id", async () => {
    for (const chainId of [31337, 7531, 200010]) {
      const c = noCode(chain("not-rome", chainId));
      await expect(runAssetBook(c.pub, c.wallet, cfg, arts, o(30_000_000n), send)).rejects.toThrow(/stop at the first creation/);
      expect(c.st.sent).toHaveLength(1);
      expect(c.st.sent[0]?.gas).toBe(30_000_000n);
    }
  });

  it("a send with the wrong nonce, or with no nonce, sends nothing", async () => {
    const c = noCode(chain("not-rome", 31337));
    await expect(runAssetBook(c.pub, c.wallet, cfg, arts, o(), { send: true, expectNonce: 2n })).rejects.toThrow(/nonce is 3, --expect-nonce is 2/);
    await expect(runAssetBook(c.pub, c.wallet, cfg, arts, o(), { send: true })).rejects.toThrow(/--send needs --expect-nonce/);
    expect(c.st.sent).toEqual([]);
  });

  it("a dry run sends nothing and needs no key", async () => {
    const c = noCode(chain("not-rome", 31337));
    const lines: string[] = [];
    const r = await runAssetBook(c.pub, undefined, cfg, arts, { ...o(), log: (l: string) => lines.push(l) }, { send: false });
    expect(r.sent).toBe(false);
    expect(r.step?.name).toBe("mintReader");
    expect(lines.join("\n")).toMatch(/dry run: nothing sent\. To send this step, add --send --expect-nonce 3/);
    expect(c.st.sent).toEqual([]);
  });
});

describe("the synthetic transfer fee mint of verify", () => {
  it("is a Token-2022 mint of 165 bytes, the account type, and one transfer fee entry of 108 bytes with the fee in both schedules and the authority first", () => {
    const authority = "cd".repeat(32);
    const bytes = transferFeeMintBytes(authority, 100).slice(2);
    expect(bytes.length / 2).toBe(165 + 1 + 4 + 108);
    // the account type, then the entry's type 1 and length 108, both little-endian
    expect(bytes.slice(165 * 2, (165 + 5) * 2)).toBe("010100" + "6c00");
    const entry = bytes.slice((165 + 5) * 2);
    expect(entry.slice(0, 64)).toBe(authority);
    // older bps at offset 88 and newer bps at offset 106 of the entry
    expect(entry.slice(88 * 2, 90 * 2)).toBe("6400");
    expect(entry.slice(106 * 2, 108 * 2)).toBe("6400");
    expect(transferFeeMintBytes("00".repeat(32), 0).slice(2).slice((165 + 5) * 2 + 88 * 2, (165 + 5) * 2 + 90 * 2)).toBe("0000");
  });
});
