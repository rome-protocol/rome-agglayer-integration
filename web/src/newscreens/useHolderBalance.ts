import { useEffect, useState } from "react";
import { readHolderBalance } from "./origin";

/**
 * What `holder` has of the token at `address`, read through the wallet only while it is on the token's chain (`wanted` is that chain's id, `on` the network the wallet is on now), and again when the token, the holder, the network
 * or `again` changes. Null when it is not read (no wallet, another network) and while a read is on its way: an earlier account's or network's answer is never shown for a later one.
 */
export function useHolderBalance(address: string | null, holder: string | null, wanted: number | null, on: number | null, again = 0, read: typeof readHolderBalance = readHolderBalance): bigint | null {
  const key = address && holder && wanted !== null && on === wanted ? `${address.toLowerCase()}|${holder.toLowerCase()}|${wanted}|${again}` : "";
  const [got, setGot] = useState<{ key: string; value: bigint } | null>(null);
  useEffect(() => {
    if (!key || !address || !holder) return;
    let live = true;
    void read(address, holder).then((value) => { if (live) setGot({ key, value }); }, () => { /* no balance line */ });
    return () => { live = false; };
  }, [key]);
  return key !== "" && got?.key === key ? got.value : null;
}
