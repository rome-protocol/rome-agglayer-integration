"use client";

import { useLayoutEffect, useRef, type ClipboardEvent, type CSSProperties } from "react";
import { amountNote, fmtAmount } from "../app/format";
import { groupDigits } from "../app/units";
import { Tip } from "./Tip";

/**
 * The frame tells the figure how many characters it holds (--n) and how many its widest part holds (--p: the whole number, or the point with its decimals); the figure shrinks to fit the frame's width (see.sg-amount):
 * by --n down to a floor, and past that, when a part alone is wider than a line, by --p a little further, so a part is never broken to fit.
 */
const frameOf = (text: string): CSSProperties => {
  const dot = text.indexOf(".");
  const widest = dot < 0 ? text.length : Math.max(dot, text.length - dot);
  return { "--n": Math.max(text.length, 1), "--p": Math.max(widest, 1) } as CSSProperties;
};

/** An invisible break (a zero-width space) given to the box before the point of a long figure: the one place the drawn figure breaks (see AfterPoint), so the box breaks there too. */
export const BREAK = "\u200b";
/** A figure this long can wrap on a phone (below this it never does, so the box holds it as typed). */
const LONG_FIGURE = 12;
const WITH_DECIMALS = /^[\d,]+\.\d+$/;

/** What the box holds for `text`: a long figure with decimals gets the break before its point. */
export const withBreak = (text: string): string => (text.length >= LONG_FIGURE && WITH_DECIMALS.test(text) ? text.replace(".", `${BREAK}.`) : text);
/** The plain figure of what the box holds. */
export const withoutBreak = (shown: string): string => shown.replaceAll(BREAK, "");
/** The place in the plain figure of a place `at` in what the box holds (the two sides of the break are one place). */
export const typedIndex = (shown: string, at: number): number => { const z = shown.indexOf(BREAK); return z >= 0 && at > z ? at - 1 : at; };
/** The place in what the box will hold of a place `at` in the plain figure `text`. */
export const shownIndex = (text: string, at: number): number => { const shown = withBreak(text); const z = shown.indexOf(BREAK); return z >= 0 && at > z ? at + 1 : at; };

/**
 * The amount you send: a box of one row that takes plain digits and no line break. What a person sees is the figure under it (the same text, the same size), which wraps by the one rule of every amount
 * on the page: at the decimal point only (see AfterPoint). The box lies over the figure with its text clear, so the caret and the typing are the box's own. A long figure's box holds an invisible break
 * before its point, so the box wraps where the figure does and a tap or a selection lands on the digit that is drawn; the page is only ever given the plain figure.
 */
export function AmountInput({ value, invalid, onPaste, onChange }: { value: string; invalid: boolean; onPaste: () => void; onChange: (text: string) => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  /** Where the caret goes once the page has taken the plain figure `text` (a place in it); a figure the page refused is never the one it was kept for. */
  const caret = useRef<{ start: number; end: number; text: string } | null>(null);
  const shown = withBreak(value);
  // An edit can add or take away the break, which makes the browser put the caret at the end: it is put back at the digit it was at.
  useLayoutEffect(() => {
    const at = caret.current;
    caret.current = null;
    const el = box.current;
    if (at && el && document.activeElement === el && at.text === value) el.setSelectionRange(shownIndex(value, at.start), shownIndex(value, at.end));
  });
  const take = (el: HTMLTextAreaElement) => {
    const text = withoutBreak(el.value);
    caret.current = { start: typedIndex(el.value, el.selectionStart), end: typedIndex(el.value, el.selectionEnd), text };
    onChange(text);
  };
  // A selection that holds the break is copied or cut as the plain figure.
  const clip = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const picked = el.value.slice(el.selectionStart, el.selectionEnd);
    if (!picked.includes(BREAK)) return;
    e.clipboardData.setData("text/plain", withoutBreak(picked));
    e.preventDefault();
    if (e.type !== "cut") return;
    const plain = withoutBreak(el.value);
    const [from, to] = [typedIndex(el.value, el.selectionStart), typedIndex(el.value, el.selectionEnd)];
    const text = plain.slice(0, from) + plain.slice(to);
    caret.current = { start: from, end: from, text };
    onChange(text);
  };
  return (
    <label className="sg-amount-label" style={frameOf(value)}>
      <span className={`sg-amount mirror${invalid ? " bad" : ""}`} aria-hidden="true">{value === "" ? "\u200b" : <AfterPoint text={value} />}</span>
      <textarea
        ref={box} className="sg-amount" rows={1} inputMode="decimal" autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="0" aria-label="Amount you send" aria-invalid={invalid ? true : undefined}
        value={shown} onPaste={onPaste} onCopy={clip} onCut={clip} onChange={(e) => take(e.target)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
      />
    </label>
  );
}

/**
 * A figure with decimals is two parts, the whole number and the point with its decimals. When the figure does not fit one line (after its shrink step) the second part goes down whole:
 * the whole number on the first line, ".123456789" on the next, both at the right. It never breaks inside the whole number or the decimals, and the point never ends a line alone. (A part wider than the line itself, which no shrink can fit, is the one thing that breaks anywhere, so it is never cut off.)
 */
export function AfterPoint({ text }: { text: string }) {
  const dot = /^([\d,]+)(\.\d+)$/.exec(text);
  if (dot) return <><span className="sg-whole">{dot[1]}</span><span className="sg-dec">{dot[2]}</span></>;
  // A whole number (or one with a point being typed) is one piece, never split; words and dashes are plain text.
  return /^[\d,]+\.?$/.test(text) ? <span className="sg-whole">{text}</span> : <>{text}</>;
}

/** The amount you receive, written with thousands separators. A long figure with decimals wraps at its point (see AfterPoint). */
export function AmountFigure({ text, shown }: { text: string | null; shown: boolean }) {
  const written = groupDigits(text ?? "0");
  return (
    <span className="sg-amount-label" style={frameOf(written)}>
      <span className={`sg-amount${shown ? "" : " empty"}`} aria-label="Amount you get"><AfterPoint text={written} /></span>
    </span>
  );
}

/** A held or listed amount by the guide's number rules (app/format.ts), with the whole amount in its tooltip when the short figure leaves digits out. Words and dashes pass as they are. */
export function Held({ value, className, align = "end", focusable = false }: { value: string; className?: string; align?: "start" | "center" | "end"; focusable?: boolean }) {
  return <Tip text={amountNote(value)} cue align={align} focusable={focusable}><span className={className}>{fmtAmount(value)}</span></Tip>;
}
