// The Arrived card's wallet code (AGGLAYER_ARRIVED_ACTIONS): the announced EVM wallets with the connected one marked, and listing a token in one that is not connected: the chain switch (and the chain's add) on that wallet, never a connect, and the connected wallet untouched.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RowError } from "./errors";
import { evmDriver, listEvmWallets, switchEvmNetwork, watchEvmAssetIn } from "./evm";

type Req = { method: string; params?: unknown };
/** A wallet the browser announces once (the wallet code keeps what was announced), whose behaviour each test sets. */
function wallet() {
  const calls: Req[] = [];
  const state = { chain: "0x1", failSwitch: undefined as number | undefined, failWatch: false, cancelWatch: false };
  const request = vi.fn(async (r: Req) => {
    calls.push(r);
    switch (r.method) {
      case "eth_chainId": return state.chain;
      case "eth_requestAccounts": case "eth_accounts": return ["0xAAA"];
      case "wallet_switchEthereumChain":
        if (state.failSwitch !== undefined) { const code = state.failSwitch; state.failSwitch = undefined; throw Object.assign(new Error("no such chain"), { code }); }
        return null;
      case "wallet_watchAsset":
        if (state.cancelWatch) throw Object.assign(new Error("no"), { code: 4001 });
        if (state.failWatch) throw new Error("not supported");
        return true;
      default: return null;
    }
  });
  return { calls, state, request };
}
const a = wallet();
const b = wallet();
const listeners: ((e: unknown) => void)[] = [];
(globalThis as { window?: unknown }).window = {
  addEventListener: (_t: string, h: (e: unknown) => void) => listeners.push(h),
  dispatchEvent: (e: Event) => {
    if (e.type === "eip6963:requestProvider") for (const h of listeners) { h({ detail: { info: { rdns: "a", name: "First", icon: "data:image/svg+xml;base64,AA==" }, provider: a } }); h({ detail: { info: { rdns: "b", name: "Second" }, provider: b } }); }
    return true;
  },
};

const NEW_CHAIN = { chainId: 1952, name: "X Layer", symbol: "OKB", decimals: 18, rpcUrl: "https://xl-rpc.example" };
const ASSET = { address: `0x${"ab".repeat(20)}`, symbol: "TK", decimals: 6 };

beforeEach(async () => {
  await evmDriver.disconnect();
  for (const w of [a, b]) { w.calls.length = 0; w.request.mockClear(); Object.assign(w.state, { chain: "0x1", failSwitch: undefined, failWatch: false, cancelWatch: false }); }
});

describe("the announced EVM wallets", () => {
  it("lists every wallet the browser announced, the connected one marked, and asks nothing of any", async () => {
    expect((await listEvmWallets()).map((w) => [w.id, w.connected])).toEqual([["a", false], ["b", false]]);
    await evmDriver.connect("a", false);
    const all = await listEvmWallets();
    expect(all.map((w) => [w.id, w.name, w.connected])).toEqual([["a", "First", true], ["b", "Second", false]]);
    expect(all[0]!.icon).toMatch(/^data:image/);
    expect(b.calls).toEqual([]);
  });
});

describe("listing a token in a wallet that is not the connected one", () => {
  it("switches that wallet to the chain, then lists the token there; the connected wallet gets no request and no connect is made", async () => {
    await listEvmWallets();
    await evmDriver.connect("a", false);
    a.calls.length = 0;
    expect(await watchEvmAssetIn("b", ASSET, { chainId: 1952, add: NEW_CHAIN })).toBe(true);
    expect(b.calls.map((c) => c.method)).toEqual(["eth_chainId", "wallet_switchEthereumChain", "wallet_watchAsset"]);
    expect(b.calls[1]!.params).toEqual([{ chainId: "0x7a0" }]);
    expect(b.calls.some((c) => c.method === "eth_requestAccounts" || c.method === "wallet_revokePermissions")).toBe(false);
    expect(a.calls).toEqual([]);
  });
  it("a wallet already on the chain is not asked to switch", async () => {
    await listEvmWallets();
    b.state.chain = "0x7a0";
    await watchEvmAssetIn("b", ASSET, { chainId: 1952, add: NEW_CHAIN });
    expect(b.calls.map((c) => c.method)).toEqual(["eth_chainId", "wallet_watchAsset"]);
  });
  it("a chain the wallet does not know (4902) is added from the chain's public node, then the token is listed", async () => {
    await listEvmWallets();
    b.state.failSwitch = 4902;
    await watchEvmAssetIn("b", ASSET, { chainId: 1952, add: NEW_CHAIN });
    const add = b.calls.find((c) => c.method === "wallet_addEthereumChain");
    expect(add?.params).toEqual([{ chainId: "0x7a0", chainName: "X Layer", nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 }, rpcUrls: ["https://xl-rpc.example"] }]);
    expect(b.calls.at(-1)!.method).toBe("wallet_watchAsset");
  });
  it("with no way to add the chain, the refusal is thrown and nothing is listed", async () => {
    await listEvmWallets();
    b.state.failSwitch = 4902;
    await expect(watchEvmAssetIn("b", ASSET, { chainId: 1952, add: null })).rejects.toMatchObject({ code: 4902 });
    expect(b.calls.some((c) => c.method === "wallet_watchAsset")).toBe(false);
  });
  it("a wallet that refuses to list the token throws; a cancelled request gives false; a wallet that is gone says so", async () => {
    await listEvmWallets();
    b.state.chain = "0x7a0";
    b.state.failWatch = true;
    await expect(watchEvmAssetIn("b", ASSET, { chainId: 1952, add: null })).rejects.toThrow("not supported");
    b.state.failWatch = false;
    b.state.cancelWatch = true;
    expect(await watchEvmAssetIn("b", ASSET, { chainId: 1952, add: null })).toBe(false);
    await expect(watchEvmAssetIn("nobody", ASSET, { chainId: 1952, add: null })).rejects.toBeInstanceOf(RowError);
  });
});

describe("switchEvmNetwork on a given wallet", () => {
  it("asks the provider it is given, and with none given and none connected says the wallet is disconnected", async () => {
    await switchEvmNetwork(1952, null, b);
    expect(b.calls.map((c) => c.method)).toEqual(["wallet_switchEthereumChain"]);
    await expect(switchEvmNetwork(1952, null)).rejects.toBeInstanceOf(RowError);
  });
});
