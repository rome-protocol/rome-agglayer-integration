import { describe, expect, it } from "vitest";
import { ROW_IDS } from "./rows";
import { ACTION_LABEL, SHARED, TABLE, type Params } from "./table";
import { buildView } from "./view";

/** The ids of the error rows; a row with a letter splits one of them. A quote answered 5xx and a quote that did not answer read the same. */
const INVENTORY = [
  ...Array.from({ length: 47 }, (_, i) => `A${i + 1}`), ...Array.from({ length: 39 }, (_, i) => `B${i + 1}`), ...Array.from({ length: 34 }, (_, i) => `C${i + 1}`),
  ...Array.from({ length: 27 }, (_, i) => `D${i + 1}`).filter((id) => id !== "D2" && id !== "D11"), ...Array.from({ length: 13 }, (_, i) => `E${i + 1}`).filter((id) => id !== "E12"),
];

/** Every cause where trying again can work (busy, offline, chain not answering, expired, transient Solana): a Retry button. */
const RETRY = ["A5", "A8", "A32", "A34", "A35", "A38", "A39", "A41", "A44", "B2d", "B7c", "B12b", "B13", "B24a", "B24b", "B38", "B39b", "C1", "C2", "C11j", "C16b", "C18c", "C19a", "C19b", "C19c", "C23b", "C23c", "C24a", "C26", "C27a", "C27b", "C29", "C30", "C31", "C32", "C34", "D1a", "D1b", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "D12", "D13", "D14", "D15", "D16", "D17a", "D17b", "D19", "D20", "D22", "E6a"];
/** The rate limits and the proof wait: the page asks again by itself and counts down. */
const AUTO = ["B1", "B4", "B5c", "B12a", "B39a", "D18a", "D18b", "D18c", "D26"];

const SAMPLE: Params = { wallet: "MetaMask", walletA: "MetaMask", walletB: "Phantom", chain: "Ethereum Sepolia", rome: "Rome Hadrian", origin: "Ethereum Sepolia", sym: "ABC", listed: "XYZ", short: "0x1234…5678", kind: "EVM", native: "ETH", est: "0.002", bal: "5", held: "3", min: "0.001", max: "100", unit: "0.001", rounded: "1.5", due: "0.05", time: "10:30", d: "12", fee: "0.0002 SOL", step: "Receiving", account: "Rome", n: "4", size: "256" };

describe("the error table", () => {
  it("has an entry for every row id the pass names, and no other", () => {
    expect(ROW_IDS).toHaveLength(234);
    expect(new Set(ROW_IDS).size).toBe(234);
    for (const id of ROW_IDS) expect(TABLE[id], id).toBeDefined();
    expect(Object.keys(TABLE).sort()).toEqual([...ROW_IDS].sort());
  });

  it("maps every id of the inventory to an entry (an id the proposal split is covered by its parts)", () => {
    expect(INVENTORY).toHaveLength(157);
    for (const id of INVENTORY) {
      const parts = ROW_IDS.filter((r) => r === id || new RegExp(`^${id}[a-z]$`).test(r));
      expect(parts.length, `${id} has no entry`).toBeGreaterThan(0);
      for (const p of parts) expect(TABLE[p as keyof typeof TABLE]).toBeDefined();
    }
  });

  it("says the ten shared lines word for word", () => {
    expect(SHARED).toEqual({
      CANCEL: "You cancelled in {wallet}. Nothing was sent.",
      NOTHING_SENT: "Nothing was sent.",
      FEE_ONLY: "Your {sym} did not move; only the network fee was spent.",
      SAFE_IN_BRIDGE: "Your tokens are safe in the bridge.",
      CHECK_WALLET: "Check {wallet} before trying again.",
      SOLGATE_BUSY: "Solgate is busy. Try again in a minute.",
      SOLGATE_DOWN: "Solgate is unavailable. Try again in a minute.",
      CHAIN_DOWN: "{chain} is not responding. Try again shortly.",
      OFFLINE: "You are offline. Reconnect, then try again.",
      PAGE_BUG: "Solgate could not prepare this step. Nothing was sent. Reload.",
    });
  });

  it("offers Retry only where trying again can work: a Retry button on those rows, an automatic countdown on rate limits and the proof wait, nothing on a fixed refusal", () => {
    for (const id of ROW_IDS) {
      const want = AUTO.includes(id) ? "auto" : RETRY.includes(id) ? "manual" : undefined;
      expect(TABLE[id].retry, id).toBe(want);
    }
    for (const id of ["B2a", "B14", "B21", "A40", "A36", "A37", "B17a", "B17d", "B18", "C15b", "C15c", "B25a", "B22", "C6"] as const) expect(TABLE[id].retry, id).toBeUndefined();
  });

  it("fills every line from what it is given, with no placeholder or stand-in word left unfilled", () => {
    for (const id of ROW_IDS) {
      for (const variant of [undefined, "cancelled", "recipient", "kind", "send", "disconnected", "complete", "recorded", "changed", "token", "tokens", "transfers", "offline", "server", "known", "already", "rent", "yes"]) {
        const v = buildView(id, { ...SAMPLE, ...(variant ? { variant } : {}) });
        expect(v.message, `${id}/${variant}`).not.toMatch(/[{}<>]|undefined|null\b/);
      }
    }
  });

  it("never puts a code, a hash or a stack word in a line: those are Details", () => {
    for (const id of ROW_IDS) {
      const m = buildView(id, { ...SAMPLE, short: "BsdL…YxMX" }).message;
      expect(m, id).not.toMatch(/0x[0-9a-f]{4,}|\b[a-z]+_[a-z_]+\b|TypeError|exception|revert/i);
    }
  });

  it("says nothing for the causes that say nothing", () => {
    for (const id of ["A18a", "A26", "A47"] as const) expect(buildView(id, SAMPLE).message, id).toBe("");
  });

  it("names the wallet in the 'no Solana account' case, and points Phantom and Solflare at a different next step", () => {
    expect(buildView("A22b", { wallet: "MetaMask" }).message).toBe("MetaMask has no Solana account. Add one in MetaMask, or use Phantom or Solflare.");
    expect(buildView("A22b", { wallet: "Phantom" }).message).toBe("Phantom has no Solana account. Add one in Phantom, then connect again.");
    expect(buildView("A22b", {}).message).toBe("Your wallet has no Solana account. Add one in your wallet, or use Phantom or Solflare.");
  });

  it("labels every action", () => {
    for (const [a, label] of Object.entries(ACTION_LABEL)) expect(typeof label === "function" ? label({}) : label, a).not.toBe("");
  });

  it("marks the causes the Report hook is for", () => {
    for (const id of ["A46", "B7b", "B7d", "B11b", "B31b", "B38", "C11l", "C14a", "C15e", "C17", "C18d", "C23d", "E4", "E6b"] as const) expect(buildView(id, SAMPLE).reportable, id).toBe(true);
    for (const id of ["A1", "B1", "B2a", "B14", "C6"] as const) expect(buildView(id, SAMPLE).reportable, id).toBe(false);
  });
});
