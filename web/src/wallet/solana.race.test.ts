// The same-kind race: a saved Solana wallet A answers its silent reconnect late, after the visitor has connected Solana
// wallet B. The newest connection wins, in the driver as much as on the screen: B stays the wallet that signs and A is
// dropped at its own wallet.
import { describe, expect, it, vi } from "vitest";

const registered: unknown[] = [];
const registerListeners: (() => void)[] = [];
vi.mock("@wallet-standard/app", () => ({
  getWallets: () => ({
    get: () => registered,
    on: (_e: string, l: () => void) => { registerListeners.push(l); return () => {}; },
  }),
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log: string[] = [];
function wallet(name: string, address: string, delay: number) {
  return {
    name,
    chains: ["solana:devnet"],
    accounts: [],
    features: {
      "standard:connect": { connect: async (i?: { silent?: boolean }) => { await sleep(delay); log.push(`${name} connect silent=${!!i?.silent}`); return { accounts: [{ address }] }; } },
      "standard:disconnect": { disconnect: async () => { log.push(`${name} disconnect`); } },
      "solana:signMessage": {},
      "solana:signTransaction": {},
    },
  };
}

describe("a late silent restore and a newer connect in the same wallet kind", () => {
  it("ends with one session: the newer wallet signs, the stale one is dropped at its wallet", async () => {
    const { solanaDriver, activeSolanaWallet } = await import("./solana");
    const { createWalletController } = await import("./controller");
    registered.push(wallet("B", "addrB", 5)); // B is there at load; A registers late
    const store = new Map<string, string>([["agglayer.wallet", JSON.stringify({ lane: "solana", id: "A" })]]);
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const noop = { list: async () => [], connect: async () => null, disconnect: async () => {} };
    const c = createWalletController({ drivers: { evm: async () => noop, solana: async () => solanaDriver }, storage });
    const restoring = c.restore();
    await sleep(20);
    await c.connect({ id: "B", name: "B", lane: "solana" });
    registered.push(wallet("A", "addrA", 5));
    registerListeners.forEach((l) => l());
    await restoring;
    expect(c.getState().solana).toBe("addrB");
    expect(activeSolanaWallet()?.address).toBe("addrB"); // what signs is what the screen shows
    expect(JSON.parse(store.get("agglayer.wallet")!)).toEqual({ evm: null, solana: "B" });
    expect(log).toContain("A disconnect");
    expect(log).not.toContain("B disconnect");
  });

  it("A's silent restore answers while B's prompt is open, then the visitor refuses B: A is dropped at its wallet", async () => {
    vi.resetModules();
    log.length = 0;
    registered.length = 0;
    const { solanaDriver, activeSolanaWallet } = await import("./solana");
    const { createWalletController } = await import("./controller");
    const refusing = {
      ...wallet("B", "addrB", 150),
      features: {
        ...wallet("B", "addrB", 150).features,
        "standard:connect": { connect: async () => { await sleep(150); log.push("B prompt refused"); throw Object.assign(new Error("User rejected the request."), { code: 4001 }); } },
      },
    };
    registered.push(wallet("A", "addrA", 30), refusing);
    const store = new Map<string, string>([["agglayer.wallet", JSON.stringify({ lane: "solana", id: "A" })]]);
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const noop = { list: async () => [], connect: async () => null, disconnect: async () => {} };
    const c = createWalletController({ drivers: { evm: async () => noop, solana: async () => solanaDriver }, storage });
    const restoring = c.restore();
    await sleep(5);
    const connecting = c.connect({ id: "B", name: "B", lane: "solana" });
    await restoring; // A answered while B's prompt is open
    await connecting; // the visitor refused B
    expect(c.getState().solana).toBeNull(); // the screen shows no wallet
    expect(activeSolanaWallet()).toBeNull(); // and the driver holds none
    expect(log).toContain("A connect silent=true");
    expect(log).toContain("A disconnect"); // A's session is gone at its own wallet
  });
});
