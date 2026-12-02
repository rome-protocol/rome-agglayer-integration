// The real signers for the runner: the connected EVM wallet for an evm-tx step, the Solana lane for the other two kinds. Each
// wallet's code is loaded when its first step comes, as the rest of the app does. Nothing here relays a transaction or tops up gas.
import type { StepView } from "../app/api";
import { shortAddress } from "../app/bridgeModel";
import { config } from "../app/config";
import { chosenRomeNode } from "../app/romeNode";
import type { EvmNetwork } from "../wallet/evm";
import type { SolanaCallPath } from "../wallet/solanaLane";
import { boundedFetch, PROXY_READ_MS, within } from "../wallet/bounded";
import { ethCall } from "../wallet/proxyCall";
import { waitForEarlierSteps, type WaitDeps } from "./earlier";
import { NotPrepared, RowError } from "../wallet/errors";
import type { StepSigners } from "./run";
import { planFold, singly } from "./fold";

export interface SignerOptions {
  /** The EVM network id a step's chain lives on, or null when the page does not know it. */
  chainIdFor(step: StepView): number | null;
  /** What a wallet needs to add a network it does not know, when the page knows it. */
  addNetwork(chainId: number): EvmNetwork | null;
  /** The mint of the token the visitor chose, or null when none is chosen. A Solana step is held to it. */
  mint(): string | null;
  /** How a Solana wallet signs a Rome call, asked for each call. Left out, the API's switch is read (the one the page reads for the other switches). */
  callPath?(): Promise<SolanaCallPath>;
  /** The waits before a one-signature call is discovered. Left out: the Rome proxy and the clock. */
  wait?: WaitDeps;
  /** Whether the Solana fold is on (the API's solanaFold switch), asked each time steps are planned. Left out, the API's switch is read. */
  foldOn?(): Promise<boolean>;
}

export const browserWait: WaitDeps = { rome: async (to, data) => ethCall((await within(chosenRomeNode(), PROXY_READ_MS)).proxyUrl, to, data, boundedFetch((input, init) => fetch(input, init))), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() };

export const UNREACHABLE = "Solgate cannot check whether bridging is open. Nothing was sent.";

/** The API's choice of path (the solanaCallPath of GET /v1/switches), read fresh: two-signature (today's way) unless it says one-signature exactly. A read that fails stops the call: it never falls back to a path nobody chose. The page passes the switches it already holds (`callPath` of the options) instead. */
export async function readCallPath(f: typeof fetch = fetch): Promise<SolanaCallPath> {
  try {
    const res = await f(`${config.apiBase}/v1/switches`, { cache: "no-store" });
    if (!res.ok) throw new Error(`switches answered ${res.status}`);
    return ((await res.json()) as { solanaCallPath?: unknown }).solanaCallPath === "one-signature" ? "one-signature" : "two-signature";
  } catch (e) {
    console.error("The call path could not be read:", e);
    throw new RowError("D15");
  }
}

/** The call path from the switches the page holds. With none held (still loading, or the read failed) a fresh read decides, which still stops the call when it fails, so a person who presses Try again after the API is back is not stuck. */
export function heldCallPath(held: () => { kind: string; switches?: { solanaCallPath?: "one-signature" } }, fresh: () => Promise<SolanaCallPath> = readCallPath): () => Promise<SolanaCallPath> {
  return async () => {
    const b = held();
    if (b.kind !== "ready") return fresh();
    return b.switches?.solanaCallPath === "one-signature" ? "one-signature" : "two-signature";
  };
}

/** The API's solanaFold switch (AGGLAYER_SOLANA_FOLD), read fresh each time; off unless it says true exactly, or when it cannot be read. */
export async function readSolanaFold(f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`${config.apiBase}/v1/switches`, { cache: "no-store" });
    if (!res.ok) return false;
    return ((await res.json()) as { solanaFold?: unknown }).solanaFold === true;
  } catch {
    return false;
  }
}

function call(step: StepView): { to: string; data: string; value: string } {
  if (!step.to || !step.data) throw new RowError("E6b");
  return { to: step.to, data: step.data, value: step.value };
}

