import { encodeFunctionData, toFunctionSelector, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import { CLAIM_ASSET, CLAIM_MESSAGE, workerBridgeAbi, workerFactoryAbi, type Proof } from "../src/worker/abis.js";
import { ClaimPending, createHotKey, SendReverted, type Rpc } from "../src/worker/claimer.js";

const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
const OTHER = "0x00000000000000000000000000000000000000c2" as Hex;
const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const TOKEN = "0x00000000000000000000000000000000000000d9" as Hex;
const finishData = encodeFunctionData({ abi: workerFactoryAbi, functionName: "finish", args: [0, TOKEN] });
const proof = Array.from({ length: 32 }, () => `0x${"00".repeat(32)}` as Hex) as Proof;
const claimData = (fn: "claimAsset" | "claimMessage" = "claimAsset"): Hex =>
  encodeFunctionData({ abi: workerBridgeAbi, functionName: fn, args: [proof, proof, 1n, proof[0]!, proof[0]!, 0, OTHER, 7, OTHER, 5n, "0x"] });

function setup(over: Record<string, (p: unknown[]) => unknown> = {}) {
  const account = privateKeyToAccount(generatePrivateKey());
  const signTx = vi.spyOn(account, "signTransaction");
  const signMsg = vi.spyOn(account, "signMessage");
  const signTyped = vi.spyOn(account, "signTypedData");
  const calls: string[] = [];
  const handlers: Record<string, (p: unknown[]) => unknown> = {
    eth_chainId: () => "0x30d4a", eth_getTransactionCount: () => "0x3", eth_gasPrice: () => "0x5", eth_estimateGas: () => "0x186a0",
    eth_getBlockByNumber: () => ({ baseFeePerGas: "0x4" }), eth_maxPriorityFeePerGas: () => "0x1", eth_sendRawTransaction: () => `0x${"ab".repeat(32)}`,
    eth_getTransactionReceipt: () => ({ status: "0x1" }), ...over,
  };
  const rpc: Rpc = async <T>(method: string, params: unknown[] = []) => {
    calls.push(method);
    const h = handlers[method];
    if (!h) throw new Error(`unexpected ${method}`);
    return h(params) as T;
  };
  const key = createHotKey({ account, bridge: BRIDGE, factory: FACTORY, rpc, pollMs: 1, receiptTimeoutMs: 30 });
  return { key, account, calls, rpc, signs: { signTx, signMsg, signTyped } };
}
const nothingSigned = (s: ReturnType<typeof setup>) => {
  for (const spy of Object.values(s.signs)) expect(spy).not.toHaveBeenCalled();
  expect(s.calls).not.toContain("eth_sendRawTransaction");
};

describe("the hot key", () => {
  it("signs and sends a claimAsset or a claimMessage to the Rome bridge, with the SDK's padded gas, and waits for the receipt", async () => {
    for (const fn of ["claimAsset", "claimMessage"] as const) {
      const s = setup();
      expect(await s.key.claim({ to: BRIDGE, data: claimData(fn) })).toBe(`0x${"ab".repeat(32)}`);
      expect(s.signs.signTx).toHaveBeenCalledTimes(1);
      expect(s.signs.signTx.mock.calls[0]![0]).toMatchObject({ to: BRIDGE, value: 0n, gas: 130_000n });
      expect(s.calls.indexOf("eth_estimateGas")).toBeLessThan(s.calls.indexOf("eth_sendRawTransaction"));
    }
    expect(toFunctionSelector(CLAIM_ASSET)).not.toBe(toFunctionSelector(CLAIM_MESSAGE));
  });

  it("never signs any other target, selector or value", async () => {
    const s = setup();
    const approve = encodeFunctionData({ abi: [{ type: "function", name: "approve", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [], stateMutability: "nonpayable" }], functionName: "approve", args: [OTHER, 1n] });
    await expect(s.key.claim({ to: OTHER, data: claimData() })).rejects.toThrow(/Rome bridge only/);
    await expect(s.key.claim({ to: BRIDGE, data: approve })).rejects.toThrow(/claimAsset and claimMessage only/);
    await expect(s.key.claim({ to: BRIDGE, data: "0x" })).rejects.toThrow(/claimAsset and claimMessage only/);
    const send = (tx: object) => s.key.provider.request({ method: "eth_sendTransaction", params: [tx] });
    await expect(send({ to: OTHER, data: claimData() })).rejects.toThrow(/Rome bridge only/);
    await expect(send({ to: BRIDGE, data: approve })).rejects.toThrow(/claimAsset and claimMessage only/);
    await expect(send({ to: BRIDGE, data: claimData(), value: "0x1" })).rejects.toThrow(/no value/);
    for (const method of ["eth_sign", "personal_sign", "eth_signTypedData_v4", "eth_signTransaction", "eth_sendRawTransaction", "wallet_switchEthereumChain"]) {
      await expect(s.key.provider.request({ method, params: ["0x00"] }), method).rejects.toThrow(/claim or a finish only/);
    }
    nothingSigned(s);
  });

  it("sets no token up: no setup call, and a begin or a metadata to any target is refused, and a finish to anything but the factory", async () => {
    const s = setup();
    expect("setup" in s.key).toBe(false);
    const send = (tx: object) => s.key.provider.request({ method: "eth_sendTransaction", params: [tx] });
    for (const sig of ["begin(uint32,address,string,string,uint8,bytes32)", "beginFromSolana(uint32,address,string,string,uint8,bytes32,bytes32,uint64)", "metadata(uint32,address)", "ownerSetup(uint32,address)"]) {
      for (const to of [BRIDGE, OTHER, FACTORY]) await expect(send({ to, data: toFunctionSelector(sig) }), `${sig} to ${to}`).rejects.toThrow(/claim/);
    }
    for (const to of [BRIDGE, OTHER]) await expect(send({ to, data: finishData }), `finish to ${to}`).rejects.toThrow(/factory only/);
    nothingSigned(s);
  });

  it("finishes a setup: a finish to the factory with no value, simulated first, with the SDK's padded gas, and waits for the receipt", async () => {
    const s = setup();
    expect(await s.key.finish({ to: FACTORY, data: finishData })).toBe(`0x${"ab".repeat(32)}`);
    expect(s.signs.signTx).toHaveBeenCalledTimes(1);
    expect(s.signs.signTx.mock.calls[0]![0]).toMatchObject({ to: FACTORY, value: 0n, gas: 130_000n });
    expect(s.calls.indexOf("eth_estimateGas")).toBeLessThan(s.calls.indexOf("eth_sendRawTransaction"));
  });

  it("never finishes anything but a finish to the factory with no value, and a key with no factory finishes nothing", async () => {
    const s = setup();
    await expect(s.key.finish({ to: OTHER, data: finishData })).rejects.toThrow(/factory only/);
    await expect(s.key.finish({ to: BRIDGE, data: finishData })).rejects.toThrow(/factory only/);
    await expect(s.key.finish({ to: FACTORY, data: claimData() })).rejects.toThrow(/finish only/);
    await expect(s.key.finish({ to: FACTORY, data: toFunctionSelector("metadata(uint32,address)") })).rejects.toThrow(/finish only/);
    await expect(s.key.claim({ to: FACTORY, data: finishData })).rejects.toThrow(/Rome bridge only/);
    await expect(s.key.provider.request({ method: "eth_sendTransaction", params: [{ to: FACTORY, data: finishData, value: "0x1" }] })).rejects.toThrow(/no value/);
    const none = createHotKey({ account: privateKeyToAccount(generatePrivateKey()), bridge: BRIDGE, rpc: async () => "0x1" as never });
    await expect(none.finish({ to: FACTORY, data: finishData })).rejects.toThrow(/factory only/);
    nothingSigned(s);
  });

  it("a finish that would revert is not sent, so a setup that cannot finish costs no gas", async () => {
    const s = setup({ eth_estimateGas: () => { throw new Error("execution reverted"); } });
    await expect(s.key.finish({ to: FACTORY, data: finishData })).rejects.toThrow(/reverted/);
    nothingSigned(s);
  });

  it("a finish with no receipt in time throws ClaimPending with its hash (it is iterative: its receipt can take minutes), and a reverted receipt is an error", async () => {
    const pending = setup({ eth_getTransactionReceipt: () => null });
    await expect(pending.key.finish({ to: FACTORY, data: finishData })).rejects.toBeInstanceOf(ClaimPending);
    const reverted = setup({ eth_getTransactionReceipt: () => ({ status: "0x0" }) });
    await expect(reverted.key.finish({ to: FACTORY, data: finishData })).rejects.toThrow(/finish transaction reverted/);
  });

  it("two sends at once never share a nonce: the nonce is read, signed and sent one send at a time", async () => {
    const order: string[] = [];
    let nonce = 3;
    const s = setup({
      eth_getTransactionCount: () => { order.push("nonce"); return `0x${nonce.toString(16)}`; },
      eth_sendRawTransaction: () => { order.push("send"); nonce++; return `0x${"ab".repeat(32)}`; },
    });
    await Promise.all([s.key.claim({ to: BRIDGE, data: claimData() }), s.key.finish({ to: FACTORY, data: finishData })]);
    const sends = order.filter((x) => x !== "nonce");
    expect(sends).toEqual(["send", "send"]);
    // Each send's nonce read is followed by its own send before the next nonce read.
    expect(order.join(",")).toBe("nonce,send,nonce,send");
  });

  it("a claim that would revert is not sent, so a stale proof costs no gas", async () => {
    const s = setup({ eth_estimateGas: () => { throw new Error("execution reverted"); } });
    await expect(s.key.claim({ to: BRIDGE, data: claimData() })).rejects.toThrow(/reverted/);
    nothingSigned(s);
  });

  it("a claim with no receipt in time throws ClaimPending with its hash; a reverted receipt is an error", async () => {
    const pending = setup({ eth_getTransactionReceipt: () => null });
    await expect(pending.key.claim({ to: BRIDGE, data: claimData() })).rejects.toMatchObject({ hash: `0x${"ab".repeat(32)}` });
    await expect(pending.key.claim({ to: BRIDGE, data: claimData() })).rejects.toBeInstanceOf(ClaimPending);
    const reverted = setup({ eth_getTransactionReceipt: () => ({ status: "0x0" }) });
    await expect(reverted.key.claim({ to: BRIDGE, data: claimData() })).rejects.toThrow(/reverted/);
  });

  it("is in flight while one of its own sends waits for its receipt (a finish is iterative and can take minutes), without asking the node, and goes back to the node's counts when that send ends", async () => {
    let landed = false;
    const s = setup({ eth_getTransactionReceipt: () => (landed ? { status: "0x1" } : null) });
    const key = createHotKey({ account: s.account, bridge: BRIDGE, factory: FACTORY, rpc: s.rpc, pollMs: 5, finishTimeoutMs: 5_000 });
    expect(await key.inFlight()).toBe(false);
    const sending = key.finish({ to: FACTORY, data: finishData });
    await new Promise((r) => setTimeout(r, 40));
    const before = s.calls.length;
    expect(await key.inFlight()).toBe(true);
    expect(s.calls.slice(before)).not.toContain("eth_getTransactionCount");
    landed = true;
    await sending;
    expect(await key.inFlight()).toBe(false);
  });

  it("reports a transaction in the pool, so a restart waits for it instead of sending the claim again", async () => {
    const waiting = setup({ eth_getTransactionCount: (p) => (p[1] === "pending" ? "0x4" : "0x3") });
    expect(await waiting.key.inFlight()).toBe(true);
    expect(await setup().key.inFlight()).toBe(false);
  });
});

// SETUP_BY_SOLGATE: the key also sends the name (`metadata`) and reads its own balance, gas price and a simulation. Off, it signs claims and a finish only, as before.
describe("the hot key with the setup by Solgate on", () => {
  const nameData = encodeFunctionData({ abi: workerFactoryAbi, functionName: "metadata", args: [0, TOKEN] });
  const withName = (s: ReturnType<typeof setup>) => createHotKey({ account: s.account, bridge: BRIDGE, factory: FACTORY, name: true, rpc: s.rpc, pollMs: 1, receiptTimeoutMs: 30 });

  it("sends metadata(uint32,address) to the factory with no value, simulated first, padded, and waits for the receipt", async () => {
    const s = setup();
    const key = withName(s);
    expect(await key.metadata({ to: FACTORY, data: nameData })).toBe(`0x${"ab".repeat(32)}`);
    expect(s.signs.signTx.mock.calls[0]![0]).toMatchObject({ to: FACTORY, value: 0n, gas: 130_000n });
    expect(s.calls.indexOf("eth_estimateGas")).toBeLessThan(s.calls.indexOf("eth_sendRawTransaction"));
  });

  it("refuses any other call as a name: another target, another selector, a value, a call with extra data, and a key not set up for it", async () => {
    const s = setup();
    const key = withName(s);
    await expect(key.metadata({ to: OTHER, data: nameData })).rejects.toThrow(/factory only/);
    await expect(key.metadata({ to: BRIDGE, data: nameData })).rejects.toThrow(/factory only/);
    await expect(key.metadata({ to: FACTORY, data: finishData })).rejects.toThrow(/metadata only/);
    await expect(key.metadata({ to: FACTORY, data: claimData() })).rejects.toThrow(/metadata only/);
    await expect(key.metadata({ to: FACTORY, data: `${nameData}00` as Hex })).rejects.toThrow(/metadata only/);
    await expect(key.provider.request({ method: "eth_sendTransaction", params: [{ to: FACTORY, data: nameData, value: "0x1" }] })).rejects.toThrow(/no value/);
    await expect(s.key.metadata({ to: FACTORY, data: nameData })).rejects.toThrow(/name/);
    nothingSigned(s);
  });

  it("still refuses a begin, an ownerSetup and the rest of the factory's calls", async () => {
    const s = setup();
    const key = withName(s);
    for (const sig of ["begin(uint32,address,string,string,uint8,bytes32)", "beginFromSolana(uint32,address,string,string,uint8,bytes32,bytes32,uint64)", "metadataEth()", "ownerSetup(uint32,address)", "finishEth()"]) {
      await expect(key.provider.request({ method: "eth_sendTransaction", params: [{ to: FACTORY, data: toFunctionSelector(sig) }] }), sig).rejects.toThrow(/claim/);
    }
    nothingSigned(s);
  });

  it("a name that would revert is not sent", async () => {
    const s = setup({ eth_estimateGas: () => { throw new Error("execution reverted"); } });
    await expect(withName(s).metadata({ to: FACTORY, data: nameData })).rejects.toThrow(/reverted/);
    nothingSigned(s);
  });

  it("a name with no receipt in time throws ClaimPending; a reverted receipt is an error", async () => {
    await expect(withName(setup({ eth_getTransactionReceipt: () => null })).metadata({ to: FACTORY, data: nameData })).rejects.toBeInstanceOf(ClaimPending);
    await expect(withName(setup({ eth_getTransactionReceipt: () => ({ status: "0x0" }) })).metadata({ to: FACTORY, data: nameData })).rejects.toThrow(/name transaction reverted/);
  });

  it("simulates a name or a finish (and nothing else) and reads the gas used, so the worker can size its reserve; it signs nothing for that", async () => {
    const s = setup({ eth_estimateGas: () => "0x2a" });
    const key = withName(s);
    expect(await key.estimate({ to: FACTORY, data: nameData })).toBe(42n);
    expect(await key.estimate({ to: FACTORY, data: finishData })).toBe(42n);
    await expect(key.estimate({ to: FACTORY, data: claimData() })).rejects.toThrow();
    await expect(key.estimate({ to: OTHER, data: finishData })).rejects.toThrow(/factory only/);
    nothingSigned(s);
  });

  it("reads its own Rome balance and the gas price", async () => {
    const s = setup({ eth_getBalance: (p) => (p[1] === "latest" ? "0x2b5e3af16b1880000" : "0x0"), eth_gasPrice: () => "0x1dcd65000" });
    const key = withName(s);
    expect(await key.balance()).toBe(50n * 10n ** 18n);
    expect(await key.gasPrice()).toBe(8_000_000_000n);
  });

  it("a name and a claim sent together do not read the same nonce, and the key is busy while the name waits", async () => {
    let landed = false;
    const s = setup({ eth_getTransactionReceipt: () => (landed ? { status: "0x1" } : null) });
    const key = createHotKey({ account: s.account, bridge: BRIDGE, factory: FACTORY, name: true, rpc: s.rpc, pollMs: 5, receiptTimeoutMs: 5_000 });
    const sending = key.metadata({ to: FACTORY, data: nameData });
    await new Promise((r) => setTimeout(r, 40));
    expect(await key.inFlight()).toBe(true);
    landed = true;
    await sending;
    expect(await key.inFlight()).toBe(false);
  });
});

// AGGLAYER_AUTOCLAIM_DEPOSITS: the gas bounds of every claim the hot key signs, and the revert a send is counted by.
describe("the hot key's claim bounds (AGGLAYER_AUTOCLAIM_MAX_GAS, AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE)", () => {
  const bounded = (s: ReturnType<typeof setup>, o: { maxGas?: bigint; maxGasPrice?: bigint } = {}) =>
    createHotKey({ account: s.account, bridge: BRIDGE, factory: FACTORY, rpc: s.rpc, pollMs: 1, receiptTimeoutMs: 30, ...o });
  const send = (s: ReturnType<typeof setup>, key: ReturnType<typeof bounded>, tx: object) => key.provider.request({ method: "eth_sendTransaction", params: [tx] });

  it("signs a claim up to 1.5 times the cap on its gas limit and refuses one above, for a claimAsset and a claimMessage alike", async () => {
    for (const fn of ["claimAsset", "claimMessage"] as const) {
      const s = setup();
      const key = bounded(s, { maxGas: 1_000_000n });
      await expect(send(s, key, { to: BRIDGE, data: claimData(fn), gas: "0x16e360" })).resolves.toBeTruthy(); // 1,500,000
      await expect(send(s, key, { to: BRIDGE, data: claimData(fn), gas: "0x16e361" })).rejects.toThrow(/gas limit far above its cap/); // 1,500,001
      expect(s.signs.signTx).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses a claim whose max fee per gas is above the cap, whether the send names it or the key reads the price at signing, and signs one at the cap", async () => {
    const s = setup({ eth_gasPrice: () => "0x65" }); // 101
    const key = bounded(s, { maxGasPrice: 100n });
    await expect(send(s, key, { to: BRIDGE, data: claimData(), gas: "0x1" })).rejects.toThrow(/max fee is above its cap/); // read at signing: 101
    await expect(send(s, key, { to: BRIDGE, data: claimData(), gas: "0x1", maxFeePerGas: "0x65" })).rejects.toThrow(/max fee is above its cap/);
    nothingSigned(s);
    await expect(send(s, key, { to: BRIDGE, data: claimData(), gas: "0x1", maxFeePerGas: "0x64", maxPriorityFeePerGas: "0x1" })).resolves.toBeTruthy();
    expect(s.signs.signTx).toHaveBeenCalledTimes(1);
    expect(s.signs.signTx.mock.calls[0]![0]).toMatchObject({ maxFeePerGas: 100n });
  });

  it("is for claims only: a finish keeps its own checks and signs at its own (much larger) gas and price", async () => {
    const s = setup({ eth_gasPrice: () => "0x65" });
    const key = bounded(s, { maxGas: 1n, maxGasPrice: 1n });
    await expect(send(s, key, { to: FACTORY, data: finishData, gas: "0x2faf080" })).resolves.toBeTruthy();
    expect(s.signs.signTx).toHaveBeenCalledTimes(1);
  });

  it("with no bound set it signs as it always did, and the other refusals stand with a bound set", async () => {
    const s = setup({ eth_gasPrice: () => "0x65" });
    await expect(send(s, bounded(s), { to: BRIDGE, data: claimData(), gas: "0xffffffff" })).resolves.toBeTruthy();
    const b = bounded(s, { maxGas: 10n, maxGasPrice: 1n });
    await expect(send(s, b, { to: OTHER, data: claimData(), gas: "0x1" })).rejects.toThrow(/Rome bridge only/);
    await expect(send(s, b, { to: BRIDGE, data: claimData(), value: "0x1", gas: "0x1" })).rejects.toThrow(/no value/);
  });

  it("a claim sent through claim() under the bound is signed at most at the cap's 1.5 times; one the SDK pads above it is refused before anything is sent", async () => {
    const s = setup({ eth_estimateGas: () => "0xf4240" }); // estimate 1,000,000, padded 1.3 = 1,300,000
    expect(await bounded(s, { maxGas: 1_000_000n }).claim({ to: BRIDGE, data: claimData() })).toBe(`0x${"ab".repeat(32)}`);
    const t = setup({ eth_estimateGas: () => "0xf4240" });
    await expect(bounded(t, { maxGas: 800_000n }).claim({ to: BRIDGE, data: claimData() })).rejects.toThrow(/gas limit far above its cap/);
    expect(t.calls).not.toContain("eth_sendRawTransaction");
  });

  it("estimates a claim (a simulation, nothing signed) and refuses any other call to the bridge", async () => {
    const s = setup({ eth_estimateGas: () => "0x2a" });
    const key = bounded(s);
    expect(await key.estimate({ to: BRIDGE, data: claimData() })).toBe(42n);
    expect(await key.estimate({ to: BRIDGE, data: claimData("claimMessage") })).toBe(42n);
    await expect(key.estimate({ to: OTHER, data: claimData() })).rejects.toThrow(/Rome bridge only/);
    nothingSigned(s);
  });

  it("a mined revert is a SendReverted carrying the hash (the caps count it), with the text it always had", async () => {
    const s = setup({ eth_getTransactionReceipt: () => ({ status: "0x0" }) });
    const e = await bounded(s).claim({ to: BRIDGE, data: claimData() }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SendReverted);
    expect(e).toMatchObject({ hash: `0x${"ab".repeat(32)}`, message: "the claim transaction reverted" });
  });

  it("reads a send's receipt", async () => {
    const s = setup({ eth_getTransactionReceipt: (p) => (p[0] === "0x01" ? { status: "0x1" } : null) });
    expect(await bounded(s).receipt("0x01")).toEqual({ status: "0x1" });
    expect(await bounded(s).receipt("0x02")).toBeNull();
  });
});
