import { explain, RowError } from "./errors";
import { setWalletNames } from "../errors/context";
import type { ErrorView } from "../errors/view";

export type Lane = "evm" | "solana";

export interface WalletOption { id: string; name: string; icon?: string; lane: Lane; /** The wallet is listed but cannot carry this lane (it lacks the signing features): the table's line says so, and the chooser greys it. */ unsupported?: string }

/** A change made inside the wallet itself. An empty `address` means the wallet disconnected us. */
export type WalletEvent = { type: "account"; address: string | null } | { type: "chain" };

/** What a lane's wallet code offers. It is loaded only when a wallet is needed. */
export interface LaneDriver {
  list(): Promise<WalletOption[]>;
  /** The connected address, or null when `silent` found no session. Throws when the user refuses. */
  connect(id: string, silent: boolean): Promise<string | null>;
  disconnect(): Promise<void>;
  /** Reports changes made inside the connected wallet. Returns how to stop listening. */
  watch?(onChange: (e: WalletEvent) => void): () => void;
}

export interface WalletView {
  /** The connected EVM wallet's address, or null. */
  evm: string | null;
  /** The connected Solana wallet's address, or null. */
  solana: string | null;
  /** The name each connected wallet gives itself, or null (not connected, or the wallet's name was not found when it reconnected). */
  names: Record<Lane, string | null>;
  /** The icon each connected wallet announced about itself (a data:image URL), or null. Never a chain mark. */
  icons: Record<Lane, string | null>;
  busy: boolean;
  error: string | null;
  /** The same failure with its Details and next steps. */
  errorView?: ErrorView | null;
  /** Goes up when a wallet's account or network changes, so anything read from a wallet reads again. */
  epoch: number;
  /** False until the silent reconnect of the wallets the visitor last used has finished (with nothing stored, it finishes at once). Until then a missing wallet may only be one still on its way. */
  restored: boolean;
}

