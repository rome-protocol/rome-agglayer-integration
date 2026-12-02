import { afterEach, describe, expect, it, vi } from "vitest";
import { PossiblySent } from "./errors";
import { evmDriver, readEvmCall, readEvmChainId, sendEvmTransaction, waitForEvmReceipt, watchEvmAsset, watchProvider, WrongNetwork } from "./evm";

interface FakeProvider {
  request: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
  fire(event: string, ...args: unknown[]): void;
}
function fakeProvider(accounts: string[] = ["0xAAA"]): FakeProvider {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  return {
    request: vi.fn(async ({ method }: { method: string }) => (method.endsWith("Accounts") ? accounts : null)),
    on: vi.fn((e: string, h: (...a: unknown[]) => void) => { (handlers.get(e) ?? handlers.set(e, new Set()).get(e)!).add(h); }),
    removeListener: vi.fn((e: string, h: (...a: unknown[]) => void) => { handlers.get(e)?.delete(h); }),
    fire: (e, ...args) => handlers.get(e)?.forEach((h) => h(...args)),
  };
}

describe("reading the wallet", () => {
  it("reads the network the wallet is on", async () => {
    const provider = { request: vi.fn(async () => "0xaa36a7") };
    expect(await readEvmChainId(provider)).toBe(11155111);
  });
});

describe("watching the EVM wallet", () => {
  it("reports account and network changes, and an empty account list as a disconnect", () => {
    const p = fakeProvider();
    const seen: unknown[] = [];
    watchProvider(p as never, (e) => seen.push(e));
    p.fire("accountsChanged", ["0xBBB"]);
    p.fire("accountsChanged", []);
    p.fire("chainChanged", "0x1");
    expect(seen).toEqual([{ type: "account", address: "0xBBB" }, { type: "account", address: null }, { type: "chain" }]);
  });
  it("stops listening when told to", () => {
    const p = fakeProvider();
    const seen: unknown[] = [];
    const stop = watchProvider(p as never, (e) => seen.push(e));
    stop();
    p.fire("chainChanged", "0x1");
    expect(seen).toEqual([]);
    expect(p.removeListener).toHaveBeenCalledTimes(2);
  });
  it("does nothing for a wallet that cannot announce changes", () => {
    expect(() => watchProvider({ request: vi.fn() }, () => {})())
      .not.toThrow();
  });
});

describe("two EVM wallets one after the other", () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });
  it("connecting the second drops the first at its own wallet", async () => {
    const a = fakeProvider(["0xAAA"]);
    const b = fakeProvider(["0xBBB"]);
    const announce: ((e: unknown) => void)[] = [];
    (globalThis as { window?: unknown }).window = {
      addEventListener: (_t: string, h: (e: unknown) => void) => announce.push(h),
      dispatchEvent: (e: Event) => {
        if (e.type === "eip6963:requestProvider") {
          for (const h of announce) { h({ detail: { info: { rdns: "a", name: "A" }, provider: a } }); h({ detail: { info: { rdns: "b", name: "B" }, provider: b } }); }
        }
        return true;
      },
    };
    await evmDriver.connect("a", false);
    await evmDriver.connect("b", false);
    expect(a.request).toHaveBeenCalledWith(expect.objectContaining({ method: "wallet_revokePermissions" }));
    expect(b.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: "wallet_revokePermissions" }));
  });
});

describe("reading through the wallet", () => {
  it("runs an eth_call on the wallet's network and gives the answer as a number", async () => {
    const provider = { request: vi.fn(async () => "0x10") };
    expect(await readEvmCall("0xtoken", "0xdata", provider)).toBe(16n);
    expect(provider.request).toHaveBeenCalledWith({ method: "eth_call", params: [{ to: "0xtoken", data: "0xdata" }, "latest"] });
  });
});

