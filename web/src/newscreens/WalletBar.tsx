import { Fragment, useEffect, useRef, useState } from "react";
import type { Lane } from "../wallet/controller";
import { CopyIcon, DisconnectIcon, WalletIcon } from "./icons";
import { WalletMark } from "./Marks";
import { Tip } from "./Tip";
import { shortAddress } from "./model";

export interface WalletBarProps {
  /** The connected wallet's address of each kind, or null. */
  wallets: Record<Lane, string | null>;
  /** The name each wallet gives itself, or null. */
  names: Record<Lane, string | null>;
  /** The icon each wallet announced about itself, or null. */
  icons?: Record<Lane, string | null>;
  /** The kinds of wallet the page's route needs. The add-chip and the first Connect ask only for these; a missing kind outside them is an optional item in a chip's menu. Default: both. */
  lanes?: Lane[];
  /** Opens the one chooser, listing the kinds named. */
  onConnect: (kinds: Lane[]) => void;
  onDisconnect: (lane: Lane) => void;
}

/** Solana first, then EVM: the order of the chooser and of the chips. */
const ORDER: Lane[] = ["solana", "evm"];
const KIND: Record<Lane, string> = { solana: "Solana", evm: "EVM" };

/**
 * The wallets in the top bar. None connected: one Connect, which opens the one chooser (Solana wallets, then EVM wallets). Connected: a chip per wallet, Solana first, each with a menu (address, copy, disconnect).
 * With one side only, the missing side is a button that opens the chooser for that kind (a dashed add-chip with a plus on a phone).
 */
export function WalletBar({ wallets, names, icons, lanes = ORDER, onConnect, onDisconnect }: WalletBarProps) {
  const root = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Lane | null>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (menu === null) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  // A wallet that was disconnected takes its menu with it.
  const open = menu !== null && wallets[menu] !== null ? menu : null;
  const none = wallets.solana === null && wallets.evm === null;
  const copy = (address: string) => {
    try {
      void navigator.clipboard.writeText(address).then(() => { setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1500); }, () => {});
    } catch { /* no clipboard here: the address is on screen in the chip */ }
  };
  const label = (lane: Lane) => names[lane] ?? `${KIND[lane]} wallet`;
  return (
    <div className="sg-wallets" ref={root}>
      {none ? (
        <button type="button" className="sg-connect solid" aria-haspopup="dialog" aria-label="Connect a wallet" onClick={() => onConnect(ORDER.filter((l) => lanes.includes(l)))}><WalletIcon />Connect</button>
      ) : ORDER.map((lane) => {
        const address = wallets[lane];
        return address ? (
          <Fragment key={lane}>
            <Tip text={open === lane ? null : `${label(lane)} ${shortAddress(address)}`} align="end" below>
              <button type="button" className="sg-chip" aria-expanded={open === lane} aria-label={`${label(lane)} ${shortAddress(address)}`} onClick={() => { setCopied(false); setMenu(open === lane ? null : lane); }}>
                <WalletMark icon={icons?.[lane]} /><span className="addr">{shortAddress(address)}</span><i aria-hidden="true" />
              </button>
            </Tip>
            {open === lane && (
              <div className="sg-menu" role="group" aria-label="Wallet">
                <div className="sg-menu-head sg-who">
                  <WalletMark icon={icons?.[lane]} size={24} />
                  <span className="t"><b className="who">{label(lane)}</b><span className="addr">{shortAddress(address)}</span></span>
                </div>
                <button type="button" className="sg-mi" onClick={() => copy(address)}>{copied ? "Copied" : "Copy address"}<CopyIcon /></button>
                {ORDER.filter((l) => wallets[l] === null && !lanes.includes(l)).map((l) => (
                  <button key={l} type="button" className="sg-mi" aria-haspopup="dialog" onClick={() => { setMenu(null); onConnect([l]); }}>Connect {KIND[l]} wallet<WalletIcon /></button>
                ))}
                <button type="button" className="sg-mi out" onClick={() => { setMenu(null); onDisconnect(lane); }}>Disconnect<DisconnectIcon /></button>
              </div>
            )}
          </Fragment>
        ) : lanes.includes(lane) ? (
          <span key={lane} className="sg-add">
            <button type="button" className="sg-connect dt" aria-haspopup="dialog" onClick={() => onConnect([lane])}>Connect {KIND[lane]}</button>
            <Tip text={`Connect ${KIND[lane]} wallet`} align="end" below><button type="button" className="sg-chip add" aria-haspopup="dialog" aria-label={`Connect ${KIND[lane]} wallet`} onClick={() => onConnect([lane])}><WalletMark icon={null} /><span className="plus" aria-hidden="true">+</span></button></Tip>
          </span>
        ) : null;
      })}
    </div>
  );
}
