// One word for a finished transfer (XX): whichever way it finished (an EVM claim, a Solana claim, a delivery with no claim, a Solana claim the record has not caught up to), every screen says Arrived. Claim stays the action (KK).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView } from "../app/api";
import { alreadyLine, SAY, sentWord } from "../claim/model";
import { flightSteps, flightTitle } from "../newscreens/model";
import { NewLists } from "../newscreens/Lists";
import { listed, transfer } from "./fixtures";
import { ARRIVED, isTerminal, statusWord } from "./model";

const chains: ChainView[] = [
  { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const intoSolana = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true };
const intoEvm = { direction: "in" as const, source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" } };
const FINISHED = {
  "an EVM claim (claimed)": transfer("claimed", intoEvm),
  "a delivery with no claim (received)": transfer("received", intoEvm),
  "a Solana claim (received)": transfer("received", intoSolana),
  "a Solana claim the record has not caught up to (recording)": transfer("claimed", { ...intoSolana, recording: true }),
};

describe("every finished transfer says Arrived", () => {
  for (const [how, t] of Object.entries(FINISHED)) {
    it(`${how}: the status word, the page title and the last step`, () => {
      expect(statusWord(t)).toBe("Arrived");
      expect(flightTitle(t, null)).toBe("Arrived.");
      expect(flightSteps(t, chains).map((s) => s.label).at(-1)).toBe("Arrived");
    });
    it(`${how}: Activity shows it in the good tone, with the word on no other`, () => {
      const html = renderToStaticMarkup(<NewLists tab="activity" history={{ kind: "ready", transfers: [t], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} />);
      expect(html).toMatch(/class="sg-status good"[^>]*>Arrived</);
      expect(html).not.toMatch(/Claimed|Received|In your wallet/);
    });
  }
  it("the Claim tab files a finished Solana claim under Arrived, not In your wallet", () => {
    const history = { kind: "ready" as const, transfers: [FINISHED["a Solana claim the record has not caught up to (recording)"]], partial: false };
    const html = renderToStaticMarkup(<NewLists tab="claim" history={history} chains={chains} open activeId={null} onOpen={() => {}} />);
    expect(html).toContain('aria-label="Arrived"');
    expect(html).not.toContain("In your wallet");
  });
  it("a claim signed here that the record does not show yet reads Arrived in Activity, for an EVM and a Solana claim", () => {
    const waiting = { kind: "done", track: "waiting" } as const;
    expect(sentWord(transfer("ready_to_claim", intoEvm), waiting)).toBe(ARRIVED);
    expect(sentWord(transfer("ready_to_claim", intoSolana), waiting)).toBe(ARRIVED);
  });
  it("the done lines of a click say Arrived, with the chain for an EVM claim", () => {
    expect(SAY.claimedOn("Ethereum Sepolia")).toBe("Arrived on Ethereum Sepolia.");
    for (const line of [SAY.received, SAY.complete, SAY.recording, SAY.moved]) expect(line).toBe("Arrived.");
    expect(alreadyLine(transfer("ready_to_claim", intoEvm))).toBe("Already arrived on Ethereum Sepolia.");
  });
});

describe("a transfer that is not finished keeps its own words", () => {
  it("still says where the tokens are, and what the person does next", () => {
    expect(statusWord(transfer("ready_to_claim", intoSolana))).toBe("Ready to claim");
    expect(statusWord(transfer("claimed", intoSolana))).toBe("Ready to move");
    expect(statusWord(transfer("in_rome_account", intoSolana))).toBe("Ready to move");
    expect(statusWord(transfer("sent"))).toBe("Sent");
    expect(statusWord(transfer("settled"))).toBe("Confirmed");
    expect(statusWord(transfer("ready_to_claim", { stopped: { reason: "stopped", url: null } }))).toBe("Paused");
    expect(statusWord(transfer("settled", { needsAttention: true }))).toBe("Needs a look");
    expect(flightTitle(transfer("ready_to_claim", intoEvm), "claim")).toBe("Ready to claim.");
    expect(flightTitle(transfer("claimed", intoSolana), "move")).toBe("Ready to move.");
    // A Solana claim whose move is still to do is claimed to the Rome account: where the tokens are, never Arrived.
    expect(alreadyLine(transfer("claimed", intoSolana))).toBe("Ready to move.");
    expect(alreadyLine(transfer("claimed", intoEvm))).toBe("Already arrived on Ethereum Sepolia.");
  });
  it("the Claim button stays the action word, and Arrived is no button", () => {
    const html = renderToStaticMarkup(<NewLists tab="claim" history={listed(["ready_to_claim"], intoEvm)} chains={chains} open activeId={null} onOpen={() => {}} />);
    expect(html).not.toContain("Arrived");
  });
});

describe("no finished-state word is left in the page's source", () => {
  const SRC = join(import.meta.dirname, "..");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const sources = walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|fixtures/.test(f));
  const code = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  // Where tokens are, not a finished state: a Solana claim's tokens in the Rome account, and the Update rows' wallet prompt.
  const WHERE = [/is claimed to your Rome account, not yet in your wallet/, /status === "now" \? "In your wallet"/];
  it("no string says Claimed, Received or In your wallet for a finished transfer", () => {
    const found: string[] = [];
    for (const f of sources) {
      code(readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
        if (WHERE.some((w) => w.test(line))) return;
        if (/["`'](Claimed|Received|In your wallet|Moved to your wallet|Complete)[.\s"`'$]|["`']Claimed on |["`']Already claimed|Claimed\./.test(line)) found.push(`${f.slice(SRC.length)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(found).toEqual([]);
  });
});

// Claim, never Receive; Arrived; no internal stage and no "Rome is doing X" as a user state.
describe("the retired strings are gone from the page's source", () => {
  const SRC = join(import.meta.dirname, "..");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const sources = walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|fixtures/.test(f));
  const code = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  it("has no You receive, Amount you receive, Received on, Already claimed on, Rome account is being prepared or could not be prepared", () => {
    const found: string[] = [];
    for (const f of sources) {
      code(readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
        if (/You receive|Amount you receive|Received on|Already claimed|account is being prepared|account could not be prepared/.test(line)) found.push(`${f.slice(SRC.length)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(found).toEqual([]);
  });
});

// a transfer the worker claimed (the API marked it autoClaim) is claimed or received by the time it finishes, and it says Arrived like any other.
describe("a transfer the worker auto-claimed reads Arrived", () => {
  it("is Arrived in its status word whichever way the record shows it finished, and is not marked as waiting", () => {
    for (const status of ["claimed", "received"] as const) {
      const t = transfer(status, { ...intoSolana, toSolanaWallet: false, autoClaim: true });
      expect(statusWord(t), status).toBe("Arrived");
      expect(isTerminal(t), status).toBe(true);
    }
  });
  it("keeps its own word before the claim: Confirmed, not Arrived", () => {
    expect(statusWord(transfer("settled", { ...intoSolana, toSolanaWallet: false, autoClaim: true }))).toBe("Confirmed");
  });
});
