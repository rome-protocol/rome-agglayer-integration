import type { Hex } from "viem";
import type { Cache } from "../db/cache.js";
import type { RouteService } from "../routes/index.js";
import { workerBridgeAbi } from "../worker/abis.js";

/** A bridge's pause is a switch someone flips by hand: thirty seconds old is as good as live, and a page of quotes shares one read per chain. */
export const BRIDGE_PAUSED_TTL_SECONDS = 30;

/**
 * Whether a chain's bridge is paused (AgglayerBridge `isEmergencyState`, public; while true, bridgeAsset, claimAsset and claimMessage revert).
 * One cached read per chain, shared by the quote and the claim route. It says "paused" only when the chain said so: a chain whose bridge is not known, a bridge
 * without the view and a node that does not answer all read as not paused (an outage is not kept, so the next ask reads again), and the quote and the claim then go on as before.
 */
export function createBridgePause(deps: { cache: Cache; bridgeAddress(networkId: number): Promise<Hex | null>; read: RouteService["read"] }) {
  return {
    async isPaused(networkId: number): Promise<boolean> {
      const paused = await deps.cache.getOrLoad<boolean>(`bridge-paused:${networkId}`, BRIDGE_PAUSED_TTL_SECONDS, async () => {
        try {
          const bridge = await deps.bridgeAddress(networkId);
          return bridge ? await deps.read<boolean>(networkId, bridge, workerBridgeAbi, "isEmergencyState", []) : null;
        } catch {
          return null;
        }
      });
      return paused === true;
    },
  };
}

export type BridgePause = ReturnType<typeof createBridgePause>;

/** What the quote and the claim say while a chain's bridge is paused: the fact, nothing more. */
export const pausedMessage = (chainName: string): string => `${chainName}'s bridge is paused.`;
