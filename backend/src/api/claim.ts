import { MAX_V1_WIRE_BYTES, syntheticAddress } from "@rome-protocol/sdk";
import { formatUnits, toFunctionSelector, zeroAddress, type Hex } from "viem";
import type { AggkitReads } from "../aggkit/client.js";
import type { Cache } from "../db/cache.js";
import { stopWords, type G10Stop } from "../routes/accounts.js";
import type { RouteService, Step } from "../routes/index.js";
import { wireBytesBound } from "../routes/receive.js";
import { claimStep, romeCall } from "../routes/steps.js";
import type { Transfer } from "../transfers/types.js";
import { workerBridgeAbi } from "../worker/abis.js";
import { romeTokenOf } from "../worker/chain.js";
import { claimCalldata } from "../worker/proof.js";
import type { ChainService } from "./chains.js";
import { pausedMessage } from "./bridgepause.js";
import { CallReverted, NodeRefused, NodeTransient } from "../routes/reader.js";
import { scrub } from "../text.js";
import { AccountEmpty, ApiError, viaUpstream } from "./errors.js";
import { isSolanaAddress } from "./solana.js";
import type { Guards } from "./guards.js";

/** The bridge's error for a receiver that reverted in `claimMessage`. */
const MESSAGE_FAILED = toFunctionSelector("MessageFailed()");

/** What a message waits for while its token is not claimed. One line, true for every reason the token may be unclaimed (its wallet, the worker, a first claim left to the sender, a stop): the person sees only the message's row, not the token's. */
export const CLAIM_TOKEN_FIRST = "This message came with a token and is claimed after it. It waits until the token is claimed, and a stopped token holds it until it is open again.";

/** The sender of a claim's estimate: Rome's node refuses an estimate with none, and any address that holds nothing gives the same figure as the claimer's. */
const ESTIMATE_FROM: Hex = "0x00000000000000000000000000000000000000f1";

/** The words of Rome's node for a claim that needs more compute than one transaction has. */
const TOO_MANY_CU = /too many cu/i;

/** The calldata of a settled deposit does not change, so a copy may be kept for minutes. */
export const CLAIM_DATA_TTL_SECONDS = 300;

/** What a Receive that has already landed answers: the screen shows it under the button. */
export const ALREADY_IN_WALLET = "This transfer is already in your wallet.";
/** A Solana wallet's deposit whose claim is on the chain while the record is still below `claimed`: whether the person's own Receive also moved the tokens is read by the worker, and until it has, no Move is offered (the account may hold other tokens of the same kind). */
export const CLAIM_BEING_RECORDED = "In your wallet.";

/** What a claim costs its sender where it is sent: the estimate (gas) at the chain's gas price now, in the chain's base units. `usdc` (a decimal) only on the Rome chain, whose coin is taken as one dollar. */
export interface ClaimCost {
  networkId: number;
  gas: string;
  gasPrice: string;
  fee: string;
  usdc?: string;
}

/** What a message's claim is asked with on the messages API only (the transfers route never gives either): the cost, and the Solana wallet that sends the claim on Rome. */
export interface MessageClaimOptions {
  cost?: boolean;
  solanaWallet?: string;
}

/** A Solana wallet's claim or send is one v1 transaction: a call whose bound (receive.ts, the same bound the Receive uses) is over what one carries is refused, with the data the reason. */
export function assertFitsSolanaWallet(claim: Hex): void {
  if (wireBytesBound(claim) > MAX_V1_WIRE_BYTES) throw new ApiError(400, "message_too_large_for_solana_wallet", "This message's data is too large for a Solana wallet to send or claim in one transaction. Use an EVM wallet.");
}

