// An ERC-20 adapter's `prepare`, and the Admin Safe's single-operation schedules of its `finish` and metadata calls .
// `assetbook-cli.ts deploy` prepares the ETH adapter only; this does the same for a token of a `--tokens` file. Both commands are a dry run until `--send`, which
// needs `--expect-nonce <n>` (`prepare-erc20`: the deployer's transaction count the dry run printed). `schedule-erc20` reads only and sends nothing: it writes the
// timelock's schedule and execute calls into the output file (erc20Plan) for a Safe executor, which prints the
// operation id before the send and reads it back after it. This package never signs for a Safe.
import { randomBytes } from "node:crypto";
import { encodeFunctionData, getAddress, isAddress, keccak256, parseAbi, toHex, type Address, type Hex } from "viem";
import { hasCode } from "./code.ts";
import {
  adapterAbi, decodedCall, directMetadataStep, loadAssetBookOutput, operationId, persistOut, readAdapter, readMetadataAccount, requireNonceForSend, same, warnEmptyUriBase, ZERO32,
  type AdapterValues, type AssetBookArtifacts, type AssetBookConfig, type AssetBookOptions, type AssetBookOutput, type Pub, type Row, type RunOptions, type SafeStep, type Wallet,
} from "./assetbook.ts";

export interface Erc20Spec extends AdapterValues {
  originNetwork: number;
  originToken: Address;
  /** `finish`'s cutover flag: the old form becomes legacy even with supply. */
  cutover: boolean;
}

const LABEL = /^[a-z0-9][a-z0-9-]{0,31}$/;
const uint8 = (v: unknown, what: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) throw new Error(`${what} must be a whole number from 0 to 255`);
  return v;
};

/** The `--tokens` file: `{ "<label>": { originNetwork, originToken, name, symbol, originDecimals, splDecimals, cutover? } }`. Names and symbols are the values given, never derived here. */
export function parseErc20Tokens(raw: unknown): Record<string, Erc20Spec> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || Object.keys(raw).length === 0) throw new Error("the tokens file must be an object of label to token, with at least one token");
  const tokens: Record<string, Erc20Spec> = {};
  for (const [label, v] of Object.entries(raw)) {
    if (!LABEL.test(label)) throw new Error(`token label "${label}": use 1 to 32 characters of a-z, 0-9 and "-"`);
    const t = v as Record<string, unknown>;
    if (typeof t["originNetwork"] !== "number" || !Number.isInteger(t["originNetwork"]) || t["originNetwork"] < 0 || t["originNetwork"] > 0xffffffff) throw new Error(`${label}: originNetwork must be a uint32`);
    if (typeof t["originToken"] !== "string" || !isAddress(t["originToken"])) throw new Error(`${label}: originToken must be an address`);
    for (const f of ["name", "symbol"]) if (typeof t[f] !== "string" || t[f] === "") throw new Error(`${label}: ${f} must be a non-empty string`);
    if (t["cutover"] !== undefined && typeof t["cutover"] !== "boolean") throw new Error(`${label}: cutover must be true or false`);
    tokens[label] = {
      originNetwork: t["originNetwork"], originToken: getAddress(t["originToken"]), name: t["name"] as string, symbol: t["symbol"] as string,
      originDecimals: uint8(t["originDecimals"], `${label}: originDecimals`), splDecimals: uint8(t["splDecimals"], `${label}: splDecimals`), cutover: t["cutover"] === true,
    };
  }
  return tokens;
}

const timelockAbi = parseAbi([
  "function hashOperation(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt) view returns (bytes32)",
  "function isOperation(bytes32 id) view returns (bool)", "function getMinDelay() view returns (uint256)",
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt)",
]);
const preparedEvent = keccak256(toHex("Prepared(address,address)"));
const printRows = (o: AssetBookOptions, rows: Row[]) => o.log(rows.map((x) => `${x.ok ? "ok  " : "FAIL"} ${x.check}: ${x.got}${x.ok ? "" : ` (want ${x.want})`}`).join("\n"));

/** The output file of the deploy this run belongs to, with the contracts it needs. */
async function loadDeployOutput(pub: Pub, cfg: AssetBookConfig, o: AssetBookOptions): Promise<AssetBookOutput & { factory: Address; timelock: Address; mintReader: Address }> {
  if (!o.outPath) throw new Error("--out is needed");
  const out = loadAssetBookOutput(o.outPath);
  if (out.chainId !== (await pub.getChainId()) || !same(out.deployer, cfg.deployer) || !same(out.bridge, cfg.bridge)) throw new Error(`${o.outPath} belongs to another chain, deployer or bridge`);
  for (const k of ["factory", "timelock", "mintReader"] as const) if (!out[k]) throw new Error(`${o.outPath} has no ${k}: run deploy first`);
  if (!hasCode(await pub.getCode({ address: out.factory as Address }))) throw new Error(`the factory ${String(out.factory)} has no code on this chain: run deploy first`);
  return out as AssetBookOutput & { factory: Address; timelock: Address; mintReader: Address };
}

