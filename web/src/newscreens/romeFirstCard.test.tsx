import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ROME_NET, ROME_TOKEN } from "../setup/fixtures";
import { RomeFirstActions } from "./BridgeCard";

const noop = () => {};
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const read = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");

describe("the card for a token with no path into Solana", () => {
  it("says to bridge it to the Rome chain first, and offers that, as it did", () => {
    const out = renderToStaticMarkup(<RomeFirstActions romeName="Rome Alpha" copy={null} onBridge={noop} onMake={noop} />);
    expect(text(out)).toContain("Bridge it to Rome Alpha first, then make it bridgeable to Solana.");
    expect(out).toMatch(/<button type="button" class="sg-cta">Bridge to Rome Alpha<\/button>/);
    expect(out).not.toContain("Make it bridgeable to Solana");
  });
  it("also offers Make it bridgeable to Solana when the token already has a copy on a Rome chain", () => {
    const out = renderToStaticMarkup(<RomeFirstActions romeName="Rome Alpha" copy={{ romeNetworkId: ROME_NET, address: ROME_TOKEN }} onBridge={noop} onMake={noop} />);
    expect(out).toMatch(/<button type="button" class="sg-cta">Bridge to Rome Alpha<\/button>/);
    expect(out).toMatch(/<button type="button" class="sg-ghost[^"]*">Make it bridgeable to Solana<\/button>/);
  });
  it("names whatever Rome chain it is given, and Rome when it has no name", () => {
    expect(text(renderToStaticMarkup(<RomeFirstActions romeName="Rome" copy={{ romeNetworkId: 9, address: ROME_TOKEN }} onBridge={noop} onMake={noop} />))).toContain("Bridge it to Rome first");
  });
});

describe("how the card finds the copy and where Make it bridgeable to Solana goes", () => {
  it("looks for the copy only while the card is up and the deployment sets tokens up, by where the token was born, on the Rome chains of the list", () => {
    const card = read("BridgeCard.tsx");
    expect(card).toContain("useRomeCopy(");
    expect(card).toMatch(/useRomeCopy\(\s*toRomeFirst && foreignSpl && p\.signers !== undefined/);
    expect(card).toContain("fresh.origin ?? { network: fresh.chain.networkId, token: fresh.found.address }");
    expect(card).toContain("copyChains(p.chains, p.romeId)");
    expect(card).toContain("p.onMakeBridgeable?.(copy)");
  });
  it("opens the Add a token page on that token", () => {
    const screens = read("NewScreens.tsx");
    expect(screens).toContain("onMakeBridgeable={(c) => { setFocus(c); p.onTab(\"add\"); }}");
    expect(screens).toContain("focus, onFocusUsed: () => setFocus(null)");
  });
  it("sends the token just made bridgeable to the Bridge tab, listed at once, in place of a pasted token, into Solana from where it was born, and out only for a legacy token", () => {
    const app = read("../app/BridgeApp.tsx");
    expect(app).toContain("onSendToken={(t, romeNetworkId) => { const h = sendHandoff(t, romeNetworkId, chains); addToList(t); setPasted(null); setMint(h.mint); setAmount(\"\"); pickDirection(t.legacy === true ? \"fromRome\" : \"toRome\"); setRomeChoice(h.romeId); setRomeSide(\"solana\"); if (h.otherId !== null) setOther(h.otherId); openTab(\"bridge\"); }}");
    expect(read("AddBox.tsx")).toContain("p.onSendToken(entry, run.run.chain.networkId)");
  });
});

describe("the picker no longer sets a token up", () => {
  const picker = read("TokenPicker.tsx");
  it("has no setup card, no setup dialog and no steps read", () => {
    for (const gone of ["SetupCard", "SetupRun", "useSetupAnswer", "loadSetupSteps", "setupQueryOf", "cardOf", "readSetUpToken", "Set it up", "foreignSpl", "signers"]) expect(picker).not.toContain(gone);
  });
  it("shows a pasted new token as the card that says to bridge it to a Rome chain first, or the copy line, each with an offer for every Rome chain", () => {
    expect(picker).toContain("<FoundCard");
    expect(picker).toContain("<RomeOffer");
  });
  it("leaves nothing of step I (a first claim) in the setup's parts", () => {
    for (const f of ["../setup/SetupFlow.tsx", "../setup/model.ts", "../setup/run.ts", "../setup/api.ts"]) {
      const src = read(f);
      expect(src, f).not.toContain("Claim it on Rome");
      expect(src, f).not.toMatch(/"claim"/);
    }
  });
});