/** A wallet's own icon is drawn only when it is an inline image. */
export const walletIcon = (icon: string | null | undefined): string | null => (typeof icon === "string" && /^data:image\//i.test(icon) ? icon : null);

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const KEY = "agglayer.wallet";
const LANES: Lane[] = ["evm", "solana"];

/**
 * One EVM wallet and one Solana wallet can be connected at the same time, each on its own: connecting or dropping one
 * kind never touches the other. Switching to another wallet of the same kind replaces the earlier one at the wallet
 * itself (the driver does that). Wallet code is loaded through the driver factories, on demand.
 */
export function createWalletController(opts: { drivers: Record<Lane, () => Promise<LaneDriver>>; storage: Store | null }) {
  const sessions: Record<Lane, string | null> = { evm: null, solana: null };
  const names: Record<Lane, string | null> = { evm: null, solana: null };
  const icons: Record<Lane, string | null> = { evm: null, solana: null };
  /** The wallet id to reconnect to for each kind. */
  const remembered: Record<Lane, string | null> = { evm: null, solana: null };
  let busy = false;
  /** The lane a visitor-started connect is waiting on, so a stale restore never drops that connect's wallet. */
  let connecting: Lane | null = null;
  let error: string | null = null;
  let errorView: ErrorView | null = null;
  let epoch = 0;
  let restored = false;
  /** Goes up whenever a visitor action starts on a lane, so a silent restore that was waiting can tell it is out of date. */
  const touched: Record<Lane, number> = { evm: 0, solana: 0 };
  const unwatch: Record<Lane, (() => void) | null> = { evm: null, solana: null };
  // What is already stored stays stored until that wallet is dropped, whichever kind connects first.
  const earlier = stored();
  remembered.evm = earlier.evm ?? null;
  remembered.solana = earlier.solana ?? null;
  let view: WalletView = compute();
  const listeners = new Set<() => void>();

  function compute(): WalletView {
    return { evm: sessions.evm, solana: sessions.solana, names: { ...names }, icons: { ...icons }, busy, error, errorView, epoch, restored };
  }
  function publish(): void {
    setWalletNames(names);
    view = compute();
    listeners.forEach((l) => l());
  }
  const save = (): void => {
    try {
      if (remembered.evm || remembered.solana) opts.storage?.setItem(KEY, JSON.stringify({ evm: remembered.evm, solana: remembered.solana }));
      else opts.storage?.removeItem(KEY);
    } catch { /* storage can be blocked; the session still works */ }
  };
  const forget = (lane: Lane): void => { remembered[lane] = null; names[lane] = null; icons[lane] = null; save(); };

  function stopWatching(lane: Lane): void {
    const stop = unwatch[lane];
    unwatch[lane] = null;
    try { stop?.(); } catch { /* nothing to stop */ }
  }

  /** Follows the wallet's own account and network changes for as long as this lane is connected. */
  function watchLane(lane: Lane, driver: LaneDriver): void {
    stopWatching(lane);
    unwatch[lane] = driver.watch?.((e) => {
      if (sessions[lane] === null) return;
      if (e.type === "account") {
        if (e.address) sessions[lane] = e.address;
        else {
          sessions[lane] = null;
          stopWatching(lane);
          forget(lane);
        }
      }
      epoch++;
      publish();
    }) ?? null;
  }

  /** What was stored: the two-wallet shape, or the older single-wallet one. */
  function stored(): Partial<Record<Lane, string>> {
    try {
      const raw = JSON.parse(opts.storage?.getItem(KEY) ?? "null") as { lane?: unknown; id?: unknown; evm?: unknown; solana?: unknown } | null;
      if (!raw) return {};
      const out: Partial<Record<Lane, string>> = {};
      if (typeof raw.evm === "string") out.evm = raw.evm;
      if (typeof raw.solana === "string") out.solana = raw.solana;
      if ((raw.lane === "evm" || raw.lane === "solana") && typeof raw.id === "string") out[raw.lane] = raw.id;
      return out;
    } catch { return {}; /* unreadable: start clean */ }
  }

  async function restoreLane(lane: Lane, id: string): Promise<void> {
    const start = touched[lane];
    try {
      const driver = await opts.drivers[lane]();
      const address = await driver.connect(id, true);
      if (touched[lane] !== start) {
        // The visitor connected or disconnected this kind while the wallet was answering: what they did wins. A
        // session this restore opened that nobody asked for is dropped at its wallet. While a connect of this kind is
        // under way the driver itself keeps the newer connection and drops the stale wallet, so nothing is dropped here.
        if (address && sessions[lane] === null && connecting !== lane) await driver.disconnect().catch(() => {});
        return;
      }
      if (address) {
        sessions[lane] = address;
        remembered[lane] = id;
        watchLane(lane, driver);
        // The wallet's own name and icon, for the screens that say which wallet signs. Not found: none is shown.
        const own = await driver.list().then((all) => all.find((o) => o.id === id) ?? null, () => null);
        if (touched[lane] === start && sessions[lane] === address) { names[lane] = own?.name ?? null; icons[lane] = walletIcon(own?.icon); publish(); }
      } else forget(lane);
    } catch {
      if (touched[lane] === start) forget(lane);
    }
  }

  return {
    getState: (): WalletView => view,
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    async list(): Promise<WalletOption[]> {
      const [evm, solana] = await Promise.all([opts.drivers.evm(), opts.drivers.solana()]);
      return [...(await evm.list()), ...(await solana.list())];
    },
    async connect(option: WalletOption): Promise<void> {
      if (busy) return; // one connection at a time: a double click must not start two
      const lane = option.lane;
      touched[lane]++;
      busy = true;
      connecting = lane;
      error = null;
      errorView = null;
      publish();
      try {
        const driver = await opts.drivers[lane]();
        const address = await driver.connect(option.id, false);
        if (!address) throw new RowError(lane === "solana" ? "A22b" : "A22a", { wallet: option.name });
        sessions[lane] = address;
        remembered[lane] = option.id;
        names[lane] = option.name;
        icons[lane] = walletIcon(option.icon);
        save();
        watchLane(lane, driver);
      } catch (e) {
        console.error(e);
        errorView = explain(e, { lane, wallet: option.name });
        error = errorView.message;
        // A silent restore may have answered while this prompt was open and been left standing; nobody shows it now.
        if (sessions[lane] === null) await (await opts.drivers[lane]()).disconnect().catch(() => {});
      }
      busy = false;
      connecting = null;
      publish();
    },
    /** Disconnects one wallet. The other kind stays connected. */
    async disconnect(lane: Lane): Promise<void> {
      touched[lane]++;
      sessions[lane] = null;
      stopWatching(lane);
      try { await (await opts.drivers[lane]()).disconnect(); } catch { /* already gone */ }
      error = null;
      errorView = null;
      forget(lane);
      publish();
    },
    /** Silent reconnect of the wallets the visitor last used. A kind with nothing stored never loads its code. */
    async restore(): Promise<void> {
      const saved = stored();
      try {
        await Promise.all(LANES.flatMap((lane) => { const id = saved[lane]; return id ? [restoreLane(lane, id)] : []; }));
      } finally {
        restored = true;
        publish();
      }
    },
  };
}

export type WalletController = ReturnType<typeof createWalletController>;
