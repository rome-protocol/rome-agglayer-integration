// The Solana lane's wallet code: Wallet Standard discovery and connect. A wallet that cannot sign a message and a
// transaction cannot carry the lane, so it is not offered. Nothing here looks at a wallet's brand.
import { getWallets } from "@wallet-standard/app";
import type { LaneDriver, WalletEvent, WalletOption } from "./controller";
import { RowError } from "./errors";
import { sayRow } from "../errors/classes";
import type { StandardWalletLike } from "./signer";

type Wallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];

const CONNECT = "standard:connect";
const DISCONNECT = "standard:disconnect";
const EVENTS = "standard:events";
const NEEDED = [CONNECT, "solana:signMessage", "solana:signTransaction"];

interface ConnectFeature { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly { address: string }[] }> }
interface DisconnectFeature { disconnect(): Promise<void> }
interface EventsFeature { on(event: "change", listener: (p: { accounts?: readonly { address: string }[]; chains?: readonly string[] }) => void): () => void }

let active: { wallet: Wallet; address: string } | null = null;

const usable = (w: Wallet): boolean => NEEDED.every((f) => f in w.features) && w.chains.some((c) => c.startsWith("solana:"));

/** A wallet can register a moment after the page loads, so a silent reconnect waits briefly for it. */
function findWallet(id: string, waitMs: number): Promise<Wallet | undefined> {
  const find = () => getWallets().get().find((w) => w.name === id && usable(w));
  const now = find();
  if (now || waitMs <= 0) return Promise.resolve(now);
  return new Promise((resolve) => {
    const off = getWallets().on("register", () => { const w = find(); if (w) { off(); resolve(w); } });
    setTimeout(() => { off(); resolve(find()); }, waitMs);
  });
}

export const solanaDriver: LaneDriver = {
  async list(): Promise<WalletOption[]> {
    // A wallet on Solana that lacks the signing features is listed too, greyed, with why: never hidden.
    return getWallets().get().filter((w) => usable(w) || w.chains.some((c) => c.startsWith("solana:"))).map((w) => ({ id: w.name, name: w.name, ...(w.icon ? { icon: w.icon } : {}), lane: "solana" as const, ...(usable(w) ? {} : { unsupported: sayRow("A23", { wallet: w.name }) ?? "" }) }));
  },
  async connect(id, silent) {
    const wallet = await findWallet(id, silent ? 1500 : 0);
    if (!wallet) throw new RowError("A25");
    const { accounts } = await (wallet.features[CONNECT] as ConnectFeature).connect({ silent });
    const address = accounts[0]?.address ?? wallet.accounts[0]?.address ?? null;
    const previous = active;
    if (silent && previous && previous.wallet !== wallet) {
      // A silent reconnect that finishes after the visitor connected another wallet is out of date: the newer
      // connection stays the active one, and this wallet is dropped at its own side.
      if (address) await dropAtWallet(wallet);
      return null;
    }
    active = address ? { wallet, address } : null;
    // Switching to another wallet of this kind drops the earlier one at its own wallet.
    if (address && previous && previous.wallet !== wallet) await dropAtWallet(previous.wallet);
    return address;
  },
  watch(onChange) {
    const current = active;
    if (!current) return () => {};
    return watchWallet(current.wallet, (e) => {
      if (active?.wallet === current.wallet && e.type === "account" && e.address) active = { wallet: current.wallet, address: e.address };
      onChange(e);
    });
  },
  async disconnect() {
    const current = active;
    active = null;
    if (current) await dropAtWallet(current.wallet);
  },
};

async function dropAtWallet(wallet: Wallet): Promise<void> {
  const feature = wallet.features[DISCONNECT] as DisconnectFeature | undefined;
  await feature?.disconnect().catch(() => {});
}

/** Reports account and network changes made inside the wallet. An empty account list means the wallet disconnected us. */
export function watchWallet(wallet: Wallet, onChange: (e: WalletEvent) => void): () => void {
  const events = wallet.features[EVENTS] as EventsFeature | undefined;
  if (!events) return () => {};
  return events.on("change", (p) => {
    if (p.accounts) onChange({ type: "account", address: p.accounts[0]?.address ?? null });
    if (p.chains) onChange({ type: "chain" });
  });
}

/** The connected wallet, as the signer wants it. */
export function activeSolanaWallet(): { wallet: StandardWalletLike; address: string } | null {
  return active ? { wallet: active.wallet as unknown as StandardWalletLike, address: active.address } : null;
}
