import { describe, expect, it, vi } from "vitest";
import { createWalletController, type LaneDriver, type WalletEvent, type WalletOption } from "./controller";

const evmOpt: WalletOption = { id: "e1", name: "Browser wallet", lane: "evm" };
const solOpt: WalletOption = { id: "s1", name: "Phone wallet", lane: "solana" };

function fakeDriver(address: string, over: Partial<LaneDriver> = {}): LaneDriver & { disconnect: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> } {
  return {
    list: async () => [],
    connect: vi.fn(async () => address),
    disconnect: vi.fn(async () => {}),
    ...over,
  } as never;
}

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

function setup(over: { evm?: LaneDriver; solana?: LaneDriver; storage?: ReturnType<typeof memoryStorage> } = {}) {
  const evm = over.evm ?? fakeDriver("0xEVM");
  const solana = over.solana ?? fakeDriver("SOLANA");
  const loadEvm = vi.fn(async () => evm);
  const loadSolana = vi.fn(async () => solana);
  const storage = over.storage ?? memoryStorage();
  const c = createWalletController({ drivers: { evm: loadEvm, solana: loadSolana }, storage });
  return { c, evm, solana, loadEvm, loadSolana, storage };
}

describe("wallet controller", () => {
  it("loads no wallet code until a wallet is needed", async () => {
    const { c, loadEvm, loadSolana } = setup();
    expect(c.getState()).toMatchObject({ evm: null, solana: null });
    await c.restore(); // nothing stored
    expect(loadEvm).not.toHaveBeenCalled();
    expect(loadSolana).not.toHaveBeenCalled();
  });

  it("lists both lanes, EVM first, from the drivers", async () => {
    const { c } = setup({ evm: fakeDriver("x", { list: async () => [evmOpt] }), solana: fakeDriver("y", { list: async () => [solOpt] }) });
    expect(await c.list()).toEqual([evmOpt, solOpt]);
  });

  it("connects one wallet and leaves the other kind empty", async () => {
    const { c, evm } = setup();
    await c.connect(evmOpt);
    expect(evm.connect).toHaveBeenCalledWith("e1", false);
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: null, error: null, busy: false });
  });

  it("holds an EVM wallet and a Solana wallet at the same time, dropping neither", async () => {
    const { c, evm, solana } = setup();
    await c.connect(evmOpt);
    await c.connect(solOpt);
    expect(evm.disconnect).not.toHaveBeenCalled();
    expect(solana.disconnect).not.toHaveBeenCalled();
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: "SOLANA" });
  });

  it("and in the other order", async () => {
    const { c, evm, solana } = setup();
    await c.connect(solOpt);
    await c.connect(evmOpt);
    expect(evm.disconnect).not.toHaveBeenCalled();
    expect(solana.disconnect).not.toHaveBeenCalled();
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: "SOLANA" });
  });

  it("a refused connection leaves the connected wallet alone and says so", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const { c, evm } = setup({ solana: fakeDriver("", { connect: vi.fn(async () => { throw new Error("The wallet closed the request."); }) as never }) });
    await c.connect(evmOpt);
    await c.connect(solOpt);
    expect(evm.disconnect).not.toHaveBeenCalled();
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: null, busy: false });
    expect(c.getState().error).toBe("You cancelled in Phone wallet. Nothing was sent.");
    expect(consoleError).toHaveBeenCalled(); // the raw error stays in the console
  });

  it("ignores a second connect while one is still waiting on the wallet", async () => {
    let release: (a: string) => void = () => {};
    const slow = fakeDriver("", { connect: vi.fn(() => new Promise<string>((r) => { release = r; })) as never });
    const { c } = setup({ evm: slow });
    const first = c.connect(evmOpt);
    await c.connect(evmOpt);
    expect(slow.connect).toHaveBeenCalledTimes(1);
    release("0xEVM");
    await first;
    expect(c.getState().evm).toBe("0xEVM");
  });

  it("disconnect drops one wallet at the wallet and keeps the other", async () => {
    const { c, evm, solana, storage } = setup();
    await c.connect(solOpt);
    await c.connect(evmOpt);
    await c.disconnect("solana");
    expect(solana.disconnect).toHaveBeenCalledTimes(1);
    expect(evm.disconnect).not.toHaveBeenCalled();
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: null });
    expect(JSON.parse(storage.getItem("agglayer.wallet") ?? "null")).toEqual({ evm: "e1", solana: null });
    await c.disconnect("evm");
    expect(c.getState()).toMatchObject({ evm: null, solana: null });
    expect(storage.getItem("agglayer.wallet")).toBeNull();
  });

  it("switching to another wallet of the same kind replaces it", async () => {
    const { c, evm } = setup();
    await c.connect(evmOpt);
    await c.connect({ id: "e2", name: "Other", lane: "evm" });
    expect(evm.connect).toHaveBeenLastCalledWith("e2", false);
    expect(c.getState().evm).toBe("0xEVM");
  });

  it("restores both stored wallets, silently, and wakes only the kinds that were stored", async () => {
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ evm: null, solana: "s1" }) });
    const { c, solana, loadEvm } = setup({ storage });
    await c.restore();
    expect(solana.connect).toHaveBeenCalledWith("s1", true);
    expect(c.getState()).toMatchObject({ evm: null, solana: "SOLANA" });
    expect(loadEvm).not.toHaveBeenCalled();
    const both = setup({ storage: memoryStorage({ "agglayer.wallet": JSON.stringify({ evm: "e1", solana: "s1" }) }) });
    await both.c.restore();
    expect(both.c.getState()).toMatchObject({ evm: "0xEVM", solana: "SOLANA" });
  });

  it("still restores the older single-wallet record", async () => {
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ lane: "evm", id: "e1" }) });
    const { c } = setup({ storage });
    await c.restore();
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: null });
  });

  it("a silent restore that finds no session forgets that wallet only", async () => {
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ evm: "e1", solana: "s1" }) });
    const { c } = setup({ evm: fakeDriver("", { connect: vi.fn(async () => null) as never }), storage });
    await c.restore();
    expect(c.getState()).toMatchObject({ evm: null, solana: "SOLANA" });
    expect(JSON.parse(storage.getItem("agglayer.wallet") ?? "null")).toEqual({ evm: null, solana: "s1" });
  });

  it("connecting one kind keeps the other kind's stored wallet", async () => {
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ evm: "e1", solana: "s1" }) });
    const { c } = setup({ storage });
    await c.connect({ id: "s2", name: "Other phone wallet", lane: "solana" });
    expect(JSON.parse(storage.getItem("agglayer.wallet") ?? "null")).toEqual({ evm: "e1", solana: "s2" });
  });

  it("works without storage (private window)", async () => {
    const { c } = setup({ storage: null as never });
    await c.connect(evmOpt);
    expect(c.getState().evm).toBe("0xEVM");
  });

  it("tells subscribers about every change", async () => {
    const { c } = setup();
    const seen = vi.fn();
    const off = c.subscribe(seen);
    await c.connect(evmOpt);
    expect(seen).toHaveBeenCalled();
    off();
    seen.mockClear();
    await c.disconnect("evm");
    expect(seen).not.toHaveBeenCalled();
  });

  it("a silent restore that finishes after the visitor connected a wallet of the same kind does not take over", async () => {
    let release: (a: string | null) => void = () => {};
    const slowEvm = fakeDriver("", { connect: vi.fn((id: string, silent: boolean) => (silent ? new Promise<string | null>((r) => { release = r; }) : Promise.resolve("0xNEW"))) as never });
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ evm: "e1" }) });
    const { c } = setup({ evm: slowEvm, storage });
    const restoring = c.restore();
    await c.connect({ id: "e2", name: "Other", lane: "evm" });
    release("0xOLD");
    await restoring;
    expect(c.getState().evm).toBe("0xNEW");
    expect(JSON.parse(storage.getItem("agglayer.wallet") ?? "null")).toEqual({ evm: "e2", solana: null });
  });

  it("a silent restore of one kind is not disturbed by the visitor connecting the other kind", async () => {
    let release: (a: string) => void = () => {};
    const slowSolana = fakeDriver("", { connect: vi.fn(() => new Promise<string>((r) => { release = r; })) as never });
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ solana: "s1" }) });
    const { c, evm } = setup({ solana: slowSolana, storage });
    const restoring = c.restore();
    await c.connect(evmOpt);
    release("SOLANA");
    await restoring;
    expect(c.getState()).toMatchObject({ evm: "0xEVM", solana: "SOLANA" });
    expect(slowSolana.disconnect).not.toHaveBeenCalled();
    expect(evm.disconnect).not.toHaveBeenCalled();
  });

  it("a restore that was out of date because the visitor disconnected that kind is dropped at the wallet", async () => {
    let release: (a: string) => void = () => {};
    const slowSolana = fakeDriver("", { connect: vi.fn(() => new Promise<string>((r) => { release = r; })) as never });
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ solana: "s1" }) });
    const { c } = setup({ solana: slowSolana, storage });
    const restoring = c.restore();
    await c.disconnect("solana");
    slowSolana.disconnect.mockClear();
    release("SOLANA");
    await restoring;
    expect(c.getState().solana).toBeNull();
    expect(slowSolana.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("changes made inside the wallet", () => {
  function watched(address: string) {
    let emit: (e: WalletEvent) => void = () => {};
    const stop = vi.fn();
    const driver = fakeDriver(address, { watch: vi.fn((cb: (e: WalletEvent) => void) => { emit = cb; return stop; }) as never });
    return { driver, stop, emit: (e: WalletEvent) => emit(e) };
  }

  it("an account change in the wallet updates the connected address", async () => {
    const w = watched("0xONE");
    const { c } = setup({ evm: w.driver });
    await c.connect(evmOpt);
    w.emit({ type: "account", address: "0xTWO" });
    expect(c.getState().evm).toBe("0xTWO");
  });

  it("disconnecting inside the wallet drops the connection here and forgets the wallet", async () => {
    const w = watched("0xONE");
    const { c, storage } = setup({ evm: w.driver });
    await c.connect(evmOpt);
    w.emit({ type: "account", address: null });
    expect(c.getState()).toMatchObject({ evm: null, solana: null });
    expect(storage.getItem("agglayer.wallet")).toBeNull();
    expect(w.stop).toHaveBeenCalledTimes(1);
  });

  it("a network change tells subscribers so anything read from the wallet can read again", async () => {
    const w = watched("0xONE");
    const { c } = setup({ evm: w.driver });
    await c.connect(evmOpt);
    const before = c.getState().epoch;
    const seen = vi.fn();
    c.subscribe(seen);
    w.emit({ type: "chain" });
    expect(c.getState().epoch).toBeGreaterThan(before);
    expect(seen).toHaveBeenCalled();
  });

  it("stops listening for a kind when that wallet is disconnected here, and keeps listening to the other", async () => {
    const a = watched("0xONE");
    const b = watched("SOLANA");
    const { c } = setup({ evm: a.driver, solana: b.driver });
    await c.connect(evmOpt);
    await c.connect(solOpt);
    expect(a.stop).not.toHaveBeenCalled();
    await c.disconnect("evm");
    expect(a.stop).toHaveBeenCalledTimes(1);
    expect(b.stop).not.toHaveBeenCalled();
    b.emit({ type: "account", address: "SOLANA2" });
    expect(c.getState().solana).toBe("SOLANA2");
  });

  it("one wallet disconnecting inside itself leaves the other connected", async () => {
    const a = watched("0xONE");
    const b = watched("SOLANA");
    const { c } = setup({ evm: a.driver, solana: b.driver });
    await c.connect(evmOpt);
    await c.connect(solOpt);
    a.emit({ type: "account", address: null });
    expect(c.getState()).toMatchObject({ evm: null, solana: "SOLANA" });
  });

  it("listens after a silent restore too", async () => {
    const w = watched("0xONE");
    const storage = memoryStorage({ "agglayer.wallet": JSON.stringify({ evm: "e1" }) });
    const { c } = setup({ evm: w.driver, storage });
    await c.restore();
    w.emit({ type: "account", address: "0xTWO" });
    expect(c.getState().evm).toBe("0xTWO");
  });
});

describe("wallet controller: restored", () => {
  it("is false until the silent reconnect has finished, and true after it, whether or not a wallet was stored", async () => {
    const empty = setup();
    expect(empty.c.getState().restored).toBe(false);
    await empty.c.restore();
    expect(empty.c.getState().restored).toBe(true);
    const storage = memoryStorage();
    storage.setItem("agglayer.wallet", JSON.stringify({ evm: "e1", solana: null }));
    let release: (a: string | null) => void = () => {};
    const slow = fakeDriver("0xEVM", { connect: () => new Promise<string | null>((r) => { release = r; }) });
    const waiting = setup({ evm: slow, storage });
    const done = waiting.c.restore();
    await new Promise((r) => setTimeout(r, 0)); // the driver is asked for its connect
    expect(waiting.c.getState().restored).toBe(false);
    release("0xEVM");
    await done;
    expect(waiting.c.getState()).toMatchObject({ evm: "0xEVM", restored: true });
  });
});

describe("wallet controller: icons", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  const withIcon = (o: WalletOption, icon: string | undefined): WalletOption => ({ ...o, ...(icon ? { icon } : {}) });
  it("keeps the connected wallet's own icon per kind and clears it when that wallet is dropped", async () => {
    const { c } = setup();
    await c.connect(withIcon(evmOpt, PNG));
    await c.connect(withIcon(solOpt, "data:image/svg+xml;base64,PHN2Zy8+"));
    expect(c.getState().icons).toEqual({ evm: PNG, solana: "data:image/svg+xml;base64,PHN2Zy8+" });
    await c.disconnect("evm");
    expect(c.getState().icons).toEqual({ evm: null, solana: "data:image/svg+xml;base64,PHN2Zy8+" });
  });
  it("takes only inline images: an http, javascript or other URL is no icon", async () => {
    for (const bad of ["https://cdn.example/w.png", "javascript:alert(1)", "data:text/html;base64,PGI+", "//x.example/i.png", ""]) {
      const { c } = setup();
      await c.connect(withIcon(evmOpt, bad));
      expect(c.getState()).toMatchObject({ evm: "0xEVM", icons: { evm: null } });
    }
  });
  it("keeps the icon after a reload: the silent reconnect reads it from the wallet's own listing", async () => {
    const storage = memoryStorage();
    storage.setItem("agglayer.wallet", JSON.stringify({ evm: "e1", solana: "s1" }));
    const evm = fakeDriver("0xEVM", { list: async () => [withIcon(evmOpt, PNG)] });
    const solana = fakeDriver("SOLANA", { list: async () => [withIcon(solOpt, "https://cdn.example/p.png")] });
    const { c } = setup({ evm, solana, storage });
    await c.restore();
    expect(c.getState()).toMatchObject({ names: { evm: "Browser wallet", solana: "Phone wallet" }, icons: { evm: PNG, solana: null } });
  });
  it("a wallet that disconnects itself loses its icon", async () => {
    let fire: (e: WalletEvent) => void = () => {};
    const evm = fakeDriver("0xEVM", { watch: (cb: (e: WalletEvent) => void) => { fire = cb; return () => {}; } });
    const { c } = setup({ evm });
    await c.connect(withIcon(evmOpt, PNG));
    fire({ type: "account", address: null });
    expect(c.getState()).toMatchObject({ evm: null, icons: { evm: null } });
  });
  it("tells a wallet that shared no account to be opened and approved", async () => {
    const { c } = setup({ evm: fakeDriver("", { connect: vi.fn(async () => null) }) });
    await c.connect(evmOpt);
    expect(c.getState().error).toBe("Browser wallet shared no account. Open Browser wallet and approve the connection.");
  });
});
