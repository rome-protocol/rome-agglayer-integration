import { useLayoutEffect } from "react";
import { authorizeReceiveFee, type FeeRead } from "./flightFacts";
import { Tip } from "./Tip";

/** The lines under Receive, as the canvas writes them. The wallet is named by the name it gives itself, and "your wallet" when it gives none (the source holds no wallet brand). */
export const receiveLine = (wallet: string | null): string => `Usually one approval in ${wallet ?? "your wallet"}.`;
/** The caveat of that line, in its tooltip. */
export const ANOTHER_APPROVAL = "If another is needed, we'll show it before you sign.";
export const PAYS_LINE = "Solana fee from your wallet.";

/** The lines themselves: the first, then (on the Arriving screen) who pays the Solana fee, then the bridge fee once it is known (`fee`: its amount, or "none"). */
export function ReceiveLines({ fee, own, wallet }: { fee: string | null; own: boolean; wallet: string | null }) {
  return <><Tip text={ANOTHER_APPROVAL} cue align="start" focusable><span>{receiveLine(wallet)}</span></Tip>{own && <><br />{PAYS_LINE}</>}{fee !== null && <><br />{`Bridge fee: ${fee}`}</>}</>;
}

/**
 * The lines under a Receive button. `read`: the fee read from the steps API (`useReceiveFee`; null until known). `noFee`: the Receive went the way that takes no fee. `feeOn`: the API's fee switch; off, the fee line says none and nothing is read.
 * `wallet`: the connected Solana wallet. `name`: what that wallet calls itself.
 * The fee a click may sign is authorized here, from the render that prints the "Bridge fee:" line, and only while the line is on screen: the fee printed, or none when the line says none.
 */
export function ReceiveNote({ read, wallet, name, own, feeOn, noFee = false }: { read: FeeRead | null; wallet: string | null; name: string | null; own: boolean; feeOn: boolean; noFee?: boolean }) {
  const none = !feeOn || noFee;
  useLayoutEffect(() => {
    if (wallet === null || (!none && read === null)) return undefined;
    return authorizeReceiveFee(wallet, none ? null : read?.fee ?? null);
  }, [wallet, none, read]);
  return <ReceiveLines fee={none ? "none" : read?.text ?? null} own={own} wallet={name} />;
}
