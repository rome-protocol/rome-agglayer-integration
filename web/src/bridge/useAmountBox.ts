"use client";

import { useEffect, useRef, useState } from "react";
import type { TokenEntry } from "../app/api";
import { placesOf, stepLine } from "./precision";
import { cleanAmount } from "./quote";

/** How many places the text after its first dot has, whatever else was pasted with it. */
export function placesTyped(text: string): number {
  const digits = text.replace(/[^0-9.]/g, "");
  const dot = digits.indexOf(".");
  return dot < 0 ? 0 : digits.slice(dot + 1).replace(/\./g, "").length;
}

/**
 * The amount box of a token that moves in whole Solana units: typing stops at the Solana places (the extra digit is not accepted), a pasted longer amount keeps the first places
 * and the box says once, in one short line, how many decimals Solana takes. The line goes with the next typed change, Max or share, and with a change of token. A token with no step (6 of 6, born on
 * Solana, a pasted one) is cut at its own places with no line, as it was.
 */
export function useAmountBox(token: TokenEntry | null, onAmount: (text: string) => void) {
  const pasting = useRef(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { setNote(null); }, [token?.address, token?.mint, token?.decimals, token?.splDecimals]);
  return {
    /** The line to show under the box, or null. */
    note,
    /** Mark the change that follows as a paste. */
    onPaste: () => { pasting.current = true; },
    /** The box's text changed: cut it to the places the box takes and hand it on. */
    onChange: (text: string) => {
      const pasted = pasting.current;
      pasting.current = false;
      const line = token ? stepLine(token) : null;
      const longer = token !== null && placesTyped(text) > placesOf(token);
      setNote(pasted && line !== null && longer ? line : null);
      // Typing stops at the Solana places: a keystroke past them is not taken and the box keeps what it had (never a digit cut from the end).
      if (line !== null && longer && !pasted) return;
      onAmount(token ? cleanAmount(text, placesOf(token)) : text);
    },
    /** An amount chosen with Max or a share: the line goes. */
    clear: () => { pasting.current = false; setNote(null); },
  };
}
