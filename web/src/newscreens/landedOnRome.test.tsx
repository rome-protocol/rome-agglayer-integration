// @vitest-environment jsdom
// After a token's first claim lands on a Rome chain and the token has no path to Solana yet, the Claim row, the Activity row and the arriving view say where the token is (its address there comes from the API,
// never from the person) and offer "Make it bridgeable to Solana", which opens Add a token on that token.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { copyKey } from "../addtoken/useRomeCopy";
import { findRomeCopyShared, resetCopyCache } from "../addtoken/copyCache";
import type { ClaimControl } from "../claim/control";
import type { ClaimUi } from "../claim/run";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";
import { landedOnRome } from "./landed";
import { OnRomeLine } from "./OnRome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const alpha = view({ networkId: 7, name: "Rome Alpha", kind: "rome", explorerUrl: "https://rome.example" });
const beta = view({ networkId: 8, name: "Rome Beta", kind: "rome", explorerUrl: "https://beta.example" });
const sepolia = view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", bridge: { name: "AggLayer", by: "Polygon" } });
const chains = [alpha, beta, sepolia];
const ORIGIN = `0x${"7798".repeat(10)}`;
const COPY = `0x${"c0de".repeat(10)}`;
const plain = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

/** A token born on Ethereum Sepolia, sent to an EVM address on a Rome chain. */
const intoRome = (status: TransferView["status"], over: Partial<TransferView> = {}): TransferView =>
  transfer(status, { id: `in-${status}`, direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Alpha" }, token: { symbol: "LINK", decimals: 18, originNetwork: 0, address: ORIGIN }, amount: "2000000000000000000", ...over });

describe("which transfers have landed on a Rome chain with a token born elsewhere", () => {
  it("is a claimed or received transfer into a Rome chain of the list, with the token's origin named by the record", () => {
    expect(landedOnRome(intoRome("claimed"), chains)).toEqual({ chain: alpha, origin: { network: 0, token: ORIGIN }, symbol: "LINK" });
    expect(landedOnRome(intoRome("received"), chains)?.chain).toBe(alpha);
    expect(landedOnRome(intoRome("claimed", { destination: { networkId: 8, name: "Rome Beta" } }), chains)?.chain).toBe(beta);
  });
  it("is not one still on its way, one going out, one into another kind of chain, one for a Solana wallet, or one the record does not say the origin of", () => {
    expect(landedOnRome(intoRome("ready_to_claim"), chains)).toBeNull();
    expect(landedOnRome(intoRome("settled"), chains)).toBeNull();
    expect(landedOnRome(intoRome("claimed", { direction: "out" }), chains)).toBeNull();
    expect(landedOnRome(intoRome("claimed", { destination: { networkId: 0, name: "Ethereum Sepolia" } }), chains)).toBeNull();
    expect(landedOnRome(intoRome("claimed", { toSolanaWallet: true }), chains)).toBeNull();
    expect(landedOnRome(intoRome("claimed", { token: { symbol: "LINK", decimals: 18 } }), chains)).toBeNull();
    expect(landedOnRome(intoRome("claimed"), null)).toBeNull();
  });
  it("is one just claimed, whatever its status says yet (the claim was sent; the record catches up)", () => {
    expect(landedOnRome(intoRome("ready_to_claim"), chains, true)?.chain).toBe(alpha);
  });
  it("is not a token born on the Rome chain itself", () => {
    expect(landedOnRome(intoRome("claimed", { token: { symbol: "LINK", decimals: 18, originNetwork: 7, address: ORIGIN } }), chains)).toBeNull();
  });
});

describe("the line a landed token gets", () => {
  const line = (over: Partial<Parameters<typeof OnRomeLine>[0]> = {}) => renderToStaticMarkup(<OnRomeLine symbol="LINK" chain={alpha} address={COPY} onMake={() => {}} {...over} />);
  it("says the token is on the Rome chain, gives its address there short with a copy button and the explorer link, and offers Make it bridgeable to Solana", () => {
    const out = line();
    expect(plain(out)).toContain("LINK is on Rome Alpha");
    expect(plain(out)).toContain("0xc0de…c0de");
    expect(out).toContain('aria-label="Copy the LINK address on Rome Alpha"');
    expect(out).toContain(`href="https://rome.example/address/${COPY}"`);
    expect(out).toContain('aria-label="Open LINK on Rome Alpha in the explorer"');
    expect(out).toMatch(/<button type="button" class="sg-act"[^>]*>Make it bridgeable to Solana<\/button>/);
  });
  it("names whatever Rome chain it is on, and draws no explorer link for a chain with none", () => {
    expect(plain(line({ chain: beta }))).toContain("LINK is on Rome Beta");
    expect(line({ chain: { ...alpha, explorerUrl: null } })).not.toContain("/address/");
  });
  it("calls the token the token when the record names no symbol", () => {
    expect(plain(line({ symbol: null }))).toContain("Your token is on Rome Alpha");
  });
});

describe("the lookup is the API's, shared and not repeated", () => {
  beforeEach(() => resetCopyCache());
  it("asks once for rows of one token, and again when told to look afresh", async () => {
    const read = vi.fn(async () => ({ originNetwork: 0, originToken: ORIGIN, copies: [{ romeNetworkId: 7, address: COPY, state: "unchecked" as const }] }));
    const ask = (fresh = false) => findRomeCopyShared({ network: 0, token: ORIGIN }, [7], { read, fresh });
    expect(await Promise.all([ask(), ask(), ask()])).toEqual([{ romeNetworkId: 7, address: COPY }, { romeNetworkId: 7, address: COPY }, { romeNetworkId: 7, address: COPY }]);
    expect(read).toHaveBeenCalledTimes(1);
    await ask();
    expect(read).toHaveBeenCalledTimes(1);
    await ask(true);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("finds nothing for a token already set up or remapped, and does not keep an answer for a read that failed", async () => {
    const setUp = vi.fn(async () => ({ originNetwork: 0, originToken: ORIGIN, copies: [{ romeNetworkId: 7, address: COPY, state: "set_up" as const }] }));
    expect(await findRomeCopyShared({ network: 0, token: ORIGIN }, [7], { read: setUp })).toBeNull();
    resetCopyCache();
    const down = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ originNetwork: 0, originToken: ORIGIN, copies: [{ romeNetworkId: 7, address: COPY, state: null }] });
    expect(await findRomeCopyShared({ network: 0, token: ORIGIN }, [7], { read: down })).toBeNull();
    expect(await findRomeCopyShared({ network: 0, token: ORIGIN }, [7], { read: down })).toEqual({ romeNetworkId: 7, address: COPY });
  });
});

describe("the rows, mounted", () => {
  let host: HTMLElement;
  let root: Root;
  let asked: string[];
  let copies: { romeNetworkId: number; address: string; state: string | null }[];
  const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  beforeEach(() => {
    asked = [];
    copies = [{ romeNetworkId: 7, address: COPY, state: "unchecked" }];
    resetCopyCache();
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      asked.push(String(input));
      const u = new URL(String(input), "http://x");
      if (u.pathname === "/v1/rome/copy") return { ok: true, status: 200, json: async () => ({ originNetwork: 0, originToken: ORIGIN, copies }) };
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const control = (ui: Record<string, ClaimUi> = {}, over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: (id) => ui[id] ?? { kind: "idle" }, busy: false, run: vi.fn(), receive: true, evm: "0xaa", ...over });
  const mount = async (tab: "claim" | "activity", transfers: TransferView[], claims: ClaimControl | undefined, onMake: ((c: { romeNetworkId: number; address: string }) => void) | undefined) => {
    await act(async () => root.render(<NewLists tab={tab} history={{ kind: "ready", transfers, partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} onMakeBridgeable={onMake} />));
    await flush();
  };
  const text = () => (host.textContent ?? "").replace(/\s+/g, " ");
  const make = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Make it bridgeable to Solana");

  it("the Claim row, once its claim is done, says LINK is on Rome Alpha with its address from the API and a button that hands the token to Add a token", async () => {
    const onMake = vi.fn();
    const row = intoRome("ready_to_claim", { id: "c1", recipient: "0xaa" });
    await mount("claim", [row], control({ c1: { kind: "done", line: "Claim sent. Waiting for confirmation." } }), onMake);
    expect(asked).toContain(`/v1/rome/copy?originNetwork=0&originToken=${ORIGIN}`);
    expect(text()).toContain("LINK is on Rome Alpha");
    expect(text()).toContain("0xc0de…c0de");
    expect(host.querySelector(`a[href="https://rome.example/address/${COPY}"]`)).toBeTruthy();
    await act(async () => { make()!.click(); });
    expect(onMake).toHaveBeenCalledWith({ romeNetworkId: 7, address: COPY });
  });
  it("the Claim row says nothing of it before the claim is done, and asks nothing", async () => {
    await mount("claim", [intoRome("ready_to_claim", { id: "c1", recipient: "0xaa" })], control(), vi.fn());
    expect(text()).not.toContain("is on Rome Alpha");
    // Only the claim's own proof check (is it ready to sign), nothing about where the token landed.
    expect(asked.filter((u) => !/\/v1\/transfers\/c1\/claim$/.test(u))).toEqual([]);
  });
  it("the Activity row of a claimed transfer says it too, below the row and never inside its button", async () => {
    const onMake = vi.fn();
    await mount("activity", [intoRome("claimed", { id: "a1" })], undefined, onMake);
    expect(text()).toContain("LINK is on Rome Alpha");
    expect(host.querySelectorAll("button button")).toHaveLength(0);
    expect(host.querySelector("li > .sg-lrow.act")).toBeTruthy();
    await act(async () => { make()!.click(); });
    expect(onMake).toHaveBeenCalledWith({ romeNetworkId: 7, address: COPY });
  });
  it("names the Rome chain the token landed on, whichever it is", async () => {
    copies = [{ romeNetworkId: 8, address: COPY, state: "unchecked" }];
    await mount("activity", [intoRome("claimed", { id: "a1", destination: { networkId: 8, name: "Rome Beta" } })], undefined, vi.fn());
    expect(text()).toContain("LINK is on Rome Beta");
    expect(host.querySelector(`a[href="https://beta.example/address/${COPY}"]`)).toBeTruthy();
  });
  it("says nothing for a token that already has its path (set up or remapped), and nothing when the API knows no copy", async () => {
    copies = [{ romeNetworkId: 7, address: COPY, state: "set_up" }];
    await mount("activity", [intoRome("claimed", { id: "a1" })], undefined, vi.fn());
    expect(text()).not.toContain("is on Rome Alpha");
    resetCopyCache();
    copies = [];
    await mount("activity", [intoRome("claimed", { id: "a2" })], undefined, vi.fn());
    expect(text()).not.toContain("is on Rome Alpha");
  });
  it("asks nothing and shows nothing where tokens are not set up (no hand-off given)", async () => {
    await mount("activity", [intoRome("claimed", { id: "a1" })], undefined, undefined);
    expect(asked).toEqual([]);
    expect(text()).not.toContain("is on Rome Alpha");
  });
  it("asks once for rows of the same token", async () => {
    await mount("activity", [intoRome("claimed", { id: "a1" }), intoRome("claimed", { id: "a2" }), intoRome("received", { id: "a3" })], undefined, vi.fn());
    expect(asked.filter((u) => u.startsWith("/v1/rome/copy"))).toHaveLength(1);
    expect(host.querySelectorAll(".sg-onrome")).toHaveLength(3);
  });
  it("the arriving view of a claimed transfer says it as well", async () => {
    const onMake = vi.fn();
    await act(async () => root.render(<Flight state={{ id: "x", transfer: intoRome("claimed", { id: "x" }), problem: null }} chains={chains} wallets={{ evm: "0xaa", solana: null }} onMakeBridgeable={onMake} />));
    await flush();
    expect(text()).toContain("LINK is on Rome Alpha");
    await act(async () => { make()!.click(); });
    expect(onMake).toHaveBeenCalledWith({ romeNetworkId: 7, address: COPY });
  });
});

describe("the key of a lookup is the origin and the Rome chain asked", () => {
  it("is the one the bridge's card uses", () => {
    expect(copyKey({ network: 0, token: ORIGIN.toUpperCase().replace("0X", "0x") }, [7])).toBe(`0:${ORIGIN}:7`);
  });
});

describe("where the button goes", () => {
  const screens = readFileSync(join(import.meta.dirname, "NewScreens.tsx"), "utf8");
  it("opens Add a token on the Rome tab with that token picked, the hand-off the bridge card uses, and only where that tab is", () => {
    expect(screens).toContain('const makeBridgeable = romeTab ? (c: RomeCopy) => { setFocus(c); p.onTab("add"); } : undefined;');
    expect(screens).toContain("claims={p.claims} onMakeBridgeable={makeBridgeable} />");
  });
});
