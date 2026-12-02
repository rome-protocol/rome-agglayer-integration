// The requester's calls and the logo's signature. The three calls are the factory's own (`begin`, `metadata`, `finish`), one row each: make the Solana token, name it, open the bridge path. An EVM wallet signs all three
// as Rome transactions. A Solana wallet signs `begin` and `metadata` through Solgate's Solana call path (SOL, as ever) and never `finish`: it is iterative (about ten Solana transactions), which a Solana wallet's one atomic
// transaction cannot carry. With the setup by Solgate on, the API marks the name and the finish `by: "solgate"` for either wallet: the wallet signs `begin` only and the page reads the API until Solgate's worker has done them. The `verify` (factory v8) is always Solgate's attester's, never a wallet's.
// With it off the API offers a Solana wallet no setup that needs a finish (an EVM wallet signs it: the call is open to anyone). Both wallets go through the page's one set of signers, so nothing here knows a wallet.
import { bytesToHex, encodeFunctionData, keccak256, parseAbi, type Hex } from "viem";
import type { StepView } from "../app/api";
import { RowError, UserFacingError } from "../wallet/errors";
import type { StepSigners } from "../steps/run";
import type { EvmNetwork } from "../wallet/evm";
import type { LogoUpload, SetupAnswer, SetupMeta } from "./api";
import { hasStep, solgateSends } from "./model";
import type { RowId } from "./model";

type Open = Extract<SetupAnswer, { open: true }>;
const FACTORY_ABI = parseAbi([
  "function begin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, bytes32 mintSalt) payable returns (address)",
  "function beginFromSolana(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, bytes32 mintSalt, bytes32 solanaWallet, uint64 maxFeeLamports) returns (address)",
  "function metadata(uint32 originNetwork, address originToken) returns (address)",
  "function finish(uint32 originNetwork, address originToken) returns (address)",
]);
/**
 * Factory v6: `begin` and `beginFromSolana` carry the SPL decimals the API picked, and `metadata` the adapter's Metaplex metadata account and its bump. A call is the v6 form only when the API's answer carries
 * what it needs (`meta.splDecimals`, `metadata`): an answer without them (the switch off) is the earlier factory's form above.
 */
const FACTORY_V6_ABI = parseAbi([
  "function begin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt) payable returns (address)",
  "function beginFromSolana(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt, bytes32 solanaWallet, uint64 maxFeeLamports) returns (address)",
  "function metadata(uint32 originNetwork, address originToken, bytes32 metadataAccount, uint8 bump) returns (address)",
]);

export type CallId = "begin" | "metadata" | "finish";

export type { SetupMeta };

export interface SetupCtx {
  answer: Open;
  /** The connected wallet that pays: its address (an EVM address or a Solana public key). */
  wallet: string;
  /** The token by where it was born, as the API's answer names it (`network`, `address`): the factory keys a setup by it. */
  token: { network: number; address: string };
  /** The Rome chain: its network id, name and chain id, and (when the list gives a public node, symbol and decimals) its details for the wallet to add the network when it does not have it. */
  rome: { networkId: number; name: string; chainId: number; evmNetwork?: EvmNetwork | null | undefined };
  signers: StepSigners;
  random?: (bytes: number) => Uint8Array;
  /** Told the exact name, symbol and decimals of a `begin` the wallet has signed, so the screens can keep showing what was sent. Never told for a call that was rejected or not made. */
  onMeta?: (meta: SetupMeta) => void;
}

const randomBytes = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

/**
 * What the token is called at setup, in one place: the Rome chain's own copy of it is the truth the factory checks, and the API read it (the answer's `meta`). `begin` sends exactly these values, and the screens draw what
 * Solana wallets will show from them too. An answer with none stops the call before anything is signed, since a wrong value would fail only at the last step.
 */
export function setupMeta(c: SetupCtx): SetupMeta {
  if (!c.answer.meta) throw new RowError("E6b", {}, "no token details in the setup answer");
  return c.answer.meta;
}

const U64_MAX = 18446744073709551615n; // arithmetic only: the contract's argument is a uint64

/**
 * The fee a Solana wallet's `begin` consents to: the SOL fee the page showed (the API's answer for the begin row), as the exact bound the factory holds the call to (`maxFeeLamports`). It is the wallet's consent,
 * never a cap: a fee set higher than this when the call runs makes the call revert, so the wallet never pays a fee it did not see. No fee shown (0 or already paid) is a bound of 0.
 */
