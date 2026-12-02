// The `unblockMint` guard.
// `AssetBook.unblockMint(m)` lifts the block on a Solana mint. While a closed route (an issuer route or a refusal) still names that mint, unblocking lets anyone record it and turns
// `copiedOut` true. The rule: schedule it only when every origin key the book's `OriginRefused` and `IssuerRouteSet` events named with `m` now reads `routeOf(key).kind == Open`
// or a different mint. This file reads those events and the live routes (read only), decides, and plans the timelock's schedule and execute only when the rule holds.
// The same rows back `verify` (no mint is unblocked while a closed route names it) and the tool that sends the Admin Safe's operations (it refuses to send a schedule or execute of `unblockMint` that fails them).
import { decodeFunctionData, encodeFunctionData, keccak256, parseAbi, toHex, type Abi, type Address, type Hex } from "viem";
import {
  creationBlockOf, decodedCall, operationId, persistOut, scanLogs, same, ZERO32,
  type AssetBookArtifacts, type AssetBookConfig, type AssetBookOptions, type AssetBookOutput, type ChainLog, type Pub, type Row, type SafeStep,
} from "./assetbook.ts";

/** The book's events that name a Solana mint together with an origin. `MintRefused` (a mint with no origin) is not here: no route names it. */
export const routeNamingEventsAbi = parseAbi([
  "event OriginRefused(uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, string reason, string url)",
  "event IssuerRouteSet(uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, uint8 evidence, bytes32 evidenceHash)",
]);

const bookReadAbi = parseAbi([
  "function tokenKey(uint32 originNetwork, address originToken) pure returns (bytes32)",
  "function mintBlocked(bytes32 mint) view returns (bool)",
  "function routeOf(bytes32 key) view returns ((uint8 kind, uint8 transport, uint8 evidence, uint64 expiry, uint64 nonce, uint64 setAt, bytes32 solanaMint, bytes32 gatewaysHash, bytes32 evidenceHash, address evmSigner, bytes32 solanaSigner, string reason, string url) route)",
]);

const unblockAbi = parseAbi(["function unblockMint(bytes32 mint)"]);
const timelockCallAbi = parseAbi([
  "function hashOperation(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt) view returns (bytes32)",
  "function isOperation(bytes32 id) view returns (bool)",
  "function getMinDelay() view returns (uint256)",
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt)",
  "function scheduleBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function executeBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt)",
]);

const OPEN = 0;

/** One origin the book's events named together with a mint. */
export interface NamedOrigin { network: number; addr: Address; id: Hex; event: string; block: bigint }
/** What the book answers now for one origin key. */
export interface LiveRoute { kind: number; solanaMint: Hex }

const lc = (s: string) => s.toLowerCase();

/** Every origin that an `OriginRefused` or `IssuerRouteSet` event named with a mint, grouped by mint (lowercase), each origin once (its latest event). `keyOf` is the book's `tokenKey`. */
export function originsByMint(logs: readonly ChainLog[], keyOf: (network: number, addr: Address) => Hex): Map<string, NamedOrigin[]> {
  const byMint = new Map<string, Map<string, NamedOrigin>>();
  for (const l of logs) {
    if (l.eventName !== "OriginRefused" && l.eventName !== "IssuerRouteSet") continue;
    const mint = l.args["solanaMint"] as Hex | undefined;
    if (!mint || mint === ZERO32) continue;
    const network = Number(l.args["originNetwork"]);
    const addr = l.args["originToken"] as Address;
    const id = keyOf(network, addr);
    const group = byMint.get(lc(mint)) ?? new Map<string, NamedOrigin>();
    group.set(lc(id), { network, addr, id, event: l.eventName, block: l.blockNumber });
    byMint.set(lc(mint), group);
  }
  return new Map([...byMint].map(([m, g]) => [m, [...g.values()]]));
}

/**
 * The guard's rows for one mint: one row per origin the events named with it (ok when its route is Open now or names a different mint; a FAIL row when a closed route still names
 * the mint), and one row that says whether the mint is blocked at all. Pure: the live reads come in as arguments.
 */
