import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";

// The wallet modules are loaded by the signers on demand; they are replaced here, so no wallet, SDK or network is touched.
const evm = vi.hoisted(() => ({ readEvmChainId: vi.fn(), readEvmAccount: vi.fn(), switchEvmNetwork: vi.fn(), sendEvmTransaction: vi.fn() }));
const lane = vi.hoisted(() => ({ buildLaneCtx: vi.fn(), sendRomeCall: vi.fn(), runSolanaStep: vi.fn() }));
vi.mock("../wallet/evm", () => evm);
const receive = vi.hoisted(() => ({ prepareReceive: vi.fn(), sendReceive: vi.fn() }));
vi.mock("../wallet/solanaLane", () => lane);
vi.mock("../wallet/receive", () => receive);

import { NotPrepared, UserFacingError } from "../wallet/errors";
import { browserSigners, heldCallPath, readCallPath } from "./signers";
import type { WaitDeps } from "./earlier";

const step = (over: Partial<StepView> = {}): StepView => ({ id: "send", kind: "evm-tx", chain: "Rome Hadrian", networkId: 7, to: "0xbridge", data: "0xdead", value: "5", label: "Send", oneTime: false, skipIf: null, ...over });
const add = { chainId: 200010, name: "Rome Hadrian", symbol: "USDC", decimals: 18, rpcUrl: "https://proxy.example" };
const signers = (chainId: number | null = 200010, mint: string | null = "Mint") => browserSigners({ chainIdFor: () => chainId, addNetwork: () => add, mint: () => mint, callPath: async () => "two-signature" });

beforeEach(() => {
  vi.resetAllMocks();
  evm.readEvmChainId.mockResolvedValue(200010);
  evm.sendEvmTransaction.mockResolvedValue("0xhash");
  lane.buildLaneCtx.mockResolvedValue({ ctx: true });
  lane.sendRomeCall.mockResolvedValue("0xromehash");
});

