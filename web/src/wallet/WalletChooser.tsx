"use client";

import { useEffect, useState } from "react";
import { walletIcon, type Lane, type WalletOption } from "./controller";
import { useWallet, useWalletController } from "./WalletProvider";
import { sayRow } from "../errors/classes";
import { isPhone, walletLinks } from "./walletLinks";
import "./chooser.css";

const GROUPS: { lane: Lane; title: string; none: string }[] = [
  { lane: "solana", title: "Solana wallets", none: sayRow("A24", { kind: "Solana" }) ?? "" },
  { lane: "evm", title: "EVM wallets", none: sayRow("A24", { kind: "EVM" }) ?? "" },
];

/** The chooser: wallets grouped by kind, Solana wallets first. The names come from the wallets themselves; nothing here claims support for any. */
export function WalletChooserView({ options, onPick, kinds, phone = false, page = null, busy = false }: { options: WalletOption[]; onPick: (o: WalletOption) => void; kinds?: Lane[]; /** A connection is under way: the buttons are off and say so. */ busy?: boolean; /** A phone: a kind with no wallet offers "Open in <wallet>" for this page, else "Get <wallet>". */ phone?: boolean; page?: string | null }) {
  return (
    <div className="chooser">
      {GROUPS.filter((g) => !kinds || kinds.includes(g.lane)).map((g) => {
        const list = options.filter((o) => o.lane === g.lane);
        return (
          <section key={g.lane}>
            <h3>{g.title}</h3>
            {list.length === 0 ? (
              <>
                <p className="muted">{g.none}</p>
                <ul className="wallet-links">
                  {walletLinks(g.lane, phone, page).map((l) => (
                    <li key={l.name}>
                      <a className="wallet" href={l.href} {...(l.deep ? {} : { target: "_blank" })} rel="noopener noreferrer">
                        {l.label}<span className="out" aria-hidden="true">↗</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <ul>
                {list.map((o) => {
                  const icon = walletIcon(o.icon);
                  return (
                    <li key={`${o.lane}:${o.id}`}>
                      <button type="button" className="wallet" disabled={o.unsupported !== undefined || busy} aria-describedby={o.unsupported ? `why-${o.lane}-${o.id}` : undefined} onClick={() => onPick(o)}>
                        {icon ? <img src={icon} alt="" width={24} height={24} /> : <span className="dot" aria-hidden="true" />}
                        {o.name}{busy && <span className="muted"> · Connecting…</span>}
                      </button>
                      {o.unsupported && <p className="muted why" id={`why-${o.lane}-${o.id}`}>{o.unsupported}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

export default function WalletChooser({ onDone, kinds }: { onDone: () => void; kinds?: Lane[] }) {
  const controller = useWalletController();
  const { busy } = useWallet();
  const [options, setOptions] = useState<WalletOption[] | null>(null);
  useEffect(() => { void controller.list().then(setOptions, () => setOptions([])); }, [controller]);
  if (!options) return <p className="muted" aria-busy="true">Looking for wallets…</p>;
  return (
    <WalletChooserView
      options={options}
      {...(kinds ? { kinds } : {})}
      phone={isPhone(typeof navigator === "undefined" ? null : navigator)}
      page={typeof location === "undefined" ? null : location.href}
      busy={busy}
      onPick={(o) => void controller.connect(o).then(() => { if (!controller.getState().error) onDone(); })}
    />
  );
}
