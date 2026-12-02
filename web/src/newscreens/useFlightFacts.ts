"use client";

import { useEffect, useRef, useState } from "react";
import { loadClaim } from "../claim/api";
import { isReceiver } from "../claim/receiver";
import { feeOutcomeOfWallet, moveStepCount, type FeeRead } from "./flightFacts";

/** Whether the connected Solana wallet is the receiver the record names: "checking" until it has been checked, "no" with no wallet or no receiver or when the check fails. */
export type ReceiverCheck = "checking" | "yes" | "no";
export function useReceiverCheck(wallet: string | null, receiver: string | undefined): ReceiverCheck {
  const [got, setGot] = useState<{ wallet: string; receiver: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!wallet || !receiver) { setGot(null); return; }
    let live = true;
    isReceiver(wallet, receiver).then((ok) => { if (live) setGot({ wallet, receiver, ok }); }, () => { if (live) setGot({ wallet, receiver, ok: false }); });
    return () => { live = false; };
  }, [wallet, receiver]);
  if (!wallet || !receiver) return "no";
  return got !== null && got.wallet === wallet && got.receiver === receiver ? (got.ok ? "yes" : "no") : "checking";
}

/** Whether the connected Solana wallet is the receiver the record names (false until it has been checked, and with no wallet or no receiver). */
export const useWalletIsReceiver = (wallet: string | null, receiver: string | undefined): boolean => useReceiverCheck(wallet, receiver) === "yes";

/** How many steps the Move of this transfer takes, asked once per transfer, status and wallet while it is a Move for that wallet; null until known. */
export function useMoveStepCount(id: string, status: string, wallet: string | null, enabled: boolean): number | null {
  const [count, setCount] = useState<{ key: string; n: number | null } | null>(null);
  const key = `${id}:${status}:${wallet ?? ""}`;
  useEffect(() => {
    if (!enabled || !wallet) return;
    let live = true;
    void moveStepCount(loadClaim, id, wallet).then((n) => { if (live) setCount({ key, n }); });
    return () => { live = false; };
  }, [key, enabled]);
  return enabled && count?.key === key ? count.n : null;
}

/** How long to wait before asking again for a fee line that could not be read; each ask that fails again (no step to read it from, an outage) waits twice as long, up to FEE_RETRY_MAX_MS; the wait for a proof stays at FEE_RETRY_MS (the claim route allows 30 asks a minute for each client, and every mounted row asks). */
export const FEE_RETRY_MS = 5000;
export const FEE_RETRY_MAX_MS = 60_000;

/**
 * What follows "Bridge fee:" under Receive, while the fee is on; null until known, and asked again while it cannot be read. The fee is kept per wallet, but each transfer is asked itself until its proof answers (feeOutcomeOfWallet).
 * What it returns is what the fee line (ReceiveNote) prints; it authorizes nothing: ReceiveNote authorizes the fee for a click (`authorizeReceiveFee`) from the render that prints it, so a Receive can never sign a fee the person has not been shown.
 * The caller keeps the Receive button off while `read` is null (`receiveWaits`). `proofNotReady`: the last ask was answered "proof not ready" (the record says ready_to_claim, the bridge service has no proof yet): that wait is the proof's, not the fee's.
 */
export function useReceiveFee(id: string, wallet: string | null, enabled: boolean): { read: FeeRead | null; proofNotReady: boolean } {
  const [got, setGot] = useState<{ key: string; read: FeeRead } | null>(null);
  const [notReady, setNotReady] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const key = `${id}:${wallet ?? ""}`;
  const misses = useRef({ key, n: 0 });
  useEffect(() => {
    if (!enabled || !wallet) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (misses.current.key !== key) misses.current = { key, n: 0 };
    void feeOutcomeOfWallet(loadClaim, id, wallet).then((o) => {
      if (!live) return;
      if (o !== null && o !== "proof_not_ready") { setGot({ key, read: o }); setNotReady(null); misses.current.n = 0; return; }
      setNotReady(o === "proof_not_ready" ? key : null);
      timer = setTimeout(() => setAgain((n) => n + 1), o === "proof_not_ready" ? FEE_RETRY_MS : Math.min(FEE_RETRY_MS * 2 ** misses.current.n++, FEE_RETRY_MAX_MS));
    });
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [key, enabled, again]);
  const read = enabled && wallet !== null && got?.key === key ? got.read : null;
  return { read, proofNotReady: enabled && read === null && notReady === key };
}

/** A Receive waits for its fee line: with the fee on and a Solana wallet connected, its button is off while the wallet is being checked as the receiver, and then until the fee line has been rendered. A wallet that is not the receiver gets its refusal from a click, which signs nothing. */
export const receiveWaits = (feeOn: boolean, wallet: string | null, check: ReceiverCheck, line: FeeRead | null): boolean =>
  feeOn && wallet !== null && (check === "checking" || (check === "yes" && line === null));
