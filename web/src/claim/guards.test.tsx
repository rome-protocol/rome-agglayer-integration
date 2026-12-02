// AGGLAYER_CLAIM_GUARDS on the page: a transfer whose token the book stopped has no claim button and says why, with the book's link.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView } from "../app/api";
import { ClaimCaution } from "../newscreens/Notes";
import { transfer } from "../status/fixtures";
import { claimKind } from "./model";

const chains: ChainView[] = [{ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null }];
const waiting = (over: Parameters<typeof transfer>[1] = {}) => transfer("ready_to_claim", { id: "g1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: "0xaa", ...over });
const plain = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

describe("a stopped token", () => {
  it("offers no claim, Receive or Move, whatever the wallet", () => {
    expect(claimKind(waiting({ stopped: { reason: "Moves by its issuer's own bridge", url: null } }), chains, true, "0xaa")).toBeNull();
    expect(claimKind(waiting({ toSolanaWallet: true, stopped: { reason: "x", url: null } }), chains, true)).toBeNull();
    expect(claimKind(waiting(), chains, true, "0xaa")).toBe("claim");
  });

  it("says why, and links the book's page only when it is an http or https address", () => {
    const html = renderToStaticMarkup(<ClaimCaution t={{ stopped: { reason: "Moves by its issuer's own bridge", url: "https://issuer.example/bridge" } }} />);
    expect(plain(html)).toContain("This token is paused on Solgate. Tokens already sent are safe in the bridge.");
    // The book's own words are the Details, never the line.
    expect(plain(html)).not.toContain("Moves by its issuer");
    expect(html).toContain('href="https://issuer.example/bridge"');
    expect(renderToStaticMarkup(<ClaimCaution t={{ stopped: { reason: "x", url: "javascript:alert(1)" } }} />)).not.toContain("href");
  });
});

describe("a row the API did not mark", () => {
  it("shows nothing and keeps the claim, a contract receiver included", () => {
    expect(renderToStaticMarkup(<ClaimCaution t={waiting()} />)).toBe("");
    expect(claimKind(waiting({ recipient: "0xcc" }), chains, true, "0xcc")).toBe("claim");
  });
});
