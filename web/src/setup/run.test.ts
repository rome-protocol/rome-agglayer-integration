import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { decodeFunctionData, keccak256, parseAbi, recoverTypedDataAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { ADAPTER, evmBySolgate, evmBySolgatePending, evmEligible, evmPending, FACTORY, solanaBySolgate, solanaBySolgatePending, solanaEligible, solanaPending, solanaRelay, solanaRelayNamed, solanaRelayPending, TOKEN, withoutFee } from "./fixtures";
import { buildStep, doRow, runCall, setupMeta, signLogo, type RowDeps, type SetupCtx } from "./run";

/** The call as the signers get it. */
const callStep = async (c: SetupCtx, id: "begin" | "metadata" | "finish") => (await buildStep(c, id)).step;
const evmAccount = privateKeyToAccount(generatePrivateKey());
const keys = generateKeyPairSync("ed25519");
const solPublic = new PublicKey((keys.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32));
const evmSign = vi.fn(async (d: Parameters<typeof import("../wallet/evm").signEvmTypedData>[0]) => evmAccount.signTypedData({ domain: d.domain, types: d.types, primaryType: d.primaryType, message: d.message } as never));
const onChain = vi.fn(async () => 100);
const switchTo = vi.fn<(id: number, add: unknown) => Promise<void>>(async () => {});
vi.mock("../wallet/evm", () => ({ signEvmTypedData: (d: never) => evmSign(d), readEvmChainId: () => onChain(), switchEvmNetwork: (id: number, add: unknown) => switchTo(id, add) }));
vi.mock("../wallet/solanaLane", () => ({
  buildLaneCtx: async () => ({ signer: { signAuthHash: async (m: Uint8Array) => new Uint8Array(sign(null, Buffer.from(m), createPrivateKey(keys.privateKey.export({ format: "pem", type: "pkcs8" })))) } }),
}));

const ABI = parseAbi([
  "function begin(uint32, address, string, string, uint8, bytes32) payable returns (address)",
  "function beginFromSolana(uint32, address, string, string, uint8, bytes32, bytes32, uint64) returns (address)",
  "function metadata(uint32, address) returns (address)",
  "function finish(uint32, address) returns (address)",
]);
const ROME = { networkId: 1, name: "Rome Alpha", chainId: 100 };
const signers = () => ({ evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xrome"), solanaInstructions: vi.fn() });
type TestCtx = SetupCtx & { signers: ReturnType<typeof signers> };
const ctx = (over: Partial<SetupCtx> = {}): TestCtx => ({
  answer: evmEligible, wallet: evmAccount.address, token: { network: 0, address: TOKEN, name: "Tether USD", symbol: "USDT", decimals: 6 }, rome: ROME, signers: signers(),
  random: (n) => new Uint8Array(n).fill(7), ...over,
} as TestCtx);
beforeEach(() => vi.clearAllMocks());

describe("the requester's calls, to the factory the API names", () => {
  it("is begin from an EVM wallet: a Rome transaction to the factory with the setup fee as its value and the origin's own name, symbol and decimals", async () => {
    const step = await callStep(ctx(), "begin");
    expect(step).toMatchObject({ kind: "evm-tx", to: FACTORY, networkId: 1, chain: "Rome Alpha", value: "10000000000000000" });
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: step.data as Hex });
    expect(functionName).toBe("begin");
    expect(args).toEqual([0, TOKEN, "Tether USD", "USDT", 6, `0x${"07".repeat(32)}`]);
  });
  it("is beginFromSolana from a Solana wallet: its public key as the wallet, the same call through the Solana path, and no value (the factory takes the SOL fee itself)", async () => {
    const step = await callStep(ctx({ answer: solanaEligible, wallet: solPublic.toBase58() }), "begin");
    expect(step).toMatchObject({ kind: "rome-call-from-solana", to: FACTORY, value: "0" });
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: step.data as Hex });
    expect(functionName).toBe("beginFromSolana");
    expect(args![6]).toBe(`0x${Buffer.from(solPublic.toBytes()).toString("hex")}`);
  });
  it("passes the fee the page displayed as the call's bound (maxFeeLamports): the answer's SOL fee, 0 when none is shown, and refuses one that is not a u64", async () => {
    const sol = (a: typeof solanaEligible) => ctx({ answer: a, wallet: solPublic.toBase58() });
    const maxOf = async (c: TestCtx) => decodeFunctionData({ abi: ABI, data: (await callStep(c, "begin")).data as Hex }).args![7];
    // The displayed 10,000 lamports: the bound is exactly that, so a fee raised before the call runs makes the factory revert.
    expect(await maxOf(sol(solanaEligible))).toBe(10_000n);
    // No fee shown (0 or already paid): a bound of 0.
    expect(await maxOf(sol(withoutFee(solanaEligible) as typeof solanaEligible))).toBe(0n);
    // A big fee is carried whole (no cap in the page): 10 SOL, and the u64 maximum.
    const withFee = (amount: string) => ({ ...solanaEligible, steps: solanaEligible.steps.map((s) => (s.id === "begin" ? { ...s, fee: { coin: "SOL" as const, amount } } : s)) });
    expect(await maxOf(sol(withFee("10000000000")))).toBe(10_000_000_000n);
    expect(await maxOf(sol(withFee("18446744073709551615")))).toBe(18446744073709551615n);
    await expect(callStep(sol(withFee("18446744073709551616")), "begin")).rejects.toThrow(/could not prepare this step/);
    await expect(callStep(sol(withFee("-1")), "begin")).rejects.toThrow(/could not prepare this step/);
  });
  it("sends no value when the setup fee is 0 or has been paid (the answer then carries none)", async () => {
    const free = { ...evmEligible, steps: withoutFee(evmEligible).steps };
    expect((await callStep(ctx({ answer: free }), "begin")).value).toBe("0");
  });
  it("is metadata and finish by the token's home chain and address, no value, and each is signed once through the signer for the wallet's kind", async () => {
    const c = ctx();
    for (const id of ["metadata", "finish"] as const) {
      const step = await callStep(c, id);
      expect(decodeFunctionData({ abi: ABI, data: step.data as Hex })).toEqual({ functionName: id, args: [0, TOKEN] });
      expect(step.value).toBe("0");
    }
    await runCall(c, "finish");
    expect(c.signers.evmTx).toHaveBeenCalledTimes(1);
    const s = ctx({ answer: solanaEligible, wallet: solPublic.toBase58() });
    await runCall(s, "metadata");
    expect(s.signers.romeCall).toHaveBeenCalledWith(expect.objectContaining({ id: "setup-metadata" }));
  });
  it("never signs a Solana wallet's finish, marked Solgate's or not: it is iterative, which its one atomic Solana transaction cannot carry (an unmarked one is no answer the API gives, and says so: connect an EVM wallet)", async () => {
    const unmarked = { ...solanaEligible, steps: solanaEligible.steps.map((s) => ({ id: s.id, romeGasUsdc: s.romeGasUsdc })) };
    const s = ctx({ answer: unmarked, wallet: solPublic.toBase58() });
    await expect(runCall(s, "finish")).rejects.toThrow("Finish with any EVM wallet.");
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    const marked = ctx({ answer: solanaBySolgate, wallet: solPublic.toBase58() });
    await expect(runCall(marked, "finish")).rejects.toThrow(/could not prepare this step/);
    expect(marked.signers.romeCall).not.toHaveBeenCalled();
  });
  it("an EVM wallet signs the finish of a setup a Solana wallet began (open to anyone), then the name", async () => {
    const s = ctx({ answer: evmPending });
    await runCall(s, "finish");
    expect(s.signers.evmTx).toHaveBeenCalledWith(expect.objectContaining({ id: "setup-finish", kind: "evm-tx", to: FACTORY }));
    expect(s.signers.romeCall).not.toHaveBeenCalled();
  });
});

