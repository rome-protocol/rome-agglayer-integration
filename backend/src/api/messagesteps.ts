import { syntheticAddress } from "@rome-protocol/sdk";
import { formatUnits, parseUnits, toHex, type Hex } from "viem";
import { CallReverted, NoNode, NodeRefused, type RouteReads } from "../routes/reader.js";
import type { RouteService } from "../routes/index.js";
import { HELPER_ADDRESS, erc20Abi, helperAbi, wrapperAbi } from "../routes/abis.js";
import { batchClaimStep, messageSendSteps, multicallData, romeCall, claimStep, type Step } from "../routes/steps.js";
import { scrub } from "../text.js";
import type { TransferStore } from "../transfers/store.js";
import type { Transfer } from "../transfers/types.js";
import { workerAdapterAbi, workerBridgeAbi } from "../worker/abis.js";
import { pausedMessage } from "./bridgepause.js";
import type { ChainService } from "./chains.js";
import type { ClaimCost, ClaimService } from "./claim.js";
import { ApiError, UpstreamError, viaUpstream } from "./errors.js";
import { isSolanaAddress } from "./solana.js";

/** The most messages one multi-claim takes: a request-size cap, not a setting. */
export const MAX_CLAIM_IDS = 10;
/** The most data one sent message carries (bytes): a request-size cap, not a setting. About what fits one 12,000-byte log line after base64 (the size proved kept); raise it when a larger size is proved. */
export const MAX_MESSAGE_BYTES = 8_192;
/** Multicall3, at the same address on every chain that has it. */
export const MULTICALL3: Hex = "0xcA11bde05977b3631167028862bE2a173976CA11";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WHOLE = /^\d+$/;
const MAX_UINT256 = 2n ** 256n - 1n;
const MAX_U32 = 4_294_967_295;
/** The ETH adapter pays out and parks whole SPL units of nine places: a value out of Rome is a multiple of this many wei. */
const WEI_PER_SPL_UNIT = 1_000_000_000n;

const badRequest = (message: string) => new ApiError(400, "bad_request", message);

export interface MessageStepsDeps {
  romeNetworkId: number;
  chains: Pick<ChainService, "get">;
  /** A chain's bridge contract (the registry's or the config's); null when unknown. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  read: RouteService["read"];
  /** The chain reads: the simulation and the estimate of a send, the code of a receiver and of Multicall3. Each optional one that is absent leaves its check out. */
  reads: Pick<RouteReads, "evmCall"> & Partial<Pick<RouteReads, "estimateGas" | "hasCode">>;
  /** Whether a chain's bridge is paused (api/bridgepause.ts). Absent: never said. */
  paused?(networkId: number): Promise<boolean>;
  /** The claim service the leaf checks come from (api/claim.ts): the same checks as one message's claim. */
  claim: Pick<ClaimService, "messageLeaf">;
  store: Pick<TransferStore, "get">;
  /** The direction switches: a send in a direction that is off is refused (403), as recording it is. */
  switches: { inbound: boolean; outbound: boolean };
}

/** A multi-claim's answer: one step for the whole batch (Multicall3), or one step per message in order, with the reason there is no batch. */
export interface ClaimsAnswer {
  steps: Step[];
  batched: boolean;
  reason?: string;
  cost?: ClaimCost;
}

export interface SendAnswer {
  steps: Step[];
  /** The address the receiver sees as the origin of the message: the sender's Rome address. */
  origin: string;
  cost?: ClaimCost;
  warnings?: string[];
}

/** The costs of several steps as one: the gas and the fee add up. Null when any step has none. */
function sumCosts(costs: (ClaimCost | undefined)[]): ClaimCost | undefined {
  const all = costs.filter((c): c is ClaimCost => c !== undefined);
  const first = all[0];
  if (!first || all.length !== costs.length) return undefined;
  const sum = (pick: (c: ClaimCost) => string) => all.reduce((n, c) => n + BigInt(pick(c)), 0n).toString();
  // Dollars add up as whole units of 1e-18 (the Rome chain's coin has 18 places), never as floating point.
  const usdc = all.every((c) => c.usdc !== undefined) ? formatUnits(all.reduce((n, c) => n + parseUnits(c.usdc as string, 18), 0n), 18) : undefined;
  return { networkId: first.networkId, gas: sum((c) => c.gas), gasPrice: first.gasPrice, fee: sum((c) => c.fee), ...(usdc !== undefined && { usdc }) };
}

