// @vitest-environment jsdom
// The page end to end against a fake wallet and a fake network: connect, build, sign. The wallet offers signTransaction and also signAndSendTransaction, which must never be called.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getWallets } from "@wallet-standard/app";
import { ed25519 } from "@noble/curves/ed25519";
import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SEND_METHOD } from "./net";
import { accountKeys, network, program, recipient } from "./network.testutil";

// jsdom replaces Uint8Array with its own, and Node's Buffer (which web3.js and noble use) is not an instance of it: put Node's back so the transaction code runs as it does in a browser.
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;

const here = dirname(fileURLToPath(import.meta.url));
const walletKey = Keypair.generate();
const ADDRESS = walletKey.publicKey.toBase58();
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

afterEach(() => { vi.unstubAllGlobals(); });

/** The page opened in jsdom, with a fake wallet and a fake network; `quoteSteps` is what the API's quote answers. */
let opened = 0;
async function openPage(quoteSteps: unknown[] | null) {
  vi.resetModules();
  // Wallets registered by an earlier page announce themselves to a new registry too: name each one, and connect the one made here.
  const name = `Fake wallet ${++opened}`;
  const html = readFileSync(join(here, "index.html"), "utf8");
  document.documentElement.innerHTML = html.replace(/<script[^>]*><\/script>/, "");
  const net = network();
  const apiRequests: string[] = [];
  const sentToWallet: Uint8Array[] = [];
  const calls = { signAndSend: false };
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, "http://localhost:3000").pathname;
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (path === "/v1/chains") {
      apiRequests.push(path);
      return json({ chains: [
        { networkId: 5, name: "Rome Test", kind: "rome", chainId: 4242, publicRpcUrl: "https://rome.example", romeEvmProgramId: program.toBase58(), solana: { cluster: "mainnet-beta", explorerUrl: "https://explorer.example" } },
        { networkId: 1, name: "Ethereum", kind: "ethereum", chainId: 1 },
      ] });
    }
    if (path === "/v1/tokens") { apiRequests.push(path); return json({ tokens: [{ address: "0x3333333333333333333333333333333333333333", mint: accountKeys[0], symbol: "TST", name: "Test", decimals: 6 }] }); }
    if (path === "/v1/quote") { apiRequests.push(`${path}?${new URL(url, "http://localhost:3000").searchParams.toString()}`); return json({ steps: quoteSteps, why: "stopped", unavailable: {} }); }
    if (path === "/probe/config") { apiRequests.push(path); return json({ rome: false }); }
    return net.f(url, init);
  };
  vi.stubGlobal("fetch", fakeFetch);
  const wallet = {
    version: "1.0.0", name, icon: "data:image/png;base64,AAAA", chains: ["solana:mainnet"], accounts: [] as unknown[],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [{ address: ADDRESS, publicKey: walletKey.publicKey.toBytes(), chains: ["solana:mainnet"], features: [] }] }) },
      "solana:signTransaction": {
        version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
        signTransaction: async (i: { transaction: Uint8Array; chain?: string }) => {
          sentToWallet.push(i.transaction);
          expect(i.chain).toBe("solana:mainnet");
          const signed = i.transaction.slice();
          signed.set(ed25519.sign(signed.subarray(0, signed.length - 64), walletKey.secretKey.slice(0, 32)), signed.length - 64);
          return [{ signedTransaction: signed }];
        },
      },
      "solana:signAndSendTransaction": { version: "1.0.0", signAndSendTransaction: async () => { calls.signAndSend = true; throw new Error("sent"); } },
    },
  };
  getWallets().register(wallet as never);
  await import("./page");
  await vi.waitFor(() => expect(el<HTMLSelectElement>("rome").options.length).toBe(1));
  ([...document.querySelectorAll("#wallets button")].find((b) => b.textContent === `Connect ${name}`) as HTMLButtonElement).click();
  await vi.waitFor(() => expect(el("connected").textContent).toContain(ADDRESS));
  el<HTMLInputElement>("recipient").value = "0x5555555555555555555555555555555555555555";
  el<HTMLInputElement>("emulate").value = "0x6666666666666666666666666666666666666666";
  return { net, apiRequests, sentToWallet, calls };
}