export function shownFeeLamports(c: SetupCtx): bigint {
  const fee = c.answer.steps.find((s) => s.id === "begin")?.fee;
  if (!fee || fee.coin !== "SOL") return 0n;
  const lamports = /^\d+$/.test(fee.amount) ? BigInt(fee.amount) : -1n;
  if (lamports < 0n || lamports > U64_MAX) throw new RowError("E6b", {}, "setup fee out of range");
  return lamports;
}

/** The SPL decimals, or the metadata account, the factory v6 form needs: a whole number a uint8 holds, else the call is stopped before anything is signed. */
function uint8Of(n: unknown, what: string): number {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 255) throw new RowError("E6b", {}, `${what} out of range`);
  return n;
}

async function callData(c: SetupCtx, id: CallId): Promise<{ data: Hex; value: string; meta?: SetupMeta }> {
  const { network, address } = c.token;
  if (id === "metadata" && c.answer.metadata) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(c.answer.metadata.account)) throw new RowError("E6b", {}, "metadata account is not 32 bytes");
    return { data: encodeFunctionData({ abi: FACTORY_V6_ABI, functionName: "metadata", args: [network, address as Hex, c.answer.metadata.account as Hex, uint8Of(c.answer.metadata.bump, "metadata account")] }), value: "0" };
  }
  if (id !== "begin") return { data: encodeFunctionData({ abi: FACTORY_ABI, functionName: id, args: [network, address as Hex] }), value: "0" };
  const salt = bytesToHex((c.random ?? randomBytes)(32));
  const meta = setupMeta(c);
  const v6 = meta.splDecimals !== undefined;
  const args = [network, address as Hex, meta.name, meta.symbol, meta.decimals] as const;
  const spl = v6 ? uint8Of(meta.splDecimals, "token's decimals on Solana") : 0;
  if (c.answer.wallet === "evm") {
    const fee = c.answer.steps.find((s) => s.id === "begin")?.fee;
    const data = v6 ? encodeFunctionData({ abi: FACTORY_V6_ABI, functionName: "begin", args: [...args, spl, salt] }) : encodeFunctionData({ abi: FACTORY_ABI, functionName: "begin", args: [...args, salt] });
    return { data, value: fee?.coin === "USDC" ? fee.amount : "0", meta };
  }
  const { PublicKey } = await import("@solana/web3.js");
  const key = bytesToHex(new PublicKey(c.wallet).toBytes());
  const data = v6
    ? encodeFunctionData({ abi: FACTORY_V6_ABI, functionName: "beginFromSolana", args: [...args, spl, salt, key, shownFeeLamports(c)] })
    : encodeFunctionData({ abi: FACTORY_ABI, functionName: "beginFromSolana", args: [...args, salt, key, shownFeeLamports(c)] });
  return { data, value: "0", meta };
}

/** The call as a step for the page's signers (the same kinds the API's own steps have), with the name, symbol and decimals it sent. */
export async function buildStep(c: SetupCtx, id: CallId): Promise<{ step: StepView; meta?: SetupMeta }> {
  const { data, value, meta } = await callData(c, id);
  const step: StepView = { id: `setup-${id}`, kind: c.answer.wallet === "evm" ? "evm-tx" : "rome-call-from-solana", chain: c.rome.name, networkId: c.rome.networkId, to: c.answer.factory, data, value, label: id, oneTime: false, skipIf: null };
  return meta ? { step, meta } : { step };
}

/** The refusals of `runCall`, also run before the page's gate: a call nobody will sign must not wait for a button that never appears. */
function refuseUnsendable(answer: Open, id: CallId): void {
  if (solgateSends(answer, id)) throw new RowError("E6b", {}, `Solgate sends the ${id}`);
  if (id === "finish" && answer.wallet === "solana") throw new RowError("A31");
}

/** Signs one call and waits for it. `earlier` are the calls this run already made, for a Solana wallet's one-signature path. A call the API marks `by: "solgate"` is never signed (the row waits for Solgate instead), and a Solana wallet never signs `finish` (iterative). */
export async function runCall(c: SetupCtx, id: CallId, earlier: StepView[] = []): Promise<StepView> {
  refuseUnsendable(c.answer, id);
  const { step, meta } = await buildStep(c, id);
  if (step.kind === "evm-tx") await c.signers.evmTx(step);
  else await (earlier.length ? c.signers.romeCall(step, earlier) : c.signers.romeCall(step));
  // The screens keep the values begin sent only once the wallet has signed it: a rejected begin leaves them to what Rome says.
  if (meta) c.onMeta?.(meta);
  return step;
}

