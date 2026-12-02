import { ErrorNote } from "./ErrorNote";
import { RowError, explain, isRejected } from "../wallet/errors";
import { wordsOf } from "../errors/explain";
import type { ErrorView } from "../errors/view";
import { useEffect, useState } from "react";
import { Tip } from "./Tip";
import type { ChainView, TokenEntry } from "../app/api";
import { AddWalletIcon, CheckIcon } from "./icons";
import { WalletMark, logoSrc } from "./Marks";
import { evmNetworkOf } from "../app/networks";

/** A token's address on an EVM chain, with the symbol that chain's wallet shows it by. */
export interface Place { chainId: number; address: string; symbol: string; /** The units the token has at this address: a Rome wrapper holds Solana units, every other copy the origin's. */ decimals: number }

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/;

/** The token's address on each EVM chain the API knows it on: its copy on a Rome chain, its own where it was born, the bridge's copy elsewhere. A chain with no address yet is left out. */
export function placesOf(token: Pick<TokenEntry, "address" | "symbol" | "decimals" | "splDecimals" | "originNetwork" | "originToken" | "originSymbol" | "evm"> | undefined, chains: readonly ChainView[] | null | undefined): Place[] {
  if (!token) return [];
  return (chains ?? []).flatMap((c): Place[] => {
    if (c.chainId == null) return [];
    const at = c.kind === "rome" ? token.address : token.evm?.[String(c.networkId)] ?? (c.networkId === token.originNetwork ? token.originToken : undefined);
    return typeof at === "string" && ADDRESS.test(at) && !ZERO.test(at) ? [{ chainId: c.chainId, address: at, symbol: c.kind === "rome" ? token.symbol : token.originSymbol ?? token.symbol, decimals: c.kind === "rome" ? token.splDecimals ?? token.decimals : token.decimals }] : [];
  });
}

/** An absolute address for a logo path the API lists: the wallet fetches the image itself. */
export function absolute(path: string | null | undefined): string | undefined {
  const src = logoSrc(path);
  if (!src) return undefined;
  try {
    return new URL(src, window.location.origin).href;
  } catch {
    return undefined;
  }
}

/** What the Arrived card (AGGLAYER_ARRIVED_ACTIONS) adds to the button: the connected wallet's name and icon, and the way to the wallet chooser. Absent: the button is as it was. */
export interface ArrivedWallet { name: string | null; icon: string | null; /** Opens the wallet chooser; with it, the button is there while no wallet is connected, and a click opens the chooser. */ onConnect?: (() => void) | undefined }

/**
 * The Arrived view's button: asks the EVM wallet to list the token, switching the wallet to the chain the token arrived on first (inside the click, so a wallet on another network still gets it).
 * It shows while an EVM wallet is connected and the token has an address on that chain. With `arrived` (the Arrived card's actions) it also shows with no wallet connected (a click opens the chooser, and the next click adds), says Adding... while the wallet is asked,
 * and says the token is added once the wallet has taken it.
 */
export function AddToWalletButton({ wallet, place, chains, logo, arrived }: { wallet: string | null; place: Place | undefined; chains: ChainView[] | null; logo?: string | null | undefined; arrived?: ArrivedWallet | undefined }) {
  const [error, setError] = useState<ErrorView | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  if (!place || (!wallet && !(arrived?.onConnect))) return null;
  const sym = place.symbol.slice(0, 11);
  const image = absolute(logo);
  const click = async () => {
    if (!wallet) { arrived?.onConnect?.(); return; }
    setError(null);
    setBusy(true);
    try {
      const m = await import("../wallet/evm");
      const where = chains?.find((c) => c.chainId === place.chainId)?.name;
      try {
        if ((await m.readEvmChainId().catch(() => null)) !== place.chainId) await m.switchEvmNetwork(place.chainId, evmNetworkOf(chains, place.chainId));
      } catch (e) {
        // The person said no to the switch: nothing is said. Any other failure to switch is A18c.
        if (!isRejected(e)) setError(explain(new RowError("A18c", { sym, ...(where ? { chain: where } : {}) }, wordsOf(e)), { lane: "evm" }));
        return;
      }
      try {
        if (await m.watchEvmAsset({ address: place.address, symbol: sym, decimals: place.decimals, ...(image ? { image } : {}) })) setAdded(true);
      } catch (e) {
        setError(explain(new RowError("A18d", { sym }, wordsOf(e)), { lane: "evm" }));
      }
    } finally {
      setBusy(false);
    }
  };
  const done = arrived !== undefined && added && !busy;
  return (
    <>
      <button type="button" className={`sg-ghost wide${arrived ? " sg-addtoken" : ""}`} disabled={busy} aria-busy={busy || undefined} onClick={() => void click()}>
        {arrived && (done ? <CheckIcon size={14} /> : <WalletMark icon={wallet ? arrived.icon : null} size={18} />)}
        {arrived ? (busy ? "Adding…" : done ? `${sym} added to ${arrived.name ?? "wallet"}` : `Add ${sym} to wallet`) : `Add ${sym} to wallet`}
      </button>
      <ErrorNote view={error} className="sg-flight-line" handles={["copy-address"]} onAction={(a) => { if (a === "copy-address") void navigator.clipboard?.writeText(place.address).catch(() => undefined); }} />
    </>
  );
}

/**
 * A small button that asks an EVM wallet to list the token (wallet_watchAsset, EIP-747). It shows only while an EVM wallet is connected and the token has an address on the network
 * the wallet is on now. A Solana wallet shows its tokens on its own, so there is nothing for it here.
 */
export function AddToWallet({ wallet, places, logo, wrap }: { wallet: string | null; places: readonly Place[]; logo?: string | null | undefined; /** A class for a line of its own around the button: the line is there only while the button is. */ wrap?: string }) {
  const [chainId, setChainId] = useState<number | null>(null);
  const [error, setError] = useState<ErrorView | null>(null);
  useEffect(() => {
    if (!wallet) { setChainId(null); return; }
    let live = true;
    let stop = () => {};
    // The wallet code is loaded only when a wallet is connected (it is not part of the first load).
    void import("../wallet/evm").then((m) => {
      if (!live) return;
      const read = () => { void m.readEvmChainId().then((n) => { if (live) setChainId(n); }, () => { if (live) setChainId(null); }); };
      read();
      stop = m.subscribeEvmChain(read);
    });
    return () => { live = false; stop(); };
  }, [wallet]);
  const here = wallet && chainId !== null ? places.find((x) => x.chainId === chainId) : undefined;
  if (!here) return null;
  const sym = here.symbol.slice(0, 11);
  const image = absolute(logo);
  const add = async () => {
    setError(null);
    try {
      await (await import("../wallet/evm")).watchEvmAsset({ address: here.address, symbol: sym, decimals: here.decimals, ...(image ? { image } : {}) });
    } catch (e) {
      setError(explain(new RowError("A18d", { sym }, wordsOf(e)), { lane: "evm" }));
    }
  };
  const body = (
    <>
      <Tip text={`Add ${sym} to wallet`} align="end" below><button type="button" className="sg-addw" aria-label={`Add ${sym} to wallet`} onClick={(e) => { e.stopPropagation(); void add(); }}><AddWalletIcon /></button></Tip>
      <ErrorNote view={error} className="sg-addw-err" handles={["copy-address"]} onAction={(a) => { if (a === "copy-address") void navigator.clipboard?.writeText(here.address).catch(() => undefined); }} />
    </>
  );
  return wrap ? <div className={wrap}>{body}</div> : body;
}
