// What the Messages page's send form checks and says, and which wallet sends. Pure: no fetch, no React. The words are the page's.
import type { ChainView, StepView } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import { byteCount } from "./messageText";

/** The most data a message carries, in bytes: the API's own cap (messagesteps.ts MAX_MESSAGE_BYTES). */
export const MAX_BYTES = 8192;

export const SAY = {
  zero: "Pick a contract. The zero address won't work.",
  tooBig: `That message is too big. The most is ${MAX_BYTES.toLocaleString("en-US")} bytes.`,
  badData: "A message starts with 0x and is whole bytes.",
  badContract: "That is not a contract address.",
  noCode: (chain: string): string => `There is no contract at this address on ${chain}. The message would arrive and do nothing.`,
  sent: "Sent. It shows in your messages.",
  /** The record did not come back: the transaction is sent and the link is all that is said. */
  sentOnly: "Sent.",
  needsEvm: (chain: string): string => `Sending from ${chain} needs an EVM wallet.`,
  /** The redesign: the entry From decides the wallet, and the form says which one signs before the button is pressed. */
  needsSolana: "Sending from Solana needs a Solana wallet.",
  sentBy: (address: string): string => `Sent by ${address}.`,
  /** The API refuses a Solana wallet's send whose call does not fit one v1 transaction (message_too_large_for_solana_wallet): a known limit, not a fault, so nothing to reload or report. */
  tooBigForSolana: "This message is too big for a Solana wallet to send. It needs an EVM wallet. Nothing was sent.",
  claimNeedsEvm: (chain: string): string => `Claim on ${chain} needs an EVM wallet.`,
  contractHelp: (chain: string): string => `The contract on ${chain} that reads the message.`,
  /** To Solana is a message To the Rome chain, to a contract there that carries it out on Solana: never a Solana program address. */
  contractHelpSolana: (chain: string): string => `The contract on ${chain} that acts on Solana.`,
  dataHelp: `The bytes the contract reads, starting 0x. Up to ${MAX_BYTES.toLocaleString("en-US")} bytes.`,
  /** The text field (messagesScreens): its placeholder, the count under it in bytes, and the link that turns it into the raw field and back. */
  textPlaceholder: "Write your message",
  bytesOf: (n: number): string => `${n.toLocaleString("en-US")} of ${MAX_BYTES.toLocaleString("en-US")} bytes`,
  toRaw: "Send raw bytes",
  toText: "Send text",
  /** A pasted whole-byte 0x value in the text field: the line under it and the link that keeps it as the bytes (not the toggle's words: that one turns the text into its hex). */
  hexHint: "This looks like raw bytes.",
  hexToRaw: "Send it as raw bytes",
} as const;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The contract as typed: fine, not an address, or the zero address (nothing sent there reaches anyone). */
export function contractCheck(text: string): "ok" | "bad" | "zero" {
  const a = text.trim();
  if (!ADDRESS.test(a)) return "bad";
  return /^0x0+$/.test(a) ? "zero" : "ok";
}

/**
 * The data as typed. Raw bytes (the default): whole bytes after 0x, at most MAX_BYTES. Text (messagesScreens): any text, at most MAX_BYTES of UTF-8 (the count is in bytes, not letters), sent as the hex of those bytes.
 */
export function dataCheck(text: string, mode: "bytes" | "text" = "bytes"): "ok" | "bad" | "big" {
  if (mode === "text") return byteCount(text) > MAX_BYTES ? "big" : "ok";
  const d = text.trim();
  if (!/^0x([0-9a-fA-F]{2})*$/.test(d)) return "bad";
  return (d.length - 2) / 2 > MAX_BYTES ? "big" : "ok";
}

/** The chains the form may offer: the Rome chain and the chains the deploy names (those that have passed a message test), in the list's order. Naming none leaves Rome alone, so there is nothing to send to. */
export function offered(chains: readonly ChainView[] | null, networks: readonly number[] | undefined): ChainView[] {
  return (chains ?? []).filter((c) => c.kind === "rome" || (networks ?? []).includes(c.networkId));
}

/** The two ends of a send: one is the Rome chain. The To list holds the chains on the other side of Rome from From. */
export function destinations(chains: readonly ChainView[], from: ChainView | undefined): ChainView[] {
  return from ? chains.filter((c) => (c.kind === "rome") !== (from.kind === "rome")) : [];
}

