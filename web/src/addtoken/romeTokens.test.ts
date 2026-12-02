import { describe, expect, it, vi } from "vitest";
import { createRomeListLoader, findRomeCopy, loadRomeCopies, loadRomeTokens, mergePages, type RomeCopyAnswer, type RomeListToken, type RomeTokenPage } from "./romeTokens";

const tok = (n: number, over: Partial<RomeListToken> = {}): RomeListToken => ({
  romeNetworkId: 7, originNetwork: 0, originToken: `0x${n.toString(16).padStart(40, "0")}`, address: `0x${(n + 1000).toString(16).padStart(40, "0")}`, name: `Token ${n}`, symbol: `T${n}`, decimals: 6, state: "eligible", ...over,
});
const page = (tokens: RomeListToken[], over: Partial<RomeTokenPage> = {}): RomeTokenPage => ({ romeNetworkId: 7, tokens, next: null, ready: true, indexedTo: 100, updatedAt: "2026-11-04T12:00:00.000Z", stale: false, ...over });
const later = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const json = (status: number, body: unknown) => vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });

describe("the paged list of tokens on a Rome chain (GET /v1/rome/tokens)", () => {
  it("asks for the Rome chain by its network id, with the page size and the cursor the last page gave", async () => {
    const f = json(200, page([tok(1)]));
    expect(await loadRomeTokens({ network: 7 }, f)).toEqual(page([tok(1)]));
    expect(f.mock.calls[0]![0]).toBe("/v1/rome/tokens?network=7&limit=50");
    await loadRomeTokens({ network: 12, cursor: "abc_-", limit: 100 }, f);
    expect(f.mock.calls[1]![0]).toBe("/v1/rome/tokens?network=12&limit=100&cursor=abc_-");
  });
  it("asks for a search with the words typed, trimmed, after the cursor; no words is the plain list", async () => {
    const f = json(200, page([tok(1)]));
    await loadRomeTokens({ network: 7, query: "  chain link " }, f);
    expect(f.mock.calls[0]![0]).toBe("/v1/rome/tokens?network=7&limit=50&q=chain+link");
    await loadRomeTokens({ network: 7, cursor: "c1", query: "0xAB" }, f);
    expect(f.mock.calls[1]![0]).toBe("/v1/rome/tokens?network=7&limit=50&cursor=c1&q=0xAB");
    await loadRomeTokens({ network: 7, query: "   " }, f);
    expect(f.mock.calls[2]![0]).toBe("/v1/rome/tokens?network=7&limit=50");
  });
  it("keeps what the API says: whether the list is ready, the next cursor and each token's state", async () => {
    const got = await loadRomeTokens({ network: 7 }, json(200, page([tok(1), tok(2, { state: "pending" })], { next: "n1", ready: false })));
    expect(got.ready).toBe(false);
    expect(got.next).toBe("n1");
    expect(got.tokens.map((t) => t.state)).toEqual(["eligible", "pending"]);
  });
  it("throws for an error answer, a body that is not a page, or no answer", async () => {
    await expect(loadRomeTokens({ network: 7 }, json(404, { error: "not_found" }))).rejects.toThrow();
    await expect(loadRomeTokens({ network: 7 }, json(200, { tokens: "x" }))).rejects.toThrow();
    await expect(loadRomeTokens({ network: 7 }, json(200, { ...page([]), ready: "yes" }))).rejects.toThrow();
    await expect(loadRomeTokens({ network: 7 }, vi.fn().mockRejectedValue(new Error("down")))).rejects.toThrow();
  });
  it("leaves out a row that is not a token (no address, no symbol), never the whole page", async () => {
    const bad = { ...tok(3), address: undefined };
    expect((await loadRomeTokens({ network: 7 }, json(200, page([tok(1), bad as never])))).tokens).toHaveLength(1);
  });
  it("adds a page after the last and never lists a token twice", () => {
    expect(mergePages([tok(1), tok(2)], [tok(2), tok(3)]).map((t) => t.symbol)).toEqual(["T1", "T2", "T3"]);
  });
});

