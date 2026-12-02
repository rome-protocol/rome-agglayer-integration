import { autoClaimOf, mergeChains, type ChainRecord } from "../api/chainrecords.js";
import { bridgeServiceUrlFor, type Config } from "../config.js";

/**
 * What the claim worker takes of each chain's description: the bridge service that covers a network (from the settings, ours for Ethereum and Rome), the chain's bridge contract
 * (the deployment config's own, else the registry record's) and whether the chain claims for the user (the old flag, else the record's `claimOnChain`). It serves a chain whose switch is off too:
 * the switch hides a chain from the app, and never strands a deposit already made. The registry records are read once when the worker starts.
 */
export function workerChains(config: Config, records: ChainRecord[]) {
  const merged = mergeChains(config.chains, records, config.romeNetworkId);
  return {
    bridgeServiceUrl: (networkId: number): string | null => bridgeServiceUrlFor(config, networkId),
    bridge: (networkId: number): string | undefined => merged.find((c) => c.networkId === networkId)?.bridge ?? undefined,
    autoClaim: (networkId: number): boolean | null => {
      const c = merged.find((x) => x.networkId === networkId);
      return c ? autoClaimOf(c) : null;
    },
  };
}
