// who began a setup ("Set up by a user") and the registry's list of removed logos.
import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { parseRemovedLogos, removedLogoOf } from "../src/api/requester.js";
import { provenanceOf } from "../src/api/verified.js";
import { REGISTRY_AGGLAYER, fakeRegistry } from "./api-helpers.js";
import { OWNER, chainWith, setupRequester, tok } from "./requester-helpers.js";
import { EVM_WALLET, SOLANA_ROME_ADDRESS } from "./routes-helpers.js";

type Listed = { symbol: string; provenance?: string; verified?: boolean; adapter?: string };
const T1 = tok(1);
const asked = async (c: ReturnType<typeof chainWith>, o: Parameters<typeof setupRequester>[1] = {}) => {
  const api = setupRequester(c, o);
  await api.warm();
  return (await api.get("/v1/tokens")).body.tokens as Listed[];
};
const of = (tokens: Listed[], t = T1) => tokens.find((x) => x.symbol === t.symbol)!;

describe('"Set up by a user"', () => {
  it("is given to a token whose setup a requester began, read from the factory's Begun event: its caller is not the factory's owner", async () => {
    expect(of(await asked(chainWith([T1], [{ block: 100, tok: T1, caller: EVM_WALLET }]))).provenance).toBe("Set up by a user");
    // A Solana wallet's requester is its Rome address: the same.
    expect(of(await asked(chainWith([T1], [{ block: 100, tok: T1, caller: SOLANA_ROME_ADDRESS }]))).provenance).toBe("Set up by a user");
  });

  it("is not given to a token Rome's owner set up (ownerBegin), compared without case", async () => {
    const tokens = await asked(chainWith([T1], [{ block: 100, tok: T1, caller: getAddress(OWNER) }]));
    expect(of(tokens).provenance).toBeUndefined();
    expect("provenance" in of(tokens)).toBe(false);
  });

  it("compares the caller with the owner at the Begun event's own position, by the OwnershipTransferred history", async () => {
    const NEXT = "0x00000000000000000000000000000000000000a1" as const;
    const [t2, t3, t4] = [tok(2), tok(3), tok(4)];
    const c = chainWith([T1, t2, t3, t4], [
      { block: 100, tok: T1, caller: OWNER },   // the owner then: Rome's
      { block: 300, tok: t2, caller: OWNER },   // the former owner, after it handed over: a user's
      { block: 50, tok: t3, caller: NEXT },     // a wallet that only later became the owner: a user's then
      { block: 250, tok: t4, caller: NEXT },    // the new owner: Rome's
    ], { owner: NEXT, transfers: [{ block: 200, previous: OWNER, next: NEXT }] });
    const tokens = await asked(c);
    expect([T1, t2, t3, t4].map((t) => of(tokens, t).provenance)).toEqual([undefined, "Set up by a user", "Set up by a user", undefined]);
  });

  it("orders two events of one block by their index in it", async () => {
    const NEXT = "0x00000000000000000000000000000000000000a1" as const;
    const [t2, t3] = [tok(2), tok(3)];
    const c = chainWith([T1, t2, t3], [{ block: 200, index: 5, tok: t2, caller: OWNER }, { block: 200, index: 2, tok: t3, caller: OWNER }, { block: 100, tok: T1, caller: OWNER }], { owner: NEXT, transfers: [{ block: 200, index: 3, previous: OWNER, next: NEXT }] });
    const tokens = await asked(c);
    // t3 began (index 2) before the transfer (index 3): Rome's. t2 began after it (index 5): the owner then was NEXT, so OWNER's begin is a user's.
    expect([T1, t3, t2].map((t) => of(tokens, t).provenance)).toEqual([undefined, undefined, "Set up by a user"]);
  });

  it("names nobody while the ownership history is incomplete: a failed ownership read, or a node that gives no position, leaves no label and the next good refresh brings it", async () => {
    const NEXT = "0x00000000000000000000000000000000000000a1" as const;
    const c = chainWith([T1, tok(2)], [{ block: 100, tok: T1, caller: OWNER }, { block: 300, tok: tok(2), caller: EVM_WALLET }], { owner: NEXT, transfers: [{ block: 200, previous: OWNER, next: NEXT }], failEvent: "OwnershipTransferred" });
    const api = setupRequester(c);
    await api.api.routes.refresh();
    // The Begun events were read and saved, the ownership events were refused: nothing is labelled (the first would read as a user's against the owner now).
    await api.api.refresh().catch(() => undefined);
    const labels = async () => ((await api.get("/v1/tokens")).body.tokens as Listed[]).map((t) => t.provenance);
    expect((await labels()).filter(Boolean)).toEqual([]);
    c.failEvent = undefined;
    c.noPositions = true;
    await api.api.refresh().catch(() => undefined);
    expect((await labels()).filter(Boolean)).toEqual([]);
    const before = c.logCalls;
    c.noPositions = false;
    await api.api.refresh();
    expect(c.logCalls).toBeGreaterThan(before);
    const tokens = (await api.get("/v1/tokens")).body.tokens as Listed[];
    expect([T1, tok(2)].map((t) => of(tokens, t).provenance)).toEqual([undefined, "Set up by a user"]);
  });

  it("gives no label while the ownership read is still in flight after the Begun events were saved, and the right one once it finishes", async () => {
    const NEXT = "0x00000000000000000000000000000000000000a1" as const;
    let release = () => {};
    const c = chainWith([T1, tok(2)], [{ block: 100, tok: T1, caller: OWNER }, { block: 300, tok: tok(2), caller: EVM_WALLET }], { owner: NEXT, transfers: [{ block: 200, previous: OWNER, next: NEXT }], ownershipGate: new Promise<void>((r) => { release = r; }) });
    const api = setupRequester(c);
    await api.api.routes.refresh();
    const run = api.api.refresh();
    // The Begun events are saved, the ownership read is held: against the owner now, the first begin by OWNER would read as a user's.
    for (let i = 0; i < 100 && c.ownershipReads === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(c.ownershipReads).toBeGreaterThan(0);
    expect(((await api.get("/v1/tokens")).body.tokens as Listed[]).filter((t) => t.provenance)).toEqual([]);
    release();
    await run;
    const tokens = (await api.get("/v1/tokens")).body.tokens as Listed[];
    expect([T1, tok(2)].map((t) => of(tokens, t).provenance)).toEqual([undefined, "Set up by a user"]);
  });

  it("treats a Begun event with no position as a failed read that does not move the cursor: it is read again, with its position, by the next run", async () => {
    const c = chainWith([T1], [{ block: 100, tok: T1, caller: EVM_WALLET }], { noPositions: true });
    const api = setupRequester(c);
    await api.api.routes.refresh();
    await expect(api.api.refresh()).rejects.toThrow();
    expect(((await api.get("/v1/tokens")).body.tokens as Listed[]).filter((t) => t.provenance)).toEqual([]);
    c.noPositions = false;
    await api.api.refresh();
    expect(of((await api.get("/v1/tokens")).body.tokens as Listed[]).provenance).toBe("Set up by a user");
  });

  it("follows a chain of transfers, and uses the owner now when there was none", async () => {
    const B = "0x00000000000000000000000000000000000000b1" as const;
    const C = "0x00000000000000000000000000000000000000c3" as const;
    const [t2, t3] = [tok(2), tok(3)];
    const c = chainWith([T1, t2, t3], [{ block: 100, tok: T1, caller: OWNER }, { block: 250, tok: t2, caller: B }, { block: 350, tok: t3, caller: B }], { owner: C, transfers: [{ block: 200, previous: OWNER, next: B }, { block: 300, previous: B, next: C }] });
    const tokens = await asked(c);
    expect([T1, t2, t3].map((t) => of(tokens, t).provenance)).toEqual([undefined, undefined, "Set up by a user"]);
    expect(of(await asked(chainWith([T1], [{ block: 100, tok: T1, caller: OWNER }])), T1).provenance).toBeUndefined();
  });

  it("says nothing for a verified token, whoever began it", async () => {
    const registry = fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin }] } });
    const t = of(await asked(chainWith([T1], [{ block: 100, tok: T1, caller: EVM_WALLET }]), { registry }));
    expect(t).toMatchObject({ verified: true });
    expect(t.provenance).toBeUndefined();
  });

  it("says nothing when no Begun event names the setup, or when the owner cannot be read: never call a Rome setup a user's", async () => {
    expect(of(await asked(chainWith([T1], []))).provenance).toBeUndefined();
    const c = chainWith([T1], [{ block: 100, tok: T1, caller: EVM_WALLET }]);
    const api = setupRequester(c);
    await api.api.routes.refresh();
    // The owner read fails (the factory does not answer the owner call) on the refresh: the copy has no owner.
    c.factoryDown = true;
    await api.api.refresh().catch(() => undefined);
    c.factoryDown = false;
    expect(((await api.get("/v1/tokens")).body.tokens as { symbol: string; provenance?: string }[]).filter((t) => t.provenance === "Set up by a user")).toEqual([]);
  });

  it("is not given with the switch off, and a mint added through the page still reads Added by a user", () => {
    expect(provenanceOf({ addedBy: "user" })).toBe("Added by a user");
    expect(provenanceOf({ addedBy: "rome", adapter: "0xb" })).toBeUndefined();
    expect(provenanceOf({ addedBy: "rome", adapter: "0xb" }, { caller: EVM_WALLET, owner: null })).toBeUndefined();
    expect(provenanceOf({ addedBy: "rome", adapter: "0xb" }, { caller: EVM_WALLET, owner: OWNER })).toBe("Set up by a user");
    expect(provenanceOf({ addedBy: "rome", adapter: "0xb" }, { caller: OWNER, owner: OWNER })).toBeUndefined();
    expect(provenanceOf({ addedBy: "rome" }, { caller: EVM_WALLET, owner: OWNER })).toBeUndefined();
  });

  it("is read by the background refresh: a request never reads the events", async () => {
    const c = chainWith([T1], [{ block: 100, tok: T1, caller: EVM_WALLET }]);
    const api = setupRequester(c);
    await api.warm();
    const after = [c.logCalls, c.blockCalls];
    await api.get("/v1/tokens");
    await api.get("/v1/tokens");
    expect([c.logCalls, c.blockCalls]).toEqual(after);
  });
});