const HOME_TOKEN = `0x${"19".repeat(20)}` as Hex;

describe("begin sends the token's own name, symbol and decimals as the API read them from the Rome chain (the factory's finish checks exactly these)", () => {
  const meta = { name: "Bridged USD Coin", symbol: "USDC.e", decimals: 6 };
  // The origin is what the API's answer says; the Rome copy's values are the answer's meta. Nothing is read from a node in the browser.
  const home = { network: 9, address: HOME_TOKEN, name: "", symbol: "", decimals: 0 };
  const answer = { ...evmEligible, meta };
  it("sends the answer's name, symbol and decimals, and the origin network and token the answer names", async () => {
    const step = await callStep(ctx({ answer, token: home }), "begin");
    expect(decodeFunctionData({ abi: ABI, data: step.data as Hex }).args).toEqual([9, HOME_TOKEN, "Bridged USD Coin", "USDC.e", 6, `0x${"07".repeat(32)}`]);
  });
  it("does the same for beginFromSolana", async () => {
    const step = await callStep(ctx({ answer: { ...solanaEligible, meta }, wallet: solPublic.toBase58(), token: home }), "begin");
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: step.data as Hex });
    expect(functionName).toBe("beginFromSolana");
    expect(args!.slice(0, 6)).toEqual([9, HOME_TOKEN, "Bridged USD Coin", "USDC.e", 6, `0x${"07".repeat(32)}`]);
  });
  it("reads no node: the run has no Rome read at all (the browser never asks a proxy for the token's values)", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("./run.ts", import.meta.url), "utf8");
    expect(src).not.toContain("ethCallRaw");
    expect(src).not.toContain("proxyUrl");
    expect(src).not.toContain("readRome");
  });
  it("has one source for what the token is called at setup: setupMeta is the answer's values, and begin sends exactly that (the screens draw from it too)", async () => {
    const c = ctx({ answer, token: home });
    expect(setupMeta(c)).toEqual(meta);
    const sent = decodeFunctionData({ abi: ABI, data: (await callStep(c, "begin")).data as Hex }).args!;
    expect([sent[2], sent[3], sent[4]]).toEqual([meta.name, meta.symbol, meta.decimals]);
  });
  it("signs nothing when the answer carries no values (the factory would refuse a guess at the last step)", async () => {
    const c = ctx({ answer: { ...evmEligible, meta: undefined }, token: home });
    await expect(runCall(c, "begin")).rejects.toThrow(/could not prepare this step/);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("tells the page the exact values begin sent, only once the wallet has signed it, and never for metadata or finish", async () => {
    const seen: unknown[] = [];
    const c = ctx({ answer, token: home, onMeta: (m) => seen.push(m) });
    const step = await callStep(c, "begin");
    expect(seen).toEqual([]);
    const sent = decodeFunctionData({ abi: ABI, data: step.data as Hex }).args!;
    await runCall(c, "begin");
    expect(seen).toEqual([{ name: sent[2], symbol: sent[3], decimals: sent[4] }]);
    expect(seen).toEqual([meta]);
    await runCall(c, "finish");
    expect(seen).toHaveLength(1);
  });
  it("tells the page nothing when the wallet rejects begin, and nothing when the setup was begun by someone else meanwhile", async () => {
    const seen: unknown[] = [];
    const c = ctx({ answer, token: home, onMeta: (m) => seen.push(m) });
    c.signers.evmTx.mockRejectedValueOnce(new Error("rejected"));
    const d = deps(c, [evmEligible], evmEligible);
    await expect(doRow("begin", d, evmEligible)).rejects.toThrow("rejected");
    expect(seen).toEqual([]);
    expect(await doRow("begin", deps(c, [], evmPending), evmEligible)).toEqual(evmPending);
    expect(seen).toEqual([]);
    expect(c.signers.evmTx).toHaveBeenCalledTimes(1);
  });
  it("names the origin in metadata and finish, and sends no values", async () => {
    for (const id of ["metadata", "finish"] as const) {
      const step = await callStep(ctx({ answer, token: home }), id);
      expect(decodeFunctionData({ abi: ABI, data: step.data as Hex })).toEqual({ functionName: id, args: [9, HOME_TOKEN] });
    }
  });
});