describe("the Rome copy of a token born elsewhere (GET /v1/rome/copy)", () => {
  const ORIGIN = tok(5).originToken;
  const answer = (copies: RomeCopyAnswer["copies"]): RomeCopyAnswer => ({ originNetwork: 0, originToken: ORIGIN, copies });
  it("asks the API where the token born at that address on that network has its copy, one request, whatever the case of the address", async () => {
    const f = json(200, { ...answer([{ romeNetworkId: 7, address: tok(5).address, state: "eligible" }]), stale: false });
    expect(await loadRomeCopies({ network: 0, token: ORIGIN.toUpperCase().replace("0X", "0x") }, f)).toEqual(answer([{ romeNetworkId: 7, address: tok(5).address, state: "eligible" }]));
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe(`/v1/rome/copy?originNetwork=0&originToken=${ORIGIN.toUpperCase().replace("0X", "0x")}`);
  });
  it("keeps a copy the index has not confirmed (no state), leaves out a row that is not a copy, and throws for an answer that is not one", async () => {
    const got = await loadRomeCopies({ network: 0, token: ORIGIN }, json(200, answer([{ romeNetworkId: 7, address: tok(5).address, state: null }, { romeNetworkId: 8, address: "0x12", state: null }, { romeNetworkId: 9, address: tok(6).address, state: "bogus" as never }])));
    expect(got.copies).toEqual([{ romeNetworkId: 7, address: tok(5).address, state: null }]);
    await expect(loadRomeCopies({ network: 0, token: ORIGIN }, json(200, { copies: "x" }))).rejects.toThrow();
    await expect(loadRomeCopies({ network: 0, token: ORIGIN }, json(429, { error: "rate_limited" }))).rejects.toThrow();
    await expect(loadRomeCopies({ network: 0, token: ORIGIN }, vi.fn().mockRejectedValue(new Error("down")))).rejects.toThrow();
  });
});

describe("finding a token's copy on a Rome chain by where it was born", () => {
  const origin = { network: 0, token: tok(5).originToken };
  const copy = (romeNetworkId: number, state: RomeCopyAnswer["copies"][number]["state"] = "eligible") => ({ romeNetworkId, address: tok(5, { romeNetworkId }).address, state });
  const reply = (copies: RomeCopyAnswer["copies"]) => vi.fn(async (): Promise<RomeCopyAnswer> => ({ originNetwork: 0, originToken: origin.token, copies }));
  it("is one read of the API, however long the list of tokens on the chain is, and says which Rome chain and address", async () => {
    const read = reply([copy(7)]);
    expect(await findRomeCopy(origin, [7], read)).toEqual({ romeNetworkId: 7, address: tok(5).address });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(origin);
  });
  it("gives the first Rome chain of those the page offers, in that order, that has it", async () => {
    expect(await findRomeCopy(origin, [8, 7], reply([copy(7), copy(8)]))).toMatchObject({ romeNetworkId: 8 });
    expect(await findRomeCopy(origin, [7, 8], reply([copy(8)]))).toMatchObject({ romeNetworkId: 8 });
    expect(await findRomeCopy(origin, [7], reply([copy(9)]))).toBeNull();
  });
  it("takes a copy whose setup is not confirmed or is under way, and never one already set up or remapped (nothing to make bridgeable)", async () => {
    expect(await findRomeCopy(origin, [7], reply([copy(7, null)]))).not.toBeNull();
    expect(await findRomeCopy(origin, [7], reply([copy(7, "pending")]))).not.toBeNull();
    expect(await findRomeCopy(origin, [7], reply([copy(7, "set_up")]))).toBeNull();
    expect(await findRomeCopy(origin, [7], reply([copy(7, "remapped")]))).toBeNull();
    expect(await findRomeCopy(origin, [7, 8], reply([copy(7, "set_up"), copy(8)]))).toMatchObject({ romeNetworkId: 8 });
  });
  it("is null when no chain has it, and when the API cannot be asked", async () => {
    expect(await findRomeCopy(origin, [7], reply([]))).toBeNull();
    expect(await findRomeCopy(origin, [7], async () => { throw new Error("down"); })).toBeNull();
  });
  it("is null when asked to stop (the card is gone), even if the answer arrives", async () => {
    expect(await findRomeCopy(origin, [7], reply([copy(7)]), { stop: () => true })).toBeNull();
  });
});

