import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { loadSwitches, type ChainView, type Switches } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { agentAccessOn } from "../app/tabUrl";
import { NewScreens } from "./NewScreens";
import { BUILDERS_URL, PageFoot } from "./PageFoot";

// "For builders" (the footer link to the public docs page "Building on Solgate"): there only while /v1/switches says agentAccess is true, after the three links that are always there, opening like the app's other outside links.
const answer = (body: unknown) => (async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
const chains: ChainView[] = [
  { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null },
];
const noop = () => {};
const noTokens = (): never[] => [];
const screens = (switches: Switches): ScreenProps => ({
  tab: "bridge", chains, tokens: noTokens(), loadFailed: false, bridge: { kind: "ready", switches }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: null, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
});
const OFF_FOOT = '<footer class="sg-pagefoot"><a href="/how-it-works">How it works</a><a href="/terms">Terms of Use</a><a href="/risk">Risk Notice</a></footer>';
const foot = (html: string): string => html.match(/<footer class="sg-pagefoot">[\s\S]*?<\/footer>/)?.[0] ?? "";

describe("the agentAccess switch", () => {
  it("is read from GET /v1/switches only when it says true", async () => {
    expect((await loadSwitches(answer({ outbound: true, inbound: true, agentAccess: true }))).agentAccess).toBe(true);
    for (const v of [false, "true", 1, null]) expect((await loadSwitches(answer({ outbound: true, inbound: true, agentAccess: v }))).agentAccess, String(v)).toBeUndefined();
    expect((await loadSwitches(answer({ outbound: true, inbound: true }))).agentAccess).toBeUndefined();
  });
  it("counts as on only when the switches are read and say true", () => {
    expect(agentAccessOn({ kind: "ready", switches: { outbound: true, inbound: true, agentAccess: true } })).toBe(true);
    expect(agentAccessOn({ kind: "ready", switches: { outbound: true, inbound: true } })).toBe(false);
    expect(agentAccessOn({ kind: "loading" })).toBe(false);
    expect(agentAccessOn({ kind: "failed" })).toBe(false);
  });
});

describe("the footer's For builders link", () => {
  it("points to Building on Solgate on the public docs and opens like the app's other outside links", () => {
    expect(BUILDERS_URL).toBe("https://docs.rome.builders/apps-on-rome/solgate/builders");
    const out = renderToStaticMarkup(<PageFoot builders />);
    expect(out).toContain(`<a href="${BUILDERS_URL}" target="_blank" rel="noopener noreferrer">For builders<span aria-hidden="true"> ↗</span></a>`);
  });
  it("comes after the links that are always there, and the guide's own page leaves out only its own link", () => {
    expect(renderToStaticMarkup(<PageFoot builders />)).toMatch(/How it works<\/a><a href="\/terms">Terms of Use<\/a><a href="\/risk">Risk Notice<\/a><a href="https:\/\/docs\.rome\.builders[^"]*" target="_blank" rel="noopener noreferrer">For builders/);
    const guide = renderToStaticMarkup(<PageFoot onGuide builders />);
    expect(guide).not.toContain("/how-it-works");
    expect(guide).toContain("For builders");
  });
  it("is not there without the switch: the footer is the three links it always was", () => {
    expect(renderToStaticMarkup(<PageFoot />)).toBe(OFF_FOOT);
    expect(renderToStaticMarkup(<PageFoot builders={false} />)).toBe(OFF_FOOT);
  });
  it("is on every screen of the app with the switch on, and on none with it off or unset", () => {
    for (const tab of ["bridge", "claim", "activity", "add"] as const) {
      const on = foot(renderToStaticMarkup(<NewScreens {...screens({ outbound: true, inbound: true, agentAccess: true })} tab={tab} />));
      expect(on, tab).toContain(`href="${BUILDERS_URL}"`);
      expect(on, tab).toContain("For builders");
      expect(foot(renderToStaticMarkup(<NewScreens {...screens({ outbound: true, inbound: true })} tab={tab} />)), tab).toBe(OFF_FOOT);
      const loading = { ...screens({ outbound: true, inbound: true }), bridge: { kind: "loading" } as const };
      expect(foot(renderToStaticMarkup(<NewScreens {...loading} tab={tab} />)), tab).toBe(OFF_FOOT);
    }
  });
});