describe("the EVM wallet's step", () => {
  it("sends the step's call and value from the wallet and gives back the hash", async () => {
    expect(await signers().evmTx(step())).toBe("0xhash");
    expect(evm.sendEvmTransaction).toHaveBeenCalledWith({ to: "0xbridge", data: "0xdead", value: 5n }, { mayHaveLanded: true, chainId: 200010 });
    expect(evm.switchEvmNetwork).not.toHaveBeenCalled();
    expect(lane.sendRomeCall).not.toHaveBeenCalled();
  });
  it("only the send step may be taken as possibly landed; a grant with no receipt is a plain failure", async () => {
    await signers().evmTx(step({ id: "grant-bridge" }));
    expect(evm.sendEvmTransaction).toHaveBeenCalledWith(expect.anything(), { mayHaveLanded: false, chainId: 200010 });
  });
  it("switches the wallet to the step's chain first when it is on another one, adding the chain if the wallet does not know it", async () => {
    evm.readEvmChainId.mockResolvedValueOnce(1).mockResolvedValueOnce(200010);
    await signers().evmTx(step());
    expect(evm.switchEvmNetwork).toHaveBeenCalledWith(200010, add);
    expect(evm.switchEvmNetwork.mock.invocationCallOrder[0]!).toBeLessThan(evm.sendEvmTransaction.mock.invocationCallOrder[0]!);
  });
  it("sends nothing when the switch resolves but the wallet is still on the old chain (a wallet that only adds the network)", async () => {
    evm.readEvmChainId.mockResolvedValue(1);
    await expect(signers().evmTx(step())).rejects.toThrow("Switch your wallet to Rome Hadrian to continue.");
    expect(evm.switchEvmNetwork).toHaveBeenCalledTimes(1);
    expect(evm.sendEvmTransaction).not.toHaveBeenCalled();
  });
  it("sends once the wallet reports the new chain after the switch", async () => {
    evm.readEvmChainId.mockResolvedValueOnce(1).mockResolvedValueOnce(200010);
    expect(await signers().evmTx(step())).toBe("0xhash");
  });
  it("sends nothing when the wallet refuses the switch", async () => {
    evm.readEvmChainId.mockResolvedValue(1);
    evm.switchEvmNetwork.mockRejectedValue(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await expect(signers().evmTx(step())).rejects.toMatchObject({ code: 4001 });
    expect(evm.sendEvmTransaction).not.toHaveBeenCalled();
  });
  it("signs nothing for a chain the page cannot name: it would go to whatever network the wallet is on", async () => {
    await expect(signers(null).evmTx(step({ chain: "Some Chain" }))).rejects.toThrow("Some Chain is not available from this page.");
    expect(evm.sendEvmTransaction).not.toHaveBeenCalled();
  });
  it("signs nothing for a step with no call", async () => {
    await expect(signers().evmTx(step({ to: null, data: null }))).rejects.toThrow(/could not prepare this step/);
    expect(evm.sendEvmTransaction).not.toHaveBeenCalled();
  });
});

describe("the EVM step is signed by the account the run began with", () => {
  const FROM = "0x1234567890abcdef1234567890abcdef12345678";
  it("passes the account to the wallet, and stops with where to switch back when the wallet is on another one", async () => {
    evm.readEvmChainId.mockResolvedValue(200010);
    evm.readEvmAccount.mockResolvedValueOnce(FROM.toUpperCase().replace("0X", "0x"));
    expect(await signers().evmTx(step(), undefined, FROM)).toBe("0xhash");
    expect(evm.sendEvmTransaction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ from: FROM }));
    evm.sendEvmTransaction.mockClear();
    evm.readEvmAccount.mockResolvedValueOnce("0x9999999999999999999999999999999999999999");
    await expect(signers().evmTx(step(), undefined, FROM)).rejects.toThrow("switched to 0x9999…9999. Stopped; nothing more was signed. Bridge again.");
    expect(evm.sendEvmTransaction).not.toHaveBeenCalled();
  });
  it("checks the account before the network: a person on another account is not first asked to switch network", async () => {
    evm.readEvmChainId.mockResolvedValue(1);
    evm.readEvmAccount.mockResolvedValue("0x9999999999999999999999999999999999999999");
    await expect(signers().evmTx(step(), undefined, FROM)).rejects.toThrow("switched to 0x9999…9999. Stopped; nothing more was signed. Bridge again.");
    expect(evm.switchEvmNetwork).not.toHaveBeenCalled();
  });
  it("checks no account when the run began with none", async () => {
    await signers().evmTx(step());
    expect(evm.readEvmAccount).not.toHaveBeenCalled();
  });
});

describe("the Solana wallet's steps", () => {
  it("sends a Rome call through the Solana lane with the step's call, and not through the EVM wallet", async () => {
    expect(await signers().romeCall(step({ kind: "rome-call-from-solana", relayOnRefusal: false }))).toBe("0xromehash");
    expect(lane.sendRomeCall).toHaveBeenCalledWith({ ctx: true }, { to: "0xbridge", data: "0xdead", value: "5" }, { send: true });
    expect(evm.sendEvmTransaction).not.toHaveBeenCalled();
  });
  it("builds a plain Solana step from its params", async () => {
    const params = { op: "fund-move", mint: "Mint" };
    await signers().solanaInstructions(step({ kind: "solana-instructions", to: null, data: null, params }), { amount: "99" });
    // The step is held to the token the visitor chose and the quote's amount.
    expect(lane.runSolanaStep).toHaveBeenCalledWith({ ctx: true }, params, { mint: "Mint", amount: "99" });
  });
  it("builds nothing for a Solana step with no params", async () => {
    await expect(signers().solanaInstructions(step({ kind: "solana-instructions", to: null, data: null }), { amount: "1" })).rejects.toThrow(/could not prepare this step/);
    expect(lane.runSolanaStep).not.toHaveBeenCalled();
  });
});