export function browserSigners(o: SignerOptions): StepSigners {
  return {
    async evmTx(step, hooks, from) {
      const tx = call(step);
      const want = o.chainIdFor(step);
      // A send on the wrong network would go to the wallet's current one, so a chain the page cannot name is not signed.
      if (want === null) throw new RowError("A11", { chain: step.chain });
      const evm = await import("../wallet/evm");
      // The step is sent by the account the run began with: a wallet that changed account meanwhile is not signed with. Checked first, so nobody is asked to switch network and then told to switch back.
      if (from) {
        const now = await evm.readEvmAccount();
        if (now?.toLowerCase() !== from.toLowerCase()) throw now ? new RowError("A19", { short: shortAddress(now) }) : new RowError("A20");
      }
      if ((await evm.readEvmChainId()) !== want) {
        hooks?.walletAsked();
        await evm.switchEvmNetwork(want, o.addNetwork(want));
        // Some wallets only add a network when asked to switch: the step is sent only once the wallet is really on it.
        if ((await evm.readEvmChainId()) !== want) throw new RowError("A10", { chain: step.chain });
      }
      return evm.sendEvmTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) }, { mayHaveLanded: step.id === "send", chainId: want, ...(from ? { from } : {}), ...(hooks ? { hooks } : {}) });
    },
    async romeCall(step, earlier = [], hooks) {
      const tx = call(step);
      // Neither read needs the other: the switch is read while the wallet code loads and the lane context is built. Nothing asks the wallet in either.
      const [path, { lane, ctx }] = await Promise.all([
        (o.callPath ?? readCallPath)(),
        import("../wallet/solanaLane").then(async (lane) => ({ lane, ctx: await lane.buildLaneCtx(hooks) })),
      ]);
      // The one-signature path waits (before the wallet is asked) until the proxy shows what the earlier steps did, then finds the call's accounts.
      return lane.sendRomeCall(ctx, tx, { send: step.id === "send", ...(path === "one-signature" && step.fee ? { fee: step.fee } : {}), ...(path === "one-signature" ? { path, before: () => waitForEarlierSteps(step, earlier, o.wait ?? browserWait) } : {}) });
    },
    async solanaReceive(step, hooks) {
      // The API's call-path switch decides here as for every other call from a Solana wallet: two-signature takes the API's own fallback, each call in its own approval.
      if ((await (o.callPath ?? readCallPath)()) !== "one-signature") throw new NotPrepared(new Error("the Solana call path is two-signature"));
      const receive = await import("../wallet/receive");
      const c = await (await import("../wallet/solanaLane")).buildLaneCtx(hooks);
      // The real message is built and measured before the wallet is asked; one that does not fit, or cannot be built, signs nothing.
      return receive.sendReceive(c, await receive.prepareReceive(c, step));
    },
    async solanaInstructions(step, quote, hooks) {
      if (!step.params) throw new RowError("E6b");
      const lane = await import("../wallet/solanaLane");
      await lane.runSolanaStep(await lane.buildLaneCtx(hooks), step.params, { mint: o.mint(), amount: quote.amount });
    },
    fold: {
      async plan(steps) {
        // The grouping is a read of the steps' shapes: a run with nothing to group (an EVM wallet's steps, a quote with one step) reads no switch.
        const groups = planFold(steps);
        if (groups.every((g) => g.length === 1)) return groups;
        // The fold exists on the one-signature path only (a DoTxUnsigned in a v1 transaction), and behind its own switch.
        const [path, on] = await Promise.all([(o.callPath ?? readCallPath)().catch((): SolanaCallPath => "two-signature"), (o.foldOn ?? readSolanaFold)().catch(() => false)]);
        return path === "one-signature" && on ? groups : singly(steps);
      },
      async run(group, quote, earlier, hooks) {
        const [lane, fold] = await Promise.all([import("../wallet/solanaLane"), import("../wallet/fold")]);
        const ctx = await lane.buildLaneCtx(hooks);
        // The wait is for the steps ahead of the group, before the first discovery: the group's own steps are inside the transaction.
        const last = group[group.length - 1]!;
        return fold.sendFoldedGroup(ctx, group, { mint: o.mint(), amount: quote.amount }, () => waitForEarlierSteps(last, earlier, o.wait ?? browserWait));
      },
    },
  };
}
