import { useEffect, useState } from "react";
import { typedOf } from "./boxModel";
import { checkUnlisted, type Unlisted, type UnlistedDeps } from "./unlisted";

export type UnlistedState = { kind: "idle" } | { kind: "reading" } | { kind: "failed" } | Unlisted;

/** The check of a pasted address (an EVM address or a Solana mint) that is not in the list: idle for anything else (and for null), reading until Solgate has answered. An answer for another address or set of chains is never shown. */
export function useUnlisted(text: string | null, d: UnlistedDeps, again = 0, read: typeof checkUnlisted = checkUnlisted): UnlistedState {
  const typed = text === null ? null : typedOf(text);
  const asked = typed && (typed.kind === "evm" || typed.kind === "mint") ? typed : null;
  const key = asked && `${asked.kind === "evm" ? asked.address.toLowerCase() : asked.mint}|${d.lane}|${d.lane === "evm" ? (d.from ?? "").toLowerCase() : ""}|${d.romes.map((c) => c.networkId).join(",")}|${d.others.map((c) => c.networkId).join(",")}|${again}`;
  const [got, setGot] = useState<{ key: string; result: UnlistedState } | null>(null);
  useEffect(() => {
    if (!asked || key === null) return;
    let live = true;
    void read(asked, d).then((result) => { if (live) setGot({ key, result }); }, () => { if (live) setGot({ key, result: { kind: "failed" } }); });
    return () => { live = false; };
  }, [key]);
  if (!asked) return { kind: "idle" };
  return got && got.key === key ? got.result : { kind: "reading" };
}