export interface ClaimDeps {
  cache: Cache;
  romeNetworkId: number;
  chains: ChainService;
  /** A chain's bridge contract (the registry's or the config's); null when unknown. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  /** The bridge service that covers a network: ours for Rome and Ethereum, the chain's own for another. */
  readsFor(networkId: number): AggkitReads | undefined;
  read: RouteService["read"];
  /** The single-purpose route (kind=move-to-wallet): the one place those steps are built. */
  route: RouteService["route"];
  /** Receive (AGGLAYER_RECEIVE): present only while the switch is on. Off: a transfer to Rome gets what it always got. */
  receive?: RouteService["receive"];
  /** The account-state check (AGGLAYER_TOKEN2022_OUT): the release of a Solana-born token coming home, checked before its claim step is built. Present only while the switch is on. */
  releaseStop?(origin: { originNetwork: number; originToken: string }, recipient: Hex): Promise<(G10Stop & { issuer?: string }) | null>;
  /** Whether a chain's bridge is paused (api/bridgepause.ts). Absent: never said. */
  paused?(networkId: number): Promise<boolean>;
  /** AGGLAYER_CLAIM_GUARDS: present only while the switch is on. A token stopped by the book, where the bridge maps its origin to an SplAdapter, gets no step (409 `token_stopped`). */
  guards?: Guards;
  /** AGGLAYER_ATA_REPAIR: present only while the switch is on. Makes the recipient's token account before a claim is offered when someone blocked it; a failure throws, so no step is offered. */
  ensureClaimAccount?(origin: { originNetwork: number; originToken: string }, recipient: Hex): Promise<void>;
  /** AggLayer messages (AGGLAYER_MESSAGES): present only while the switch is on. Off: a message row's claim is 403 `messages_disabled`, and nothing here is read. */
  messages?: {
    /** An eth_call of a claim on a chain, from no one: the bridge lets anyone claim, and the receiver sees the bridge as its caller. Throws CallReverted when the claim would revert. */
    simulate(networkId: number, call: { to: Hex; data: Hex }): Promise<void>;
    /** eth_estimateGas of the same claim, which the wallet runs before it signs: it refuses a claim above one transaction's compute that the simulation passed. Throws CallReverted when the call reverts, NodeRefused for the node's other refusals (too many compute units). Absent: not asked. */
    estimate?(networkId: number, call: { to: Hex; data: Hex; from: Hex }): Promise<bigint>;
    /** The chain's gas price now, in its base units (eth_gasPrice). Only the messages API's cost reads it. Absent: no cost is given. */
    gasPrice?(networkId: number): Promise<bigint>;
    /** Whether the receiver holds code on the destination: a claim to an address with none runs nothing, and the bridge marks the leaf claimed. Absent: not asked. */
    hasCode?(networkId: number, address: Hex): Promise<boolean>;
    /** Wait between the two tries of a simulation the node answered with an error that is not a revert. Default 250 ms. */
    retryMs?: number;
  };
}

export interface ClaimSteps {
  steps: Step[];
  /** Receive: the same work as each call in its own approval, for a wallet whose one-signature preparation fails. Only with Receive on. */
  fallback?: Step[];
  /** Why there is nothing to sign, when there is nothing: a code the page words (`claimed`, `complete`, `recording`: the claim is on the chain and the record has not caught up, so where the tokens are is not known yet). */
  state?: "claimed" | "complete" | "recording";
  /** The same in the API's own words, for a log or a Details line. */
  message?: string;
  /** The messages API only: what the step costs. */
  cost?: ClaimCost;
}

/**
 * What the person still has to sign to finish a transfer they started: the claim on a chain that does not claim for them
 * (ready_to_claim), or the move out of their Rome account into their Solana wallet (claimed, Solana receiver). With Receive on, a deposit to Rome
 * that has settled is claimed by its receiver too: a Solana wallet in Receive (the claim and the move), an EVM wallet in its own claim.
 */
