import type { MintFacts } from "../addtoken/api";
import { explorerUrl, originLines, refusalDetails, refusalText, safeLink, type OriginNotesData } from "../addtoken/model";
import type { TransferView } from "../app/api";
import { DetailsLine, ErrorNote } from "./ErrorNote";
import { buildView, type ErrorView } from "../errors/view";
import { ApiFailure } from "../errors/classes";
import { explain } from "../errors/explain";
import type { SolanaNetwork } from "../app/network";

// Lines on the screens: the refusal with the issuer's link, the stop of a step with the issuer to link, and the notes on a pasted EVM token's card. Each is a fact in plain words; a link is only ever an http or https address.

/** The words of a refusal: its plain line, and for a mint that moves by its issuer's own bridge the link to the issuer's page, when the book gave one. */
export function RefusalLine({ f }: { f: Pick<MintFacts, "reason" | "issuer"> & { symbol?: string | null } }) {
  const line = refusalText(f);
  const href = f.reason === "moves_by_issuer" ? safeLink(f.issuer?.url) : null;
  const details = refusalDetails(f) ?? (f.reason ? f.reason : null);
  return <>{line}{href && <> <a href={href} target="_blank" rel="noopener noreferrer" aria-label="Open the source page">↗</a></>}{details && <DetailsLine text={details} />}</>;
}

/** What stops a step (the account-state check, AGGLAYER_TOKEN2022_OUT): where, and for a frozen account the issuer. The words are the table's. */
export interface Stop { code: "account_frozen" | "memo_required" | "cpi_guard_on"; where: "wallet" | "rome" | "escrow"; issuer?: string | undefined }

/** The line for a quote that has no steps: the stop the API names, or the reason it gives as a code. Its own words are the Details. */
export function noStepsView(q: { why?: string | undefined; stop?: Stop | undefined; unavailable?: { steps?: string | undefined } | undefined; direction?: "out" | "in" | undefined; source?: { name: string } | undefined; destination?: { name: string } | undefined }, sym: string | null): ErrorView {
  const own = q.unavailable?.steps;
  // The chain that is not Rome: where the tokens go on a send out, where they come from on a send in.
  const outside = q.direction === "out" ? q.destination?.name : q.direction === "in" ? q.source?.name : undefined;
  const base = { ...(sym ? { sym } : {}), ...(outside ? { chain: outside } : {}) };
  if (q.stop) return explain(new ApiFailure(409, q.stop.code, own ?? "", { account: q.stop.where }), { ...base, where: "quote" });
  if (q.why === "no_recipient") return buildView("C34", { ...base, variant: "recipient" }, [own]);
  if (q.why === "unknown_token") return buildView("C34", { ...base, variant: "token" }, [own]);
  return buildView("C34", { ...base, variant: "chain" }, [own]);
}

/** The issuer of a frozen account, linked in the explorer. */
export function StopLink({ stop, solana }: { stop?: Stop | undefined; solana: SolanaNetwork | null }) {
  const issuer = stop?.code === "account_frozen" && stop.issuer && solana ? explorerUrl(stop.issuer, solana) : null;
  return issuer ? <> <a href={issuer} target="_blank" rel="noopener noreferrer">Issuer ↗</a></> : null;
}

/**
 * What the API says of a deposit that waits for its claim into Rome (AGGLAYER_CLAIM_GUARDS): a token the book stopped (its reason, with the book's link, and no claim button: claimKind gives none). Nothing for any other row.
 */
export function ClaimCaution({ t, flight = false }: { t: Pick<TransferView, "stopped"> & { token?: { symbol: string | null } | undefined }; flight?: boolean }) {
  if (t.stopped) {
    const href = safeLink(t.stopped.url);
    // The book's reason is its own words: Details, never the line.
    const view = buildView("B2a", t.token?.symbol ? { sym: t.token.symbol } : {}, [t.stopped.reason]);
    return <ErrorNote view={view} className={flight ? "sg-note" : "sg-row-err"}>{href && <> <a href={href} target="_blank" rel="noopener noreferrer" aria-label="Open the source page">↗</a></>}</ErrorNote>;
  }
  return null;
}

/** The notes on a pasted EVM token's card: the issuer row with its link, the permissioned hint, the upgradeable line. Nothing for a token the book has no word on. */
export function OriginNotes({ notes }: { notes: OriginNotesData | undefined }) {
  const lines = originLines(notes);
  if (lines.length === 0) return null;
  return (
    <ul className="sg-notes">
      {lines.map((l) => <li key={l.text}>{l.text}{l.href && <> <a href={l.href} target="_blank" rel="noopener noreferrer" aria-label={`${l.text}: open the page`}>↗</a></>}</li>)}
    </ul>
  );
}
