"use client";

import { useEffect, useRef, useState } from "react";
import { loadCodeFacts, type CodeFacts } from "./api";

/**
 * What the chain's own code says about `address` on each of `networkIds` (GET /v1/messages/code): one read for each network, once each for an address (asking again for the same pair changes nothing). Nothing is asked while `on` is false.
 * Returns what a network says: null while it is read, when the read failed, and when the API does not know (the card says nothing for that chain).
 */
export function useContractFacts(address: string | null, networkIds: readonly number[], on: boolean): (networkId: number) => CodeFacts | null {
  const [facts, setFacts] = useState<Record<string, CodeFacts | null>>({});
  const asked = useRef(new Set<string>());
  const keyOf = (id: number): string => `${(address ?? "").toLowerCase()}:${id}`;
  const ids = networkIds.join(",");
  useEffect(() => {
    if (!on || !address) return;
    for (const id of networkIds) {
      const key = keyOf(id);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      loadCodeFacts(id, address).then((f) => setFacts((s) => ({ ...s, [key]: f })), () => setFacts((s) => ({ ...s, [key]: null })));
    }
  }, [on, address, ids]);
  return (id) => facts[keyOf(id)] ?? null;
}
