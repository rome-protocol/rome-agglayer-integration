// The copy rules the old screens' tests held for every screen, kept for the one set of screens: no wallet brand anywhere in the source, no Rome mechanics in the
// strings a person reads, and the wallet chooser's two groups.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WalletChooserView } from "../wallet/WalletChooser";

const SRC = join(import.meta.dirname, "..");
/** Every non-test source file of the app. */
const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => { const p = join(dir, name); if (statSync(p).isDirectory()) return sources(p); return /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name) ? [p] : []; });
/** The code and its strings, without the comments. */
const words = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
const FORBIDDEN = [/rome account/i, /create account/i, /add gas/i, /gas top/i, /move your tokens/i, /synthetic/i, /\bPDA\b/, /\bATA\b/, /lamports/i, /wrapper/i, /ERC-?20/i, /\bSPL\b/];
const SCREEN_FILES = /\/(newscreens\/[^/]+\.tsx|newscreens\/model\.ts|app\/BridgeApp\.tsx|app\/bridgeModel\.ts|wallet\/WalletChooser\.tsx|status\/model\.ts|claim\/model\.ts|addtoken\/model\.ts|addtoken\/add\.ts|setup\/SetupFlow\.tsx|setup\/model\.ts|guide\/GuidePage\.tsx|messages\/model\.ts|messages\/sendModel\.ts)$/;

describe("copy rules", () => {
  it("names no wallet brand anywhere in the source: support claims are never made", () => {
    const brands = /phantom|solflare|metamask|backpack|coinbase wallet|rabby|ledger|trust wallet|brave wallet|okx|glow|exodus|slope|rainbow|zerion/i;
    // The one exception: the links to get a wallet that the chooser shows when it finds none.
    // And the error table: the copy names Phantom and Solflare as the wallets to use where a wallet cannot sign, and names the wallet that has no Solana account.
    for (const f of sources(SRC).filter((x) => !/\/(wallet\/walletLinks|errors\/table)\.ts$/.test(x))) expect(readFileSync(f, "utf8"), f).not.toMatch(brands);
  });
  it("puts no Rome mechanics in the strings of the screens' own files", () => {
    const hits: string[] = [];
    for (const f of sources(SRC).filter((x) => SCREEN_FILES.test(x))) {
      const src = words(readFileSync(f, "utf8"));
      const strings = [...src.matchAll(/>([^<>{}]{4,})</g), ...src.matchAll(/"([A-Za-z][^"]{8,})"/g), ...src.matchAll(/`([A-Za-z][^`]{8,})`/g)].map((m) => m[1]!);
      for (const s of strings) for (const word of FORBIDDEN) if (word.test(s)) hits.push(`${f.slice(SRC.length)}: ${s.slice(0, 120)}`);
    }
    expect(hits).toEqual([]);
  });
});

describe("the Messages page", () => {
  const MESSAGES = /\/(newscreens\/MessagesPage\.tsx|newscreens\/MessageSendForm\.tsx|messages\/model\.ts|messages\/sendModel\.ts)$/;
  it("is under the screens' copy rules (its files are in the list the blocklist reads)", () => {
    const files = sources(SRC).filter((x) => SCREEN_FILES.test(x) && MESSAGES.test(x));
    expect(files.map((f) => f.slice(SRC.length))).toEqual(["/messages/model.ts", "/messages/sendModel.ts", "/newscreens/MessageSendForm.tsx", "/newscreens/MessagesPage.tsx"]);
  });
  it("says Claim, never Receive; no hex; no internal stage; no 'Rome is doing X'", () => {
    const hits: string[] = [];
    for (const f of sources(SRC).filter((x) => MESSAGES.test(x))) {
      const src = words(readFileSync(f, "utf8"));
      const strings = [...src.matchAll(/>([^<>{}]{4,})</g), ...src.matchAll(/"([A-Za-z][^"]{8,})"/g), ...src.matchAll(/`([A-Za-z][^`]{8,})`/g)].map((m) => m[1]!);
      for (const s of strings) if (/receive/i.test(s) || /\bhex\b/i.test(s) || /certified|settled|in_rome_account|ready_to_claim|escrow|merkle|\bproof\b/i.test(s) || /\bRome (is|does|will)\b/i.test(s)) hits.push(`${f.slice(SRC.length)}: ${s.slice(0, 120)}`);
    }
    expect(hits).toEqual([]);
  });
});

describe("wallet chooser", () => {
  const options = [{ id: "a", name: "First", lane: "evm" as const }, { id: "b", name: "Second", lane: "solana" as const }];
  it("groups wallets under 'Solana wallets' and 'EVM wallets', Solana first", () => {
    const out = renderToStaticMarkup(<WalletChooserView options={options} onPick={() => {}} />);
    const sol = out.indexOf("Solana wallets");
    const evm = out.indexOf("EVM wallets");
    expect(sol).toBeGreaterThan(-1);
    expect(evm).toBeGreaterThan(sol);
    expect(out.indexOf("Second")).toBeGreaterThan(sol);
    expect(out.indexOf("Second")).toBeLessThan(evm);
    expect(out.indexOf("First")).toBeGreaterThan(evm);
  });
  it("says so when a group has no wallet in this browser", () => {
    const out = renderToStaticMarkup(<WalletChooserView options={[]} onPick={() => {}} />);
    expect(out).toContain("EVM wallets");
    expect(out).toMatch(/No EVM wallet/);
    expect(out).toMatch(/No Solana wallet/);
  });
  it("points a desktop with no wallet to the download pages, and a phone to open this page in the wallet's app", () => {
    const desktop = renderToStaticMarkup(<WalletChooserView options={[]} onPick={() => {}} phone={false} page="https://bridge.example/?tab=claim" />);
    for (const label of ["Get Phantom", "Get Solflare", "Get MetaMask", "Get Rabby"]) expect(desktop).toContain(label);
    expect(desktop).not.toContain("Open in");
    const phone = renderToStaticMarkup(<WalletChooserView options={[]} onPick={() => {}} phone page="https://bridge.example/?tab=claim" />);
    for (const label of ["Open in Phantom", "Open in Solflare", "Open in MetaMask", "Get Rabby"]) expect(phone).toContain(label);
    expect(phone).toContain("https://metamask.app.link/dapp/bridge.example/?tab=claim");
  });
  it("shows links only for a kind that has no wallet", () => {
    const out = renderToStaticMarkup(<WalletChooserView options={[{ id: "a", name: "First", lane: "evm" }]} onPick={() => {}} />);
    expect(out).not.toContain("MetaMask");
    expect(out).toContain("Get Phantom");
  });
});
