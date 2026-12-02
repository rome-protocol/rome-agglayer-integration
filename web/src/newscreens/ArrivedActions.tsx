import { useEffect, useId, useRef, useState } from "react";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { evmNetworkOf } from "../app/networks";
import { sentTo } from "../claim/model";
import { wordsOf } from "../errors/explain";
import type { ErrorView } from "../errors/view";
import { endsOf } from "../status/model";
import { RowError, explain, isRejected } from "../wallet/errors";
import type { AnnouncedWallet } from "../wallet/evm";
import { AddToWalletButton, absolute, placesOf, type Place } from "./AddToWallet";
import { ErrorNote } from "./ErrorNote";
import { CheckIcon, ChevronDown, OutIcon } from "./icons";
import { WalletMark } from "./Marks";
import { explorerOf, shortAddress, solanaAddressUrl } from "./model";

/** A copy button with words: "Copy address", then "Copied" for a moment. No clipboard here: the explorer link has the address. */
function CopyText({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    try {
      void navigator.clipboard.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => {});
    } catch { /* no clipboard here */ }
  };
  return <button type="button" className="sg-quiet" onClick={copy}>{done ? "Copied" : label}</button>;
}

/** An explorer link of the quiet row. */
const OutLink = ({ href, label, aria }: { href: string; label: string; aria: string }) => (
  <a className="sg-quiet" href={href} target="_blank" rel="noopener noreferrer" aria-label={aria}>{label}<OutIcon size={12} /></a>
);

export interface ArrivedActionsProps {
  t: TransferView;
  chains: ChainView[] | null;
  /** The EVM chain the token arrived on; undefined for a Solana wallet. */
  dest: ChainView | undefined;
  /** The token from the list, when the list holds it (its mint, and its address on a chain when the arrival fact is not there). */
  landed: TokenEntry | undefined;
  logo: string | null;
  /** The last step's transaction in its explorer. */
  link: string | null;
  /** The connected EVM wallet: its address, name and icon. */
  wallet: string | null;
  walletName: string | null;
  walletIcon: string | null;
  /** Opens the wallet chooser (no EVM wallet connected). */
  onConnect: (() => void) | undefined;
  /** The "is on Rome" line is drawn: it already has the address, Copy and the explorer link. */
  romeLine: boolean;
  /** The card says the token is not the verified one it looks like ("Not the verified USDC."): no Add is offered then. */
  lookalike: boolean;
}

/**
 * What a transfer that has arrived offers (AGGLAYER_ARRIVED_ACTIONS): for an EVM destination, Add to wallet (the connected wallet, or another announced one from the "Another wallet" menu), the token's address to copy, its explorer page
 * and the transaction; for a Solana wallet the mint to copy, its explorer page and the transaction. The address comes from the arrival fact the API says for this transfer; the token list is only the fallback. Nothing is signed: listing a token is a request to the wallet.
 */
