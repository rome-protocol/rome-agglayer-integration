import { useEffect, useState } from "react";
import { lookupAddress, type Lookup, type LookupDeps } from "./lookup";

/** The read of a pasted 0x address: idle with none, reading until the API has answered, then what it is. An answer for another address, payer's kind or set of chains is never shown. */
export function useAddressLookup(address: string | null, d: Omit<LookupDeps, never>, read: typeof lookupAddress = lookupAddress, again = 0): { kind: "idle" } | { kind: "reading" } | Lookup {
  const key = address && `${address.toLowerCase()}|${d.lane}|${d.lane === "evm" ? (d.from ?? "").toLowerCase() : ""}|${d.romes.map((c) => c.networkId).join(",")}|${d.others.map((c) => c.networkId).join(",")}|${again}`;
  const [got, setGot] = useState<{ key: string; result: Lookup } | null>(null);
  useEffect(() => {
    if (!address || key === null) return;
    let live = true;
    void read(address, d).then((result) => { if (live) setGot({ key, result }); }, () => { if (live) setGot({ key, result: { kind: "failed" } }); });
    return () => { live = false; };
  }, [key]);
  if (!address) return { kind: "idle" };
  return got && got.key === key ? got.result : { kind: "reading" };
}
