import { useEffect, useState } from "react";
import type { ChainView, TransferView } from "../app/api";
import { romeNameOf } from "../app/rome";
import { findRomeCopyShared } from "../addtoken/copyCache";
import { copyKey } from "../addtoken/useRomeCopy";
import type { RomeCopy } from "../addtoken/romeTokens";
import { CopyIcon, OutIcon } from "./icons";
import { explorerOf, shortAddress } from "./model";
import { landedOnRome, type Landed } from "./landed";
import { Tip } from "./Tip";

/** How long to wait before asking again for the copy of a token whose claim was just sent (the Rome chain has not made it yet), and how many times. */
const RETRY_MS = 5000;
const RETRIES = 6;

/** The copy the API says a landed token has on its Rome chain, still with no path into Solana: null while it is asked, when there is none, and when nothing is asked (`landed` null). */
export function useLandedCopy(landed: Landed | null, retry: boolean): RomeCopy | null {
  const key = landed ? copyKey(landed.origin, [landed.chain.networkId]) : "";
  const [found, setFound] = useState<{ key: string; copy: RomeCopy | null }>({ key: "", copy: null });
  useEffect(() => {
    if (!landed) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const ask = (fresh: boolean) => {
      void findRomeCopyShared(landed.origin, [landed.chain.networkId], { fresh }).then((copy) => {
        if (!live) return;
        setFound({ key, copy });
        if (!copy && retry && ++tries <= RETRIES) timer = setTimeout(() => ask(true), RETRY_MS);
      }, () => undefined);
    };
    ask(false);
    return () => { live = false; clearTimeout(timer); };
  }, [key, retry]);
  return landed && found.key === key ? found.copy : null;
}

export function CopyAddress({ address, label }: { address: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    try {
      void navigator.clipboard.writeText(address).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => {});
    } catch { /* no clipboard here: the address is in the explorer link */ }
  };
  return <button type="button" className="sg-copy" aria-label={label} onClick={copy}>{done ? "Copied" : <CopyIcon size={13} />}</button>;
}

/** "LINK is on Rome Alpha", with the token's address there (short, to copy, and in the explorer) and the button that makes it bridgeable to Solana. */
export function OnRomeLine({ symbol, chain, address, onMake }: { symbol: string | null; chain: ChainView; address: string; onMake: () => void }) {
  const where = romeNameOf(chain);
  const shown = symbol ?? "Your token";
  const name = symbol ?? "the token";
  const base = explorerOf(chain);
  return (
    <div className="sg-onrome">
      <span className="sg-sub" role="status"><b>{shown}</b> is on {where}</span>
      <span className="sg-onrome-addr">
        <Tip text={address} cue align="start" focusable><span className="mono">{shortAddress(address)}</span></Tip>
        <CopyAddress address={address} label={`Copy the ${name} address on ${where}`} />
        {base && <a href={`${base}/address/${address}`} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} on ${where} in the explorer`}><OutIcon size={13} /></a>}
      </span>
      <button type="button" className="sg-act" onClick={onMake}>Make it bridgeable to Solana</button>
    </div>
  );
}

/**
 * For a transfer into a Rome chain whose token has landed there and has no path into Solana yet: where the token is and the button that makes it bridgeable to Solana. Nothing for any other transfer, and nothing
 * without `onMake` (a deployment that does not set tokens up). The address is the API's. `justClaimed`: the claim was sent from this page, so the copy is asked again a few times until the Rome chain has it.
 */
export function OnRome({ t, chains, justClaimed = false, onMake, copy: asked }: { t: TransferView; chains: readonly ChainView[] | null | undefined; justClaimed?: boolean; onMake: ((copy: RomeCopy) => void) | undefined; /** The copy, already asked by the card (it needs to know whether this line is drawn); `null`: none. Left out, this line asks for itself. */ copy?: RomeCopy | null }) {
  const landed = onMake ? landedOnRome(t, chains, justClaimed) : null;
  const own = useLandedCopy(asked === undefined ? landed : null, justClaimed);
  const copy = asked === undefined ? own : asked;
  if (!landed || !copy || !onMake) return null;
  return <OnRomeLine symbol={landed.symbol} chain={landed.chain} address={copy.address} onMake={() => onMake(copy)} />;
}
