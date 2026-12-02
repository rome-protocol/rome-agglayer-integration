"use client";
// The send form's state and the Solana wallet's message claim, for the Messages page: each wraps its runner (messages/sender.ts) with the page's signers, wallets and chains.

import { useRef, useState } from "react";
import type { ChainView } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import type { ClaimControl } from "../claim/control";
import type { ClaimUi } from "../claim/run";
import { explorerOf } from "../newscreens/model";
import type { StepSigners } from "../steps/run";
import { loadMessageClaim, loadSend, recordMessage } from "./send";
import { createMessageSender, createSolanaClaimer, type SendInput, type SendState } from "./sender";
import { SAY } from "./sendModel";

interface Page { signers: StepSigners | undefined; wallets: Wallets; chains: ChainView[] | null }

const linkOf = (chains: ChainView[] | null, networkId: number, hash: string): string | null => {
  const base = explorerOf(chains?.find((c) => c.networkId === networkId));
  return base ? `${base}/tx/${hash}` : null;
};

export interface SendControl { state: SendState; /** The fact the API gave about the send (a receiver with no code), shown while the wallet is asked and after. */ note: string | null; busy: boolean; start(i: SendInput): void; reset(): void }

/** The state of the Send message button. A runner is made once; it reads the page's signers and chains as they are when a click starts. */
export function useMessageSender(page: Page, onSent: () => void): SendControl {
  const [state, setState] = useState<SendState>({ kind: "idle" });
  const [note, setNote] = useState<string | null>(null);
  const latest = useRef({ page, onSent });
  latest.current = { page, onSent };
  const sender = useRef<ReturnType<typeof createMessageSender> | null>(null);
  sender.current ??= createMessageSender({
    load: loadSend,
    get signers(): StepSigners { return latest.current.page.signers as StepSigners; },
    record: (i) => recordMessage(i),
    txLink: (networkId, hash) => linkOf(latest.current.page.chains, networkId, hash),
    note: (warnings, to) => setNote(warnings.includes("receiver_has_no_code") ? SAY.noCode(to) : null),
    onState: (s) => { setState(s); if (s.kind === "sent") latest.current.onSent(); },
  });
  const busy = state.kind === "preparing" || state.kind === "signing" || state.kind === "recording";
  return { state, note, busy, start: (i) => { setNote(null); void sender.current?.start(i); }, reset: () => { setState({ kind: "idle" }); setNote(null); } };
}

/** The Claim button of a message for a Solana wallet, in the shape the Claim rows read. Used only where the Solana-wallet switch is on. */
export function useSolanaClaims(page: Page): ClaimControl {
  const [uis, setUis] = useState<Record<string, ClaimUi>>({});
  const latest = useRef(page);
  latest.current = page;
  const claimer = useRef<ReturnType<typeof createSolanaClaimer> | null>(null);
  claimer.current ??= createSolanaClaimer({
    load: (id, wallet) => loadMessageClaim(id, wallet),
    get signers(): StepSigners { return latest.current.signers as StepSigners; },
    wallets: () => latest.current.wallets,
    txLink: (networkId, hash) => linkOf(latest.current.chains, networkId, hash),
    onUi: (id, ui) => setUis((cur) => ({ ...cur, [id]: ui })),
  });
  const busy = Object.values(uis).some((u) => u.kind === "busy");
  return {
    uiOf: (id) => uis[id] ?? { kind: "idle" },
    busy,
    evm: page.wallets.evm,
    solana: page.wallets.solana,
    run: (t) => { if (t.destination) void claimer.current?.run({ id: t.id, destination: t.destination }); },
  };
}