/** The factory's mint rent and metadata cost equal the chain's live ones (the same two rows as verify): a drifted figure refuses the prepare and the schedule. */
export async function checkFactoryRent(pub: Pub, arts: AssetBookArtifacts, o: AssetBookOptions, factory: Address): Promise<void> {
  const f = (fn: string) => pub.readContract({ address: factory, abi: arts.factory.abi, functionName: fn as never }) as Promise<bigint>;
  const rows: Row[] = [];
  const add = (check: string, got: bigint, want: bigint) => rows.push({ check, got: String(got), want: String(want), ok: got === want });
  add("factory.mintRentLamports() is the chain's current rent", await f("mintRentLamports"), await o.readRent());
  add("factory.metadataRentLamports() is the chain's current metadata cost (rent(607) + the METADATA_CREATE_FEE_LAMPORTS setting)", await f("metadataRentLamports"), await o.readMetadataRent());
  printRows(o, rows);
  if (rows.some((x) => !x.ok)) throw new Error("the factory's rent figures differ from the chain's (see the rows above). Nothing is sent or planned; the owner updates them through the timelock first");
}

export interface PrepareResult {
  sent: boolean;
  adapter?: Address | undefined;
}

/**
 * `factory.prepare(name, symbol, originDecimals, splDecimals, salt)` for one token, from the deployer: a fresh random salt kept in the output file (the mint is made in this one
 * transaction, so the salt is never published ahead of it), the hash of the send kept before the wait (a lost receipt adopts the adapter it made and never makes a second), and the
 * readback (values, mint, authority, supply 0, no freeze). A run for a token that is already prepared reads it back and sends nothing.
 */
