import { describe, expect, it } from "vitest";
import type { ChainView } from "../app/api";
import { evmEligible, evmPending, noSteps, solanaNeedsEvm, solanaPendingNeedsEvm, withoutFee } from "../setup/fixtures";
import { answerLine, closedLine, defaultLane, originName } from "./romeModel";

const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 };

describe("where a token comes from", () => {
  it("is the chain's own name from the list, and another chain when the list does not have it", () => {
    expect(originName([sepolia], 0)).toBe("Ethereum Sepolia");
    expect(originName([sepolia], 42)).toBe("another chain");
    expect(originName(null, 0)).toBe("another chain");
  });
});

describe("who pays", () => {
  it("is the EVM wallet when it is connected, else the Solana wallet, else the EVM side", () => {
    expect(defaultLane({ evm: "0x1", solana: "S" })).toBe("evm");
    expect(defaultLane({ evm: null, solana: "S" })).toBe("solana");
    expect(defaultLane({ evm: null, solana: null })).toBe("evm");
  });
});

describe("one plain line for a token that cannot be made bridgeable here", () => {
  const rome = "Rome Alpha";
  const line = (a: ReturnType<typeof noSteps>) => answerLine(a, rome);
  it("says a token that is set up is bridgeable already", () => {
    expect(line(noSteps("set_up"))).toBe("USDT is already set up for Solana.");
  });
  it("says what a token that is only Rome's to set up is, by why", () => {
    expect(line(noSteps("owner_only", "rome_native"))).toBe("USDT cannot be bridged to Solana yet.");
    expect(line(noSteps("owner_only", "other_wrapper"))).toBe("Rome Alpha holds USDT as another version. Only Rome can make it bridgeable to Solana.");
  });
  it("says why a token is not eligible, by reason", () => {
    expect(line(noSteps("not_eligible", "eth"))).toBe("This is ETH on Rome Alpha. Rome has set it up already.");
    expect(line(noSteps("not_eligible", "solana_token"))).toBe("USDT is on Solana already.");
    expect(line(noSteps("not_eligible", "not_a_token", { meta: undefined }))).toBe("No token at that address on Rome Alpha.");
    expect(line(noSteps("not_eligible", "not_claimed"))).toBe("USDT has not reached Rome Alpha yet. It can be made bridgeable to Solana once it has.");
  });
  it("says a Solana wallet cannot make a setup that needs the finish (the setup by Solgate off): connect an EVM wallet, never that Solgate does it", () => {
    expect(answerLine({ ...solanaNeedsEvm, meta: { name: "USDT", symbol: "USDT", decimals: 6 } }, rome)).toBe("Connect an EVM wallet to make USDT bridgeable to Solana: a Solana wallet cannot send the last step.");
    expect(answerLine({ ...solanaPendingNeedsEvm, meta: { name: "USDT", symbol: "USDT", decimals: 6 } }, rome)).toBe("The setup for USDT is begun. Connect an EVM wallet to finish it: a Solana wallet cannot send the last step.");
    expect(answerLine({ ...solanaPendingNeedsEvm, meta: { name: "USDT", symbol: "USDT", decimals: 6 } }, rome)).not.toContain("Solgate");
  });
  it("says a setup begun by Rome is Rome's to finish, and one begun with other details cannot be finished", () => {
    expect(line(noSteps("pending"))).toBe("Rome began the setup for USDT, and only Rome can finish it.");
    expect(line(noSteps("pending", "pending_mismatch"))).toBe("A setup for USDT was begun with other details and cannot be finished. It can be begun again once that one expires.");
  });
  it("says a setup someone else finished that has its name left is not done: it gets the card with the one step ", () => {
    const named = { id: "metadata" as const, romeGasUsdc: "1.5" };
    expect(line(noSteps("set_up", undefined, { steps: [named] }))).toBeNull();
    expect(line(noSteps("set_up"))).toBe("USDT is already set up for Solana.");
  });
  it("says why the book does not carry the origin: its own reason and kind (an issuer route is the fixed line), or that adding is not open to every token yet", () => {
    const route = (kind: "issuer" | "refused", reason: string) => noSteps("not_eligible", "route", { route: { reason, url: "https://issuer.example/", kind } });
    expect(line(route("issuer", "Moves by its issuer's own bridge (NTT)"))).toBe("USDT uses its issuer's bridge instead of Solgate.");
    expect(line(route("refused", "Bridge ETH itself: it arrives as Ether (Rome)"))).toBe("Bridge ETH itself: it arrives as Ether (Rome)");
    expect(line(route("refused", ""))).toBe("USDT uses its issuer's bridge instead of Solgate.");
    expect(line(noSteps("not_eligible", "not_verified"))).toBe("Making it bridgeable to Solana is not open to every token yet.");
  });
  it("says nothing for a token that can be set up: it gets the card, with the steps", () => {
    expect(line(evmEligible)).toBeNull();
    expect(line(evmPending)).toBeNull();
    expect(line(withoutFee(evmEligible))).toBeNull();
  });
  it("names the token by what Rome calls it, and says that token when Rome gave no name", () => {
    expect(line(noSteps("set_up", undefined, { meta: undefined }))).toBe("That token is already set up for Solana.");
  });
  it("says setup is not open when the API says closed, naming no chain", () => {
    expect(closedLine()).toBe("Making it bridgeable to Solana is not open yet.");
  });
});