const sendStep = (label: string) => ({ id: "send", kind: "rome-call-from-solana", chain: "rome", networkId: 5, to: "0x1111111111111111111111111111111111111111", data: "0xabcdef", value: "0", label, oneTime: false, skipIf: null, fee: { lamports: "5000", recipient: recipient.toBase58() } });
const grantStep = { id: "grant", kind: "rome-call-from-solana", chain: "rome", networkId: 5, to: "0x4444444444444444444444444444444444444444", data: "0x01", value: "0", label: "Grant", oneTime: true, skipIf: null };

describe("the probe page", () => {
  it("builds the quote's send and gets it signed with signTransaction only, runs the guard, offers the downloads, and sends nothing", async () => {
    const { net, apiRequests, sentToWallet, calls } = await openPage([grantStep, sendStep("Send TST")]);
    expect(el<HTMLSelectElement>("dest").options).toHaveLength(1);
    el<HTMLButtonElement>("build").click();
    await vi.waitFor(() => expect(el("buildStatus").textContent).toContain("Built for Rome Test (solana:mainnet)"));
    expect(el("buildStatus").textContent).toContain("compute-unit limit 1350000");
    expect(el("buildStatus").textContent).toContain("Step: Send TST");
    const quote = apiRequests.find((r) => r.startsWith("/v1/quote"))!;
    expect(quote).toContain("direction=out");
    expect(quote).toContain(`solanaWallet=${ADDRESS}`);
    expect(quote).toContain("amount=1");

    el<HTMLButtonElement>("sign").click();
    await vi.waitFor(() => expect(el("signStatus").textContent).toContain("Signed, nothing sent."));
    expect(el("signStatus").textContent).toContain("GUARD VERDICT: PASS-UNCHANGED (INCONCLUSIVE");
    expect(sentToWallet).toHaveLength(1);
    expect(calls.signAndSend).toBe(false);
    expect([...document.querySelectorAll("#downloads button")].map((b) => b.textContent)).toEqual(["Download probe file (JSON)", "Download signed bytes (.bin)"]);
    for (const r of net.requests) expect(r.method).not.toMatch(SEND_METHOD);
  });

  it("says so when the quote has no send step, and takes the call by hand instead", async () => {
    const { apiRequests, sentToWallet } = await openPage(null);
    el<HTMLButtonElement>("build").click();
    await vi.waitFor(() => expect(el("buildStatus").textContent).toContain("The quote has no Solana send step (stopped)"));
    expect(el<HTMLButtonElement>("sign").disabled).toBe(true);

    el<HTMLInputElement>("callTo").value = "0x1111111111111111111111111111111111111111";
    el<HTMLInputElement>("callData").value = "0xabcdef";
    el<HTMLInputElement>("feeLamports").value = "5000";
    el<HTMLInputElement>("feeRecipient").value = recipient.toBase58();
    const quotesBefore = apiRequests.filter((r) => r.startsWith("/v1/quote")).length;
    el<HTMLButtonElement>("build").click();
    await vi.waitFor(() => expect(el("buildStatus").textContent).toContain("Step: the call given by hand"));
    expect(apiRequests.filter((r) => r.startsWith("/v1/quote")).length).toBe(quotesBefore);
    el<HTMLButtonElement>("sign").click();
    await vi.waitFor(() => expect(el("signStatus").textContent).toContain("GUARD VERDICT: PASS"));
    expect(sentToWallet).toHaveLength(1);
  });

  it("refuses to build without a funded Rome address, and asks nothing of the network", async () => {
    const { net, apiRequests } = await openPage([grantStep, sendStep("Send TST")]);
    el<HTMLInputElement>("emulate").value = "";
    const before = apiRequests.length;
    el<HTMLButtonElement>("build").click();
    await vi.waitFor(() => expect(el("buildStatus").textContent).toContain("Paste the funded Rome address"));
    expect(el<HTMLButtonElement>("sign").disabled).toBe(true);
    expect(net.requests).toHaveLength(0);
    expect(apiRequests.length).toBe(before);
    expect(apiRequests.slice(before)).toEqual([]);
  });

  it("refuses a call given by hand that is not hex", async () => {
    await openPage(null);
    el<HTMLInputElement>("callTo").value = "not-an-address";
    el<HTMLInputElement>("callData").value = "0xabcdef";
    el<HTMLButtonElement>("build").click();
    await vi.waitFor(() => expect(el("buildStatus").textContent).toContain("not 0x and 40 hex digits"));
  });
});
