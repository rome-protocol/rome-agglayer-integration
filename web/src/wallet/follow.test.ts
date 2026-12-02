// The page follows the wallet's own switch: the real EVM driver under the real controller, with a wallet that announces itself and then changes network and account inside the wallet. Everything the page reads from the wallet
// (the network, a balance) reads again when the controller's `epoch` goes up.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaneDriver } from "./controller";

function wallet(accounts: string[], chainId: string) {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const state = { chainId };
  return {
    state,
    request: vi.fn(async ({ method }: { method: string }) => (method.endsWith("Accounts") ? accounts : method === "eth_chainId" ? state.chainId : null)),
    on: vi.fn((e: string, h: (...a: unknown[]) => void) => { (handlers.get(e) ?? handlers.set(e, new Set()).get(e)!).add(h); }),
    removeListener: vi.fn((e: string, h: (...a: unknown[]) => void) => { handlers.get(e)?.delete(h); }),
    /** What the wallet does when the person switches inside it. */
    switchTo(id: string) { state.chainId = id; handlers.get("chainChanged")?.forEach((h) => h(id)); },
    switchAccount(list: string[]) { handlers.get("accountsChanged")?.forEach((h) => h(list)); },
  };
}

describe("the wallet's own switch of network or account", () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });
  /** The wallet code keeps what wallets announced for the life of the page: each test starts as a fresh page. */
  const connected = async (w: ReturnType<typeof wallet>) => {
    vi.resetModules();
    const { createWalletController } = await import("./controller");
    const evm = await import("./evm");
    const announce: ((e: unknown) => void)[] = [];
    (globalThis as { window?: unknown }).window = {
      addEventListener: (_t: string, h: (e: unknown) => void) => announce.push(h),
      dispatchEvent: (e: Event) => { if (e.type === "eip6963:requestProvider") for (const h of announce) h({ detail: { info: { rdns: "io.test", name: "MetaMask" }, provider: w } }); return true; },
    };
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const c = createWalletController({ drivers: { evm: async () => evm.evmDriver as LaneDriver, solana: async () => { throw new Error("no Solana wallet here"); } }, storage });
    await c.connect({ id: "io.test", name: "MetaMask", lane: "evm" });
    return { c, readEvmChainId: evm.readEvmChainId };
  };

  it("goes up when the person switches network inside the wallet, with no click on the page, and the network read after it is the new one", async () => {
    const w = wallet(["0xAAA"], "0x1");
    const { c, readEvmChainId } = await connected(w);
    const seen = vi.fn();
    c.subscribe(seen);
    const before = c.getState().epoch;
    expect(await readEvmChainId()).toBe(1);
    w.switchTo("0xaa36a7");
    expect(c.getState().epoch).toBeGreaterThan(before);
    expect(seen).toHaveBeenCalled();
    expect(await readEvmChainId()).toBe(11155111);
  });

  it("goes up and takes the new address when the person switches account inside the wallet, and drops the wallet when it lists none", async () => {
    const w = wallet(["0xAAA"], "0x1");
    const { c } = await connected(w);
    const before = c.getState().epoch;
    w.switchAccount(["0xBBB"]);
    expect(c.getState()).toMatchObject({ evm: "0xBBB" });
    expect(c.getState().epoch).toBeGreaterThan(before);
    w.switchAccount([]);
    expect(c.getState().evm).toBeNull();
  });

  it("stops listening once the wallet is disconnected here", async () => {
    const w = wallet(["0xAAA"], "0x1");
    const { c } = await connected(w);
    await c.disconnect("evm");
    const after = c.getState().epoch;
    w.switchTo("0x89");
    expect(c.getState().epoch).toBe(after);
  });
});