describe("the list of one Rome chain as a controller", () => {
  it("reads the first page, then the next on more, and adds it after the last", async () => {
    const states: string[] = [];
    let last: unknown = null;
    const read = vi.fn(async (q: { network: number; cursor?: string | null | undefined }) => (q.cursor ? page([tok(2)]) : page([tok(1)], { next: "c1" })));
    const l = createRomeListLoader(read as never, (s) => { states.push(s.kind); last = s; });
    l.start(7); await Promise.resolve(); await Promise.resolve();
    l.more(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect((last as { tokens: RomeListToken[] }).tokens.map((t) => t.symbol)).toEqual(["T1", "T2"]);
    expect(read.mock.calls[1]![0]).toMatchObject({ network: 7, cursor: "c1" });
  });
  it("never adds a late page of the Rome chain the tab has left to the list now shown", async () => {
    const late = later<RomeTokenPage>();
    let last: { kind: string; tokens?: RomeListToken[] } = { kind: "loading" };
    const read = vi.fn((q: { network: number; cursor?: string | null | undefined }) => (q.cursor ? late.promise : Promise.resolve(q.network === 7 ? page([tok(1)], { next: "c1" }) : page([tok(21, { romeNetworkId: 8 })], { romeNetworkId: 8, next: "d1" }))));
    const l = createRomeListLoader(read as never, (s) => { last = s; });
    l.start(7); await new Promise((r) => setTimeout(r, 0));
    l.more();
    l.start(8); await new Promise((r) => setTimeout(r, 0));
    late.resolve(page([tok(2)]));
    await new Promise((r) => setTimeout(r, 0));
    expect(last.tokens?.map((t) => t.symbol)).toEqual(["T21"]);
  });
  it("never uses an answer after stop, and one list read again drops the earlier read's late answer", async () => {
    const first = later<RomeTokenPage>();
    const second = later<RomeTokenPage>();
    let last: { kind: string; tokens?: RomeListToken[] } = { kind: "loading" };
    const read = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const l = createRomeListLoader(read as never, (s) => { last = s; });
    l.start(7); l.start(7);
    second.resolve(page([tok(2)]));
    await new Promise((r) => setTimeout(r, 0));
    first.resolve(page([tok(1)]));
    await new Promise((r) => setTimeout(r, 0));
    expect(last.tokens?.map((t) => t.symbol)).toEqual(["T2"]);
    l.stop();
    l.start(null);
    expect(last.kind).toBe("loading");
  });
});

describe("the list of a search", () => {
  it("reads the first page with the words, keeps them with the answer, and asks for the next page with the same words", async () => {
    const read = vi.fn(async (q: { network: number; cursor?: string | null | undefined; query?: string | undefined }) => (q.cursor ? page([tok(2)]) : page([tok(1)], { next: "c1" })));
    let last: { kind: string; query?: string; tokens?: RomeListToken[] } = { kind: "loading" };
    const l = createRomeListLoader(read as never, (s) => { last = s as never; });
    l.start(7, "link"); await new Promise((r) => setTimeout(r, 0));
    expect(read.mock.calls[0]![0]).toMatchObject({ network: 7, query: "link" });
    expect(last).toMatchObject({ kind: "ready", query: "link" });
    l.more(); await new Promise((r) => setTimeout(r, 0));
    expect(read.mock.calls[1]![0]).toMatchObject({ network: 7, cursor: "c1", query: "link" });
    expect(last.tokens?.map((t) => t.symbol)).toEqual(["T1", "T2"]);
  });
  it("says it is searching while the answer is on its way, and a late answer of earlier words is never shown for the later ones", async () => {
    const early = later<RomeTokenPage>();
    const late = later<RomeTokenPage>();
    let state: { kind: string; searching?: boolean; query?: string; tokens?: RomeListToken[] } = { kind: "loading" };
    const read = vi.fn().mockReturnValueOnce(early.promise).mockReturnValueOnce(late.promise).mockResolvedValue(page([]));
    const l = createRomeListLoader(read as never, (s) => { state = s as never; });
    l.start(7, "li");
    expect(state).toMatchObject({ kind: "loading", searching: true });
    l.start(7, "link");
    late.resolve(page([tok(2, { symbol: "LINK" })]));
    await new Promise((r) => setTimeout(r, 0));
    early.resolve(page([tok(1, { symbol: "LIT" })]));
    await new Promise((r) => setTimeout(r, 0));
    expect(state).toMatchObject({ kind: "ready", query: "link" });
    expect(state.tokens?.map((t) => t.symbol)).toEqual(["LINK"]);
    l.start(7);
    expect(state).toMatchObject({ kind: "loading" });
    expect(state.searching).toBeFalsy();
  });
});

describe("the list is kept with the chain it was read for", () => {
  it("reports the Rome chain with every state, so a list of one chain is never drawn under another", () => {
    const seen: (number | null)[] = [];
    const l = createRomeListLoader((async () => page([tok(1)])) as never, (_s, net) => seen.push(net));
    l.start(7);
    l.start(8);
    expect(seen).toEqual([7, 8]);
  });
});
