// The SplAdapterFactory, as far as the worker goes: it reads the factory (the mint rent check) and begins no setup. Whoever wants a token that Rome has not
// curated sets it up and pays; the calls the worker sends the factory are `metadata` and `finish` of a setup (worker/finisher.ts, behind SETUP_BY_SOLGATE).
import type { Abi, Hex } from "viem";
import { scrub } from "../text.js";
import { workerFactoryAbi } from "./abis.js";

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/** The factory whose mint rent the worker watches: only with the switch on and a factory set, else none. */
export function watchedFactory(foreignSpl: { enabled: boolean; factory: string | undefined }): Hex | undefined {
  return foreignSpl.enabled && foreignSpl.factory ? (foreignSpl.factory as Hex) : undefined;
}

/**
 * Whether the factory belongs to the Rome bridge the worker claims on: its `bridge` is that bridge. A factory of another bridge (left in the
 * settings) is not watched, and the refusal is logged as its own event. A read that FAILS (a node error at start-up) is logged and
 * rethrown: returning false would leave the rent check off for the life of the process. The caller's start exits non-zero, the container restarts and the
 * read is tried again.
 */
export async function factoryServesBridge(o: { read: Read; romeNetworkId: number; bridge: Hex; factory: Hex; log(event: string, fields?: Record<string, unknown>): void }): Promise<boolean> {
  let served: Hex;
  try {
    served = await o.read<Hex>(o.romeNetworkId, o.factory, workerFactoryAbi, "bridge", []);
  } catch (e) {
    const reason = scrub(e);
    o.log("factory not watched", { why: "the factory's bridge could not be read", factory: o.factory, reason });
    // No `cause`: the original error can carry the node's keyed URL, and an uncaught error prints its cause.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`the factory's bridge could not be read: ${reason}`);
  }
  if (served.toLowerCase() === o.bridge.toLowerCase()) return true;
  o.log("factory refused: it serves another bridge", { factory: o.factory, factoryBridge: served.toLowerCase(), romeBridge: o.bridge.toLowerCase() });
  return false;
}
