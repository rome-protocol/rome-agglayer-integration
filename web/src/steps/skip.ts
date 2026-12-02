// Which of the quote's steps are already done. The API lists them from a quote that can be 30 seconds old and gives each step the
// read that proves it done (`skipIf`); the Bridge click runs those reads again, so a step that went through on an earlier try is
// not signed a second time. A read that cannot be made counts as not done: then the step is signed, as the quote said.
import type { StepView } from "../app/api";
import { chosenRomeNode } from "../app/romeNode";
import type { RomeNode } from "../app/rome";
import { ethCall } from "../wallet/proxyCall";

export interface SkipReads {
  /** The Rome network id of the API's chain list; a read on that network goes through the Rome proxy. */
  romeNetworkId(): number | null;
  rome(to: string, data: string): Promise<bigint>;
  /** A read through the connected EVM wallet on another chain; null when the wallet is not on that chain now. */
  wallet(networkId: number, to: string, data: string): Promise<bigint | null>;
  accountExists(account: string): Promise<boolean>;
}

const HEX = /^0x[0-9a-fA-F]*$/;

export async function stepIsDone(step: StepView, r: SkipReads): Promise<boolean> {
  const s = step.skipIf;
  // The send is never skipped.
  if (!s || step.id === "send") return false;
  try {
    if (s["read"] === "evm-call") {
      const { networkId, to, data, atLeast } = s;
      if (typeof networkId !== "number" || typeof to !== "string" || typeof data !== "string" || !HEX.test(to) || !HEX.test(data) || typeof atLeast !== "string" || !/^\d+$/.test(atLeast)) return false;
      const value = networkId === r.romeNetworkId() ? await r.rome(to, data) : await r.wallet(networkId, to, data);
      return value !== null && value >= BigInt(atLeast);
    }
    if (s["read"] === "solana-account-exists") return typeof s["account"] === "string" && (await r.accountExists(s["account"]));
  } catch { /* an unreadable answer is not proof */ }
  return false;
}

/** The steps still to do, in their order. */
export async function pendingSteps(steps: StepView[], r: SkipReads): Promise<StepView[]> {
  const done = await Promise.all(steps.map((s) => stepIsDone(s, r)));
  return steps.filter((_, i) => !done[i]);
}

export interface SkipOptions {
  romeNetworkId(): number | null;
  /** The node of the chosen Rome chain, asked at each read. Left out: the chain list's (app/romeNode.ts). */
  node?(): Promise<RomeNode>;
  fetch?: typeof fetch;
  /** The EVM chain id of an AggLayer network id, or null when the page does not know it. */
  evmChainIdOf(networkId: number): number | null;
}

/** The real reads: the chosen Rome chain's proxy, the connected EVM wallet's own provider, and our Solana endpoint. Wallet code loads when it is needed. */
export function browserSkipReads(o: SkipOptions): SkipReads {
  return {
    romeNetworkId: o.romeNetworkId,
    rome: async (to, data) => ethCall((await (o.node ?? chosenRomeNode)()).proxyUrl, to, data, o.fetch),
    async wallet(networkId, to, data) {
      const want = o.evmChainIdOf(networkId);
      if (want === null) return null;
      const evm = await import("../wallet/evm");
      return (await evm.readEvmChainId()) === want ? evm.readEvmCall(to, data) : null;
    },
    async accountExists(account) {
      const lane = await import("../wallet/solanaLane");
      return lane.accountExists(await lane.buildLaneCtx(), account);
    },
  };
}