describe("which way a Rome call from the Solana wallet is signed", () => {
  const romeStep = (over: Partial<StepView> = {}) => step({ kind: "rome-call-from-solana", relayOnRefusal: false, ...over });
  const withPath = (callPath: () => Promise<"one-signature" | "two-signature">, wait?: WaitDeps) => browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath, ...(wait ? { wait } : {}) });

  it("takes today's way when the switch says two-signature: no path is asked for", async () => {
    await withPath(async () => "two-signature").romeCall(romeStep());
    expect(lane.sendRomeCall).toHaveBeenCalledWith({ ctx: true }, { to: "0xbridge", data: "0xdead", value: "5" }, { send: true });
  });
  it("takes the one-signature way when the switch says so, for each call, read again every time", async () => {
    const path = vi.fn().mockResolvedValueOnce("one-signature").mockResolvedValueOnce("two-signature");
    const s = withPath(path);
    await s.romeCall(romeStep());
    await s.romeCall(romeStep({ id: "grant-bridge" }));
    expect(path).toHaveBeenCalledTimes(2);
    expect(lane.sendRomeCall.mock.calls[0]![2]).toMatchObject({ path: "one-signature", send: true, before: expect.any(Function) });
    expect(lane.sendRomeCall.mock.calls[1]![2]).toEqual({ send: false });
  });
  it("reads the switch before it asks anything of the wallet", async () => {
    const order: string[] = [];
    lane.buildLaneCtx.mockImplementation(async () => { order.push("ctx"); return { ctx: true }; });
    await withPath(async () => { order.push("switch"); return "one-signature"; }).romeCall(romeStep());
    expect(order).toEqual(["switch", "ctx"]);
  });
  it("makes the one-signature call wait for the earlier steps of the run before it is found, and for nothing else", async () => {
    const wait: WaitDeps = { rome: vi.fn(async () => 1000n), sleep: vi.fn(async () => undefined), now: () => 0 };
    const earlier = [step({ id: "fund-move", kind: "solana-instructions", to: null, data: null, skipIf: { read: "evm-call", networkId: 7, to: "0xaa01", data: "0xdd", atLeast: "1000" } })];
    await withPath(async () => "one-signature", wait).romeCall(romeStep({ networkId: 7 }), earlier);
    const { before } = lane.sendRomeCall.mock.calls[0]![2] as { before: () => Promise<void> };
    expect(wait.rome).not.toHaveBeenCalled();
    await before();
    expect(wait.rome).toHaveBeenCalledWith("0xaa01", "0xdd");
  });
  it("lets the earlier steps' wait fail through to the lane, which takes the other way", async () => {
    const wait: WaitDeps = { rome: vi.fn(async () => 0n), sleep: vi.fn(async () => undefined), now: vi.fn().mockReturnValueOnce(0).mockReturnValue(60_000) };
    const earlier = [step({ id: "grant-bridge", skipIf: { read: "evm-call", networkId: 7, to: "0xaa01", data: "0xdd", atLeast: "1000" } })];
    await withPath(async () => "one-signature", wait).romeCall(romeStep({ networkId: 7 }), earlier);
    const { before } = lane.sendRomeCall.mock.calls[0]![2] as { before: () => Promise<void> };
    await expect(before()).rejects.toThrow(/earlier step/);
  });
  it("reads the API's switches when the page gives no choice: one-signature only on that answer, and a read that fails stops the call", async () => {
    const answer = (body: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 })));
    const s = browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint" });
    answer({ outbound: true, inbound: true, solanaCallPath: "one-signature" });
    await s.romeCall(romeStep());
    answer({ outbound: true, inbound: true, solanaCallPath: "two-signature" });
    await s.romeCall(romeStep());
    answer({}, false);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(s.romeCall(romeStep())).rejects.toThrow("Solgate cannot check whether bridging is open. Nothing was sent.");
    vi.unstubAllGlobals();
    expect(lane.sendRomeCall.mock.calls.map((c) => (c[2] as { path?: string }).path)).toEqual(["one-signature", undefined]);
  });
});

