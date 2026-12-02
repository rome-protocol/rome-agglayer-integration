import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../app/api";
import { transfer } from "../status/fixtures";
import { followRecord, followSettled, readsAfterLanded } from "./follow";
import { landed } from "./model";

const ready = transfer("ready_to_claim", { id: "r1" });
const claimed = transfer("claimed", { id: "r1" });

describe("when a claim or move has landed", () => {
  it("a claim has landed once the record is no longer ready to claim", () => {
    expect(landed("claim", ready)).toBe(false);
    expect(landed("claim", claimed)).toBe(true);
    expect(landed("claim", transfer("received"))).toBe(true);
  });
  it("a move has landed once nothing is left to move", () => {
    expect(landed("move", transfer("in_rome_account", { toSolanaWallet: true }))).toBe(false);
    expect(landed("move", transfer("claimed", { toSolanaWallet: true }))).toBe(false);
    expect(landed("move", transfer("received", { toSolanaWallet: true }))).toBe(true);
  });
  it("a Receive has landed once the tokens are in the wallet: not while it is ready to receive or claimed and not yet moved", () => {
    expect(landed("receive", transfer("ready_to_claim", { toSolanaWallet: true }))).toBe(false);
    expect(landed("receive", transfer("claimed", { toSolanaWallet: true }))).toBe(false);
    expect(landed("receive", transfer("received", { toSolanaWallet: true }))).toBe(true);
  });
});

describe("following a record after a claim", () => {
  it("reads it again until it has landed, then gives the record", async () => {
    const load = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(ready).mockResolvedValueOnce(claimed);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const out = await followRecord("r1", "claim", { load, sleep });
    expect(out).toBe(claimed);
    expect(load).toHaveBeenCalledTimes(3);
    expect(load).toHaveBeenCalledWith("r1");
    expect(sleep).toHaveBeenCalledTimes(2);
  });
  it("reads at once: a record the worker already moved needs no wait", async () => {
    const load = vi.fn().mockResolvedValue(claimed);
    const sleep = vi.fn();
    expect(await followRecord("r1", "claim", { load, sleep })).toBe(claimed);
    expect(sleep).not.toHaveBeenCalled();
  });
  it("keeps going through a read that failed", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(claimed);
    expect(await followRecord("r1", "claim", { load, sleep: vi.fn().mockResolvedValue(undefined) })).toBe(claimed);
  });
  it("gives up after the cap with null, and reads no more", async () => {
    const load = vi.fn().mockResolvedValue(ready);
    const sleep = vi.fn().mockResolvedValue(undefined);
    expect(await followRecord("r1", "claim", { load, sleep, every: 10_000, cap: 30_000 })).toBeNull();
    expect(load).toHaveBeenCalledTimes(4);
  });
  it("stops at once for a transfer the API does not know", async () => {
    const load = vi.fn().mockRejectedValue(new HttpError("/v1/transfers/r1", 404));
    expect(await followRecord("r1", "claim", { load, sleep: vi.fn() })).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("what the page reads again once a claim landed", () => {
  it("always the balances, and the list unless the Claim tab still shows the claimed row", () => {
    expect(readsAfterLanded("claim")).toEqual({ balances: true, list: false });
    for (const tab of ["bridge", "activity", "add"]) expect(readsAfterLanded(tab)).toEqual({ balances: true, list: true });
  });
});

describe("following a record after a split Receive's move failed", () => {
  const recording = { ...ready, recording: true };
  it("reads again until the record leaves ready_to_claim, telling the page each time the state changes (and only then)", async () => {
    const load = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(ready).mockResolvedValueOnce(recording).mockResolvedValueOnce(recording).mockResolvedValueOnce(claimed);
    const changed = vi.fn();
    const out = await followSettled("r1", { load, sleep: vi.fn().mockResolvedValue(undefined), changed });
    expect(out).toBe(claimed);
    expect(load).toHaveBeenCalledTimes(5);
    expect(changed.mock.calls.map((c) => c[0])).toEqual([ready, recording, claimed]);
  });
  it("is bounded: gives up with null after the cap and reads no more", async () => {
    const load = vi.fn().mockResolvedValue(recording);
    expect(await followSettled("r1", { load, sleep: vi.fn().mockResolvedValue(undefined), changed: vi.fn(), every: 10_000, cap: 30_000 })).toBeNull();
    expect(load).toHaveBeenCalledTimes(4);
  });
  it("keeps going through a failed read and stops at once for a transfer the API does not know", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(claimed);
    expect(await followSettled("r1", { load, sleep: vi.fn().mockResolvedValue(undefined), changed: vi.fn() })).toBe(claimed);
    const gone = vi.fn().mockRejectedValue(new HttpError("/v1/transfers/r1", 404));
    expect(await followSettled("r1", { load: gone, sleep: vi.fn(), changed: vi.fn() })).toBeNull();
    expect(gone).toHaveBeenCalledTimes(1);
  });
});