describe("the list of removed logos in the registry's record", () => {
  const A = "0x00000000000000000000000000000000000000D1";
  const O = "0x00000000000000000000000000000000000000E1";
  it("names a token by its adapter, or by its home chain and address; the adapter's case is folded", () => {
    expect(parseRemovedLogos([{ adapter: A }, { originNetwork: 0, originToken: O }])).toEqual([{ adapter: A.toLowerCase() }, { originNetwork: 0, originToken: O.toLowerCase() }]);
  });
  it("is empty when the record has no such field, and skips what is malformed instead of failing", () => {
    for (const field of [undefined, null, "nope", {}, 7]) expect(parseRemovedLogos(field)).toEqual([]);
    expect(parseRemovedLogos([null, 4, "x", [], {}, { adapter: "0x12" }, { adapter: A, originNetwork: 0, originToken: O }, { originNetwork: -1, originToken: O }, { originNetwork: 0, originToken: "nope" }, { adapter: 5 }, { adapter: A }])).toEqual([{ adapter: A.toLowerCase() }]);
  });
  it("matches an adapter by its own entry, or by its token's", () => {
    const list = parseRemovedLogos([{ adapter: A }, { originNetwork: 0, originToken: O }]);
    expect(removedLogoOf(list, { adapter: A })).toBe(true);
    expect(removedLogoOf(list, { adapter: "0x00000000000000000000000000000000000000d9", network: 0, token: O.toLowerCase() as `0x${string}` })).toBe(true);
    expect(removedLogoOf(list, { adapter: "0x00000000000000000000000000000000000000d9", network: 1, token: O.toLowerCase() as `0x${string}` })).toBe(false);
    expect(removedLogoOf(list, { adapter: "0x00000000000000000000000000000000000000d9" })).toBe(false);
    expect(removedLogoOf([], { adapter: A })).toBe(false);
  });
});
