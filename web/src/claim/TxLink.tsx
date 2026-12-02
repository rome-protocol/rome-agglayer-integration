import type { ClaimUi } from "./run";

const short = (signature: string): string => (signature.length > 12 ? `${signature.slice(0, 4)}…${signature.slice(-4)}` : signature);

/** The transaction after the line, in its explorer: a claim's on the destination chain (an arrow), a Receive's Solana signature (short, with its arrow). Nothing for any other line. */
export function TxLink({ ui }: { ui: ClaimUi }) {
  if (ui.kind !== "done") return null;
  if (ui.signature) {
    return ui.link
      ? <> <a href={ui.link} target="_blank" rel="noopener noreferrer" aria-label="Open the Solana transaction in the explorer">{short(ui.signature)} ↗</a></>
      : <> <span title={ui.signature}>{short(ui.signature)}</span></>;
  }
  if (!ui.link) return null;
  return <> <a href={ui.link} target="_blank" rel="noopener noreferrer" aria-label="Open the claim in the explorer">↗</a></>;
}
