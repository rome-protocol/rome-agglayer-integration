// The first book's bridge-manager move: the sovereign admin calls `bridge.setBridgeManager(book)`. The bridge accepts any address and has no accept
// step, and the move is one way, so a wrong target (a pasted factory, timelock, MintReader, Safe, or the book of a dropped deploy's `--out`) hands the role to a contract that
// cannot hand it back. This command checks the target, and the caller, BEFORE anything is signed:
// - the chain is the output file's, the config is the output file's, and it is a FIRST book's config (a successor book moves through its predecessor and the timelock);
// - the target is the output file's `book` (a named `--to` must equal it), has code, and its runtime code, with the immutable slots blanked, is the pinned AssetBook's
// (and, when `--expect-code-hash` is given, hashes to the value the plan recorded; on Rubicon, chain 7531, the flag is required);
// - `book.bridge`, `homeNetwork` (the config's and the bridge's `networkID`), `owner` (the timelock), `refuser` (the fast Safe), `predecessor` (none) and
// `isWriter(factory)` read as the config and the output file say, and the factory and timelock have code;
// - the output file is the VERIFIED one: `verify` (the verify gate, `expectRole=false`) is run on it before the signing, and any FAIL row that the cutover's own rows (CUTOVER_ROWS: the
// WETH slot, the adapters, the escrow and pass-through accounts, red until the cutover) do not match refuses the move (a dropped deploy with a wrong uriBase, rent, delay, role or
// MintReader is caught here, whatever the few rows above read);
// - `bridge.bridgeManager` is the signer's key (a dry run with no key read only requires that the manager is not a contract), and is not the book already.
// A dry run (the default) prints every row and the exact call, and sends nothing; `--send --expect-nonce <n>` sends exactly that call, then reads `bridgeManager` back
// and runs `verify --role-moved`'s checks: every row must be green except the cutover's own. Nothing here bypasses a failed row.
import { encodeFunctionData, getAddress, keccak256, parseAbi, type Abi, type Address, type Hex } from "viem";
import type { AssetBookArtifacts, AssetBookConfig, AssetBookOptions, AssetBookOutput, Pub, Row, Wallet } from "./assetbook.ts";
import { persistOut, requireNonceForSend, same, ZERO } from "./assetbook.ts";
import type { Artifact } from "./artifacts.ts";
import { hasCode } from "./code.ts";

const RUBICON_CHAIN_ID = 7531;

const managerAbi = parseAbi([
  "function bridgeManager() view returns (address)",
  "function networkID() view returns (uint32)",
  "function setBridgeManager(address newBridgeManager)",
]);
const targetAbi = parseAbi([
  "function bridge() view returns (address)",
  "function homeNetwork() view returns (uint32)",
  "function owner() view returns (address)",
  "function refuser() view returns (address)",
  "function predecessor() view returns (address)",
  "function isWriter(address) view returns (bool)",
]);

/** The runtime code with each immutable slot set to zero bytes: what a book's code is once the constructor's values are taken out. */
export function blankImmutables(code: Hex, refs: Artifact["immutableReferences"]): Hex {
  const bytes = Buffer.from(code.slice(2), "hex");
  for (const list of Object.values(refs ?? {})) for (const r of list) {
    if (r.start < 0 || r.length < 0 || r.start + r.length > bytes.length) throw new Error(`an immutable slot (${r.start}, ${r.length}) is outside the code (${bytes.length} bytes)`);
    bytes.fill(0, r.start, r.start + r.length);
  }
  return `0x${bytes.toString("hex")}`;
}

/** keccak256 of the runtime code with the immutable slots blanked: the build identity of an AssetBook, whatever its constructor arguments. */
export const bookBuildHash = (code: Hex, refs: Artifact["immutableReferences"]): Hex => keccak256(blankImmutables(code, refs));

/** The exact call: the bridge's `setBridgeManager(book)`. */
export function bridgeManagerCall(bridge: Address, book: Address): { to: Address; data: Hex; decoded: string } {
  return { to: bridge, data: encodeFunctionData({ abi: managerAbi, functionName: "setBridgeManager", args: [book] }), decoded: `bridge.setBridgeManager(${book})` };
}

export interface BridgeManagerTargetOptions {
  /** The address the caller named for the target (`--to`): it must be the output file's book. */
  named?: Address | undefined;
  /** The hash of the book's blanked runtime that the plan recorded (`--expect-code-hash`): it must equal the live book's and the artifact's. */
  expectCodeHash?: Hex | undefined;
  /** The signer's address, when its key was read (always on a send). Undefined: a dry run that read no key. */
  signer?: Address | undefined;
}