export function unblockGuardRows(mint: Hex, origins: readonly NamedOrigin[], live: (key: Hex) => LiveRoute, blocked: boolean): Row[] {
  const rows: Row[] = [];
  for (const o of origins) {
    const r = live(o.id);
    const closedAndNaming = r.kind !== OPEN && same(r.solanaMint, mint);
    rows.push({
      check: `unblockMint(${mint}): origin network ${o.network} token ${o.addr} (named by ${o.event} at block ${o.block}) has no closed route naming the mint`,
      got: closedAndNaming ? `a closed route (kind ${r.kind}) names the mint` : r.kind === OPEN ? "route Open" : `a closed route, but it names ${r.solanaMint}`,
      want: "route Open or another mint",
      ok: !closedAndNaming,
    });
  }
  rows.push({ check: `unblockMint(${mint}): the mint is blocked now (an unblock of an unblocked mint changes nothing)`, got: String(blocked), want: "true", ok: blocked });
  return rows;
}

/** The book's creation block as the output file records it, and the window: the events are read from there to the head. */
async function bookScan(pub: Pub, book: Address, from: bigint, window: bigint): Promise<{ logs: ChainLog[]; head: bigint }> {
  const head = await pub.getBlockNumber();
  const logs = await scanLogs(pub, book, routeNamingEventsAbi as Abi, from, head, window, "the book's route events");
  return { logs, head };
}

/** `tokenKey` by the book's own pure function, one read per origin (the key is never recomputed here). */
function keyReader(pub: Pub, book: Address) {
  const cache = new Map<string, Hex>();
  return {
    async prefetch(logs: readonly ChainLog[]) {
      for (const l of logs) {
        if (l.eventName !== "OriginRefused" && l.eventName !== "IssuerRouteSet") continue;
        const n = Number(l.args["originNetwork"]);
        const t = l.args["originToken"] as Address;
        const id = `${n}:${lc(t)}`;
        if (cache.has(id)) continue;
        cache.set(id, (await pub.readContract({ address: book, abi: bookReadAbi, functionName: "tokenKey", args: [n, t] })) as Hex);
      }
    },
    keyOf: (n: number, t: Address): Hex => {
      const k = cache.get(`${n}:${lc(t)}`);
      if (!k) throw new Error("the key of an origin was not read");
      return k;
    },
  };
}

async function readLive(pub: Pub, book: Address, keys: readonly Hex[]): Promise<Map<string, LiveRoute>> {
  const live = new Map<string, LiveRoute>();
  for (const key of keys) {
    const r = (await pub.readContract({ address: book, abi: bookReadAbi, functionName: "routeOf", args: [key] })) as { kind: number; solanaMint: Hex };
    live.set(lc(key), { kind: Number(r.kind), solanaMint: r.solanaMint });
  }
  return live;
}

/** The guard for one mint, read from the chain: the rows (see `unblockGuardRows`). Throws when the events or the routes cannot be read: an unread guard is never a pass. */
export async function readUnblockGuard(pub: Pub, book: Address, mint: Hex, from: bigint, window: bigint): Promise<{ rows: Row[]; head: bigint }> {
  const { logs, head } = await bookScan(pub, book, from, window);
  const k = keyReader(pub, book);
  await k.prefetch(logs);
  const origins = originsByMint(logs, k.keyOf).get(lc(mint)) ?? [];
  const live = await readLive(pub, book, origins.map((o) => o.id));
  const blocked = (await pub.readContract({ address: book, abi: bookReadAbi, functionName: "mintBlocked", args: [mint] })) as boolean;
  return { rows: unblockGuardRows(mint, origins, (id) => live.get(lc(id)) as LiveRoute, blocked), head };
}

/**
 * `verify`'s row: for every mint the book's events named with an origin, the mint is blocked or no closed route names it. A violation is the state `unblockMint` must never
 * create: an unblocked mint that a closed route names, which anyone could record and turn `copiedOut` true. One FAIL row per violation, and one summary row.
 */
