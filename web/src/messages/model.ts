// What the Messages page shows of a message, from the record the API gives. Pure: no fetch, no React.
import type { ChainView, TransferView } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import { SHARED } from "../errors/table";
import type { ErrorView } from "../errors/view";
import type { MessageView } from "./api";

/** A contract address as the lookup takes it: 0x and 40 hex digits. */
export const isContract = (text: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(text.trim());

/** The addresses "Sent from this wallet" asks about: each connected wallet (the API maps a Solana public key to its Rome address). */
export const walletsOf = (w: Wallets): string[] => [w.evm, w.solana].filter((a): a is string => a !== null);

/** The lists of several reads as one: each message once, newest first. */
export function merged(lists: readonly (readonly MessageView[])[]): MessageView[] {
  const seen = new Map<string, MessageView>();
  for (const list of lists) for (const m of list) if (!seen.has(m.id)) seen.set(m.id, m);
  return [...seen.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/** A message that has arrived: its claim is done (claimed, or received by a Solana wallet). */
export const arrivedMessage = (m: MessageView): boolean => m.status === "claimed" || m.status === "received";

/**
 * The Sent tab's three groups: `ready` is the read of the messages ready to claim, so an old one is never cut off by the first page of the newest-first read; `all` is that read, and what is not in `ready`
 * is on the way or arrived. A row in `ready` is left out of the other two. Each group is newest first.
 */
export function groupMessages(all: readonly MessageView[], ready: readonly MessageView[]): { ready: MessageView[]; onTheWay: MessageView[]; arrived: MessageView[] } {
  const first = merged([ready]);
  const held = new Set(first.map((m) => m.id));
  const rest = merged([all]).filter((m) => !held.has(m.id));
  return { ready: first, onTheWay: rest.filter((m) => !arrivedMessage(m)), arrived: rest.filter(arrivedMessage) };
}

/**
 * A message as the transfer record the claim button and the status words already read: the claim goes through the same steps as every other claim (GET /v1/transfers/:id/claim),
 * so its refusals read the same. A message has no token; its value is the amount.
 */
export function asTransfer(m: MessageView, chains: ChainView[] | null): TransferView {
  const into = chains?.find((c) => c.networkId === m.destination.networkId)?.kind === "rome";
  return {
    id: m.id,
    status: m.status,
    needsAttention: m.needsAttention,
    direction: into ? "in" : "out",
    source: m.source,
    destination: m.destination,
    amount: m.value,
    recipient: m.receiver,
    message: { origin: { networkId: m.sender.networkId, name: m.source.name, address: m.sender.address }, dataHash: m.dataHash, ...(m.claimAfter !== null && { claimAfter: m.claimAfter }) },
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

/**
 * A failure of a message's claim, in the page's own words: the error table words these for a claim that carries tokens ("Your tokens are safe in the bridge"),
 * which is untrue of a message that carries no value. The words here name the contract and say what was not done. Every other row keeps the table's line without the tokens sentence.
 */
export function messageView(view: ErrorView, o: { valueIntoRome?: boolean } = {}): ErrorView {
  const chain = view.params.chain ?? "the chain";
  const say = (message: string): ErrorView => ({ ...view, message });
  // The bridge reverts a value message into Rome with a bare MessageFailed whether the receiver reverted or the claim broke Rome's one-track rule (a receiver's own Solana call after the adapter's mint of new copies): neither line may say the receiver chose it.
  const value = o.valueIntoRome === true;
  switch (view.row) {
    case "B7a": return say(value ? `The claim on ${chain} would fail. ${SHARED.NOTHING_SENT}` : `The contract on ${chain} would reject this message. ${SHARED.NOTHING_SENT}`);
    case "B7b": return say(`This message would fail on ${chain}. ${SHARED.NOTHING_SENT}`);
    case "B7c": return say(`${chain} refuses this message right now.`);
    // The compute a receiver that calls a Solana program needs is over what one transaction carries: a known limit, so there is nothing to report.
    case "B7d": return { ...view, message: `This claim needs more than one ${chain} transaction can carry, so it cannot be claimed as sent. ${SHARED.NOTHING_SENT}`, actions: view.actions.filter((a) => a !== "report"), reportable: false };
    case "C18b": return say(value ? `The claim on ${chain} failed.` : `The contract on ${chain} rejected this message.`);
    // A message moves no tokens: a mined revert (A15, and C23a and C23e on the Solana path) says the message was rejected and only the fee was spent. A line that names its own cause keeps it.
    case "A15": return view.params.cause ? view : say(`${chain} rejected this message. Only the network fee was spent.`);
    case "C23a":
    case "C23e": return view.params.cause ? view : say("Solana rejected this message. Only the network fee was spent.");
    default: return view.message.includes(SHARED.SAFE_IN_BRIDGE) ? say(view.message.replace(SHARED.SAFE_IN_BRIDGE, "").replace(/\s{2,}/g, " ").trim()) : view;
  }
}