export function ArrivedActions({ t, chains, dest, landed, logo, link, wallet, walletName, walletIcon, onConnect, romeLine, lookalike }: ArrivedActionsProps) {
  const toSolana = endsOf(t).destination?.solana === true;
  const arrival = t.arrival ?? null;
  // Where the token is on the destination: the API's fact for this transfer, else the token list's address (never a chain's own coin: no address, no Add).
  const place: Place | undefined = toSolana ? undefined
    : arrival && /^0x[0-9a-fA-F]{40}$/.test(arrival.address) ? { chainId: arrival.chainId, address: arrival.address, symbol: arrival.symbol, decimals: arrival.decimals }
    : placesOf(landed, dest ? [dest] : [])[0];
  const sym = place?.symbol.slice(0, 11) ?? "";
  const canAdd = place !== undefined && !lookalike;
  const base = explorerOf(dest);
  const solanaChain = chains?.find((c) => c.networkId === t.destination?.networkId)?.solana ?? null;
  const mint = toSolana ? landed?.mint ?? null : null;

  // The other EVM wallets this browser announced (not the connected one), read while a wallet is connected: only then is "Another wallet" a choice.
  const [others, setOthers] = useState<AnnouncedWallet[]>([]);
  useEffect(() => {
    if (!wallet || !canAdd) { setOthers([]); return undefined; }
    let live = true;
    void import("../wallet/evm").then((m) => m.listEvmWallets()).then((all) => { if (live) setOthers(all.filter((w) => !w.connected)); }, () => { if (live) setOthers([]); });
    return () => { live = false; };
  }, [wallet, canAdd]);

  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<Record<string, true>>({});
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ErrorView | null>(null);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    // Escape closes the menu wherever the focus is (it stays on the trigger when the menu opens; captured, so a card behind does not close with it), and the focus stays on the trigger.
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); root.current?.querySelector<HTMLElement>("[aria-haspopup='menu']")?.focus(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape, true); };
  }, [open]);

  const addIn = async (w: AnnouncedWallet) => {
    if (!place) return;
    setOpen(false);
    setError(null);
    setBusy(w.id);
    try {
      const m = await import("../wallet/evm");
      const image = absolute(logo);
      const ok = await m.watchEvmAssetIn(w.id, { address: place.address, symbol: sym, decimals: place.decimals, ...(image ? { image } : {}) }, { chainId: place.chainId, add: evmNetworkOf(chains, place.chainId) });
      if (ok) { setAdded((a) => ({ ...a, [w.id]: true })); setLast(w.id); }
    } catch (e) {
      // The person said no (to the switch, to adding the chain, or to the token): nothing is said. A wallet that cannot do it, or will not answer without being connected: the table's line and Copy address.
      if (!isRejected(e) && !(e instanceof RowError && e.row === "A9a")) setError(explain(new RowError("A18d", { sym, wallet: w.name }, wordsOf(e)), { lane: "evm" }));
    } finally {
      setBusy(null);
    }
  };
  const copyAddress = () => {
    if (!place) return;
    try {
      void navigator.clipboard.writeText(place.address).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {});
    } catch { /* no clipboard here */ }
  };

  const notRecipient = !toSolana && canAdd && wallet !== null && !!t.recipient && !sentTo(t, wallet);
  const lastName = last ? others.find((w) => w.id === last)?.name ?? null : null;
  const pageHref = place && base ? `${base}/address/${place.address}` : null;
  const mintHref = mint && solanaChain ? solanaAddressUrl(mint, solanaChain) : null;
  const anyRow = (canAdd && others.length > 0) || (!!place && !romeLine) || mint !== null || link !== null;
  return (
    <div className="sg-arrived-acts" ref={root}>
      {canAdd && <AddToWalletButton key={`${wallet ?? ""}|${place.address}`} wallet={wallet} place={place} chains={chains} logo={logo} arrived={{ name: walletName, icon: walletIcon, onConnect }} />}
      {notRecipient && <p className="sg-flight-line" role="status">Sent to {shortAddress(t.recipient as string)}, not the account connected.</p>}
      {anyRow && (
        <div className="sg-acts-row">
          {canAdd && others.length > 0 && (
            <span className="sg-acts-menu">
              <button type="button" className="sg-quiet" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={busy !== null} onClick={() => setOpen((o) => !o)}>Another wallet<ChevronDown size={11} /></button>
              {open && (
                <div className="sg-menu" id={menuId} role="menu" aria-label="Another wallet">
                  <div className="sg-menu-head"><span className="who">Add {sym} to</span></div>
                  {others.map((w) => (
                    <button key={w.id} type="button" className="sg-mi" role="menuitem" onClick={() => void addIn(w)}>
                      <span className="sg-mi-wallet"><WalletMark icon={w.icon ?? null} size={18} />{w.name}</span>
                      {added[w.id] && <CheckIcon size={13} />}
                    </button>
                  ))}
                </div>
              )}
            </span>
          )}
          {place && !romeLine && <button type="button" className="sg-quiet" onClick={copyAddress}>{copied ? "Copied" : "Copy address"}</button>}
          {place && !romeLine && pageHref && <OutLink href={pageHref} label="Token" aria={`Open ${sym} in the explorer`} />}
          {mint && <CopyText value={mint} label="Copy mint address" />}
          {mintHref && <OutLink href={mintHref} label="Token" aria={`Open ${t.token?.symbol ?? "the token"} in the explorer`} />}
          {link && <OutLink href={link} label="Transaction" aria="Open the transaction in the explorer" />}
        </div>
      )}
      {lastName && <p className="sg-flight-line sg-added" role="status"><CheckIcon size={12} /> {sym} added to {lastName}</p>}
      <ErrorNote view={error} className="sg-flight-line" handles={["copy-address"]} onAction={(a) => { if (a === "copy-address" && place) void navigator.clipboard?.writeText(place.address).catch(() => undefined); }} />
    </div>
  );
}
