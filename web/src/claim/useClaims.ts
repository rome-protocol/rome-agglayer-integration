"use client";

import { useEffect, useRef, useState } from "react";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import type { StepSigners } from "../steps/run";
import { loadTransfer, loadUpdateSteps, type ChainView } from "../app/api";
import { shownReceiveFee } from "../newscreens/flightFacts";
import { explorerOf, solanaTxUrl } from "../newscreens/model";
import { readCallPath } from "../steps/signers";
import { loadClaim, reportFallback } from "./api";
import { followRecord, followSettled } from "./follow";
import type { ClaimControl, UpdateBatch } from "./control";
import { updateId } from "./update";
import { isReceiver } from "./receiver";
import { SAY, takesBack } from "./model";
import { createClaimer, type ClaimUi } from "./run";
import type { StepView, TokenEntry, TransferView } from "../app/api";

const IDLE: ClaimUi = { kind: "idle" };

/** A claim the page saw confirmed (transfer id, Solana signature, link) stays in this tab's session, so a reload still shows the signed transaction and "Arrived." */
const KEPT = "sg.claimed";
const readKept = (): Record<string, { signature: string; link?: string }> => {
  try { const v: unknown = JSON.parse(sessionStorage.getItem(KEPT) ?? "{}"); return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, { signature: string; link?: string }>) : {}; } catch { return {}; }
};
const keep = (id: string, ui: ClaimUi): void => {
  if (ui.kind !== "done" || ui.inWallet !== true || ui.signature === undefined) return;
  try { sessionStorage.setItem(KEPT, JSON.stringify({ ...readKept(), [id]: { signature: ui.signature, ...(ui.link ? { link: ui.link } : {}) } })); } catch { /* no storage: the page just forgets on reload */ }
};
const kept = (): Record<string, ClaimUi> => Object.fromEntries(Object.entries(readKept()).filter(([, k]) => typeof k?.signature === "string").map(([id, k]) => [id, { kind: "done", line: SAY.received, inWallet: true, signature: k.signature, ...(typeof k.link === "string" ? { link: k.link } : {}) } as ClaimUi]));

/** The claim and move buttons' state for the page. `signers` is the one the Bridge button uses; `refresh` reads the record(s) again once. */
export function useClaims(o: {
  signers: StepSigners; wallets(): { evm: string | null; solana: string | null }; refresh(id: string): void;
  /** The steps still to do (the page's own reads). */
  todo?(steps: StepView[]): Promise<StepView[]>;
  /** The tokens the EVM wallet can update (useUpdates). */
  updates?: TokenEntry[];
  /** The API's Receive switch. */
  receive?: boolean;
  /** The API's fee switch. */
  fee?: boolean;
  /** What the connected Solana wallet calls itself. */
  solanaName?: string | null;
  /** A claim or move the record now shows as landed (the page reads its lists again unless the Claim tab still shows it). */
  landed?(id: string): void;
  /** Goes to the Activity tab, where a claim in flight is followed. */
  toActivity?(): void;
  /** The chain list, for a claim's transaction in its chain's explorer. */
  chains?(): ChainView[] | null;
}): ClaimControl {
  const [uis, setUis] = useState<Record<string, ClaimUi>>(kept);
  const [batch, setBatch] = useState<UpdateBatch | null>(null);
  const latest = useRef(o);
  latest.current = o;
  const claimer = useRef<ReturnType<typeof createClaimer> | null>(null);
  claimer.current ??= createClaimer({
    load: (id, wallet) => loadClaim(id, wallet),
    loadUpdate: (account, token) => loadUpdateSteps(account, token),
    todo: (steps) => (latest.current.todo ? latest.current.todo(steps) : Promise.resolve(steps)),
    signers: o.signers,
    shownFee: shownReceiveFee,
    wallets: () => latest.current.wallets(),
    connect: (lane) => window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { lane } })),
    isReceiver,
    callPath: () => readCallPath(),
    // The API cannot see which way a Receive went, so the page tells it (a count per day, nothing about the person).
    report: (how) => void reportFallback(how),
    onUi: (id, ui) => { keep(id, ui); setUis((cur) => ({ ...cur, [id]: ui })); },
    refresh: (id) => latest.current.refresh(id),
    // After the wallet's receipt the record shows the claim a few seconds later: read it until it does.
    follow: (id, kind) => followRecord(id, kind, { load: (i) => loadTransfer(i), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }),
    settle: (id) => followSettled(id, { load: (i) => loadTransfer(i), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), changed: () => latest.current.refresh(id) }),
    landed: (id) => latest.current.landed?.(id),
    solanaTxLink: (signature) => { const solana = latest.current.chains?.()?.find((c) => c.kind === "rome")?.solana; return solana ? solanaTxUrl(signature, solana) : null; },
    txLink: (t, hash) => { const base = explorerOf(latest.current.chains?.()?.find((c) => c.networkId === t.destination?.networkId)); return base ? `${base}/tx/${hash}` : null; },
  });
  // Another EVM wallet starts with no batch.
  const evmNow = o.wallets().evm;
  useEffect(() => { setBatch(null); }, [evmNow]);
  // A click is under way while any button shows busy; a claim that is only followed is not.
  // Update all keeps every other button off until its last update ends.
  const busy = Object.values(uis).some((u) => u.kind === "busy") || batch?.running === true;
  // Update all: the tokens one after another, each its own wallet approval; it stops at the first one that does not finish (declined, or an error), which keeps its own line.
  const updateAll = async (entries: TokenEntry[]): Promise<void> => {
    if (busy || entries.length === 0) return;
    setBatch({ ids: entries.map(updateId), running: true });
    for (const t of entries) if (!(await claimer.current?.update(t))) break;
    setBatch((b) => (b ? { ...b, running: false } : b));
  };
  return {
    uiOf: (id) => uis[id] ?? IDLE, busy, toActivity: o.toActivity, receive: o.receive === true, evm: o.wallets().evm, fee: o.fee === true, solana: o.wallets().solana, solanaName: o.solanaName ?? null, run: (t, kind) => { void claimer.current?.run(t, kind); },
    reload: () => o.refresh(""),
    // A read of a transfer: a `recording` answer's done state is taken back when the read shows the move still to do (Move is offered again). The kept entry stays: the record never carries a Solana wallet's own claim signature.
    seen: (t: TransferView) => {
      setUis((cur) => { const ui = cur[t.id]; if (!ui || !takesBack(t, ui)) return cur; const rest = { ...cur }; delete rest[t.id]; return rest; });
    },
    updates: o.updates ?? [], update: (token) => { void claimer.current?.update(token); },
    updateAll: (entries) => { void updateAll(entries); }, batch,
  };
}
