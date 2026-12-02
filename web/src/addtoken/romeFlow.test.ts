import { describe, expect, it } from "vitest";
import type { ChainView } from "../app/api";
import { evmEligible, evmPending, noSteps, ROME_NET, ROME_TOKEN, solanaEligible, TOKEN } from "../setup/fixtures";
import { copyChains, madeKey, sendHandoff, withoutMade, runOf, runRome } from "./romeFlow";

const alpha: ChainView = { networkId: ROME_NET, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107 };
const beta: ChainView = { networkId: 8, name: "Rome Beta", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 108 };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 };

describe("what the setup is started with", () => {
  const wallets = { evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX" };
  it("is the Rome copy as the token, the Rome chain as its chain, where it was born as the origin and its name as where it comes from, with the answer's own values", () => {
    const run = runOf(evmEligible, { rome: alpha, chains: [alpha, sepolia], lane: "evm", wallets });
    expect(run).toMatchObject({ found: { address: ROME_TOKEN, name: "Tether USD", symbol: "USDT", decimals: 6, balance: null }, chain: alpha, origin: { network: 0, token: TOKEN }, comesFrom: "Ethereum Sepolia", lane: "evm" });
  });
  it("carries on a setup begun, and takes the wallet kind from the answer's own", () => {
    expect(runOf(evmPending, { rome: alpha, chains: [alpha, sepolia], lane: "evm", wallets })?.answer.state).toBe("pending");
    expect(runOf(solanaEligible, { rome: alpha, chains: [alpha], lane: "solana", wallets })).toMatchObject({ lane: "solana", comesFrom: "another chain" });
  });
  it("carries on a finished setup whose name is left (book mode: the name comes after the finish), as the one step", () => {
    const named = { ...evmPending, state: "set_up" as const, steps: evmPending.steps.filter((x) => x.id === "metadata") };
    expect(runOf(named, { rome: alpha, chains: [alpha], lane: "evm", wallets })?.answer.state).toBe("set_up");
  });
  it("is nothing for a token with no steps, or an answer that is not for this payer's kind or no wallet is connected to pay", () => {
    expect(runOf(noSteps("set_up"), { rome: alpha, chains: [alpha], lane: "evm", wallets })).toBeNull();
    expect(runOf(noSteps("pending"), { rome: alpha, chains: [alpha], lane: "evm", wallets })).toBeNull();
    expect(runOf(evmEligible, { rome: alpha, chains: [alpha], lane: "solana", wallets })).toBeNull();
    expect(runOf(evmEligible, { rome: alpha, chains: [alpha], lane: "evm", wallets: { evm: null, solana: wallets.solana } })).toBeNull();
    expect(runOf({ ...evmEligible, meta: undefined }, { rome: alpha, chains: [alpha], lane: "evm", wallets })).toBeNull();
    expect(runOf({ ...evmEligible, origin: undefined }, { rome: alpha, chains: [alpha], lane: "evm", wallets })).toBeNull();
  });
  it("is nothing when the answer is for another Rome chain than the one on the tab", () => {
    expect(runOf({ ...evmEligible, romeNetwork: 99 }, { rome: alpha, chains: [alpha], lane: "evm", wallets })).toBeNull();
  });
});

describe("what the run signs on, with two Rome chains on the list", () => {
  const wallets = { evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX" };
  it("signs and asks again on the run's own Rome chain, and names it Rome when the list gives no name", () => {
    const run = runOf({ ...evmEligible, romeNetwork: 8 }, { rome: beta, chains: [alpha, beta, sepolia], lane: "evm", wallets })!;
    expect(runRome(run)).toEqual({ networkId: 8, name: "Rome Beta", chainId: 108, evmNetwork: null });
    expect(runRome({ ...run, chain: { ...beta, name: " " } }).name).toBe("Rome");
  });
  it("carries the chain's network details when the list gives them, so a wallet that does not know the chain can add it", () => {
    const run = runOf({ ...evmEligible, romeNetwork: 8 }, { rome: beta, chains: [alpha, beta, sepolia], lane: "evm", wallets })!;
    const detailed = { ...run, chain: { ...beta, publicRpcUrl: "https://beta.example/rpc", nativeSymbol: "GAS", nativeDecimals: 18 } };
    expect(runRome(detailed).evmNetwork).toEqual({ chainId: 108, name: "Rome Beta", symbol: "GAS", decimals: 18, rpcUrl: "https://beta.example/rpc" });
  });
});

describe("tokens set up in this visit", () => {
  it("are left out of the list of their own Rome chain only: the same address on another Rome chain is another token", () => {
    const rows = [{ address: ROME_TOKEN }, { address: `0x${"d1".repeat(20)}` }];
    const made = [madeKey(7, ROME_TOKEN.toUpperCase().replace("0X", "0x"))];
    expect(withoutMade(rows, made, 7).map((t) => t.address)).toEqual([`0x${"d1".repeat(20)}`]);
    expect(withoutMade(rows, made, 8)).toHaveLength(2);
  });
});

describe("what the bridge does with the token just set up, with two Rome chains on the list", () => {
  const entry = { mint: "M1", originNetwork: 0 };
  it("opens the form on the token through the Rome chain the setup was on, sending from where it was born", () => {
    expect(sendHandoff(entry, 8, [alpha, beta, sepolia])).toEqual({ mint: "M1", romeId: 8, otherId: 0 });
    expect(sendHandoff(entry, ROME_NET, [alpha, beta, sepolia]).romeId).toBe(ROME_NET);
  });
  it("leaves the sending chain alone when the token was not born on an AggLayer chain of the list", () => {
    expect(sendHandoff({ mint: "M1", originNetwork: 42 }, 8, [alpha, beta, sepolia]).otherId).toBeNull();
    expect(sendHandoff({ mint: "M1", originNetwork: ROME_NET }, 8, [alpha, beta, sepolia]).otherId).toBeNull();
    expect(sendHandoff({ mint: "M1" }, 8, [alpha, beta, sepolia]).otherId).toBeNull();
  });
});

describe("the Rome chains the bridge card looks for a copy on", () => {
  it("is the chain the card names when one is chosen, so the action is tied to it (a token on Alpha is not offered while Beta is chosen)", () => {
    expect(copyChains([alpha, beta, sepolia], 8)).toEqual([8]);
    expect(copyChains([alpha, beta, sepolia], ROME_NET)).toEqual([ROME_NET]);
  });
  it("is every Rome chain on the list, in order, while none is chosen (the card says Rome), and a choice the list does not have is none", () => {
    expect(copyChains([alpha, beta, sepolia], null)).toEqual([ROME_NET, 8]);
    expect(copyChains([alpha, beta, sepolia], 99)).toEqual([ROME_NET, 8]);
    expect(copyChains([alpha, sepolia], undefined)).toEqual([ROME_NET]);
  });
});