const deps = (c: TestCtx, reads: unknown[], again: unknown = c.answer): RowDeps => ({ ctx: () => c, reload: vi.fn(async () => (reads.length ? reads.shift() : again) as never), sleep: async () => {}, alive: () => true, pollMs: 0, signed: new Set() });

describe("one row of the setup", () => {
  it("begin signs the call, then waits until the API shows the setup begun with its adapter", async () => {
    const c = ctx();
    const d = deps(c, [evmEligible, evmEligible, evmPending]);
    expect(await doRow("begin", d, evmEligible)).toEqual(evmPending);
    expect(c.signers.evmTx).toHaveBeenCalledTimes(1);
  });
  it("begin that the API never shows says so in plain words, and signs nothing twice", async () => {
    const c = ctx();
    await expect(doRow("begin", deps(c, [], evmEligible), evmEligible)).rejects.toThrow(/is not recorded on Solgate yet/);
    expect(c.signers.evmTx).toHaveBeenCalledTimes(1);
  });
  it("begin is never signed a second time by Try again, however long the API takes to show it; and one the API already shows begun is not signed at all", async () => {
    const c = ctx();
    const d = deps(c, [], evmEligible);
    await expect(doRow("begin", d, evmEligible)).rejects.toThrow(/is not recorded on Solgate yet/);
    await expect(doRow("begin", d, evmEligible)).rejects.toThrow(/is not recorded on Solgate yet/);
    expect(c.signers.evmTx).toHaveBeenCalledTimes(1);
    const c2 = ctx();
    expect(await doRow("begin", deps(c2, [], evmPending), evmEligible)).toEqual(evmPending);
    expect(c2.signers.evmTx).not.toHaveBeenCalled();
  });
  it("name signs the metadata once in all: one this run made is not made again, and the API's answer decides for one made earlier", async () => {
    const c = ctx({ answer: evmPending });
    c.signers.evmTx.mockRejectedValueOnce(new Error("rejected")).mockResolvedValue("0x2");
    const d = deps(c, [], evmPending);
    await expect(doRow("name", d, evmPending)).rejects.toThrow("rejected");
    await doRow("name", d, evmPending);
    await doRow("name", d, evmPending);
    expect(c.signers.evmTx.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-metadata", "setup-metadata"]);
    const c2 = ctx({ answer: evmPending });
    await doRow("name", deps(c2, [], { ...evmPending, steps: evmPending.steps.filter((s) => s.id === "finish") }), evmPending);
    expect(c2.signers.evmTx).not.toHaveBeenCalled();
  });
  it("name signs the metadata, and finish only finishes: an EVM wallet's three rows are three calls, one each", async () => {
    const c = ctx({ answer: evmPending });
    await doRow("name", deps(c, [], evmPending), evmPending);
    await doRow("finish", deps(c, [], { ...evmPending, steps: evmPending.steps.filter((s) => s.id === "finish") }), evmPending);
    expect(c.signers.evmTx.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-metadata", "setup-finish"]);
  });
  it("name of a setup that is done does nothing", async () => {
    const c = ctx({ answer: evmPending });
    const done = { ...evmPending, state: "set_up" as const, steps: [] };
    expect(await doRow("name", deps(c, [], done), evmPending)).toEqual(done);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("asks nothing of the wallet before the page's gate opens: the call waits for the person's press, and every signed call is named to the gate", async () => {
    const c = ctx({ answer: evmPending });
    let press: () => void = () => {};
    const asked: string[] = [];
    const d = { ...deps(c, [], evmPending), gate: (call: string) => new Promise<void>((resolve) => { asked.push(call); press = resolve; }) };
    const row = doRow("name", d, evmPending);
    await new Promise((r) => setTimeout(r, 5));
    expect(asked).toEqual(["metadata"]);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
    press();
    await row;
    expect(c.signers.evmTx).toHaveBeenCalledTimes(1);
  });
  it("begin gates its call, then waits for the API: the stage goes checking, signing, confirming", async () => {
    const c = ctx();
    const stages: string[] = [];
    const d = { ...deps(c, [evmEligible, evmEligible, evmPending], evmPending), gate: async () => {}, stage: (s: string) => { stages.push(s); } };
    await doRow("begin", d, evmEligible);
    expect(stages.filter((s, i) => s !== stages[i - 1])).toEqual(["checking", "signing", "confirming"]);
  });
  it("a setup already begun (a resumed one) asks for no press and no signature on its begin row: it opens straight on the next step", async () => {
    const c = ctx();
    const gate = vi.fn(async () => {});
    expect(await doRow("begin", { ...deps(c, [], evmPending), gate }, evmEligible)).toEqual(evmPending);
    expect(gate).not.toHaveBeenCalled();
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("a row Solgate sends has no gate and says so: the stage is solgate while the API is read, and nothing is signed", async () => {
    const c = solCtx({ answer: solanaMetaMade });
    const gate = vi.fn(async () => {});
    const stages: string[] = [];
    const bySolgate = { ...solanaMetaMade, steps: solanaMetaMade.steps.map((x) => ({ ...x, by: "solgate" as const })) };
    const done = { ...bySolgate, state: "set_up" as const, steps: [] };
    const d = { ...deps(c, [bySolgate, bySolgate], done), gate, stage: (st: string) => { stages.push(st); } };
    expect(await doRow("finish", d, bySolgate)).toEqual(done);
    expect(gate).not.toHaveBeenCalled();
    expect(stages).toContain("solgate");
    expect(c.signers.romeCall).not.toHaveBeenCalled();
  });
  it("finish whose receipt was missed but landed is not signed again: the API shows the setup done", async () => {
    const c = ctx({ answer: evmPending });
    const done = { ...evmPending, state: "set_up" as const, steps: [] };
    expect(await doRow("finish", deps(c, [], done), evmPending)).toEqual(done);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
});

const solanaDone = { ...solanaPending, state: "set_up" as const, steps: [] };
const solanaBegun = { ...solanaPending };
const solanaMetaMade = { ...solanaPending, steps: solanaPending.steps.filter((s) => s.id === "finish") };
const solCtx = (over: Partial<SetupCtx> = {}) => ctx({ answer: solanaPending, wallet: solPublic.toBase58(), ...over });

describe("a Solana wallet's setup: it signs begin and metadata (SOL), and Solgate finishes it", () => {
  it("the begin row signs begin and waits for the API to show it begun; the name row then signs the metadata, both the wallet's own transactions, and never the finish", async () => {
    const c = solCtx({ answer: solanaEligible });
    const d = deps(c, [solanaEligible, solanaEligible, solanaBegun], solanaBegun);
    expect(await doRow("begin", d, solanaEligible)).toEqual(solanaBegun);
    expect(c.signers.romeCall.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin"]);
    expect(await doRow("name", d, solanaBegun)).toEqual(solanaBegun);
    expect(c.signers.romeCall.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin", "setup-metadata"]);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("a begun setup whose metadata is made is not signed at all: the name row is done and nothing is asked of the wallet", async () => {
    const c = solCtx({ answer: solanaMetaMade });
    expect(await doRow("name", deps(c, [], solanaMetaMade), solanaMetaMade)).toEqual(solanaMetaMade);
    expect(c.signers.romeCall).not.toHaveBeenCalled();
  });
  it("Try again never signs the metadata a second time", async () => {
    const c = solCtx();
    c.signers.romeCall.mockResolvedValueOnce("0x1");
    const d = deps(c, [], solanaPending);
    await doRow("name", d, solanaPending);
    await doRow("name", d, solanaPending);
    expect(c.signers.romeCall).toHaveBeenCalledTimes(1);
  });
  it("the finish row signs nothing: it reads the API until the setup shows done, and the wallet is never asked", async () => {
    const c = solCtx({ answer: solanaMetaMade });
    const d = deps(c, [solanaMetaMade, solanaMetaMade, solanaMetaMade, solanaDone]);
    expect(await doRow("finish", d, solanaMetaMade)).toEqual(solanaDone);
    expect(c.signers.romeCall).not.toHaveBeenCalled();
    expect(c.signers.evmTx).not.toHaveBeenCalled();
    expect(c.signers.solanaInstructions).not.toHaveBeenCalled();
  });
  it("a setup Solgate has not finished in time says so in plain words, Try again only reads again, and a later read that shows it done ends it", async () => {
    const c = solCtx({ answer: solanaMetaMade });
    const d = deps(c, [], solanaMetaMade);
    await expect(doRow("finish", d, solanaMetaMade)).rejects.toThrow("Solgate is on it");
    await expect(doRow("finish", d, solanaMetaMade)).rejects.toThrow("Solgate is on it");
    expect(await doRow("finish", deps(c, [], solanaDone), solanaMetaMade)).toEqual(solanaDone);
    expect(c.signers.romeCall).not.toHaveBeenCalled();
  });
  it("while the name is still the wallet's to sign (the relay in book mode), the wait says the name is to come, not that the page can be closed", async () => {
    const c = solCtx({ answer: solanaPending });
    const d = deps(c, [], solanaPending);
    await expect(doRow("finish", d, solanaPending)).rejects.toThrow("The name is still yours to sign");
  });
  it("stops reading when the page is closed", async () => {
    const c = solCtx({ answer: solanaMetaMade });
    const d = { ...deps(c, [], solanaMetaMade), alive: () => false };
    await expect(doRow("finish", d, solanaMetaMade)).rejects.toThrow("Solgate is on it");
  });
  it("asks nothing of the wallet's Rome account: no balance, no gas check, no top-up in the page's setup code", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const c = solCtx({ answer: solanaMetaMade });
    await doRow("finish", deps(c, [], solanaDone), solanaMetaMade);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    const run = readFileSync(join(import.meta.dirname, "run.ts"), "utf8");
    expect(run).not.toMatch(/fundSyntheticGas|getBalance|eth_getBalance|romeGas|top.?up|relay/i);
  });
  it("leaves an EVM wallet as it was: it makes the metadata and finishes itself, and its begin row never signs the metadata", async () => {
    const c = ctx({ answer: evmPending });
    await doRow("name", deps(c, [], evmPending), evmPending);
    await doRow("finish", deps(c, [], { ...evmPending, steps: evmPending.steps.filter((s) => s.id === "finish") }), evmPending);
    expect(c.signers.evmTx.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-metadata", "setup-finish"]);
    const e = ctx();
    await doRow("begin", deps(e, [evmEligible, evmEligible, evmPending], evmPending), evmEligible);
    expect(e.signers.evmTx.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin"]);
  });
});

describe("a Solana wallet with the Solana setup relay on: begin is the wallet's, the finish is Solgate's, the name is the wallet's after it", () => {
  it("signs begin, waits for the relay's finish without signing, and signs the name only after the finish shows", async () => {
    const stages: string[] = [];
    const c = solCtx({ answer: solanaRelay });
    const named = { ...solanaRelayNamed, steps: solanaRelayNamed.steps };
    const d = { ...deps(c, [solanaRelay, solanaRelay, solanaRelayPending, solanaRelayPending, solanaRelayPending, named, named], named), gate: async () => {}, stage: (s: string) => { stages.push(s); } };
    expect(await doRow("begin", d, solanaRelay)).toEqual(solanaRelayPending);
    expect(c.signers.romeCall.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin"]);
    expect(await doRow("finish", d, solanaRelayPending)).toEqual(named);
    expect(c.signers.romeCall).toHaveBeenCalledTimes(1);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
    expect(stages).toContain("solgate");
    await doRow("name", d, named);
    expect(c.signers.romeCall.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin", "setup-metadata"]);
  });
  it("a finish the relay has not sent in time says the name is still the wallet's to sign, and signs nothing", async () => {
    const c = solCtx({ answer: solanaRelayPending });
    await expect(doRow("finish", deps(c, [], solanaRelayPending), solanaRelayPending)).rejects.toThrow("Solgate is on it. The name is still yours to sign");
    expect(c.signers.romeCall).not.toHaveBeenCalled();
  });
  it("when the API stops marking the finish Solgate's (the fee no longer covers) the row is refused before the gate, with nothing signed", async () => {
    const c = solCtx({ answer: solanaRelayPending });
    const dropped = { ...solanaRelayPending, steps: [], reason: "evm_wallet" as const };
    const gate = vi.fn(async () => {});
    await expect(doRow("finish", { ...deps(c, [dropped], dropped), gate }, solanaRelayPending)).rejects.toThrow("Finish with any EVM wallet.");
    expect(gate).not.toHaveBeenCalled();
    expect(c.signers.romeCall).not.toHaveBeenCalled();
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("when Solgate sends the name too (the setup by Solgate on) the wait is the plain one, with nothing left for the wallet", async () => {
    const c = solCtx({ answer: solanaBySolgatePending });
    await expect(doRow("finish", deps(c, [], solanaBySolgatePending), solanaBySolgatePending)).rejects.toThrow("You can close this page");
  });
});

describe("with SETUP_BY_SOLGATE on, either wallet signs begin only and Solgate sends the name and the finish", () => {
  const evmDone = { ...evmBySolgatePending, state: "set_up" as const, steps: [] };
  const evmFinishLeft = { ...evmBySolgatePending, steps: evmBySolgatePending.steps.filter((s) => s.id === "finish") };
  const solDone = { ...solanaBySolgatePending, state: "set_up" as const, steps: [] };
  it("an EVM wallet signs the begin and nothing else, in all, from begin to done", async () => {
    const c = ctx({ answer: evmBySolgate });
    const d = deps(c, [evmBySolgate, evmBySolgate, evmBySolgatePending, evmBySolgatePending, evmFinishLeft, evmFinishLeft, evmDone], evmDone);
    expect(await doRow("begin", d, evmBySolgate)).toEqual(evmBySolgatePending);
    expect(await doRow("name", d, evmBySolgatePending)).toEqual(evmFinishLeft);
    expect(await doRow("finish", d, evmFinishLeft)).toEqual(evmDone);
    expect(c.signers.evmTx.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin"]);
    expect(c.signers.romeCall).not.toHaveBeenCalled();
  });
  it("a Solana wallet signs the begin and nothing else", async () => {
    const c = solCtx({ answer: solanaBySolgate });
    const d = deps(c, [solanaBySolgate, solanaBySolgate, solanaBySolgatePending, solanaBySolgatePending, solDone], solDone);
    expect(await doRow("begin", d, solanaBySolgate)).toEqual(solanaBySolgatePending);
    await doRow("name", d, solanaBySolgatePending);
    await doRow("finish", d, solanaBySolgatePending);
    expect(c.signers.romeCall.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin"]);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("book order (begin, finish, name, as Hadrian and Rubicon run it): a Solana wallet signs begin only, and the finish and name rows only read until Solgate has done them", async () => {
    const book = { ...solanaBySolgate, steps: [solanaBySolgate.steps[0]!, solanaBySolgate.steps[2]!, solanaBySolgate.steps[1]!] };
    const begun = { ...book, state: "pending" as const, adapter: ADAPTER, steps: book.steps.slice(1) };
    const named = { ...begun, steps: begun.steps.filter((s) => s.id === "metadata") };
    const done = { ...begun, state: "set_up" as const, steps: [] };
    const c = solCtx({ answer: book });
    const d = deps(c, [book, book, begun, begun, named, named, done], done);
    expect(await doRow("begin", d, book)).toEqual(begun);
    expect(await doRow("finish", d, begun)).toEqual(done);
    await doRow("name", d, named);
    expect(c.signers.romeCall.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-begin"]);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("the name row waits until the metadata leaves the steps, and the finish row until the setup is set up", async () => {
    const c = ctx({ answer: evmBySolgatePending });
    expect(await doRow("name", deps(c, [evmBySolgatePending, evmBySolgatePending, evmFinishLeft]), evmBySolgatePending)).toEqual(evmFinishLeft);
    expect(await doRow("finish", deps(c, [evmFinishLeft, evmFinishLeft, evmDone]), evmFinishLeft)).toEqual(evmDone);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("a setup that is done while the name row waits ends it", async () => {
    const c = ctx({ answer: evmBySolgatePending });
    expect(await doRow("name", deps(c, [evmBySolgatePending, evmDone]), evmBySolgatePending)).toEqual(evmDone);
  });
  it("after about five minutes on either row it says Solgate is on it and the page can be closed; Try again only reads again and a later read that shows it done ends it", async () => {
    const c = ctx({ answer: evmBySolgatePending });
    const d = deps(c, [], evmBySolgatePending);
    await expect(doRow("name", d, evmBySolgatePending)).rejects.toThrow("Solgate is on it. You can close this page.");
    await expect(doRow("finish", d, evmFinishLeft)).rejects.toThrow("Solgate is on it. You can close this page.");
    expect(vi.mocked(d.reload).mock.calls.length).toBeGreaterThanOrEqual(150);
    expect(await doRow("finish", deps(c, [], evmDone), evmFinishLeft)).toEqual(evmDone);
    expect(c.signers.evmTx).not.toHaveBeenCalled();
  });
  it("an answer with no marks behaves as it did: an EVM wallet still signs the name and the finish", async () => {
    const c = ctx({ answer: evmPending });
    await doRow("name", deps(c, [], evmPending), evmPending);
    expect(c.signers.evmTx.mock.calls.map((x) => (x[0] as StepView).id)).toEqual(["setup-metadata"]);
  });
});

describe("the logo's signature: the chain, the factory, the adapter, the image, a nonce and an expiry", () => {
  const image = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const now = () => 1_800_000_000_000;
  it("is EIP-712 from an EVM wallet, valid for this image and this token only, and good for nine minutes", async () => {
    const up = await signLogo(ctx(), ADAPTER, image, { now });
    expect(up.expiry).toBe(1_800_000_540);
    expect(up.image).toBe(Buffer.from(image).toString("base64"));
    expect(up.solanaWallet).toBeUndefined();
    const sent = evmSign.mock.calls[0]![0];
    expect(sent.domain).toEqual({ name: "Solgate token logo", version: "1", chainId: 100, verifyingContract: FACTORY });
    expect(sent.primaryType).toBe("Logo");
    expect(sent.message).toEqual({ adapter: ADAPTER, imageHash: keccak256(image), nonce: up.nonce, expiry: 1_800_000_540 });
    const signer = await recoverTypedDataAddress({ domain: sent.domain, types: sent.types, primaryType: "Logo", message: sent.message, signature: up.signature as Hex } as never);
    expect(signer).toBe(evmAccount.address);
  });
  it("asks the wallet to switch to Rome first when it is on another chain (a setup resumed later), then signs", async () => {
    onChain.mockResolvedValueOnce(11155111).mockResolvedValueOnce(100);
    await signLogo(ctx(), ADAPTER, image, { now });
    expect(switchTo).toHaveBeenCalledWith(100, null);
    expect(evmSign).toHaveBeenCalledTimes(1);
  });
  it("gives the wallet the Rome chain's details with the switch, so a wallet that does not know the chain can add it (not null)", async () => {
    const evmNetwork = { chainId: 100, name: "Rome Alpha", symbol: "GAS", decimals: 18, rpcUrl: "https://alpha.example/rpc" };
    onChain.mockResolvedValueOnce(11155111).mockResolvedValueOnce(100);
    await signLogo(ctx({ rome: { ...ROME, evmNetwork } }), ADAPTER, image, { now });
    expect(switchTo).toHaveBeenCalledWith(100, evmNetwork);
  });
  it("signs nothing, and says to switch, when the wallet stays off Rome", async () => {
    onChain.mockResolvedValue(11155111);
    await expect(signLogo(ctx(), ADAPTER, image, { now })).rejects.toThrow("Switch your wallet to Rome Alpha to finish.");
    expect(evmSign).not.toHaveBeenCalled();
    onChain.mockResolvedValue(100);
  });
  it("is the ed25519 message of plain text from a Solana wallet, with its public key named", async () => {
    const wallet = solPublic.toBase58();
    const up = await signLogo(ctx({ answer: solanaEligible, wallet }), ADAPTER, image, { now });
    expect(up.solanaWallet).toBe(wallet);
    expect(up.signature).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    const text = ["Solgate token logo", "chain: 100", `factory: ${FACTORY}`, `adapter: ${ADAPTER}`, `image: ${keccak256(image)}`, `nonce: ${up.nonce}`, "expiry: 1800000540"].join("\n");
    const { verify, createPublicKey } = await import("node:crypto");
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(solPublic.toBytes())]);
    expect(verify(null, Buffer.from(text), createPublicKey({ key: der, format: "der", type: "spki" }), Buffer.from(up.signature, "base64"))).toBe(true);
  });
  it("is never made for an image over 256 KB", async () => {
    await expect(signLogo(ctx(), ADAPTER, new Uint8Array(256 * 1024 + 1))).rejects.toThrow("smaller than 256 KB");
    expect(evmSign).not.toHaveBeenCalled();
  });
  it("is never made for an image over the limit the API's answer names (its setting), and that limit is named in the words", async () => {
    const c = ctx({ answer: { ...evmEligible, logoMaxBytes: 64 * 1024 } });
    await expect(signLogo(c, ADAPTER, new Uint8Array(64 * 1024 + 1))).rejects.toThrow("Use a square PNG or JPG smaller than 64 KB.");
    expect(evmSign).not.toHaveBeenCalled();
    await signLogo(c, ADAPTER, new Uint8Array(64 * 1024), { now: () => 1_800_000_000_000 });
    expect(evmSign).toHaveBeenCalledTimes(1);
  });
});