export async function unblockedMintRows(pub: Pub, book: Address, from: bigint, window: bigint): Promise<Row[]> {
  const { logs, head } = await bookScan(pub, book, from, window);
  const k = keyReader(pub, book);
  await k.prefetch(logs);
  const byMint = originsByMint(logs, k.keyOf);
  const allKeys = [...new Set([...byMint.values()].flat().map((o) => o.id))];
  const live = await readLive(pub, book, allKeys);
  const rows: Row[] = [];
  let bad = 0;
  for (const [mint, origins] of byMint) {
    const blocked = (await pub.readContract({ address: book, abi: bookReadAbi, functionName: "mintBlocked", args: [mint as Hex] })) as boolean;
    if (blocked) continue;
    for (const o of origins) {
      const r = live.get(lc(o.id)) as LiveRoute;
      if (r.kind !== OPEN && same(r.solanaMint, mint)) {
        bad++;
        rows.push({ check: `book: the mint ${mint} is NOT blocked while a closed route (kind ${r.kind}) names it (origin network ${o.network} token ${o.addr}): it could be recorded and turn copiedOut() true`, got: "unblocked, named by a closed route", want: "blocked, or no closed route names it", ok: false });
      }
    }
  }
  rows.push({ check: `book: no mint is unblocked while a closed route names it (${byMint.size} mint(s) and ${allKeys.length} origin(s) named by OriginRefused and IssuerRouteSet events from block ${from} to ${head})`, got: bad === 0 ? "none" : `${bad} violation(s)`, want: "none", ok: bad === 0 });
  return rows;
}

const stepName = (kind: "schedule" | "execute", mint: Hex) => `${kind}:unblockMint:${mint}`;

/**
 * The Admin Safe's schedule and execute of ONE `unblockMint(mint)` on the book, as a single operation (no predecessor), written to the output file's `unblockPlan` for
 * the tool that sends a plan step (`--plan <out> --step <name>`). Refuses (nothing planned) when the guard has a FAIL row, the operation already exists, or the delay is below the timelock's minimum.
 * Read only. The salt is `solgate-assetbook:unblockMint:<mint>`.
 */
export async function planUnblockMint(pub: Pub, cfg: AssetBookConfig, arts: AssetBookArtifacts, o: AssetBookOptions, out: AssetBookOutput & { book: Address; timelock: Address }, mint: Hex, from: bigint): Promise<SafeStep[]> {
  const { rows } = await readUnblockGuard(pub, out.book, mint, from, o.logWindow ?? 5_000n);
  o.log(rows.map((x) => `${x.ok ? "ok  " : "FAIL"} ${x.check}: ${x.got}${x.ok ? "" : ` (want ${x.want})`}`).join("\n"));
  const failed = rows.filter((x) => !x.ok);
  if (failed.length > 0) throw new Error(`the guard refuses unblockMint(${mint}): ${failed.length} FAIL row(s) above. Nothing is planned`);
  const data = encodeFunctionData({ abi: unblockAbi, functionName: "unblockMint", args: [mint] });
  const salt = keccak256(toHex(`solgate-assetbook:unblockMint:${mint.toLowerCase()}`));
  const id = operationId(out.book, data, ZERO32, salt);
  const onChain = (await pub.readContract({ address: out.timelock, abi: timelockCallAbi, functionName: "hashOperation", args: [out.book, 0n, data, ZERO32, salt] })) as Hex;
  if (!same(onChain, id)) throw new Error(`the operation id ${id} is not the timelock's own hashOperation ${onChain}: nothing is planned`);
  if (await pub.readContract({ address: out.timelock, abi: timelockCallAbi, functionName: "isOperation", args: [id] })) throw new Error(`the operation ${id} already exists on the timelock: nothing is planned`);
  const delay = BigInt(cfg.timelockDelaySeconds);
  const minDelay = (await pub.readContract({ address: out.timelock, abi: timelockCallAbi, functionName: "getMinDelay" })) as bigint;
  if (delay < minDelay) throw new Error(`the config's timelockDelaySeconds ${delay} is below the timelock's getMinDelay() ${minDelay}: the schedule would revert, nothing is planned`);
  const operation = { id, target: out.book, data, predecessor: ZERO32, salt };
  const call = decodedCall(arts.book.abi, data);
  const steps: SafeStep[] = [
    { name: stepName("schedule", mint), safe: "admin", to: out.timelock, data: encodeFunctionData({ abi: timelockCallAbi, functionName: "schedule", args: [out.book, 0n, data, ZERO32, salt, delay] }), decoded: `timelock.schedule(book.${call}, predecessor none, delay ${delay} s)`, operation },
    { name: stepName("execute", mint), safe: "admin", to: out.timelock, data: encodeFunctionData({ abi: timelockCallAbi, functionName: "execute", args: [out.book, 0n, data, ZERO32, salt] }), decoded: `timelock.execute(book.${call}), once the delay has passed (the guard runs again before the send)`, operation },
  ];
  const names = new Set(steps.map((s) => s.name));
  out.unblockPlan = [...(out.unblockPlan ?? []).filter((s) => !names.has(s.name)), ...steps];
  persistOut(out, o);
  o.log(`operation unblockMint of ${mint}: id ${id} (the timelock's hashOperation agrees), salt ${salt}, no predecessor, delay ${delay} s; no such operation exists yet`);
  for (const s of steps) o.log(`  ${s.name}: to ${s.to}: ${s.decoded}\n    data ${s.data}`);
  o.log(`next: rome-safe-cli.ts exec --safe admin --plan <this --out> --step ${steps[0]?.name ?? ""} (dry run, then --send --expect-nonce <the Safe's nonce it prints>)`);
  return steps;
}

