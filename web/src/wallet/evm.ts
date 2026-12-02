// The EVM lane's wallet code: wallets announce themselves with EIP-6963, so the visitor chooses and no wallet wins by
// injecting first. Plain EIP-1193 requests, no library.
import type { LaneDriver, WalletEvent, WalletOption } from "./controller";
import { PossiblySent, RowError, isRejected } from "./errors";
import { wordsOf } from "../errors/explain";
import type { StepHooks } from "./hooks";

interface Eip1193 {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, handler: (...args: never[]) => void): void;
  removeListener?(event: string, handler: (...args: never[]) => void): void;
}
interface Announced { name: string; icon?: string; provider: Eip1193 }

const found = new Map<string, Announced>();
let listening = false;
let active: { provider: Eip1193; address: string } | null = null;

function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("eip6963:announceProvider", ((e: CustomEvent<{ info?: { rdns?: string; name?: string; icon?: string }; provider?: Eip1193 }>) => {
    const { info, provider } = e.detail ?? {};
    if (info?.rdns && provider) found.set(info.rdns, { name: info.name ?? "Browser wallet", ...(info.icon ? { icon: info.icon } : {}), provider });
  }) as EventListener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

/** Everything announced so far, with a short wait for stragglers, and the legacy single provider as a fallback. */
async function detect(): Promise<Map<string, Announced>> {
  listen();
  if (typeof window === "undefined") return found;
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise((r) => setTimeout(r, 120));
  const legacy = (window as { ethereum?: Eip1193 }).ethereum;
  if (found.size === 0 && legacy) found.set("injected", { name: "Browser wallet", provider: legacy });
  return found;
}

export const evmDriver: LaneDriver = {
  async list(): Promise<WalletOption[]> {
    return [...(await detect()).entries()].map(([id, w]) => ({ id, name: w.name, ...(w.icon ? { icon: w.icon } : {}), lane: "evm" as const }));
  },
  async connect(id, silent) {
    const wallet = (await detect()).get(id);
    if (!wallet) throw new RowError("A25");
    // eth_accounts answers without a prompt when the site is still allowed; eth_requestAccounts asks.
    const accounts = (await wallet.provider.request({ method: silent ? "eth_accounts" : "eth_requestAccounts" })) as string[];
    const address = accounts[0] ?? null;
    const previous = active;
    if (silent && previous && previous.provider !== wallet.provider) {
      // A silent reconnect that finishes after the visitor connected another wallet is out of date: the newer
      // connection stays the active one, and this wallet is dropped at its own side.
      if (address) await revoke(wallet.provider);
      return null;
    }
    active = address ? { provider: wallet.provider, address } : null;
    // Switching to another wallet of this kind drops the earlier one at its own wallet.
    if (address && previous && previous.provider !== wallet.provider) await revoke(previous.provider);
    return address;
  },
  watch(onChange) {
    const current = active;
    if (!current) return () => {};
    return watchProvider(current.provider, (e) => {
      if (active?.provider === current.provider && e.type === "account" && e.address) active = { provider: current.provider, address: e.address };
      onChange(e);
    });
  },
  async disconnect() {
    const current = active;
    active = null;
    if (current) await revoke(current.provider);
  },
};

/** Best effort: asks the wallet to forget this site. Not every wallet supports it. */
async function revoke(provider: Eip1193): Promise<void> {
  await provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch(() => {});
}

/** Reports account and network changes made inside the wallet. An empty account list means the wallet disconnected us. */
export function watchProvider(provider: Eip1193, onChange: (e: WalletEvent) => void): () => void {
  if (!provider.on) return () => {};
  const accounts = (list: string[]) => onChange({ type: "account", address: list?.[0] ?? null });
  const chain = () => onChange({ type: "chain" });
  provider.on("accountsChanged", accounts as never);
  provider.on("chainChanged", chain as never);
  return () => {
    provider.removeListener?.("accountsChanged", accounts as never);
    provider.removeListener?.("chainChanged", chain as never);
  };
}

/** The network the connected wallet is on now. */
export async function readEvmChainId(provider: Eip1193 | null = active?.provider ?? null): Promise<number> {
  if (!provider) throw new RowError("A20");
  return Number(await provider.request({ method: "eth_chainId" }));
}

/** Calls `onChange` whenever the connected wallet changes network. Returns the way to stop. */
export function subscribeEvmChain(onChange: () => void): () => void {
  const provider = active?.provider;
  if (!provider?.on) return () => {};
  provider.on("chainChanged", onChange as never);
  return () => provider.removeListener?.("chainChanged", onChange as never);
}

/** A token to list in the wallet. */
export interface WatchAsset { address: string; symbol: string; decimals: number; image?: string }

/** Asks the connected wallet to list an ERC-20 token (EIP-747) on the network it is on now. Gives back false when the person cancelled; any other refusal throws. */
export async function watchEvmAsset(a: WatchAsset, provider: Eip1193 | null = active?.provider ?? null): Promise<boolean> {
  if (!provider) throw new RowError("A20");
  try {
    const options = { address: a.address, symbol: a.symbol.slice(0, 11), decimals: a.decimals, ...(a.image ? { image: a.image } : {}) };
    return (await provider.request({ method: "wallet_watchAsset", params: { type: "ERC20", options } })) !== false;
  } catch (e) {
    if ((e as { code?: number }).code === 4001) return false;
    throw e;
  }
}

/** The account the connected wallet has selected now (its own answer, no prompt), or null when it gives none. */
export async function readEvmAccount(provider: Eip1193 | null = active?.provider ?? null): Promise<string | null> {
  if (!provider) throw new RowError("A20");
  const accounts = (await provider.request({ method: "eth_accounts" })) as string[] | null;
  return accounts?.[0] ?? null;
}

/** The wallet is on another network than the one the transaction was sent on, so its receipt cannot be read through it. */
export class WrongNetwork extends Error {
  constructor(readonly expected: number, readonly actual: number) { super(`The wallet is on network ${actual}, not ${expected}`); }
}

/** An eth_call on the network the wallet is on now, through the wallet's own provider; the raw answer (0x…). */
export async function readEvmCallRaw(to: string, data: string, provider: Eip1193 | null = active?.provider ?? null): Promise<string> {
  if (!provider) throw new RowError("A20");
  return (await provider.request({ method: "eth_call", params: [{ to, data }, "latest"] })) as string;
}

/** The same, with the answer as a number. */
export async function readEvmCall(to: string, data: string, provider: Eip1193 | null = active?.provider ?? null): Promise<bigint> {
  return BigInt(await readEvmCallRaw(to, data, provider));
}

export interface EvmNetwork { chainId: number; name: string; symbol: string; /** The coin's places, as the chain says them. */ decimals: number; rpcUrl: string }

/** Asks the wallet to switch networks (the connected wallet, or the `provider` given). A network the wallet does not know is added when we know its details. */
export async function switchEvmNetwork(chainIdNumber: number, add: EvmNetwork | null, provider: Eip1193 | null = active?.provider ?? null): Promise<void> {
  if (!provider) throw new RowError("A20");
  const chainId = `0x${chainIdNumber.toString(16)}`;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902 || !add) throw e; // 4902: the wallet does not know this network yet
    try {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId, chainName: add.name, nativeCurrency: { name: add.symbol, symbol: add.symbol, decimals: add.decimals }, rpcUrls: [add.rpcUrl] }],
      });
    } catch (err) {
      // The person said no to adding it, or the wallet refused the details: the words of the wallet go to Details.
      throw isRejected(err) ? new RowError("A9a", { chain: add.name }) : new RowError("A9b", { chain: add.name }, wordsOf(err));
    }
  }
}

