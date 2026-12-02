import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Risk, { metadata as riskMeta } from "../app/risk/page";
import Terms, { metadata as termsMeta } from "../app/terms/page";
import { PageFoot } from "../newscreens/PageFoot";
import { RISK } from "./risk";
import { TERMS } from "./terms";

const WEB = join(import.meta.dirname, "..", "..");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the footer", () => {
  it("links the Terms of Use and the Risk Notice on every page, and the guide's own page leaves out its own link", () => {
    const out = renderToStaticMarkup(<PageFoot />);
    expect(out).toContain('<a href="/terms">Terms of Use</a>');
    expect(out).toContain('<a href="/risk">Risk Notice</a>');
    const guide = renderToStaticMarkup(<PageFoot onGuide />);
    expect(guide).not.toContain("/how-it-works");
    expect(guide).toContain("/terms");
  });
});

describe("the Terms of Use", () => {
  const out = renderToStaticMarkup(<Terms />);
  const words = text(out);
  it("is a page with its own title, the footer and the contact", () => {
    expect(termsMeta.title).toBe("Terms of Use");
    expect(out).toContain("<h1");
    expect(out).toContain('href="mailto:rome@romeprotocol.com"');
    expect(out).toContain('<footer class="sg-pagefoot">');
    expect(out).toContain('href="/risk"');
  });
  it("covers the product, no custody, fees, irreversibility, third parties, test networks and mainnet, no advice, eligibility and sanctions", () => {
    const titles = TERMS.sections.map((s) => s.title);
    for (const t of ["What Solgate is", "No custody", "Transfers are final", "Third-party chains, tokens and services", "Test networks and mainnet", "No investment advice", "Who may use Solgate", "Disclaimer", "Limit of liability", "Contact"]) expect(titles).toContain(t);
    expect(words).toMatch(/does not ask for or store your private keys/);
    expect(words).toMatch(/sanctions list/);
    expect(words).toMatch(/test networks, the tokens are for testing/);
    expect(words).toMatch(/on mainnet, the tokens can have real value/);
  });
});

describe("the Risk Notice", () => {
  const out = renderToStaticMarkup(<Risk />);
  const words = text(out);
  it("is a page with its own title, the footer and the contact", () => {
    expect(riskMeta.title).toBe("Risk Notice");
    expect(out).toContain('href="mailto:rome@romeprotocol.com"');
    expect(out).toContain('<footer class="sg-pagefoot">');
    expect(out).toContain('href="/terms"');
  });
  it("names the bridge, smart contract, finality, third-party, test network and mainnet risks", () => {
    const titles = RISK.sections.map((s) => s.title);
    for (const t of ["Smart contract risk", "Bridge and settlement risk", "Admin keys and upgrades", "Public transactions", "Transfers are final", "Third-party chains and tokens", "Test networks", "Mainnet"]) expect(titles).toContain(t);
    expect(words).toMatch(/no one can generally cancel or reverse it/);
  });
});

describe("both documents", () => {
  it("name no wallet brand, no network, no address and no key; the one contact is the project's", () => {
    const all = JSON.stringify([TERMS, RISK]);
    expect(all).not.toMatch(/phantom|solflare|metamask|rabby|sepolia|hadrian|rubicon|0x[0-9a-f]{8}/i);
    expect([...all.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0])).toEqual(["rome@romeprotocol.com"]);
  });
  it("make no promise of safety and give no advice", () => {
    const all = JSON.stringify([TERMS, RISK]);
    expect(all).not.toMatch(/\b(safe|guaranteed?|risk-free|trustless)\b/i);
    expect(all).not.toMatch(/you should|we recommend|we suggest/i);
  });
  it("are served by the app: the pages are server components with no client code", () => {
    for (const f of ["legal/LegalPage.tsx", "app/terms/page.tsx", "app/risk/page.tsx"]) expect(readFileSync(join(WEB, "src", f), "utf8")).not.toMatch(/"use client"/);
  });
});
