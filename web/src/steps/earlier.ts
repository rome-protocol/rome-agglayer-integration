// A Rome call that depends on an earlier step of the same transfer (the send after the fund move, the send after the grants) is
// discovered by the proxy only once the proxy shows that step's effect: discovered a moment too early it lists too few accounts (a probe:
// 22 instead of 23). So before the one-signature path discovers a call, it waits, bounded, until the proxy shows each earlier step of
// this run done, by the very read the API gave that step (`skipIf`: a balance or an allowance of at least the amount).
import type { StepView } from "../app/api";

const HEX = /^0x[0-9a-fA-F]*$/;

export interface WaitDeps {
  /** A read through the Rome proxy, as a number. */
  rome(to: string, data: string): Promise<bigint>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface WaitOptions { timeoutMs?: number; intervalMs?: number }

/** The reads that show a step done on Rome's own chain: an `evm-call` on the same network as `step`, with an amount to reach. */
function effectsOf(step: StepView, earlier: StepView[]): { to: string; data: string; atLeast: bigint }[] {
  const out: { to: string; data: string; atLeast: bigint }[] = [];
  for (const e of earlier) {
    const s = e.skipIf;
    if (!s || s["read"] !== "evm-call" || step.networkId === null || s["networkId"] !== step.networkId) continue;
    const { to, data, atLeast } = s;
    if (typeof to !== "string" || typeof data !== "string" || !HEX.test(to) || !HEX.test(data) || typeof atLeast !== "string" || !/^\d+$/.test(atLeast)) continue;
    out.push({ to, data, atLeast: BigInt(atLeast) });
  }
  return out;
}

/**
 * Resolves once every earlier step of this run that has a Rome read shows its effect; rejects when that does not happen in time (about 30 s).
 * A read that fails counts as not yet. With no such step it returns at once and reads nothing.
 */
export async function waitForEarlierSteps(step: StepView, earlier: StepView[], d: WaitDeps, o: WaitOptions = {}): Promise<void> {
  const effects = effectsOf(step, earlier);
  if (effects.length === 0) return;
  const deadline = d.now() + (o.timeoutMs ?? 30_000);
  for (;;) {
    const seen = await Promise.all(effects.map((e) => d.rome(e.to, e.data).then((v) => v >= e.atLeast, () => false)));
    if (seen.every(Boolean)) return;
    if (d.now() >= deadline) throw new Error("The proxy does not show the earlier step yet.");
    await d.sleep(o.intervalMs ?? 1000);
  }
}