/** An EVM wallet the browser announced (EIP-6963), and whether it is the one connected now. */
export interface AnnouncedWallet { id: string; name: string; icon?: string; connected: boolean }

/** Every EVM wallet this browser announced (the list the chooser uses), each marked connected or not. Nothing is asked of any of them. */
export async function listEvmWallets(): Promise<AnnouncedWallet[]> {
  const options = await evmDriver.list();
  return options.map((o) => ({ id: o.id, name: o.name, ...(o.icon ? { icon: o.icon } : {}), connected: active !== null && found.get(o.id)?.provider === active.provider }));
}

/**
 * Lists a token in an announced wallet that is not the connected one (EIP-747), switching that wallet to the chain first (adding the chain when it does not know it and `chain.add` says how). The wallet is never connected and the connected wallet is left alone:
 * connecting a second wallet of this kind would drop the first. Gives back false when the person cancelled; any other refusal (a wallet that will not answer without being connected, or cannot add tokens) throws.
 */
export async function watchEvmAssetIn(id: string, a: WatchAsset, chain: { chainId: number; add: EvmNetwork | null }): Promise<boolean> {
  const provider = found.get(id)?.provider;
  if (!provider) throw new RowError("A25");
  if (Number(await provider.request({ method: "eth_chainId" }).catch(() => NaN)) !== chain.chainId) await switchEvmNetwork(chain.chainId, chain.add, provider);
  return watchEvmAsset(a, provider);
}

