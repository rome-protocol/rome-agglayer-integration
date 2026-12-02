// The same-kind race on the EVM side: a saved wallet A answers its silent eth_accounts late, after the visitor has
// connected wallet B. B stays the wallet that signs and A is dropped at its own wallet.
import { describe, expect, it, vi } from "vitest";
import { evmDriver, readEvmChainId } from "./evm";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function provider(address: string, delay: number) {
  return {
    request: vi.fn(async ({ method }: { method: string }) => {
      if (/accounts$/i.test(method)) { await sleep(delay); return [address]; }
      if (method === "eth_chainId") return "0x1";
      return null;
    }),
  };
}

describe("a late silent restore and a newer connect in the same wallet kind", () => {
  it("ends with one session: the newer wallet is the active one, the stale one is dropped at its wallet", async () => {
    const a = provider("0xAAA", 150); // answers slowly
    const b = provider("0xBBB", 0);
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
    const silent = evmDriver.connect("a", true);
    await sleep(130); // A is detected and asked; its answer is still out
    expect(await evmDriver.connect("b", false)).toBe("0xBBB");
    expect(await silent).toBeNull(); // the stale restore does not take over
    const revoked = (p: ReturnType<typeof provider>) => p.request.mock.calls.some(([r]) => r.method === "wallet_revokePermissions");
    expect(revoked(a)).toBe(true);
    expect(revoked(b)).toBe(false);
    await readEvmChainId();
    expect(b.request.mock.calls.some(([r]) => r.method === "eth_chainId")).toBe(true); // reads go through B
    expect(a.request.mock.calls.some(([r]) => r.method === "eth_chainId")).toBe(false);
    delete (globalThis as { window?: unknown }).window;
  });

  it("A answers while B's prompt is open, then the visitor refuses B: A's permission is revoked", async () => {
    vi.resetModules();
    const { evmDriver: driver } = await import("./evm");
    const { createWalletController } = await import("./controller");
    const mk = (address: string, silentDelay: number, refuse: boolean) => ({
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") { await sleep(silentDelay); return [address]; }
        if (method === "eth_requestAccounts") {
          await sleep(150);
          if (refuse) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          return [address];
        }
        if (method === "eth_chainId") return "0x1";
        return null;
      }),
    });
    const a = mk("0xAAA", 10, false);
    const b = mk("0xBBB", 0, true);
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
    const store = new Map<string, string>([["agglayer.wallet", JSON.stringify({ lane: "evm", id: "a" })]]);
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const noop = { list: async () => [], connect: async () => null, disconnect: async () => {} };
    const c = createWalletController({ drivers: { evm: async () => driver, solana: async () => noop }, storage });
    const restoring = c.restore();
    await sleep(5);
    const connecting = c.connect({ id: "b", name: "B", lane: "evm" });
    await restoring; // A answered while B's prompt is open
    await connecting; // the visitor refused B
    expect(c.getState().evm).toBeNull(); // the screen shows no wallet
    const revoked = (p: ReturnType<typeof mk>) => p.request.mock.calls.some(([r]) => r.method === "wallet_revokePermissions");
    expect(revoked(a)).toBe(true); // A does not keep a permission nobody sees
    delete (globalThis as { window?: unknown }).window;
  });
});
