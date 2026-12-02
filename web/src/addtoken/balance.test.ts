import { describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { readRomeBalance, romeRpcOf } from "./balance";

const chain = (over: Partial<ChainView> = {}): ChainView => ({ networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, ...over });
const rpc = (body: unknown, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 502, json: async () => body }) as unknown as Response);

describe("the paying EVM wallet's balance on a Rome chain (its coin is USDC, 18 places)", () => {
  it("is eth_getBalance of the address on the chain's own node", async () => {
    const f = rpc({ jsonrpc: "2.0", id: 1, result: "0x16345785d8a0000" });
    expect(await readRomeBalance("https://rome.example/", "0xabc", f as never)).toBe(100000000000000000n);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://rome.example/");
    expect(JSON.parse(init.body as string)).toMatchObject({ method: "eth_getBalance", params: ["0xabc", "latest"] });
  });
  it("throws when the node does not answer, so the card says nothing about the balance", async () => {
    await expect(readRomeBalance("https://rome.example/", "0xabc", rpc({}, false) as never)).rejects.toThrow();
    await expect(readRomeBalance("https://rome.example/", "0xabc", rpc({ error: { message: "x" } }) as never)).rejects.toThrow();
    await expect(readRomeBalance("https://rome.example/", "0xabc", rpc({ result: "nope" }) as never)).rejects.toThrow();
  });
  it("reads the node the chain list gives for the chain, and none when the list gives none: never the build's, never another Rome chain's", () => {
    expect(romeRpcOf(chain({ publicRpcUrl: "https://a.example/" }))).toBe("https://a.example/");
    expect(romeRpcOf(chain({ publicRpcUrl: "  https://a.example/  " }))).toBe("https://a.example/");
    expect(romeRpcOf(chain())).toBeNull();
    expect(romeRpcOf(chain({ publicRpcUrl: "  " }))).toBeNull();
  });
});
