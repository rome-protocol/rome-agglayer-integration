// How the page writes a token amount it shows, at most 2 decimals from 1,000, 4 from 1 and 6 below 1,
// trailing zeros dropped, the whole part always in full and grouped (a person's own amount is never compacted). It works on the decimal text (units.ts formatUnits), so a 9 or 18 place amount loses nothing to a float, and it
// cuts: a held amount is never shown larger than it is. Only for what is held or listed; the box a person types in, the Bridge button, You receive and every amount sent to the
// API keep every digit. Words and dashes pass as they are.
import type { CSSProperties } from "react";
import { groupDigits } from "./units";

const PLAIN = /^(\d+)(?:\.(\d+))?$/;
const DUST = "<0.000001";

const cut = (frac: string, places: number): string => frac.slice(0, places).replace(/0+$/, "");

export function fmtAmount(text: string): string {
  const m = PLAIN.exec(text);
  if (!m) return text;
  const whole = m[1]!.replace(/^0+(?=\d)/, "");
  const frac = m[2] ?? "";
  if (/^0*$/.test(whole + frac)) return "0";
  const places = whole.length >= 4 ? 2 : whole !== "0" ? 4 : 6;
  const kept = cut(frac, places);
  if (whole === "0" && kept === "") return DUST;
  return `${groupDigits(whole)}${kept ? `.${kept}` : ""}`;
}

/** The whole amount, grouped, when the short figure leaves digits out (it is cut or dust); null when the short figure says it all. It goes in the figure's tooltip. */
export function amountNote(text: string): string | null {
  const m = PLAIN.exec(text);
  if (!m) return null;
  const exact = groupDigits(`${m[1]!.replace(/^0+(?=\d)/, "")}${(m[2] ?? "").replace(/0+$/, "") ? `.${m[2]!.replace(/0+$/, "")}` : ""}`);
  return /^0*(\.0*)?$/.test(text) || fmtAmount(text) === exact ? null : exact;
}

/** The length of a headline figure, for the big numerals: the font shrinks so a long figure fits its box (theme.css, --n). */
export const figStyle = (text: string): CSSProperties => ({ "--n": text.length } as CSSProperties);
