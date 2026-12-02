import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { signOnly } from "./sign";

const here = dirname(fileURLToPath(import.meta.url));

describe("the probe only ever asks a wallet to sign", () => {
  it("calls solana:signTransaction with the bytes it was given, and never the send or message features", async () => {
    const seen: { transaction: Uint8Array; chain: string | undefined }[] = [];
    const wallet = {
      name: "Test wallet",
      accounts: [{ address: "AddressOne" }],
      features: {
        "solana:signTransaction": { signTransaction: async (i: { transaction: Uint8Array; chain?: string }) => { seen.push({ transaction: i.transaction, chain: i.chain }); return [{ signedTransaction: Uint8Array.of(9, 8, 7) }]; } },
        "solana:signAndSendTransaction": { signAndSendTransaction: async () => { throw new Error("signAndSendTransaction was called"); } },
        "solana:signMessage": { signMessage: async () => { throw new Error("signMessage was called"); } },
      },
    };
    const sent = Uint8Array.of(1, 2, 3);
    const back = await signOnly(wallet, "AddressOne", "solana:mainnet", sent);
    expect(Array.from(back)).toEqual([9, 8, 7]);
    expect(seen).toHaveLength(1);
    expect(Array.from(seen[0]!.transaction)).toEqual([1, 2, 3]);
    expect(seen[0]!.chain).toBe("solana:mainnet");
  });

  it("refuses a wallet that has no signTransaction, even when it can sign and send", async () => {
    const wallet = { accounts: [{ address: "A" }], features: { "solana:signAndSendTransaction": { signAndSendTransaction: async () => { throw new Error("called"); } } } };
    await expect(signOnly(wallet, "A", "solana:mainnet", Uint8Array.of(1))).rejects.toThrow(/no solana:signTransaction/);
  });

  it("does not take the answer of an account that is not the connected one", async () => {
    const wallet = { accounts: [{ address: "Other" }], features: { "solana:signTransaction": { signTransaction: async () => [{ signedTransaction: Uint8Array.of(1) }] } } };
    await expect(signOnly(wallet, "A", "solana:mainnet", Uint8Array.of(1))).rejects.toThrow(/not the connected address/);
  });

  it("no probe source names a send: no signAndSend, no sendTransaction, no sendRawTransaction, no broadcast", () => {
    // net.ts and server.ts hold the refusal list and the server's wording; the tests name the methods to check them. Every other probe file must be free of them.
    const skip = new Set(["net.ts", "server.ts"]);
    const files = readdirSync(here).filter((f) => /\.(ts|html)$/.test(f) && !f.endsWith(".test.ts") && !skip.has(f));
    expect(files).toContain("page.ts");
    expect(files).toContain("sign.ts");
    for (const f of files) {
      const text = readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(text, f).not.toMatch(/signAndSend|sendTransaction|sendRawTransaction|sendAndConfirm|sendBundle|eth_send|submitRomeTx|submitSolana|signAndBroadcast|sendOneSignature|broadcastAndConfirm/);
    }
  });

  it("the build never imports the app's sending code", () => {
    for (const f of readdirSync(here).filter((x) => /\.ts$/.test(x) && !x.endsWith(".test.ts"))) {
      const text = readFileSync(join(here, f), "utf8");
      for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g)) {
        if (/oneSignature$/.test(m[2]!)) expect(m[1], f).toMatch(/^\s*prepareOneSignature,\s*type CallInput\s*$/);
      }
    }
  });
});