const rowsOf = () => {
  const rows: Row[] = [];
  const add = (check: string, got: unknown, want: unknown) => {
    const g = String(got);
    const w = String(want);
    rows.push({ check, got: g, want: w, ok: g.toLowerCase() === w.toLowerCase() });
  };
  return { rows, add };
};

/**
 * Every check that must hold before `setBridgeManager(book)` is signed, as rows (nothing throws for a failed check: the caller refuses on any FAIL row). A read that fails
 * is a FAIL row, never a pass.
 */
export async function bridgeManagerRows(pub: Pub, cfg: AssetBookConfig, out: AssetBookOutput, arts: AssetBookArtifacts, o: BridgeManagerTargetOptions): Promise<Row[]> {
  const { rows, add } = rowsOf();
  const fail = (check: string, why: string) => rows.push({ check: `${check} (${why})`, got: "not read", want: "read", ok: false });
  const guard = async (check: string, f: () => Promise<void>) => {
    try {
      await f();
    } catch (e) {
      fail(check, (e as Error).message.split("\n")[0] ?? "no reason");
    }
  };

  add("the node's chain is the output file's chain", await pub.getChainId(), out.chainId);
  add("the output file's bridge is the config's", out.bridge, cfg.bridge);
  add("the output file's deployer, factory E1, legacy factory and Safes are the config's", [out.deployer, out.romeSplFactory, out.legacySplFactory, out.adminSafe, out.fastSafe].map((a) => a.toLowerCase()).join(), [cfg.deployer, cfg.romeSplFactory, cfg.legacySplFactory, cfg.adminSafe, cfg.fastSafe].map((a) => a.toLowerCase()).join());
  add("a first book: the config names no predecessor (a successor book moves through its predecessor and the timelock, never from a key)", cfg.predecessor ?? "none", "none");
  add("the output file names no predecessor", out.predecessor ?? "none", "none");

  const book = out.book;
  const factory = out.factory;
  const timelock = out.timelock;
  if (!book || !factory || !timelock) {
    rows.push({ check: "the output file has the book, the factory and the timelock", got: `book ${book ?? "none"}, factory ${factory ?? "none"}, timelock ${timelock ?? "none"}`, want: "all three", ok: false });
    return rows;
  }
  if (o.named !== undefined) add("the target you named is the output file's book", o.named, book);
  add("the target is not the bridge, the factory, the timelock, a Safe, the deployer, E1 or the legacy factory (it is the book)", [cfg.bridge, factory, timelock, cfg.adminSafe, cfg.fastSafe, cfg.deployer, cfg.romeSplFactory, cfg.legacySplFactory].some((a) => same(a, book)), false);

  // The book's code is the pinned build: its runtime, immutable slots blanked, equals the artifact's.
  await guard("the book's runtime code", async () => {
    const code = await pub.getCode({ address: book });
    if (!hasCode(code)) {
      rows.push({ check: "the target has code", got: "no code", want: "the AssetBook's runtime", ok: false });
      return;
    }
    rows.push({ check: "the target has code", got: "code", want: "code", ok: true });
    const live = bookBuildHash(code as Hex, arts.book.immutableReferences);
    const pinned = bookBuildHash(arts.book.deployedBytecode, arts.book.immutableReferences);
    add("the book's runtime hash (immutables blanked) is the pinned AssetBook's", live, pinned);
    // Rubicon (chain 7531): the recorded hash is required, so a send that drops the flag is refused (the pin must not be only this checkout's own build).
    if (o.expectCodeHash === undefined && out.chainId === RUBICON_CHAIN_ID) rows.push({ check: `--expect-code-hash is required on Rubicon (chain ${RUBICON_CHAIN_ID}): the hash the plan recorded`, got: "not given", want: "given", ok: false });
    if (o.expectCodeHash !== undefined) add("the book's runtime hash (immutables blanked) is the hash the plan recorded (--expect-code-hash)", live, o.expectCodeHash);
    if (arts.book.immutableReferences === undefined || Object.keys(arts.book.immutableReferences).length === 0) rows.push({ check: "the AssetBook artifact carries its immutable slots (forge build)", got: "none", want: "slots", ok: false });
  });
  for (const [what, address] of [["factory", factory], ["timelock", timelock]] as const) {
    await guard(`the ${what}'s code`, async () => add(`the ${what} has code`, hasCode(await pub.getCode({ address })), true));
  }

  const b = <T>(fn: string, args: unknown[] = []) => pub.readContract({ address: book, abi: targetAbi as Abi, functionName: fn, args }) as Promise<T>;
  await guard("book.bridge()", async () => add("book.bridge() is the config's bridge", await b<Address>("bridge"), cfg.bridge));
  await guard("book.homeNetwork()", async () => {
    const home = await b<number>("homeNetwork");
    add("book.homeNetwork() is the config's", home, cfg.homeNetwork);
    add("book.homeNetwork() is the bridge's networkID()", home, await pub.readContract({ address: cfg.bridge, abi: managerAbi, functionName: "networkID" }));
  });
  await guard("book.owner()", async () => add("book.owner() is the timelock", await b<Address>("owner"), timelock));
  await guard("book.refuser()", async () => add("book.refuser() is the fast Safe", await b<Address>("refuser"), cfg.fastSafe));
  await guard("book.predecessor()", async () => add("book.predecessor() is none (the first book)", await b<Address>("predecessor"), ZERO));
  await guard("book.isWriter(factory)", async () => add("book.isWriter(factory) is true", await b<boolean>("isWriter", [factory]), true));

  // The caller.
  await guard("bridge.bridgeManager()", async () => {
    const manager = await pub.readContract({ address: cfg.bridge, abi: managerAbi, functionName: "bridgeManager" });
    add("bridge.bridgeManager() is not the book already (nothing to move)", same(manager, book), false);
    if (o.signer !== undefined) add("the signer is the bridge's current manager (only it can call setBridgeManager)", o.signer, manager);
    else {
      const isContract = hasCode(await pub.getCode({ address: manager }));
      add(`the bridge's current manager ${getAddress(manager)} is not a contract (a contract cannot send; this dry run read no key, a send checks the signer)`, isContract, false);
    }
  });
  return rows;
}