/** The mints an `unblockMint` call carries, if the call is a timelock `schedule` or `execute` whose payload is `unblockMint(mint)` (a payload of another call: none). */
export function unblockMintOfTimelockCall(data: Hex): { kind: "schedule" | "execute"; target: Address; mint: Hex } | undefined {
  let outer: { functionName: string; args?: readonly unknown[] | undefined };
  try {
    outer = decodeFunctionData({ abi: timelockCallAbi as Abi, data }) as typeof outer;
  } catch {
    return undefined;
  }
  // A batch is refused outright when any payload is `unblockMint`: the guard reads single operations, so a batch would be a way round it.
  if (outer.functionName === "scheduleBatch" || outer.functionName === "executeBatch") {
    for (const payload of (outer.args?.[2] as readonly Hex[] | undefined) ?? []) {
      try {
        decodeFunctionData({ abi: unblockAbi, data: payload });
      } catch {
        continue;
      }
      throw new Error(`the timelock ${outer.functionName} carries unblockMint: the guard takes single operations only (schedule-unblock-mint), nothing is sent`);
    }
    return undefined;
  }
  if (outer.functionName !== "schedule" && outer.functionName !== "execute") return undefined;
  const args = outer.args ?? [];
  try {
    const inner = decodeFunctionData({ abi: unblockAbi, data: args[2] as Hex });
    return { kind: outer.functionName, target: args[0] as Address, mint: (inner.args as readonly unknown[])[0] as Hex };
  } catch {
    return undefined;
  }
}

/**
 * The refusal an executor applies before it sends a timelock `schedule` or `execute` of `unblockMint`: the call must target the output file's book, and the guard's rows must all pass
 * (an `execute` is held to it too: the refuser may have closed the route again during the delay). Returns the rows it read; throws on a FAIL row.
 */
export async function guardUnblockCall(pub: Pub, out: AssetBookOutput, data: Hex, window: bigint, log: (line: string) => void): Promise<Row[] | undefined> {
  const found = unblockMintOfTimelockCall(data);
  if (!found) return undefined;
  const book = out.book as Address | undefined;
  if (!book || !same(found.target, book)) throw new Error(`the ${found.kind} of unblockMint(${found.mint}) targets ${found.target}, which is not the output file's book ${String(book)}: nothing is sent`);
  const bookTx = out.txs["book"] as Hex | undefined;
  if (!bookTx) throw new Error("the output file records no creation transaction of the book: the guard cannot read the book's events, nothing is sent");
  const from = await creationBlockOf(pub, bookTx, book, "book");
  const { rows } = await readUnblockGuard(pub, book, found.mint, from, window);
  log(rows.map((x) => `${x.ok ? "ok  " : "FAIL"} ${x.check}: ${x.got}${x.ok ? "" : ` (want ${x.want})`}`).join("\n"));
  if (rows.some((x) => !x.ok)) throw new Error(`the guard refuses the ${found.kind} of unblockMint(${found.mint}) (FAIL rows above): nothing is sent`);
  return rows;
}
