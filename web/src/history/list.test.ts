import { describe, expect, it, vi } from "vitest";
import type { TransferStatus, TransferView } from "../app/api";
import { HISTORY_LIMIT, keepSigned, loadHistory, mergeNewest, type HistoryState } from "./list";

const t = (id: string, createdAt: string, status: TransferStatus = "sent"): TransferView => ({ id, status, createdAt });
const EVM = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const SOL = "So11111111111111111111111111111111111111112";

describe("merging two wallets' transfers", () => {
  it("lists them newest first", () => {
    const evm = [t("e2", "2026-10-30T09:00:00Z"), t("e1", "2026-10-30T07:00:00Z")];
    const sol = [t("s2", "2026-10-30T08:00:00Z"), t("s1", "2026-10-29T08:00:00Z")];
    expect(mergeNewest([evm, sol]).map((x) => x.id)).toEqual(["e2", "s2", "e1", "s1"]);
  });
  it("lists a transfer once when both wallets hold it", () => {
    const a = t("x", "2026-10-30T09:00:00Z");
    expect(mergeNewest([[a], [{ ...a }]]).map((x) => x.id)).toEqual(["x"]);
  });
  it("keeps the newest 20 of the merge", () => {
    const many = Array.from({ length: 20 }, (_, i) => t(`a${i}`, `2026-10-30T08:${String(i).padStart(2, "0")}:00Z`));
    const more = Array.from({ length: 20 }, (_, i) => t(`b${i}`, `2026-10-29T08:${String(i).padStart(2, "0")}:00Z`));
    const out = mergeNewest([many, more]);
    expect(out).toHaveLength(HISTORY_LIMIT);
    expect(out.every((x) => x.id.startsWith("a"))).toBe(true);
  });
  it("puts a row with no time last", () => {
    expect(mergeNewest([[{ id: "n", status: "sent" }, t("d", "2026-10-30T09:00:00Z")]]).map((x) => x.id)).toEqual(["d", "n"]);
  });
});

describe("loading the connected wallets", () => {
  it("asks once per connected address, 20 each, and merges", async () => {
    const load = vi.fn(async (wallet: string) => (wallet === EVM ? [t("e", "2026-10-30T09:00:00Z")] : [t("s", "2026-10-30T10:00:00Z")]));
    const out = await loadHistory({ evm: EVM, solana: SOL }, load);
    expect(load.mock.calls).toEqual([[EVM, 20], [SOL, 20]]);
    expect(out).toEqual({ kind: "ready", transfers: [t("s", "2026-10-30T10:00:00Z"), t("e", "2026-10-30T09:00:00Z")], partial: false, ended: true });
  });
  it("keeps both wallets' whole first pages, so Show more leaves no gap", async () => {
    const page = (p: string, day: string) => Array.from({ length: 20 }, (_, i) => t(`${p}${i}`, `2026-10-${day}T08:${String(i).padStart(2, "0")}:00Z`));
    const load = vi.fn(async (wallet: string) => ({ items: wallet === EVM ? page("e", "30") : page("s", "29"), next: `c-${wallet === EVM ? "e" : "s"}` }));
    const out = await loadHistory({ evm: EVM, solana: SOL }, load);
    expect(out.kind === "ready" && out.transfers).toHaveLength(40);
    expect(out.kind === "ready" && out.next).toEqual({ [EVM]: "c-e", [SOL]: "c-s" });
  });
  it("asks for the one address when only one wallet is in", async () => {
    const load = vi.fn(async () => []);
    await loadHistory({ evm: null, solana: SOL }, load);
    expect(load.mock.calls).toEqual([[SOL, 20]]);
  });
  it("asks nothing with no wallet", async () => {
    const load = vi.fn(async () => []);
    expect(await loadHistory({ evm: null, solana: null }, load)).toEqual({ kind: "none" });
    expect(load).not.toHaveBeenCalled();
  });
  it("shows what one wallet answered when the other fails, and says so", async () => {
    const load = async (w: string) => { if (w === SOL) throw new Error("down"); return [t("e", "2026-10-30T09:00:00Z")]; };
    expect(await loadHistory({ evm: EVM, solana: SOL }, load)).toEqual({ kind: "ready", transfers: [t("e", "2026-10-30T09:00:00Z")], partial: true });
  });
  it("fails when every request fails", async () => {
    const load = async () => { throw new Error("down"); };
    expect(await loadHistory({ evm: EVM, solana: SOL }, load)).toEqual({ kind: "failed" });
  });
});

describe("the Claim tab's list", () => {
  it("asks the API for the claimable transfers of every connected wallet, not for the Activity page", async () => {
    const seen: string[] = [];
    const fetchMock = vi.fn(async (url: string) => { seen.push(url); return new Response(JSON.stringify({ transfers: [t("c", "2026-10-30T09:00:00Z", "ready_to_claim")] })); });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const out = await loadHistory({ evm: EVM, solana: SOL }, undefined, "claimable");
      expect(seen.sort()).toEqual([`/v1/transfers?wallet=${EVM}&limit=20&status=claimable`, `/v1/transfers?wallet=${SOL}&limit=20&status=claimable`]);
      expect(out).toMatchObject({ kind: "ready", partial: false });
      expect(out.kind === "ready" && out.transfers.map((x) => x.id)).toEqual(["c"]);
    } finally { vi.unstubAllGlobals(); }
  });
  it("leaves the status out for the Activity tab", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { seen.push(url); return new Response(JSON.stringify({ transfers: [] })); }));
    try {
      await loadHistory({ evm: EVM, solana: null });
      expect(seen).toEqual([`/v1/transfers?wallet=${EVM}&limit=20`]);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("the Claim tab's list while it stays open", () => {
  const ready = (...rows: TransferView[]): HistoryState => ({ kind: "ready", transfers: rows, partial: false });
  const a = t("a", "2026-10-30T09:00:00Z", "ready_to_claim");
  const b = t("b", "2026-10-30T08:00:00Z", "ready_to_claim");
  const ids = (h: HistoryState): string[] => (h.kind === "ready" ? h.transfers.map((x) => x.id) : []);
  it("keeps a row whose claim was signed here after a later read no longer lists it", () => {
    expect(ids(keepSigned(ready(b), [a, b], (id) => id === "a"))).toEqual(["a", "b"]);
  });
  it("drops a row that was not signed here, and keeps nothing twice", () => {
    expect(ids(keepSigned(ready(b), [a, b], () => false))).toEqual(["b"]);
    expect(ids(keepSigned(ready(a, b), [a, b], () => true))).toEqual(["a", "b"]);
  });
  it("adds nothing to a list that is loading, failed or absent", () => {
    for (const s of [{ kind: "loading" }, { kind: "failed" }, { kind: "none" }] as HistoryState[]) expect(keepSigned(s, [a], () => true)).toBe(s);
  });
});
