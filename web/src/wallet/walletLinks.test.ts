import { describe, expect, it } from "vitest";
import { isPhone, walletLinks } from "./walletLinks";

const PAGE = "https://bridge.example/claim?x=1";

describe("isPhone", () => {
  it("is true for a phone, a tablet and an iPad that says Macintosh with a touch screen", () => {
    expect(isPhone({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" })).toBe(true);
    expect(isPhone({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile" })).toBe(true);
    expect(isPhone({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe(true);
  });
  it("is false for a desktop and for nothing", () => {
    expect(isPhone({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 })).toBe(false);
    expect(isPhone({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe(false);
    expect(isPhone(null)).toBe(false);
  });
});

describe("walletLinks", () => {
  it("names two Solana and two EVM wallets", () => {
    expect(walletLinks("solana", false).map((l) => l.name)).toEqual(["Phantom", "Solflare"]);
    expect(walletLinks("evm", false).map((l) => l.name)).toEqual(["MetaMask", "Rabby"]);
  });
  it("gives a desktop the download pages, all https", () => {
    for (const lane of ["solana", "evm"] as const) for (const l of walletLinks(lane, false, PAGE)) {
      expect(l.label).toBe(`Get ${l.name}`);
      expect(l.deep).toBe(false);
      expect(l.href.startsWith("https://")).toBe(true);
    }
  });
  it("gives a phone the deep link that opens this page in the wallet, and Get for a wallet with none", () => {
    const sol = walletLinks("solana", true, PAGE);
    expect(sol[0]).toMatchObject({ label: "Open in Phantom", deep: true, href: `https://phantom.app/ul/browse/${encodeURIComponent(PAGE)}?ref=${encodeURIComponent("https://bridge.example")}` });
    expect(sol[1]).toMatchObject({ label: "Open in Solflare", deep: true });
    expect(sol[1]!.href).toContain(encodeURIComponent(PAGE));
    const evm = walletLinks("evm", true, PAGE);
    expect(evm[0]).toMatchObject({ label: "Open in MetaMask", deep: true, href: "https://metamask.app.link/dapp/bridge.example/claim?x=1" });
    expect(evm[1]).toMatchObject({ label: "Get Rabby", deep: false });
  });
  it("falls back to the download pages when the page is not a web address", () => {
    expect(walletLinks("solana", true, "about:blank")[0]).toMatchObject({ label: "Get Phantom", deep: false });
    expect(walletLinks("solana", true, null)[0]).toMatchObject({ label: "Get Phantom", deep: false });
  });
});