export function createClaimService(deps: ClaimDeps) {
  /** The Rome chain's own name, for the fields of a refusal that is about it. */
  const romeName = async (): Promise<string> => {
    try {
      return (await deps.chains.get(deps.romeNetworkId)).chain?.name ?? `Network ${deps.romeNetworkId}`;
    } catch {
      return `Network ${deps.romeNetworkId}`;
    }
  };

  /** The claim's calldata. The bridge service is reached only on a miss; a proof that is not ready (null) is never stored. */
  async function claimData(t: Transfer): Promise<Hex> {
    const data = await viaUpstream(deps.cache.getOrLoad<Hex>(
      `claim-data:${t.originNetwork}:${t.depositCount}:${t.destinationNetwork}`,
      CLAIM_DATA_TTL_SECONDS,
      async () => (await claimCalldata((n) => {
        const reads = deps.readsFor(n);
        if (!reads) throw new Error(`no bridge service for network ${n}`);
        return reads;
      }, t)) ?? null,
    ));
    if (!data) throw new ApiError(409, "proof_not_ready", "The proof for this transfer is not ready yet. Try again shortly.");
    return data;
  }

  /** A paused bridge refuses every claim: say so, and send nothing to sign. */
  async function assertNotPaused(networkId: number, name: string): Promise<void> {
    if (await deps.paused?.(networkId)) throw new ApiError(409, "bridge_paused", pausedMessage(name), { chain: name });
  }

  /**
 * What a claim into Rome is checked for before its step is built. A token the book has stopped is refused (409 `token_stopped`); a recipient's blocked token account is made (AGGLAYER_ATA_REPAIR), except for a token born on the Rome chain (its claim is a ledger move and touches no such account).
 * Only for a transfer into the Rome chain, and a message is checked by its own path.
 */
  async function prepare(t: Transfer): Promise<void> {
    if (t.destinationNetwork !== deps.romeNetworkId) return;
    if (deps.guards) await deps.guards.assertOriginOpen(t.tokenOriginNetwork, t.tokenAddress);
    if (deps.ensureClaimAccount && t.tokenOriginNetwork !== deps.romeNetworkId) await viaUpstream(deps.ensureClaimAccount({ originNetwork: t.tokenOriginNetwork, originToken: t.tokenAddress }, t.recipientAddress as Hex));
  }

  async function claim(t: Transfer): Promise<ClaimSteps> {
    const dest = t.destinationNetwork;
    const where = { networkId: dest, name: (await viaUpstream(deps.chains.get(dest))).chain?.name ?? `Network ${dest}` };
    const bridge = await viaUpstream(deps.bridgeAddress(dest));
    if (!bridge) throw new ApiError(409, "not_claimable", `Claims on ${where.name} are not available right now. Try again shortly.`, { reason: "not_loaded", chain: where.name });
    // The chain's own record first: a claim already made (by the person, or by the chain) needs nothing, and the worker advances the row.
    const done = await viaUpstream(deps.read<boolean>(dest, bridge, workerBridgeAbi, "isClaimed", [t.depositCount, t.originNetwork]));
    // A Solana receiver's claim already on the chain, with the record still below `claimed`: no Move is offered until the worker has recorded it (it counts what the account held before the claim, so a Receive that moved the tokens is not followed by a Move of other tokens of the same kind).
    if (done && t.toSolanaWallet && dest === deps.romeNetworkId) return { steps: [], state: "recording", message: CLAIM_BEING_RECORDED };
    if (done) return { steps: [], state: "claimed", message: `This transfer was already claimed on ${where.name}.` };
    await assertNotPaused(dest, where.name);
    // The account-state check: a Solana-born token comes home by a release from the wrapper's escrow into the recipient's Rome account. A frozen end would fail the claim after the gas is spent, so it stops here (409, naming the issuer).
    if (dest === deps.romeNetworkId && t.tokenOriginNetwork === deps.romeNetworkId && deps.releaseStop) {
      const stop = await viaUpstream(deps.releaseStop({ originNetwork: t.tokenOriginNetwork, originToken: t.tokenAddress }, t.userAddress as Hex));
      // An error, not an empty answer: the page reads an empty answer of a Receive as done.
      if (stop) throw new ApiError(409, stop.code, stopWords(stop), { where: stop.where, account: stop.where, ...(stop.issuer && { issuer: stop.issuer }) });
    }
    await prepare(t);
    return { steps: [claimStep(where, bridge, await claimData(t))] };
  }

  /** The row holds only the wallet's Rome address (a hash of its key): the person names the wallet, and it must be the receiver. */
  function receiverWallet(t: Transfer, solanaWallet: string | undefined): string {
    if (!solanaWallet || !isSolanaAddress(solanaWallet) || syntheticAddress(solanaWallet).toLowerCase() !== t.userAddress.toLowerCase()) {
      throw new ApiError(400, "bad_wallet", "Give solanaWallet: the Solana wallet this transfer was sent to.");
    }
    return solanaWallet;
  }

  async function moveToWallet(t: Transfer, solanaWallet: string | undefined): Promise<ClaimSteps> {
    const wallet = receiverWallet(t, solanaWallet);
    const bridge = await viaUpstream(deps.bridgeAddress(deps.romeNetworkId));
    if (!bridge) throw new ApiError(409, "not_claimable", "Moving tokens to your Solana wallet is not available right now. Try again shortly.", { reason: "not_loaded", step: "Moving tokens to your wallet", chain: await romeName() });
    const token = await viaUpstream(romeTokenOf(deps.read, deps.romeNetworkId, bridge, t));
    if (BigInt(token) === 0n) throw new ApiError(409, "not_in_account", "There are no tokens ready to move to your wallet.");
    try {
      const { steps } = await deps.route("move-to-wallet", { solanaWallet: wallet, token, amount: t.amount });
      return { steps };
    } catch (e) {
      // Claimed on Rome with nothing left in the account: Receive claims and moves in one transaction, so the move has happened. The record shows it a little later.
      if (e instanceof AccountEmpty) return { steps: [], state: "complete", message: ALREADY_IN_WALLET };
      throw e;
    }
  }

  /** Receive: a Solana wallet claims its own deposit on Rome and takes the tokens to its wallet, in one transaction (or two approvals). */
  async function receive(t: Transfer, solanaWallet: string | undefined, receiveSteps: NonNullable<ClaimDeps["receive"]>): Promise<ClaimSteps> {
    const wallet = receiverWallet(t, solanaWallet);
    const bridge = await viaUpstream(deps.bridgeAddress(deps.romeNetworkId));
    if (!bridge) throw new ApiError(409, "not_claimable", "Claiming is not available right now. Try again shortly.", { reason: "not_loaded", step: "Claiming", chain: await romeName() });
    // Claimed already (by someone else, or by an earlier Receive of this person, from any page): the record decides what is left, never this answer. A Move is offered only for a row the worker has recorded as claimed.
    if (await viaUpstream(deps.read<boolean>(deps.romeNetworkId, bridge, workerBridgeAbi, "isClaimed", [t.depositCount, t.originNetwork]))) return { steps: [], state: "recording", message: CLAIM_BEING_RECORDED };
    await assertNotPaused(deps.romeNetworkId, (await viaUpstream(deps.chains.get(deps.romeNetworkId))).chain?.name ?? `Network ${deps.romeNetworkId}`);
    await prepare(t);
    const data = await claimData(t);
    return viaUpstream(receiveSteps({ originNetwork: t.tokenOriginNetwork, originToken: t.tokenAddress, claim: data, amount: BigInt(t.amount), solanaWallet: wallet }));
  }

  /**
 * The claim simulated, then estimated, on the destination. A revert is the receiver's or the claim's refusal (409 `message_would_fail`, the node's words). A node that answers with an error that is not a revert (a compute overrun, a program rule such as the one-track rule)
 * says so twice, and the claim is refused the same way: asked again by the person it would be refused again, and "try again" (503) would have them retry for ever. An outage (no answer, a rate limit) stays 503.
 * The estimate (what the wallet runs before it signs) refuses a claim the simulation passed above one transaction's compute: "Too many CU for atomic transaction are needed" is the only answer worded as "more than one transaction can carry".
 */
  async function assertWouldPass(m: NonNullable<ClaimDeps["messages"]>, where: { networkId: number; name: string }, call: { to: Hex; data: Hex }, valueIntoRome = false): Promise<bigint | undefined> {
    const sorted = async <T>(ask: () => Promise<T>, reverted: (cause: CallReverted) => ApiError, refused: (words: string) => ApiError): Promise<T> => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await viaUpstream(ask());
        } catch (e) {
          const cause = e instanceof ApiError ? e.cause : e;
          if (cause instanceof CallReverted) throw reverted(cause);
          if (!(cause instanceof NodeTransient || cause instanceof NodeRefused)) throw e;
          if (attempt === 1) {
            await new Promise((resolve) => setTimeout(resolve, m.retryMs ?? 250));
            continue;
          }
          throw refused(cause.nodeMessage);
        }
      }
    };
    await sorted(
      () => m.simulate(where.networkId, call),
      (cause) => {
        // `MessageFailed` means only that the receiver's call did not succeed; any other revert (an AlreadyClaimed race, a root the node does not have yet) is the claim's. For a message that carries value into a Rome chain the call also fails by Rome's one-track rule when
        // the payout minted on the cached track and the receiver then calls on the legacy track: the answer cannot tell that from the receiver's own revert, so it names no receiver (the cached and the legacy precompile tracks).
        const failed = cause.data?.toLowerCase().startsWith(MESSAGE_FAILED) === true;
        if (failed && valueIntoRome) return new ApiError(409, "message_would_fail", `The claim on ${where.name} would fail, so nothing was sent. ${scrub(cause)}`, { reason: "receiver_call_failed", chain: where.name, ...(cause.data && { data: cause.data }) });
        return new ApiError(409, "message_would_fail", `${failed ? "The receiver would reject this message" : "The claim would fail"}, so nothing was sent. ${scrub(cause)}`, { reason: failed ? "receiver_rejects" : "would_fail", chain: where.name, ...(cause.data && { data: cause.data }) });
      },
      (words) => new ApiError(409, "message_would_fail", `The claim is refused on ${where.name}, so nothing was sent. ${scrub(words)}`.trim(), { reason: "refused", chain: where.name }),
    );
    if (!m.estimate) return undefined;
    const estimate = m.estimate;
    // The wallet's estimate needs a sender (Rome's node refuses one without); the claim is the same from anyone, so a fixed address that holds nothing stands in.
    const from = ESTIMATE_FROM;
    const carry = (words: string) => new ApiError(409, "message_would_fail", `The claim is more than one transaction can carry, so nothing was sent. ${scrub(words)}`.trim(), { reason: "too_large", chain: where.name });
    return sorted(
      () => estimate(where.networkId, { ...call, from }),
      (cause) => (TOO_MANY_CU.test(String(cause.message)) ? carry(cause.message) : new ApiError(409, "message_would_fail", `The claim would fail, so nothing was sent. ${scrub(cause)}`, { reason: "would_fail", chain: where.name })),
      (words) => (TOO_MANY_CU.test(words) ? carry(words) : new ApiError(409, "message_would_fail", `The claim is refused on ${where.name}, so nothing was sent. ${scrub(words)}`.trim(), { reason: "refused", chain: where.name })),
    );
  }

  /** The cost of a claim of `gas` on a chain, at the chain's gas price now (or at `atPrice`, when several costs are to share one reading). Never fails a claim: with no price (or no estimate) there is no cost. */
  async function costOf(where: { networkId: number; name: string }, gas: bigint | undefined, atPrice?: bigint): Promise<ClaimCost | undefined> {
    const price = deps.messages?.gasPrice;
    if (gas === undefined || (!price && atPrice === undefined)) return undefined;
    let gasPrice: bigint;
    try {
      gasPrice = atPrice ?? await (price as NonNullable<typeof price>)(where.networkId);
    } catch {
      return undefined;
    }
    const fee = gas * gasPrice;
    const cost: ClaimCost = { networkId: where.networkId, gas: gas.toString(), gasPrice: gasPrice.toString(), fee: fee.toString() };
    // The Rome chain's coin is USDC, taken as one dollar (as api/setupfee.ts takes it): never an outside price.
    if (where.networkId === deps.romeNetworkId) {
      const decimals = (await deps.chains.get(where.networkId).then((r) => r.chain?.nativeDecimals, () => undefined)) ?? 18;
      cost.usdc = formatUnits(fee, decimals);
    }
    return cost;
  }

  /**
 * Every check a message's claim goes through before it is simulated, in order: claimed already (`done`: nothing to sign), a paused bridge, the token sent in the same transaction (claimed first), the receiver's code,
 * the book's stop and the receiver's blocked account for a value into Rome, and the proof. The multi-claim of the messages API runs it for each leaf.
 */
  async function checkMessage(t: Transfer): Promise<{ where: { networkId: number; name: string }; bridge: Hex; data: Hex } | { where: { networkId: number; name: string }; done: string }> {
    if (!deps.messages) throw new ApiError(403, "messages_disabled", "Messages are switched off.");
    const toRome = t.destinationNetwork === deps.romeNetworkId;
    const dest = t.destinationNetwork;
    // One answer for one fact: a stored claimed or received row says "already claimed" as the chain read below does, whether or not the worker has recorded the claim yet.
    const stored = t.status === "claimed" || t.status === "received";
    if (!stored && !(t.status === "ready_to_claim" || (toRome && t.status === "settled"))) throw new ApiError(409, "not_claimable", "This message is not ready to claim yet.", { reason: "not_ready" });
    // The chain's name is read only now, so a message that is not ready is 409 not_ready whatever the chain copy answers.
    const where = { networkId: dest, name: (await viaUpstream(deps.chains.get(dest))).chain?.name ?? `Network ${dest}` };
    if (stored) return { where, done: `This message was already claimed on ${where.name}.` };
    const bridge = await viaUpstream(deps.bridgeAddress(dest));
    if (!bridge) throw new ApiError(409, "not_claimable", `Claims on ${where.name} are not available right now. Try again shortly.`, { reason: "not_loaded", chain: where.name });
    if (await viaUpstream(deps.read<boolean>(dest, bridge, workerBridgeAbi, "isClaimed", [t.depositCount, t.originNetwork]))) return { where, done: `This message was already claimed on ${where.name}.` };
    await assertNotPaused(dest, where.name);
    // A message sent with a token (bridgeAndCall's shape) is claimed after the token, so the receiver finds the tokens it was told about.
    const first = t.claimAfter;
    if (typeof first === "number" && !(await viaUpstream(deps.read<boolean>(dest, bridge, workerBridgeAbi, "isClaimed", [first, t.originNetwork])))) {
      throw new ApiError(409, "claim_token_first", CLAIM_TOKEN_FIRST, { claimAfter: first });
    }
    // The receiver of a message is a contract: an address with none would take the value and run nothing, and the bridge would mark the leaf claimed. Nothing is handed to sign until it has code.
    if (deps.messages.hasCode && !(await viaUpstream(deps.messages.hasCode(dest, t.recipientAddress as Hex)))) {
      throw new ApiError(409, "receiver_has_no_code", `The receiver has no code on ${where.name}, so nothing would run. Nothing was sent.`, { chain: where.name, receiver: t.recipientAddress });
    }
    // ETH comes into Rome through the adapter the book may have stopped: the claim of a value message is refused like the claim of the token, with the book's words, before any simulation.
    if (toRome && BigInt(t.amount) > 0n && deps.guards) await deps.guards.assertOriginOpen(0, zeroAddress);
    // On Rome the bridge mints a message's value as WETH, the ETH adapter, into the receiver's ETH token account: a blocked one would fail every such claim.
    if (toRome && BigInt(t.amount) > 0n && deps.ensureClaimAccount) await viaUpstream(deps.ensureClaimAccount({ originNetwork: 0, originToken: zeroAddress }, t.recipientAddress as Hex));
    const data = await claimData(t);
    return { where, bridge, data };
  }

  /** A Solana wallet may send a message's claim only on Rome (anyone may claim, so it need not be the receiver). The size check is assertFitsSolanaWallet. */
  function claimWallet(t: Transfer, solanaWallet: string | undefined): void {
    if (solanaWallet === undefined) return;
    if (!isSolanaAddress(solanaWallet)) throw new ApiError(400, "bad_wallet", "solanaWallet must be a Solana address.");
    if (t.destinationNetwork !== deps.romeNetworkId) throw new ApiError(400, "evm_wallet_needed", "This claim is on a chain that takes an EVM wallet. Leave out solanaWallet.");
  }

  /**
 * The claim of a message (AGGLAYER_MESSAGES on): the claim of its leaf on the destination, which anyone may send and whose sender pays for the receiver's code. Not Receive (a message has no tokens to move). In order:
 * claimed already (nothing to sign), a paused bridge, the token sent in the same transaction (claimed first), the proof, and the claim simulated on the destination: a claim the receiver would revert (the bridge's `MessageFailed`)
 * is 409 `message_would_fail` with the node's words, and nothing is handed to sign. The worker claims a message only with AGGLAYER_MESSAGE_AUTOCLAIM on and for a listed receiver; otherwise this is the only way one is claimed by us.
 * `o` is the messages API's: with `cost`, the step's cost; with `solanaWallet`, the step a Solana wallet signs on Rome (the same call, sent from its Rome account).
 */
  async function messageClaim(t: Transfer, o: MessageClaimOptions = {}): Promise<ClaimSteps> {
    if (deps.messages) claimWallet(t, o.solanaWallet);
    const c = await checkMessage(t);
    if ("done" in c) return { steps: [], state: "claimed", message: c.done };
    if (o.solanaWallet !== undefined) assertFitsSolanaWallet(c.data);
    const gas = await assertWouldPass(deps.messages as NonNullable<ClaimDeps["messages"]>, c.where, { to: c.bridge, data: c.data }, c.where.networkId === deps.romeNetworkId && BigInt(t.amount) > 0n);
    const step = o.solanaWallet !== undefined ? romeCall("claim", c.where, c.bridge, c.data, `Claim on ${c.where.name}`) : claimStep(c.where, c.bridge, c.data);
    const cost = o.cost ? await costOf(c.where, gas) : undefined;
    return { steps: [step], ...(cost && { cost }) };
  }

  return {
    /** Steps for a transfer in its current status; every other status is `not_claimable`. */
    async steps(t: Transfer, solanaWallet?: string, o: { cost?: boolean } = {}): Promise<ClaimSteps> {
      // The cost and a Solana wallet's step are the messages API's only: asked through /v1/transfers, a message's claim answers as it always did.
      if (t.leafType === 1) return messageClaim(t, o.cost ? { cost: true, ...(solanaWallet !== undefined && { solanaWallet }) } : {});
      // Receive on: a deposit to Rome waits for the receiver (the worker does not claim it). A Solana wallet claims and moves in Receive; an EVM wallet claims from its own wallet, paying Rome gas.
      // A Solana wallet's Receive only at ready_to_claim, as the page offers it: at settled the worker's record has no count from before a claim, and a claim landing then would be read as a Receive that moved the tokens.
      if (deps.receive && t.destinationNetwork === deps.romeNetworkId && t.toSolanaWallet && t.status === "ready_to_claim") return receive(t, solanaWallet, deps.receive);
      if (deps.receive && t.destinationNetwork === deps.romeNetworkId && !t.toSolanaWallet && (t.status === "settled" || t.status === "ready_to_claim")) return claim(t);
      if (t.status === "ready_to_claim") return claim(t);
      if (t.status === "claimed" && t.toSolanaWallet) return moveToWallet(t, solanaWallet);
      const complete = t.status === "received";
      throw new ApiError(409, "not_claimable", complete ? "This transfer is already complete." : "This transfer does not need anything from you right now.", { reason: complete ? "complete" : "nothing_required" });
    },
    /** The pieces of a message's claim, for the messages API's multi-claim: the checks of one leaf, the simulation and estimate of a call (the estimate, when the node gives one), and a cost. */
    messageLeaf: { check: checkMessage, wouldPass: (where: { networkId: number; name: string }, call: { to: Hex; data: Hex }, valueIntoRome = false): Promise<bigint | undefined> => assertWouldPass(deps.messages as NonNullable<ClaimDeps["messages"]>, where, call, valueIntoRome), cost: costOf, wallet: claimWallet, fits: assertFitsSolanaWallet },
  };
}

export type ClaimService = ReturnType<typeof createClaimService>;
