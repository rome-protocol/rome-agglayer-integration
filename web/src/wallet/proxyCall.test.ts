import { describe, expect, it, vi } from "vitest";
import { ethCall, ethCallRaw } from "./proxyCall";

const answer = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response) as unknown as typeof fetch;

describe("a read-only call on Rome's node", () => {
  it("gives the raw answer, and 0x for an address with no code", async () => {
    expect(await ethCallRaw("https://node.example", "0xaa", "0x01", answer({ result: "0x00ff" }))).toBe("0x00ff");
    expect(await ethCallRaw("https://node.example", "0xaa", "0x01", answer({ result: "0x" }))).toBe("0x");
  });
  it("sends one eth_call for the address and the data", async () => {
    const f = answer({ result: "0x01" });
    await ethCallRaw("https://node.example", "0xaa", "0x01", f);
    expect(JSON.parse((vi.mocked(f).mock.calls[0]![1] as { body: string }).body)).toMatchObject({ method: "eth_call", params: [{ to: "0xaa", data: "0x01" }, "latest"] });
  });
  it("throws when the node does not answer with a result", async () => {
    await expect(ethCallRaw("https://node.example", "0xaa", "0x01", answer({ error: {} }))).rejects.toThrow();
    await expect(ethCallRaw("https://node.example", "0xaa", "0x01", answer({ result: "0x01" }, false))).rejects.toThrow();
  });
  it("still answers a balance as a number, with the balance line on a failure", async () => {
    expect(await ethCall("https://node.example", "0xaa", "0x01", answer({ result: "0x10" }))).toBe(16n);
    expect(await ethCall("https://node.example", "0xaa", "0x01", answer({ result: "0x" }))).toBe(0n);
    await expect(ethCall("https://node.example", "0xaa", "0x01", answer({}))).rejects.toThrow("Rome is not responding. Try again shortly.");
  });
});