export function createMessageSteps(deps: MessageStepsDeps) {
  const { romeNetworkId } = deps;

  async function chainOf(networkId: number, what: string) {
    const chain = (await viaUpstream(deps.chains.get(networkId))).chain;
    if (!chain || chain.vm !== "evm") throw new ApiError(400, "bad_network", `${what} is not a network we carry.`);
    return chain;
  }

  /** A refusal of one message in a multi-claim names the message: the same code and words, with the id beside them. */
  async function named<T>(id: string, job: Promise<T>): Promise<T> {
    try {
      return await job;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) throw new ApiError(409, e.code, `Message ${id}: ${e.message}`, { ...e.extra, id });
      throw e;
    }
  }

  /**
 * The claim of several messages that go to one network. Each is checked as one message's claim is (claimed already, a paused bridge, the token first, the receiver's code, the proof); any refusal is 409 naming it, and nothing is handed to sign.
 * On a chain with Multicall3 the answer is ONE transaction (aggregate3, none allowed to fail), simulated and estimated as a whole. On Rome (one claim takes more than half of what one atomic transaction carries), or where there is no Multicall3, it is one step
 * for each message, in the same order, each simulated and estimated by itself. A Solana wallet claims only on Rome.
 */
  async function claims(body: unknown): Promise<ClaimsAnswer> {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const ids = b["ids"];
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_CLAIM_IDS || ids.some((i) => typeof i !== "string")) throw badRequest(`ids must be a list of 1 to ${MAX_CLAIM_IDS} message ids.`);
    if (new Set(ids).size !== ids.length) throw badRequest("ids must not repeat a message.");
    if (b["solanaWallet"] !== undefined && typeof b["solanaWallet"] !== "string") throw new ApiError(400, "bad_wallet", "solanaWallet must be a Solana address.");
    const solanaWallet = b["solanaWallet"] as string | undefined;
    const rows: Transfer[] = [];
    for (const id of ids as string[]) {
      const t = await viaUpstream(deps.store.get(id));
      if (!t || t.leafType !== 1) throw new ApiError(404, "not_found", `No message has the id ${id}.`, { id });
      rows.push(t);
    }
    const destination = (rows[0] as Transfer).destinationNetwork;
    if (rows.some((t) => t.destinationNetwork !== destination)) throw badRequest("All the messages must go to the same network.");
    deps.claim.messageLeaf.wallet(rows[0] as Transfer, solanaWallet);
    // Messages are claimed in deposit order, by the network they came from: a message waits only for a token sent before it in the same transaction, so this order respects every claimAfter.
    rows.sort((x, y) => x.originNetwork - y.originNetwork || x.depositCount - y.depositCount);
    const leaf = deps.claim.messageLeaf;
    const checked: { t: Transfer; where: { networkId: number; name: string }; bridge: Hex; data: Hex }[] = [];
    for (const t of rows) {
      const c = await named(t.id, leaf.check(t));
      if ("done" in c) throw new ApiError(409, "already_claimed", `Message ${t.id}: ${c.done}`, { id: t.id });
      checked.push({ t, ...c });
    }
    if (solanaWallet !== undefined) for (const c of checked) leaf.fits(c.data);
    // A message that carries value into a Rome chain: its payout may mint on the cached track, so a failed receiver call is not told as the receiver's (api/claim.ts `assertWouldPass`).
    const valueIntoRome = (c: (typeof checked)[number]): boolean => c.where.networkId === romeNetworkId && BigInt(c.t.amount) > 0n;
    const first = checked[0] as (typeof checked)[number];
    const where = first.where;
    const multicall = destination !== romeNetworkId && checked.length > 1 && deps.reads.hasCode ? await viaUpstream(deps.reads.hasCode(destination, MULTICALL3)) : false;
    if (multicall) {
      const data = multicallData(checked.map((c) => ({ target: c.bridge, data: c.data })));
      let gas: bigint | undefined;
      try {
        gas = await leaf.wouldPass(where, { to: MULTICALL3, data });
      } catch (e) {
        // The batch reverts as a whole and names nobody: each message is tried by itself, so the refusal names the one that fails.
        if (e instanceof ApiError && e.status === 409) for (const c of checked) await named(c.t.id, leaf.wouldPass(c.where, { to: c.bridge, data: c.data }, valueIntoRome(c)));
        throw e;
      }
      const cost = await leaf.cost(where, gas);
      return { steps: [batchClaimStep(where, MULTICALL3, data, checked.length)], batched: true, ...(cost && { cost }) };
    }
    const steps: Step[] = [];
    const costs: (ClaimCost | undefined)[] = [];
    let price: bigint | undefined;
    for (const c of checked) {
      const gas = await named(c.t.id, leaf.wouldPass(c.where, { to: c.bridge, data: c.data }, valueIntoRome(c)));
      const one = await leaf.cost(c.where, gas, price);
      // One reading of the gas price for the whole batch of steps: the later costs are made at the first's.
      if (one && price === undefined) price = BigInt(one.gasPrice);
      costs.push(one);
      const step = solanaWallet !== undefined ? romeCall("claim", c.where, c.bridge, c.data, `Claim on ${c.where.name}`) : claimStep(c.where, c.bridge, c.data);
      steps.push({ ...step, id: `claim:${c.t.id}` });
    }
    const reason = checked.length === 1
      ? "One message is claimed on its own."
      : destination === romeNetworkId
        ? `One claim takes more than half of what one transaction on ${where.name} can carry, so each message is its own transaction.`
        : `${where.name} has no Multicall3, so each message is its own transaction.`;
    const cost = sumCosts(costs);
    return { steps, batched: false, reason, ...(cost && { cost }) };
  }

  /** The words of a send the node would refuse: nothing is handed to sign. */
  const wouldFail = (words: string): ApiError => new ApiError(409, "send_would_fail", `The send would fail, so nothing was sent. ${scrub(words)}`.trim());

  /**
 * A message from one network to another, of which one is the Rome chain. An EVM wallet gets a transaction to the source chain's bridge; a Solana wallet gets the same call through the Solana path (Rome only). The call is simulated and
 * estimated on the source when the backend has a node for it: a failure is 409 `send_would_fail` with the node's words.
 */
  async function send(body: unknown): Promise<SendAnswer> {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const { from, to, receiver, data, wallet } = b;
    if (typeof from !== "number" || !Number.isInteger(from) || from < 0 || from > MAX_U32) throw badRequest("from must be a network id.");
    if (typeof to !== "number" || !Number.isInteger(to) || to < 0 || to > MAX_U32) throw badRequest("to must be a network id.");
    if (typeof receiver !== "string" || !ADDRESS.test(receiver)) throw badRequest("receiver must be a 0x address.");
    // Nothing sent to the zero address reaches anyone (a claim on Ethereum can pay it, a value payout into Rome refuses it, and no one holds a key there): nothing is built for it.
    if (BigInt(receiver) === 0n) throw new ApiError(400, "bad_receiver", "receiver must not be the zero address: nothing sent there reaches anyone.");
    if (typeof data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(data) || (data.length - 2) / 2 > MAX_MESSAGE_BYTES) throw badRequest(`data must be 0x and whole bytes of hex, at most ${MAX_MESSAGE_BYTES} bytes.`);
    const valueText = b["value"] ?? "0";
    if (typeof valueText !== "string" || !WHOLE.test(valueText) || BigInt(valueText) > MAX_UINT256) throw badRequest("value must be a whole number of wei, as text.");
    const value = BigInt(valueText);
    const forceRaw = b["forceUpdateGlobalExitRoot"] ?? true;
    if (typeof forceRaw !== "boolean") throw badRequest("forceUpdateGlobalExitRoot must be true or false.");
    if (typeof wallet !== "string" || !(ADDRESS.test(wallet) || isSolanaAddress(wallet))) throw new ApiError(400, "bad_wallet", "wallet must be a 0x address or a Solana address.");
    if (from === to) throw new ApiError(400, "bad_network", "from and to must be different networks.");
    if (from !== romeNetworkId && to !== romeNetworkId) throw new ApiError(400, "bad_network", "One end of a message must be the Rome chain.");
    // The direction's switch, as POST /v1/messages answers it: a send that could not be recorded is not built.
    if (from === romeNetworkId && !deps.switches.outbound) throw new ApiError(403, "outbound_disabled", "Sending out is switched off.");
    if (from !== romeNetworkId && !deps.switches.inbound) throw new ApiError(403, "inbound_disabled", "Sending in is switched off.");
    const [source, destination] = [await chainOf(from, "from"), await chainOf(to, "to")];
    const solana = !ADDRESS.test(wallet);
    const outOfRome = from === romeNetworkId;
    if (solana && !outOfRome) throw new ApiError(400, "evm_wallet_needed", "A message into Rome is sent from an EVM wallet on the source chain. Give a 0x wallet.");
    if (solana && value > 0n) throw new ApiError(400, "value_needs_evm_wallet", "A message that carries value is sent from an EVM wallet. Give a 0x wallet, or send it with no value.");
    if (outOfRome && value % WEI_PER_SPL_UNIT !== 0n) throw new ApiError(400, "value_not_whole_units", "Out of Rome, value goes in whole multiples of 1,000,000,000 wei (the ETH adapter counts nine places).");
    const bridge = await viaUpstream(deps.bridgeAddress(from));
    if (!bridge) throw new ApiError(409, "not_available", `Sends from ${source.name} are not available right now. Try again shortly.`);
    if (await deps.paused?.(from)) throw new ApiError(409, "bridge_paused", pausedMessage(source.name));
    // The Rome address that sends: an EVM wallet's own, or the one a Solana wallet's key makes. It is the origin the receiver sees.
    const owner = (solana ? syntheticAddress(wallet) : wallet).toLowerCase() as Hex;
    const where = { networkId: source.networkId, name: source.name };
    let weth: { wrapper: Hex; adapter: Hex; owner: Hex; allowance: bigint; mint32: Hex; splAllowance: bigint } | undefined;
    if (value > 0n && outOfRome) {
      // Value leaves Rome as the bridge's WETH, the ETH adapter, whose `burn` moves the units from the sender's wrapper balance into its own (parked): the wrapper must have allowed the adapter.
      const adapter = await viaUpstream(deps.read<Hex>(from, bridge, workerBridgeAbi, "WETHToken", []));
      if (BigInt(adapter) === 0n) throw new ApiError(409, "not_available", `${source.name}'s bridge has no ETH set up, so a message cannot carry value.`);
      const wrapper = await viaUpstream(deps.read<Hex>(from, adapter, workerAdapterAbi, "wrapper", []));
      const allowance = await viaUpstream(deps.read<bigint>(from, wrapper, erc20Abi, "allowance", [owner, adapter]));
      // The wrapper moves the wallet's SPL only under the wallet's grant on the Helper for the wrapper's mint (a send of a token out of Rome reads it the same way).
      const mint32 = await viaUpstream(deps.read<Hex>(from, wrapper, wrapperAbi, "mint_id", []));
      const splAllowance = await viaUpstream(deps.read<bigint>(from, HELPER_ADDRESS, helperAbi, "allowance_of", [owner, wrapper, mint32]).catch((e: unknown) => (e instanceof CallReverted ? 0n : Promise.reject(e))));
      weth = { wrapper: wrapper.toLowerCase() as Hex, adapter: adapter.toLowerCase() as Hex, owner, allowance: BigInt(allowance), mint32, splAllowance: BigInt(splAllowance) };
    } else if (value > 0n) {
      // Into Rome the value is the call's own: only a chain whose coin is ETH can carry it.
      const coin = await viaUpstream(deps.read<Hex>(from, bridge, workerBridgeAbi, "gasTokenAddress", []));
      if (BigInt(coin) !== 0n) throw new ApiError(400, "value_not_supported", `${source.name}'s coin is not ETH, so a message from it cannot carry value.`);
    }
    const steps = messageSendSteps({ source: where, bridge, destinationNetwork: to, receiver: receiver as Hex, data: data as Hex, value, force: forceRaw, solana, ...(weth && { weth }) }, destination.name);
    const send = steps[steps.length - 1] as Step;
    // A Solana wallet's send is one v1 transaction too (Solgate has no iterative path): the send's calldata must fit one.
    if (solana) deps.claim.messageLeaf.fits(send.data as Hex);
    // A grant that is still to be signed comes first, and the send cannot be simulated before it: it would fail for the missing allowance.
    const ready = steps.length === 1;
    const call = { to: bridge, data: send.data as Hex, from: owner, ...(value > 0n && !weth && { value: toHex(value) }) };
    let cost: ClaimCost | undefined;
    if (ready) {
      let simulated = true;
      try {
        await deps.reads.evmCall(from, call);
      } catch (e) {
        if (e instanceof CallReverted || e instanceof NodeRefused) throw wouldFail(e instanceof NodeRefused ? e.nodeMessage : e.message);
        // No node of ours for the source chain: nothing is simulated, nothing is estimated. Any other failure is an outage: the person tries again.
        if (!(e instanceof NoNode)) throw new UpstreamError(e);
        simulated = false;
      }
      // The estimate only adds the cost: a node that cannot give one leaves the cost out, and only a refusal of the call itself stops the send.
      if (simulated && deps.reads.estimateGas) {
        try {
          cost = await deps.claim.messageLeaf.cost(where, await deps.reads.estimateGas(from, call));
        } catch (e) {
          if (e instanceof CallReverted || e instanceof NodeRefused) throw wouldFail(e instanceof NodeRefused ? e.nodeMessage : e.message);
        }
      }
    }
    const warnings: string[] = [];
    // A receiver with no code takes the value and runs nothing: said, never refused (the person may be sending to an address that will have code).
    if (deps.reads.hasCode) {
      const code = await deps.reads.hasCode(to, receiver).then((c) => c, () => true);
      if (!code) warnings.push("receiver_has_no_code");
    }
    return { steps, origin: owner, ...(cost && { cost }), ...(warnings.length && { warnings }) };
  }

  return { claims, send };
}

export type MessageSteps = ReturnType<typeof createMessageSteps>;