/** The kind of wallet an entry of From uses, and the words the chain picker gives each kind when none of it is connected. */
export type WalletKind = "evm" | "solana";
export const WALLET_WORDS: Record<WalletKind, string> = { evm: "EVM wallets", solana: "Solana wallets" };

/**
 * One entry of the redesign's From or To: a chain of the form's list, or Solana (one for each Rome chain). `chain` is the chain the message goes through: the entry's own, or for Solana the Rome chain (the bridge calls an EVM contract
 * on the Rome chain and never a Solana program). `wallet` is the kind that signs when the entry is From. `closed`: the entry cannot be picked yet (the Solana-wallet switch is off).
 */
export interface End { key: string; chain: ChainView; name: string; wallet: WalletKind; closed: boolean }

/**
 * The entries of From (the To list is `destinationsOf` them): every chain the form offers, then one Solana entry for each Rome chain it offers. A Solana entry is closed until the Solana-wallet switch is on, From and To alike: no real send has proved
 * that flow on the network yet. Nothing assumes one Rome chain.
 */
export function endsOf(chains: readonly ChainView[] | null, networks: readonly number[] | undefined, solanaOn: boolean): End[] {
  const list = offered(chains, networks);
  return [
    ...list.map((c): End => ({ key: String(c.networkId), chain: c, name: c.name, wallet: "evm", closed: false })),
    ...list.filter((c) => c.kind === "rome").map((c): End => ({ key: `solana:${c.networkId}`, chain: c, name: "Solana", wallet: "solana", closed: !solanaOn })),
  ];
}

/** The entries on the other side of Rome from `from`: from a chain that is not Rome, the Rome chains and Solana; from a Rome chain or from Solana, the other chains. */
export function destinationsOf(ends: readonly End[], from: End | undefined): End[] {
  return from ? ends.filter((e) => (e.chain.kind === "rome") !== (from.chain.kind === "rome")) : [];
}

/**
 * The From the form starts on: the first chain the connected wallets can send from, an EVM wallet's before a Solana wallet's (and a chain that is not Rome before the Rome chain, as the form always began). When none can,
 * the first chain that is not Rome, as before. The person's own pick is kept by the form, so this never changes under them.
 */
export function defaultFrom(ends: readonly End[], wallets: Wallets): End | undefined {
  const open = ends.filter((e) => !e.closed);
  const evm = open.filter((e) => e.wallet === "evm" && wallets.evm !== null);
  return evm.find((e) => e.chain.kind !== "rome") ?? evm[0] ?? open.find((e) => e.wallet === "solana" && wallets.solana !== null) ?? open.find((e) => e.chain.kind !== "rome") ?? open[0];
}

/** The wallet the entry From uses, and nothing else: its own kind's connected wallet, or the kind to connect. A message is never sent by a wallet the person did not see named. `solana` is then the address to name to the API. */
export function walletFor(end: End, wallets: Wallets): { wallet: string; solana: boolean } | { need: WalletKind } {
  const wallet = wallets[end.wallet];
  return wallet !== null ? { wallet, solana: end.wallet === "solana" } : { need: end.wallet };
}

/**
 * The wallet that sends: an EVM wallet when one is connected. A Solana wallet sends only out of Rome, and only where the Solana-wallet switch is on. `need`: the kind to connect, or null when the person
 * has a wallet of the right kind connected; `solana` is then the address to name to the API.
 */
export function senderOf(wallets: Wallets, outOfRome: boolean, solanaOn: boolean): { wallet: string; solana: boolean } | { need: "evm" | "any" } {
  if (wallets.evm !== null) return { wallet: wallets.evm, solana: false };
  if (wallets.solana !== null && outOfRome && solanaOn) return { wallet: wallets.solana, solana: true };
  return { need: wallets.solana !== null ? "evm" : "any" };
}

/** Every step of a message send is one call from the wallet that sends: an EVM transaction from an EVM wallet, the same call through the Solana path from a Solana wallet. A step of the other kind is refused, so a wallet never signs what the API built for another. */
export const sendable = (steps: readonly StepView[], solana: boolean): boolean => steps.length > 0 && steps.every((s) => s.kind === (solana ? "rome-call-from-solana" : "evm-tx"));