export async function runErc20Prepare(
  pub: Pub, wallet: Wallet | undefined, cfg: AssetBookConfig, arts: AssetBookArtifacts, o: AssetBookOptions, run: RunOptions, label: string, spec: Erc20Spec,
): Promise<PrepareResult> {
  requireNonceForSend(run.send, run.expectNonce);
  if (run.send) {
    if (!wallet) throw new Error("--send needs the deployer's key");
    if (!same(cfg.deployer, wallet.account.address)) throw new Error("the key in the env file is not the deployer in the config: nothing is sent");
  }
  const out = await loadDeployOutput(pub, cfg, o);
  const factory = out.factory;
  const records = (out.erc20 ??= {});
  const readback = async (adapter: Address) => {
    const rows = await readAdapter(pub, out, arts, adapter, spec, label, "finish");
    printRows(o, rows);
    if (rows.some((x) => !x.ok)) throw new Error(`the prepared ${label} adapter ${adapter} does not read back as it should: look at the rows above; to replace it, delete erc20.${label} from the output file and run again`);
  };
  const rec = records[label];
  if (rec?.txHash && !rec.adapter) {
    // A send whose receipt no run read: the receipt says whether the adapter exists. Never a second prepare while the first is unknown.
    const receipt = await pub.getTransactionReceipt({ hash: rec.txHash }).catch(() => undefined);
    if (!receipt) throw new Error(`prepare of ${label} was sent in ${rec.txHash} and its receipt is not there yet: wait and run again. Nothing is sent. Once the deployer's transaction count has passed that transaction's nonce and still no receipt exists, the record can be deleted (erc20.${label} in the output file) and the next run takes a new salt`);
    if (receipt.status !== "success") {
      o.log(`prepare of ${label} reverted in ${rec.txHash}: its salt is dropped and the next call takes a new one`);
      delete records[label];
    } else {
      const made = receipt.logs.find((l) => same(l.address, factory) && l.topics[0] === preparedEvent);
      if (!made?.topics[1]) throw new Error(`prepare of ${label} succeeded in ${rec.txHash} but the receipt has no Prepared event of the factory: stopping`);
      rec.adapter = getAddress(`0x${made.topics[1].slice(26)}`);
    }
  }
  const adapter = records[label]?.adapter;
  if (adapter && (await pub.readContract({ address: factory, abi: arts.factory.abi, functionName: "prepared", args: [adapter] }))) {
    persistOut(out, o);
    o.log(`${label} is already prepared: nothing to send`);
    await readback(adapter);
    return { sent: false, adapter };
  }
  await checkFactoryRent(pub, arts, o, factory);
  const current = (records[label] ??= { salt: (o.randomSalt ?? (() => toHex(randomBytes(32))))() });
  const data = encodeFunctionData({ abi: arts.factory.abi, functionName: "prepare", args: [spec.name, spec.symbol, spec.originDecimals, spec.splDecimals, current.salt] });
  persistOut(out, o); // the salt is kept before any send, so the send is the call the dry run showed
  const nonce = await pub.getTransactionCount({ address: cfg.deployer });
  const gasPrice = await pub.getGasPrice().catch(() => 0n);
  const balance = await pub.getBalance({ address: cfg.deployer });
  o.log(`next step: prepare ${label}`);
  o.log(`  factory.${decodedCall(arts.factory.abi, data)}: the ${label} adapter and its mint, mapping nothing`);
  o.log(`  deployer ${cfg.deployer}: transaction count (nonce) ${nonce}, balance ${balance} wei`);
  const estimate = await pub.estimateGas({ account: cfg.deployer, to: factory, data }).then((g) => g, () => undefined);
  if (estimate !== undefined) o.log(`  estimated gas ${estimate}${gasPrice > 0n ? `, about ${estimate * gasPrice} wei at gas price ${gasPrice}` : ""}`);
  else o.log("  estimated gas: unavailable (the node refused the estimate): a send will be refused");
  if (estimate === undefined && !current.txHash) {
    // A salt whose call the node will not run (a mint address that already holds lamports) is dropped: the next run draws a fresh one.
    delete records[label];
    persistOut(out, o);
    o.log("  the salt is dropped: the next run draws a fresh one");
  }
  const enough = estimate !== undefined && (gasPrice === 0n || balance >= estimate * gasPrice);
  if (estimate !== undefined && !enough) o.log("  NOT ENOUGH: the deployer's balance does not cover the estimate");
  if (!run.send) {
    o.log(`dry run: nothing sent. To send this step, add --send --expect-nonce ${nonce}.`);
    return { sent: false };
  }
  if (estimate === undefined) throw new Error(`the node refused the gas estimate: nothing is sent (prepare ${label})`);
  if (!enough) throw new Error("the deployer's balance does not cover the estimated gas: nothing is sent");
  if (run.expectNonce !== BigInt(nonce)) throw new Error(`the deployer's nonce is ${nonce}, --expect-nonce is ${run.expectNonce}: the deployer moved since the dry run was read. Run the dry run again; nothing is sent`);
  const w = wallet as Wallet;
  const hash = await w.sendTransaction({
    to: factory, data,
    ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }),
    ...(o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {}),
  } as never);
  current.txHash = hash;
  persistOut(out, o); // before the wait: a run that loses the receipt reads it from the file
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
  if (r.status !== "success") {
    // A revert made its salt public: the next run draws a fresh one.
    delete records[label];
    persistOut(out, o);
    throw new Error(`prepare ${label} reverted in ${hash}`);
  }
  out.txs[`erc20Prepare:${label}`] = hash;
  out.gasUsed[`erc20Prepare:${label}`] = r.gasUsed.toString();
  o.log(`sent prepare ${label}: ${hash}, gas used ${r.gasUsed}`);
  const made = r.logs.find((l) => same(l.address, factory) && l.topics[0] === preparedEvent);
  if (!made?.topics[1]) throw new Error(`prepare ${label}: the receipt has no Prepared event of the factory`);
  const prepared = getAddress(`0x${made.topics[1].slice(26)}`);
  current.adapter = prepared;
  persistOut(out, o);
  await readback(prepared);
  return { sent: true, adapter: prepared };
}

export type Erc20Op = "finish" | "metadata";

const stepName = (kind: "schedule" | "execute", op: Erc20Op, label: string) => `${kind}:${op}:${label}`;

/**
 * The Admin Safe's schedule and execute of ONE call, as a single operation (no predecessor, never a batch): `finish(originNetwork, originToken, adapter, name, symbol, originDecimals,
 * splDecimals, cutover)`, or `metadata(originNetwork, originToken, metadataAccount, bump)` with the account the chain's System precompile derives. The salt is `keccak256` of the text
 * `solgate-assetbook:<op>:<adapter, lowercase>`. The operation id is computed here and read back from the timelock's own `hashOperation`; a mismatch, a token that is not prepared or
 * does not read back, an adapter that is already finished (for `finish`) and an operation that already exists stop it. Read only: the steps go to the output file (erc20Plan).
 */