describe("sending a step from the EVM wallet", () => {
  const tx = { to: "0xBridge", data: "0xdead", value: 5n };
  /** A wallet that hands back a hash and then has a receipt after `after` polls. */
  const wallet = (status: string | null, after = 0) => {
    let polls = 0;
    return { request: vi.fn(async ({ method }: { method: string }) => (method === "eth_sendTransaction" ? "0xhash" : ++polls > after && status ? { status } : null)) };
  };
  it("sends from the connected account with the step's call and value, and waits for the receipt", async () => {
    const provider = wallet("0x1", 2);
    expect(await sendEvmTransaction(tx, { provider, from: "0xAAA", intervalMs: 1 })).toBe("0xhash");
    const first = provider.request.mock.calls[0] as unknown as [{ method: string; params: [Record<string, string>] }];
    expect(first[0].method).toBe("eth_sendTransaction");
    expect(first[0].params[0]).toEqual({ from: "0xAAA", to: "0xBridge", data: "0xdead", value: "0x5" });
    expect(provider.request.mock.calls.filter((c) => (c[0] as { method: string }).method === "eth_getTransactionReceipt")).toHaveLength(3);
  });
  it("tells the page the wallet is asked just before the request and that it answered once it has a hash, before the receipt is waited for", async () => {
    const order: string[] = [];
    const provider = { request: vi.fn(async ({ method }: { method: string }) => { order.push(method); return method === "eth_sendTransaction" ? "0xhash" : { status: "0x1" }; }) };
    await sendEvmTransaction(tx, { provider, from: "0xAAA", intervalMs: 1, hooks: { walletAsked: () => order.push("asked"), walletAnswered: () => order.push("answered") } });
    expect(order.slice(0, 3)).toEqual(["asked", "eth_sendTransaction", "answered"]);
  });
  it("gives the page the hash as soon as the wallet returns it, before the receipt is waited for", async () => {
    const order: string[] = [];
    const provider = { request: vi.fn(async ({ method }: { method: string }) => { order.push(method); return method === "eth_sendTransaction" ? "0xhash" : { status: "0x1" }; }) };
    await sendEvmTransaction(tx, { provider, from: "0xAAA", intervalMs: 1, hooks: { walletAsked: () => {}, walletAnswered: () => {}, hashed: (h) => order.push(`hash:${h}`) } });
    expect(order.slice(0, 2)).toEqual(["eth_sendTransaction", "hash:0xhash"]);
  });
  it("does not say the wallet answered when the visitor refused", async () => {
    const answered = vi.fn();
    const provider = { request: vi.fn(async () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); }) };
    await expect(sendEvmTransaction(tx, { provider, from: "0xAAA", hooks: { walletAsked: () => {}, walletAnswered: answered } })).rejects.toMatchObject({ code: 4001 });
    expect(answered).not.toHaveBeenCalled();
  });
  it("sends no gas fields: the wallet chooses them", async () => {
    const provider = wallet("0x1");
    await sendEvmTransaction(tx, { provider, from: "0xAAA", intervalMs: 1 });
    const params = (provider.request.mock.calls[0] as unknown as [{ params: [Record<string, string>] }])[0].params[0];
    expect(Object.keys(params).sort()).toEqual(["data", "from", "to", "value"]);
  });
  it("throws a plain line when the transaction was mined and failed", async () => {
    await expect(sendEvmTransaction(tx, { provider: wallet("0x0"), from: "0xAAA", intervalMs: 1 })).rejects.toThrow(/rejected this step/);
  });
  it("throws a plain line when there is no receipt in time", async () => {
    await expect(sendEvmTransaction(tx, { provider: wallet(null), from: "0xAAA", intervalMs: 1, timeoutMs: 5 })).rejects.toThrow(/is not confirmed on/);
  });
  it("for the send step, a missing receipt is a send that may have landed, with its hash: not a failure", async () => {
    const e = await sendEvmTransaction(tx, { provider: wallet(null), from: "0xAAA", intervalMs: 1, timeoutMs: 5, mayHaveLanded: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).hash).toBe("0xhash");
    expect((e as Error).message).toBe("Your send may still be processing. Check your wallet before sending again.");
  });
  it("for the send step, a mined failure is still a failure", async () => {
    await expect(sendEvmTransaction(tx, { provider: wallet("0x0"), from: "0xAAA", intervalMs: 1, mayHaveLanded: true })).rejects.toThrow(/rejected this step/);
  });
  it("lets the wallet's refusal through, so the page can say the visitor cancelled", async () => {
    const provider = { request: vi.fn(async () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); }) };
    await expect(sendEvmTransaction(tx, { provider, from: "0xAAA" })).rejects.toMatchObject({ code: 4001 });
  });
  it("keeps polling through a receipt read that fails once", async () => {
    let n = 0;
    const provider = { request: vi.fn(async () => { if (++n === 1) throw new Error("flaky"); return { status: "0x1" }; }) };
    expect(await waitForEvmReceipt("0xhash", { provider, intervalMs: 1 })).toEqual({ status: "0x1" });
  });
  it("needs a connected wallet", async () => {
    await evmDriver.disconnect();
    await expect(sendEvmTransaction(tx)).rejects.toThrow(/Connect it to continue/);
  });
  it("checks the wallet's network before each poll: a wallet on another network is not read for a receipt it cannot have", async () => {
    const provider = { request: vi.fn(async ({ method }: { method: string }) => (method === "eth_chainId" ? "0x1" : null)) };
    await expect(waitForEvmReceipt("0xhash", { provider, chainId: 200010, intervalMs: 1 })).rejects.toBeInstanceOf(WrongNetwork);
    expect(provider.request.mock.calls.some(([a]) => (a as { method: string }).method === "eth_getTransactionReceipt")).toBe(false);
  });
  it("records the send by its hash when the wallet left the network after sending, and says where to look for any other step", async () => {
    const provider = (method: string) => ({ request: vi.fn(async (a: { method: string }) => (a.method === method ? "0xhash" : a.method === "eth_chainId" ? "0x1" : null)) });
    const p = provider("eth_sendTransaction");
    await expect(sendEvmTransaction(tx, { provider: p, from: "0xAAA", chainId: 200010, intervalMs: 1, mayHaveLanded: true })).rejects.toMatchObject({ hash: "0xhash" });
    await expect(sendEvmTransaction(tx, { provider: p, from: "0xAAA", chainId: 200010, intervalMs: 1 })).rejects.toThrow(/changed network/);
  });
});