/** Only the Begun caller's wallet may add a logo; the page asks for the signature of the wallet that is connected, and the API decides. The signature names the chain, the factory, the adapter, the image, a nonce and an expiry. */
export async function signLogo(c: Pick<SetupCtx, "answer" | "wallet" | "rome" | "random">, adapter: string, image: Uint8Array, o: { now?: () => number } = {}): Promise<LogoUpload> {
  const max = c.answer.logoMaxBytes ?? 256 * 1024;
  if (image.length > max) throw new RowError("B32a", { size: String(Math.floor(max / 1024)) });
  const nonce = bytesToHex((c.random ?? randomBytes)(32));
  const expiry = Math.floor((o.now?.() ?? Date.now()) / 1000) + 540;
  const imageHash = keccak256(image);
  const upload = { image: btoa(Array.from(image, (b) => String.fromCharCode(b)).join("")), nonce, expiry };
  if (c.answer.wallet === "evm") {
    const evm = await import("../wallet/evm");
    // A wallet signs typed data only for the chain it is on, and the signature names Rome's.
    if ((await evm.readEvmChainId()) !== c.rome.chainId) {
      // As for a call: the wallet is asked to switch. A requester who comes back later is still on the chain the token was read on.
      await evm.switchEvmNetwork(c.rome.chainId, c.rome.evmNetwork ?? null).catch(() => undefined);
      if ((await evm.readEvmChainId()) !== c.rome.chainId) throw new RowError("A17", { rome: c.rome.name });
    }
    const signature = await evm.signEvmTypedData({
      domain: { name: "Solgate token logo", version: "1", chainId: c.rome.chainId, verifyingContract: c.answer.factory },
      types: { Logo: [{ name: "adapter", type: "address" }, { name: "imageHash", type: "bytes32" }, { name: "nonce", type: "bytes32" }, { name: "expiry", type: "uint256" }] },
      primaryType: "Logo", message: { adapter, imageHash, nonce, expiry },
    });
    return { ...upload, signature };
  }
  const text = ["Solgate token logo", `chain: ${c.rome.chainId}`, `factory: ${c.answer.factory.toLowerCase()}`, `adapter: ${adapter.toLowerCase()}`, `image: ${imageHash}`, `nonce: ${nonce}`, `expiry: ${expiry}`].join("\n");
  const lane = await (await import("../wallet/solanaLane")).buildLaneCtx();
  const sig = await lane.signer.signAuthHash(new TextEncoder().encode(text));
  return { ...upload, signature: btoa(String.fromCharCode(...sig)), solanaWallet: c.wallet };
}

/** What a row is doing, for the page to say: reading the API, waiting for Solgate, waiting for the wallet's signature, or waiting for the API to show what was sent. */
export type Stage = "checking" | "solgate" | "signing" | "signingLogo" | "confirming" | "sending";
/** A call the wallet signs, named for the page's button. */
export type Gated = "begin" | "logo" | "metadata" | "finish";

export interface RowDeps {
  ctx: (a: Open) => SetupCtx;
  /** The steps again, from the API (which keeps an answer 15 seconds). */
  reload: () => Promise<SetupAnswer>;
  sleep: (ms: number) => Promise<void>;
  alive: () => boolean;
  pollMs: number;
  /** The calls this run has signed and seen land: a retry never signs one again. */
  signed: Set<"begin" | "metadata">;
  /** Resolves when the person has pressed the step's own button: no signature is asked for before it, so no wallet popup opens by itself. Absent: the call is made at once. */
  gate?: (call: Gated) => Promise<void>;
  /** Told what the row is doing now. */
  stage?: (stage: Stage) => void;
}

/** How many reads of the API (about four seconds apart) Solgate's finish is waited for: about five minutes (its Solana transactions take a few, and its worker looks every few seconds). */
const FINISH_TRIES = 75;
/** Said after that wait on either of Solgate's rows: it may be busy with another setup, or held for want of Rome gas, so no time is promised. */
const SOLGATE_WAIT = "Solgate is on it. You can close this page.";
/** The same wait when the name is still the wallet's to sign (Solgate sends the finish alone): closing the page leaves the token unnamed until the wallet comes back. */
const SOLGATE_WAIT_NAME_TO_COME = "Solgate is on it. The name is still yours to sign: come back to this page when it is done.";