/** Polls the wallet's own provider until the transaction has a receipt; null after `timeoutMs`. With `chainId`, the wallet's network is checked before each poll: a wallet on another network would answer "no receipt" for ever, so WrongNetwork is thrown instead. */
export async function waitForEvmReceipt(hash: string, o: { provider?: Eip1193 | null; intervalMs?: number; timeoutMs?: number; chainId?: number } = {}): Promise<{ status?: string } | null> {
  const provider = o.provider ?? active?.provider ?? null;
  if (!provider) throw new RowError("A20");
  const deadline = Date.now() + (o.timeoutMs ?? 180_000);
  for (;;) {
    if (o.chainId !== undefined) {
      const actual = Number(await provider.request({ method: "eth_chainId" }).catch(() => o.chainId));
      if (actual !== o.chainId) throw new WrongNetwork(o.chainId, actual);
    }
    const receipt = (await provider.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
    if (receipt) return receipt;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, o.intervalMs ?? 2000));
  }
}

/**
 * Sends one transaction from the connected wallet, on the network it is on now, and waits until it is mined. Gas is the wallet's to
 * choose and pay. Gives back the transaction hash; throws when it did not succeed.
 */
export async function sendEvmTransaction(tx: { to: string; data: string; value: bigint }, o: { provider?: Eip1193 | null; from?: string; chainId?: number; intervalMs?: number; timeoutMs?: number; mayHaveLanded?: boolean; hooks?: StepHooks } = {}): Promise<string> {
  const provider = o.provider ?? active?.provider ?? null;
  const from = o.from ?? active?.address;
  if (!provider || !from) throw new RowError("A20");
  o.hooks?.walletAsked();
  const hash = (await provider.request({ method: "eth_sendTransaction", params: [{ from, to: tx.to, data: tx.data, value: `0x${tx.value.toString(16)}` }] })) as string;
  o.hooks?.walletAnswered();
  o.hooks?.hashed?.(hash);
  let receipt: { status?: string } | null;
  try {
    receipt = await waitForEvmReceipt(hash, { provider, ...(o.chainId !== undefined ? { chainId: o.chainId } : {}), ...(o.intervalMs !== undefined ? { intervalMs: o.intervalMs } : {}), ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) });
  } catch (e) {
    if (!(e instanceof WrongNetwork)) throw e;
    // The send went out, but this wallet can no longer see it: the send step is recorded by its hash, any other step says where to look.
    if (o.mayHaveLanded) throw new PossiblySent(hash);
    throw new RowError("A12");
  }
  // The send step has a hash by now: with no receipt it may still have landed, so it is not reported as a failure.
  if (!receipt && o.mayHaveLanded) throw new PossiblySent(hash);
  if (!receipt) throw new RowError("A14", {}, hash);
  if (Number(receipt.status) !== 1) throw new RowError("A15", {}, `${hash} · receipt status ${String(receipt.status)}`);
  return hash;
}

/** Asks the connected wallet to sign EIP-712 typed data (a message, no transaction, no fee). The domain's chain id may differ from the network the wallet is on. Gives back the 65-byte signature as hex. */
export async function signEvmTypedData(data: { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> }, o: { provider?: Eip1193 | null; from?: string } = {}): Promise<string> {
  const provider = o.provider ?? active?.provider ?? null;
  const from = o.from ?? active?.address;
  if (!provider || !from) throw new RowError("A20");
  const domain = [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }];
  const json = JSON.stringify({ ...data, types: { EIP712Domain: domain, ...data.types } });
  return (await provider.request({ method: "eth_signTypedData_v4", params: [from, json] })) as string;
}