describe("the flat fee and Receive", () => {
  const fee = { lamports: "200000", recipient: "Rcpt" };
  const withPath = (path: "one-signature" | "two-signature") => browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath: async () => path });
  const romeStep = (over: Partial<StepView> = {}) => step({ kind: "rome-call-from-solana", ...over });
  it("hands the step's fee to the one-signature call only, and never to the two-signature way", async () => {
    await withPath("one-signature").romeCall(romeStep({ fee }));
    expect(lane.sendRomeCall.mock.calls[0]![2]).toMatchObject({ path: "one-signature", fee });
    await withPath("two-signature").romeCall(romeStep({ fee }));
    expect(lane.sendRomeCall.mock.calls[1]![2]).not.toHaveProperty("fee");
    await withPath("one-signature").romeCall(romeStep());
    expect(lane.sendRomeCall.mock.calls[2]![2]).not.toHaveProperty("fee");
  });
  it("builds the real Receive message first and only then asks the wallet", async () => {
    receive.prepareReceive.mockResolvedValue({ message: new Uint8Array(1), bytes: 1 });
    const rs = step({ id: "receive", kind: "solana-receive" });
    await withPath("one-signature").solanaReceive!(rs);
    expect(receive.prepareReceive).toHaveBeenCalledWith({ ctx: true }, rs);
    expect(receive.sendReceive.mock.invocationCallOrder[0]!).toBeGreaterThan(receive.prepareReceive.mock.invocationCallOrder[0]!);
  });
  it("gives back the Solana signature of the confirmed Receive, for its line and its link", async () => {
    receive.prepareReceive.mockResolvedValue({ message: new Uint8Array(1), bytes: 1 });
    receive.sendReceive.mockResolvedValue("4h3kSignature");
    await expect(withPath("one-signature").solanaReceive!(step({ id: "receive", kind: "solana-receive" }))).resolves.toBe("4h3kSignature");
  });
  it("asks the wallet nothing when the message cannot be built or does not fit", async () => {
    receive.prepareReceive.mockRejectedValue(new Error("too big"));
    await expect(withPath("one-signature").solanaReceive!(step({ id: "receive", kind: "solana-receive" }))).rejects.toThrow("too big");
    expect(receive.sendReceive).not.toHaveBeenCalled();
  });
  it("takes the API's two-signature fallback when the call path switch says two-signature: nothing is built and the wallet is not asked", async () => {
    await expect(withPath("two-signature").solanaReceive!(step({ id: "receive", kind: "solana-receive" }))).rejects.toBeInstanceOf(NotPrepared);
    expect(receive.prepareReceive).not.toHaveBeenCalled();
    expect(receive.sendReceive).not.toHaveBeenCalled();
  });
});

describe("reading the Solana call path from the switches answer", () => {
  const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  it("is one-signature only when the answer says so exactly, read fresh every time", async () => {
    const f = answer({ outbound: true, inbound: true, solanaCallPath: "one-signature" });
    expect(await readCallPath(f as never)).toBe("one-signature");
    await readCallPath(f as never);
    expect(f).toHaveBeenCalledTimes(2);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/switches$/);
    expect(init.cache).toBe("no-store");
  });
  it("is two-signature for any other answer, and stops with a plain line for a failed or lost one: never a path nobody chose", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const other of [undefined, "two-signature", "One-Signature", "", 1, null]) {
      expect(await readCallPath(answer({ outbound: true, inbound: true, solanaCallPath: other }) as never)).toBe("two-signature");
    }
    await expect(readCallPath(answer({}, 500) as never)).rejects.toThrow("Solgate cannot check whether bridging is open. Nothing was sent.");
    await expect(readCallPath((async () => { throw new Error("offline"); }) as never)).rejects.toThrow("Solgate cannot check whether bridging is open. Nothing was sent.");
  });
  it("takes the path from the switches the page holds, and stops while none is held", async () => {
    const ready = (solanaCallPath?: "one-signature") => ({ kind: "ready", switches: { outbound: true, inbound: true, ...(solanaCallPath ? { solanaCallPath } : {}) } });
    expect(await heldCallPath(() => ready("one-signature"))()).toBe("one-signature");
    expect(await heldCallPath(() => ready())()).toBe("two-signature");
    // None held: a fresh read decides (the API may be back since the page loaded), and a failed read still stops the call.
    expect(await heldCallPath(() => ({ kind: "failed" }), async () => "one-signature")()).toBe("one-signature");
    expect(await heldCallPath(() => ({ kind: "loading" }), async () => "two-signature")()).toBe("two-signature");
    await expect(heldCallPath(() => ({ kind: "failed" }), async () => { throw new UserFacingError("Solgate cannot check whether bridging is open. Nothing was sent."); })()).rejects.toThrow("Solgate cannot check whether bridging is open. Nothing was sent.");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const lost = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await expect(heldCallPath(() => ({ kind: "loading" }))()).rejects.toThrow("Solgate cannot check whether bridging is open. Nothing was sent.");
    lost.mockRestore();
  });
});