/** Waits for the person's button, then signs the call and tells the page that it was sent. */
async function signGated(d: RowDeps, a: Open, id: CallId): Promise<void> {
  refuseUnsendable(a, id);
  await d.gate?.(id);
  d.stage?.("signing");
  await runCall(d.ctx(a), id);
  d.stage?.("confirming");
}

/** Reads the API until `ready` holds for its answer, or gives up with null. */
async function until(d: RowDeps, ready: (a: Open) => boolean, tries: number, stage: Stage = "confirming"): Promise<Open | null> {
  d.stage?.(stage);
  for (let i = 0; i < tries && d.alive(); i++) {
    const a = await d.reload();
    if (a.open && ready(a)) return a;
    await d.sleep(d.pollMs);
  }
  return null;
}

/**
 * Does one row of the setup and gives back the answer to carry on with. `begin` is signed (after the person's press) and then waited for until the API shows the setup begun, with its adapter. `name` signs the metadata (the wallet's own, for either
 * kind), unless the API no longer lists it or this run made it. `finish` is the last row: an EVM wallet signs it; when the API marks it `by: "solgate"` the row waits until the API shows Solgate's finish done. Every signature waits for the page's
 * `gate`, and a row the API shows as done (a setup resumed, or a call that landed late) asks for none.
 */
export async function doRow(id: Exclude<RowId, "logo">, d: RowDeps, a: Open): Promise<Open | null> {
  d.stage?.("checking");
  if (id === "begin") {
    const begun = (x: Open) => x.state !== "eligible" && x.adapter !== undefined;
    // A retry after the call went through must not sign it again: what the API shows now decides first.
    let seen = await d.reload();
    // Factory v8: `begin` must carry the name, symbol and decimals the factory holds a hash of. Solgate's attester verifies them from the token's own chain; the page reads the API until the `verify` step is gone (a wallet never signs it).
    if (seen.open && hasStep(seen, "verify")) {
      const gone = await until(d, (x) => !hasStep(x, "verify"), FINISH_TRIES, "solgate");
      if (!gone) throw new UserFacingError(SOLGATE_WAIT);
      seen = gone;
    }
    let now: Open = seen.open ? seen : a;
    if (!(seen.open && begun(seen))) {
      if (!d.signed.has("begin")) { await signGated(d, a, "begin"); d.signed.add("begin"); }
      now = (await until(d, begun, 15)) ?? (await Promise.reject(new RowError("B24b", a.meta ? { sym: a.meta.symbol } : {})));
    }
    return now;
  }
  const seen = await d.reload();
  const now = seen.open ? seen : a;
  // A call that landed after the page stopped waiting: the setup is done, and nothing is signed again. A setup that is set up (mapped) and whose name is still a step is not done: factory v2 names only a mapped adapter, so in book mode the name
  // comes after the finish, and a setup someone else finished first has its name to do.
  if (seen.open && seen.state === "set_up" && (id === "finish" || !hasStep(seen, "metadata"))) return seen;
  if (id === "name") {
    // Solgate's worker names it: the page reads the API until the metadata is no longer a step to do.
    if (solgateSends(now, "metadata")) return (await until(d, (x) => !hasStep(x, "metadata"), FINISH_TRIES, "solgate")) ?? (await Promise.reject(new UserFacingError(SOLGATE_WAIT)));
    // The API's answer decides for a metadata made earlier; a metadata this run made is never made again (a repeat reverts).
    if (hasStep(now, "metadata") && !d.signed.has("metadata")) {
      await signGated(d, now, "metadata");
      d.signed.add("metadata");
    }
    return now;
  }
  if (solgateSends(now, "finish")) {
    // The API marks the finish Solgate's (the setup by Solgate on): what it shows decides. Try again reads again.
    const nameIsYours = hasStep(now, "metadata") && !solgateSends(now, "metadata");
    return (await until(d, (x) => x.state === "set_up", FINISH_TRIES, "solgate")) ?? (await Promise.reject(new UserFacingError(nameIsYours ? SOLGATE_WAIT_NAME_TO_COME : SOLGATE_WAIT)));
  }
  await signGated(d, now, "finish");
  return a;
}
