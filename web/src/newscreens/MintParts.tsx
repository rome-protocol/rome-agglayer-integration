import type { ReactNode } from "react";
import type { MintFacts } from "../addtoken/api";
import { FREEZE_TEXT, explorerUrl, feeRows, featureLines, supplyText } from "../addtoken/model";
import type { SolanaNetwork } from "../app/network";
import { VerifiedMark } from "./About";
import type { Saved } from "./favorites";
import { shortAddress } from "./model";
import { TokenMark } from "./Parts";
import { Star } from "./Star";
import { Tip } from "./Tip";
import { LookalikeLine, UnverifiedTag } from "./Unverified";
import { NO_LOOK, type Look } from "./lookalike";

/** An answer to a paste that is drawn under the page card: a row with the token and its button, a plain line, or (bad) a refusal. */
export function Answer({ tone = "", loose = false, children, role }: { tone?: "bad" | "quiet" | ""; /** A longer line is set at 1.5. */ loose?: boolean; children: ReactNode; role?: "alert" | "status" }) {
  return <div className={`sg-ans${tone ? ` ${tone}` : ""}${loose ? " loose" : ""}`} role={role}>{children}</div>;
}

const Authority = ({ a }: { a: string | null }) => (a ? <Tip text={a} cue align="end" focusable><span className="mono">{shortAddress(a)}</span></Tip> : <>none</>);

/** The token's facts as its mint declares them: its mark, name, symbol and mint, then the decimals, supply and authorities. */
export function Facts({ f, symbol, solana, details = false, star, rows, look = NO_LOOK }: { f: MintFacts; /** Not on the verified list, or a verified symbol's look-alike. */ look?: Look; symbol: string | null; solana: SolanaNetwork | null; details?: boolean | undefined; star?: StarProps | undefined; /** More rows under the facts (what adding costs, who pays). */ rows?: ReactNode }) {
  // A listed token's own logo (the registry's, or the mint's stored by the API), whatever the token details switch says, and with it on its Verified mark; a mint pasted for the first time has neither and shows letters.
  if (f.decimals === null || f.supply === null) return null;
  const features = f.tokenProgram === "token-2022" ? featureLines(f.extensions) : [];
  const shown = symbol ?? shortAddress(f.mint);
  return (
    <div className="sg-fcard" role="group" aria-label="About this token">
      <div className="sg-fhead">
        <TokenMark symbol={shown} logo={f.token?.logo} size={38} />
        <span className="sg-fnames">
          <b>{shown}{details && f.token?.verified === true && <VerifiedMark />}<UnverifiedTag look={look} /></b>
          <small>
            {f.name ?? "none declared"}{symbol && <> · <Tip text={f.mint} cue align="start" focusable><span className="addr">{shortAddress(f.mint)}</span></Tip></>}
            {solana && <> <a href={explorerUrl(f.mint, solana)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${shown} in the explorer`}>↗</a></>}
          </small>
        </span>
        {star && <Star on={star.on} name={shown} onToggle={star.onToggle} />}
      </div>
      <LookalikeLine look={look} />
      <dl className="sg-frows">
        <div><dt>Decimals</dt><dd>{f.decimals}</dd></div>
        <div><dt>Supply</dt><dd>{supplyText(f.supply, f.decimals)}</dd></div>
        <div><dt>Mint authority</dt><dd><Authority a={f.mintAuthority} /></dd></div>
        <div><dt>Freeze authority</dt><dd><Authority a={f.freezeAuthority} /></dd></div>
        {features.length > 0 && <div><dt>Token-2022 features</dt><dd className="txt">{features.join(", ")}</dd></div>}
        {/* The cards, sent only with AGGLAYER_TOKEN2022_OUT on: the freeze text, then the fee card. */}
        {f.cards?.freeze && <div><dt>Freeze</dt><dd className="txt">{FREEZE_TEXT}</dd></div>}
        {f.cards?.fee && feeRows(f.cards.fee, f.decimals, shown).map((r) => <div key={r.label}><dt>{r.label}</dt><dd className={r.address ? undefined : "txt"}>{r.address ? <Authority a={r.value} /> : r.value}</dd></div>)}
        {rows}
      </dl>
    </div>
  );
}

/** What the card's star needs: whether the token is a favorite, and the tap. */
export interface StarProps { on: boolean; onToggle: () => void }

/** A mint's facts as the favorites keep the token: its mint, and what it is called. */
export const savedFacts = (f: MintFacts, symbol: string | null): Saved => {
  const called = symbol ?? f.token?.symbol ?? f.symbol;
  return { where: "solana", address: f.mint, ...(called ? { symbol: called } : {}), ...(f.name ? { name: f.name } : {}) };
};