export const printRows = (rows: Row[], log: (line: string) => void): void => log(rows.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.check}: ${r.got}${r.ok ? "" : ` (want ${r.want})`}`).join("\n"));

export interface BridgeManagerRun extends Omit<BridgeManagerTargetOptions, "signer"> {
  send: boolean;
  expectNonce?: bigint | undefined;
}

/**
 * The rows of `verify --role-moved` that the cutover (every canonical adapter and the WETH slot, the escrow and pass-through accounts) clears, not this move: they read
 * FAIL right after the role has moved and are printed, not gated. Every other row of `verify --role-moved` must be green after the send.
 */
export const CUTOVER_ROWS = /^(canonical adapter |escrow account of |pass-through account of |E1's wSOL wrapper has ensure_account)/;

/** `verify`'s rows before the move (the output file is the verified one) and `verify --role-moved`'s after it: the caller wires the chain's escrow and pass-through readers into them. */
export interface BridgeManagerVerify {
  /** `verify` with `expectRole=false` on the output file, before anything is signed: the verify gate, repeated at the move. */
  before: () => Promise<Row[]>;
  after: () => Promise<Row[]>;
}

/**
 * The move. Returns 0 for a dry run with every row green, or a send that was read back green; 1 for a refusal (nothing signed) or a send whose read-back is not green.
 * Throws only for a misuse (`--send` with no `--expect-nonce`, no key, a nonce that moved).
 */
export async function runBridgeManagerMove(pub: Pub, wallet: Wallet | undefined, cfg: AssetBookConfig, out: AssetBookOutput, arts: AssetBookArtifacts, o: AssetBookOptions, run: BridgeManagerRun, verify: BridgeManagerVerify): Promise<number> {
  requireNonceForSend(run.send, run.expectNonce);
  if (run.send && !wallet) throw new Error("--send needs the sovereign admin's key (DEPLOYER_PRIVATE_KEY in the env file): nothing is sent");
  const signer = wallet?.account.address;
  const rows = await bridgeManagerRows(pub, cfg, out, arts, { named: run.named, expectCodeHash: run.expectCodeHash, signer });
  printRows(rows, o.log);
  if (rows.some((r) => !r.ok)) {
    o.log("REFUSED: a check above failed; nothing is signed or sent. The move is one way: no check is skipped or forced.");
    return 1;
  }
  // The output file is the verified one: `verify` on it, every row green except the cutover's own (the book's immutables and setup, the timelock's delay and roles, the URI
  // base, the rents, the MintReader: a dropped deploy that was complete reads green in the rows above and red here).
  let verified: Row[];
  try {
    verified = await verify.before();
  } catch (e) {
    o.log(`REFUSED: verify on the output file could not run (${(e as Error).message.split("\n")[0] ?? "no reason"}); nothing is signed or sent.`);
    return 1;
  }
  const unverified = verified.filter((x) => !x.ok && !CUTOVER_ROWS.test(x.check));
  if (unverified.length > 0) {
    printRows(unverified, o.log);
    o.log(`REFUSED: verify on the output file has ${unverified.length} FAIL row(s) that the cutover does not clear: this is not the verified book (a dropped deploy's out file?); nothing is signed or sent.`);
    return 1;
  }
  o.log(`verify on the output file (the gate): ${verified.length} checks, ${verified.filter((x) => x.ok).length} green, ${verified.length - verified.filter((x) => x.ok).length} left for the cutover (judged by the verify step before the unfreeze)`);
  const book = getAddress(out.book as Address);
  const call = bridgeManagerCall(cfg.bridge, book);
  o.log(`the call (one way, no accept step): ${call.decoded}`);
  o.log(`  to ${call.to}`);
  o.log(`  data ${call.data}`);
  if (!signer) {
    o.log("dry run: nothing sent, and no key was read, so the signer, nonce and gas are not shown. A send reads the sovereign admin's key from the env file and checks it is the bridge's manager.");
    return 0;
  }
  const earlier = out.txs["bridgeManager"];
  if (earlier) {
    o.log(`REFUSED: the output file already records a bridge-manager transaction ${earlier}: read its receipt and bridge.bridgeManager() first; nothing is sent`);
    return 1;
  }
  const nonce = await pub.getTransactionCount({ address: signer });
  const [gas, balance, price] = await Promise.all([pub.estimateGas({ account: signer, to: call.to, data: call.data }), pub.getBalance({ address: signer }), pub.getGasPrice().catch(() => undefined)]);
  // A Rome send is charged at up to 1.2 times the base fee: the balance gate prices it so. A gas price that cannot be read counts as not enough.
  const enough = price !== undefined && balance >= (gas * price * 12n + 9n) / 10n;
  o.log(`  signer ${signer}: transaction count (nonce) ${nonce}, balance ${balance} wei; estimated gas ${gas}${price === undefined ? ", gas price NOT READ" : price > 0n ? `, about ${(gas * price * 12n + 9n) / 10n} wei at 1.2 x the gas price ${price}` : ""}${enough ? "" : " (NOT ENOUGH)"}`);
  try {
    await pub.call({ account: signer, to: call.to, data: call.data });
    o.log("simulation from the signer: ok");
  } catch (e) {
    o.log(`simulation from the signer: REVERTED: ${(e as Error).message.split("\n")[0] ?? ""}`);
    return 1;
  }
  if (!enough) return 1;
  if (!run.send) {
    o.log(`dry run: nothing sent. To send this call, add --send --expect-nonce ${nonce}.`);
    return 0;
  }
  if (run.expectNonce !== BigInt(nonce)) throw new Error(`the signer's nonce is ${nonce}, --expect-nonce is ${run.expectNonce}: it moved since the dry run was read. Run the dry run again; nothing is sent`);
  const w = wallet as Wallet;
  const hash = await w.sendTransaction({
    to: call.to, data: call.data, nonce,
    ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }),
    ...(o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {}),
  } as never);
  o.log(`sent: ${hash}`);
  out.txs["bridgeManager"] = hash;
  persistOut(out, o);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
  if (r.status !== "success") {
    o.log(`PROBLEM: the transaction reverted in block ${r.blockNumber}: read bridgeManager() before anything is sent again`);
    return 1;
  }
  const after = await pub.readContract({ address: cfg.bridge, abi: managerAbi, functionName: "bridgeManager" });
  if (!same(after, book)) {
    o.log(`PROBLEM: bridge.bridgeManager() is ${after}, not the book ${book}`);
    return 1;
  }
  o.log(`bridge.bridgeManager() is now the book ${book}`);
  let moved: Row[];
  try {
    moved = await verify.after();
  } catch (e) {
    o.log(`PROBLEM: the move landed and bridgeManager() reads back as the book, but verify --role-moved could not run (${(e as Error).message.split("\n")[0] ?? "no reason"}): re-run verify --role-moved`);
    return 1;
  }
  const red = moved.filter((x) => !x.ok);
  const forCutover = red.filter((x) => CUTOVER_ROWS.test(x.check));
  const stillBad = red.filter((x) => !CUTOVER_ROWS.test(x.check));
  printRows(red, o.log);
  if (stillBad.length > 0) {
    o.log(`PROBLEM: verify --role-moved has ${stillBad.length} FAIL row(s) that the cutover does not clear: ${stillBad.map((x) => x.check).join("; ")}`);
    return 1;
  }
  if (!moved.some((x) => x.ok && /bridge\.bridgeManager\(\) is the book/.test(x.check))) {
    o.log("PROBLEM: verify --role-moved has no green row for bridge.bridgeManager() being the book");
    return 1;
  }
  o.log(`verify --role-moved: ${moved.length} checks, ${moved.length - red.length} green, ${forCutover.length} left for the cutover (the canonical adapters, the WETH slot, the escrow and pass-through accounts: judged by the verify step before the unfreeze), none other red`);
  return 0;
}