export async function planErc20Operation(pub: Pub, cfg: AssetBookConfig, arts: AssetBookArtifacts, o: AssetBookOptions, label: string, spec: Erc20Spec, op: Erc20Op): Promise<SafeStep[]> {
  const out = await loadDeployOutput(pub, cfg, o);
  const { factory, timelock } = out;
  const adapter = out.erc20?.[label]?.adapter;
  if (!adapter) throw new Error(`no adapter of ${label} is recorded in the output file: run prepare-erc20 first`);
  const f = <T>(fn: string, args: unknown[]) => pub.readContract({ address: factory, abi: arts.factory.abi, functionName: fn, args }) as Promise<T>;
  if (!(await f<boolean>("prepared", [adapter]))) throw new Error(`the factory does not know ${adapter} as prepared`);
  const finished = await f<boolean>("finished", [adapter]);
  if (op === "finish" && finished) throw new Error(`the ${label} adapter is already finished: nothing to schedule`);
  const rows = await readAdapter(pub, out, arts, adapter, spec, label, "finish", finished);
  printRows(o, rows);
  if (rows.some((x) => !x.ok)) throw new Error(`the ${label} adapter does not read back as it should: no operation is planned`);
  await checkFactoryRent(pub, arts, o, factory);
  let data: Hex;
  if (op === "finish") {
    data = encodeFunctionData({ abi: arts.factory.abi, functionName: "finish", args: [spec.originNetwork, spec.originToken, adapter, spec.name, spec.symbol, spec.originDecimals, spec.splDecimals, spec.cutover] });
  } else {
    const mint = (await pub.readContract({ address: adapter, abi: adapterAbi, functionName: "mintId" })) as Hex;
    const md = await readMetadataAccount(pub, mint);
    data = encodeFunctionData({ abi: arts.factory.abi, functionName: "metadata", args: [spec.originNetwork, spec.originToken, md.account, md.bump] });
  }
  const salt = keccak256(toHex(`solgate-assetbook:${op}:${adapter.toLowerCase()}`));
  const id = operationId(factory, data, ZERO32, salt);
  const onChain = (await pub.readContract({ address: timelock, abi: timelockAbi, functionName: "hashOperation", args: [factory, 0n, data, ZERO32, salt] })) as Hex;
  if (!same(onChain, id)) throw new Error(`the operation id ${id} is not the timelock's own hashOperation ${onChain}: nothing is planned`);
  if (await pub.readContract({ address: timelock, abi: timelockAbi, functionName: "isOperation", args: [id] })) throw new Error(`the operation ${id} already exists on the timelock: nothing is planned`);
  const delay = BigInt(cfg.timelockDelaySeconds);
  const minDelay = (await pub.readContract({ address: timelock, abi: timelockAbi, functionName: "getMinDelay" })) as bigint;
  if (delay < minDelay) throw new Error(`the config's timelockDelaySeconds ${delay} is below the timelock's getMinDelay() ${minDelay}: the schedule would revert, nothing is planned`);
  const operation = { id, target: factory, data, predecessor: ZERO32, salt };
  const call = decodedCall(arts.factory.abi, data);
  const steps: SafeStep[] = [
    { name: stepName("schedule", op, label), safe: "admin", to: timelock, data: encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [factory, 0n, data, ZERO32, salt, delay] }), decoded: `timelock.schedule(factory.${call}, predecessor none, delay ${delay} s)`, operation },
    { name: stepName("execute", op, label), safe: "admin", to: timelock, data: encodeFunctionData({ abi: timelockAbi, functionName: "execute", args: [factory, 0n, data, ZERO32, salt] }), decoded: `timelock.execute(factory.${call}), once the delay has passed`, operation },
  ];
  const names = new Set(steps.map((s) => s.name));
  out.erc20Plan = [...(out.erc20Plan ?? []).filter((s) => !names.has(s.name)), ...steps];
  // The factory's `metadata` is open once the adapter is canonical, so a funded key sends it itself; the pair above is the fallback.
  if (op === "metadata") {
    const direct = directMetadataStep(arts, factory, `metadata:${label}`, data);
    out.directPlan = [...(out.directPlan ?? []).filter((s) => s.name !== direct.name), direct];
    o.log(`direct: ${direct.name}: to ${direct.to}: ${direct.decoded}, once finish:${label} is executed; the schedule and execute below are the fallback`);
    warnEmptyUriBase(cfg, o.log);
  }
  persistOut(out, o);
  o.log(`operation ${op} of ${label}: id ${id} (the timelock's hashOperation agrees), salt ${salt}, no predecessor, delay ${delay} s; no such operation exists yet`);
  for (const s of steps) o.log(`  ${s.name}: to ${s.to}: ${s.decoded}\n    data ${s.data}`);
  o.log(`next: rome-safe-cli.ts exec --safe admin --plan <this --out> --step ${steps[0]?.name ?? ""} (dry run, then --send --expect-nonce <the Safe's nonce it prints>)`);
  return steps;
}