describe("listing a token in the wallet (EIP-747)", () => {
  const token = { address: "0x00000000000000000000000000000000000000d1", symbol: "ABCDEFGHIJKLMN", decimals: 6, image: "https://api.example/v1/logos/tk1" };
  it("asks wallet_watchAsset for an ERC20 with the symbol cut to 11 characters", async () => {
    const provider = { request: vi.fn(async () => true) };
    expect(await watchEvmAsset(token, provider)).toBe(true);
    expect(provider.request).toHaveBeenCalledWith({ method: "wallet_watchAsset", params: { type: "ERC20", options: { address: token.address, symbol: "ABCDEFGHIJK", decimals: 6, image: token.image } } });
  });
  it("leaves the image out when the token has none", async () => {
    const request = vi.fn(async () => true);
    const provider = { request };
    await watchEvmAsset({ address: token.address, symbol: "TK", decimals: 6 }, provider);
    const sent = (request.mock.calls[0] as unknown as [{ params: { options: object } }])[0];
    expect(sent.params.options).not.toHaveProperty("image");
  });
  it("gives false for a cancel (code 4001, or the wallet's own false) and throws any other refusal", async () => {
    expect(await watchEvmAsset(token, { request: vi.fn(async () => { throw Object.assign(new Error("no"), { code: 4001 }); }) })).toBe(false);
    expect(await watchEvmAsset(token, { request: vi.fn(async () => false) })).toBe(false);
    await expect(watchEvmAsset(token, { request: vi.fn(async () => { throw Object.assign(new Error("bad"), { code: -32602 }); }) })).rejects.toThrow("bad");
  });
});
