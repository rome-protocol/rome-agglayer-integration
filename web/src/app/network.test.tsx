// The page has no network of its own: the Rome chain id, Ethereum's chain id and the Solana cluster come from the API's chain list,
// and what stays a build setting has no default. A mainnet-like deployment runs next to the testnet one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { explorerUrl } from "../addtoken/model";
import { evmChainIdOf } from "./bridgeModel";
import { config } from "./config";
import { networkOf, walletChainOf } from "./network";
import { MAINNET_CHAINS, TESTNET_CHAINS } from "./networkFixtures";

const TESTNET_NAMES = /hadrian|sepolia|devnet|200010|11155111/i;
const here = (f: string) => join(import.meta.dirname, f);

describe("the network facts come from the chain list", () => {
  it("reads nothing until the list has loaded", () => {
    expect(networkOf(null)).toEqual({ romeChainId: null, ethereumChainId: null, solana: null });
    expect(networkOf([])).toEqual({ romeChainId: null, ethereumChainId: null, solana: null });
  });

  it("the testnet list gives today's values", () => {
    expect(networkOf(TESTNET_CHAINS)).toEqual({ romeChainId: 200010, ethereumChainId: 11155111, solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com" } });
    expect(walletChainOf("devnet")).toBe("solana:devnet");
  });

  it("a mainnet-like list carries no testnet name or id into the page", () => {
    const network = networkOf(MAINNET_CHAINS);
    expect(network).toEqual({ romeChainId: 7531, ethereumChainId: 1, solana: { cluster: "mainnet-beta", explorerUrl: "https://explorer.solana.com" } });
    expect(JSON.stringify(network)).not.toMatch(TESTNET_NAMES);
    expect(walletChainOf(network.solana?.cluster ?? "")).toBe("solana:mainnet");
    const form = { ethereumChainId: network.ethereumChainId, romeChainId: network.romeChainId };
    expect(evmChainIdOf({ kind: "rome" } as never, form)).toBe(7531);
    expect(evmChainIdOf({ kind: "other", chain: MAINNET_CHAINS[1] } as never, form)).toBe(1);
  });

  it("an explorer link follows the registry's cluster: none on the main network, a cluster query elsewhere", () => {
    const link = (chains: typeof TESTNET_CHAINS) => explorerUrl("Mint11111111111111111111111111111111111111", networkOf(chains).solana!);
    expect(link(MAINNET_CHAINS)).toMatch(/^https:\/\/explorer\.solana\.com\/address\/[^?]+$/);
    expect(link(TESTNET_CHAINS)).toMatch(/\?cluster=devnet$/);
  });

  it("has no network id, name or cluster written into the build config or the lane", () => {
    for (const file of ["config.ts", "network.ts", "../wallet/solanaLane.ts"]) expect(readFileSync(here(file), "utf8"), file).not.toMatch(TESTNET_NAMES);
    expect(JSON.stringify(config)).not.toMatch(TESTNET_NAMES);
  });
});

describe("no Rome chain is a build setting", () => {
  it("the build config is the API's address only: no Rome proxy and no Rome program, so any Rome chain on the list works the same way", () => {
    expect(Object.keys(config)).toEqual(["apiBase"]);
    expect(config.apiBase).toBe("");
    const web = join(here("."), "..", "..");
    for (const file of ["next.config.mjs", "vitest.config.ts", ".env.example"]) expect(readFileSync(join(web, file), "utf8"), file).not.toMatch(/NEXT_PUBLIC_ROME/);
  });
  it("every read, signature and added network of the Rome chain takes the chosen chain's node from the list, never the config", () => {
    for (const file of ["../steps/signers.ts", "../steps/skip.ts", "../wallet/solanaLane.ts", "../addtoken/balance.ts", "BridgeApp.tsx", "networks.ts"]) expect(readFileSync(here(file), "utf8"), file).not.toMatch(/config\.rome|NEXT_PUBLIC_ROME/);
  });
});