describe("telling the page when the wallet is asked", () => {
  const hooks = () => ({ walletAsked: vi.fn(), walletAnswered: vi.fn() });
  const romeStep = (over: Partial<StepView> = {}) => step({ kind: "rome-call-from-solana", relayOnRefusal: false, ...over });

  it("builds the Solana lane with the hooks, so each prompt of a Rome call, a plain step and a Receive is told", async () => {
    const h = hooks();
    const s = browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath: async () => "one-signature" });
    await s.romeCall(romeStep(), [], h);
    await s.solanaInstructions(step({ kind: "solana-instructions", to: null, data: null, params: { op: "fund-move" } }), { amount: "1" }, h);
    receive.prepareReceive.mockResolvedValue({ message: new Uint8Array(1), bytes: 1 });
    await s.solanaReceive!(step({ id: "receive", kind: "solana-receive" }), h);
    expect(lane.buildLaneCtx.mock.calls.map((c) => c[0])).toEqual([h, h, h]);
  });
  it("reads the switch and builds the lane context side by side, not one after the other", async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    lane.buildLaneCtx.mockImplementation(async () => { started.push("ctx"); await gate; return { ctx: true }; });
    const s = browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath: async () => { started.push("switch"); await gate; return "one-signature"; } });
    const run = s.romeCall(romeStep());
    await vi.waitFor(() => expect(started.sort()).toEqual(["ctx", "switch"]));
    release();
    await run;
    expect(lane.sendRomeCall).toHaveBeenCalledTimes(1);
  });
  it("EVM: says the wallet is asked when it has to switch network, and hands the send the hooks", async () => {
    const h = hooks();
    evm.readEvmChainId.mockResolvedValueOnce(1).mockResolvedValueOnce(200010);
    await signers().evmTx(step(), h);
    expect(h.walletAsked).toHaveBeenCalledTimes(1);
    expect(h.walletAsked.mock.invocationCallOrder[0]!).toBeLessThan(evm.switchEvmNetwork.mock.invocationCallOrder[0]!);
    expect(evm.sendEvmTransaction).toHaveBeenCalledWith(expect.anything(), { mayHaveLanded: true, chainId: 200010, hooks: h });
  });
});

describe("the wait for the earlier steps", () => {
  it("reads through a bounded fetch: a read that never answers counts as not yet, and the wait still ends at its own deadline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    try {
      const s = browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath: async () => "one-signature" });
      const earlier = [step({ id: "fund-move", kind: "solana-instructions", to: null, data: null, skipIf: { read: "evm-call", networkId: 7, to: "0xaa01", data: "0xdd", atLeast: "1000" } })];
      await s.romeCall(step({ kind: "rome-call-from-solana", relayOnRefusal: false, networkId: 7 }), earlier);
      const { before } = lane.sendRomeCall.mock.calls[0]![2] as { before: () => Promise<void> };
      const run = before().catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(32_000);
      expect(((await run) as Error).message).toMatch(/earlier step/);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});
