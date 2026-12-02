// Deploys the asset model's contracts for a bridge: the MintReader,
// OpenZeppelin's TimelockController (from its pinned compiled artifact), the AssetBook and the SPL adapter factory version 2, then the
// ETH adapter's `prepare`. The timelock is made with the Admin Safe as its proposer and executor and both Safes as its cancellers
// and with no admin: a temporary admin role (the deployer) grants the fast Safe's canceller role and renounces itself, read back.
// The factory takes its rents and uri base in its constructor, so nothing is scheduled for them. The book and the factory read the wrapper factory,
// The wrapper factory of every new wrapper, and the legacy factory only for the grandfathered mints. Every command is a dry run until
// `--send`, which sends exactly ONE transaction, the next pending one, and only with `--expect-nonce N` (the deployer's transaction
// count the reviewed dry run printed); each step prints its decoded call and reads its effect back. A run can be repeated: finished
// steps are skipped. The book holds no role at deploy: the bridge's manager stays where it is, and moving it is the cutover's own
// go. Open setup is never switched on here. Nothing here sends to Solana. The timelock's delay is the deploy's parameter (config);
// no value is built in. After the last step, the Admin Safe's transactions (schedule `finishEth` and `metadataEth`) are written
// to the output file for a Safe executor; this package never signs for a Safe.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import {
  BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, decodeFunctionData, encodeAbiParameters, encodeDeployData, encodePacked, encodeFunctionData, getAddress, getContractAddress, isAddress, keccak256, parseAbi, toFunctionSelector, toHex,
  type Abi, type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient,
} from "viem";
import type { Artifact } from "./artifacts.ts";
import { hasCode, readCode } from "./code.ts";
import { refuseGasLimitForRomeCreation, treatAsRome } from "./rome-chain.ts";
import { unblockedMintRows } from "./unblock-mint.ts";

export type Pub = PublicClient<Transport, Chain>;
export type Wallet = WalletClient<Transport, Chain, Account>;

export const ZERO: Address ="0x0000000000000000000000000000000000000000";
export const ZERO32: Hex = `0x${"00".repeat(32)}`;
export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
// The Token program, as the MintReader knows it: the readback parses an 82-byte classic mint with it.
const CLASSIC_PROGRAM: Hex = "0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9";
const TOKEN_2022_PROGRAM: Hex = "0x06ddf6e1ee758fde18425dbce46ccddab61afc4d83b90d27febdf928d8a18bfc";
const LIVE_CLASSIC_MINT_BASE = (supply: string) => `01000000${"ab".repeat(32)}${supply}${"06"}${"01"}${"00000000"}${"00".repeat(32)}`;

/**
 * A synthetic Token-2022 mint with one transfer fee entry (type 1): `bps` is both the older and the newer fee, `authority` the fee authority (32 bytes of hex, no 0x; zero for none).
 * Armed: a fee above zero. Armable: no fee yet and an authority that can set one.
 */
export function transferFeeMintBytes(authority: string, bps: number): Hex {
  const le2 = (n: number) => `${(n & 0xff).toString(16).padStart(2, "0")}${(n >> 8).toString(16).padStart(2, "0")}`;
  const zero8 = "00".repeat(8);
  const fee = `${authority}${"00".repeat(32)}${zero8}${zero8}${zero8}${le2(bps)}${zero8}${zero8}${le2(bps)}`;
  return `0x${LIVE_CLASSIC_MINT_BASE("40420f0000000000")}${"00".repeat(165 - 82)}01${le2(1)}${le2(fee.length / 2)}${fee}` as Hex;
}


const bridgeAbi = parseAbi([
  "function networkID() view returns (uint32)",
  "function bridgeManager() view returns (address)",
  "function gasTokenAddress() view returns (address)",
  "function gasTokenNetwork() view returns (uint32)",
]);
const romeFactoryAbi = parseAbi(["function token_by_mint(bytes32 mint) view returns (address)"]);
const e1Abi = parseAbi(["function grandfatherHash() view returns (bytes32)", "function token_by_mint(bytes32 mint) view returns (address)"]);
export const adapterAbi = parseAbi([
  "function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)",
  "function splDecimals() view returns (uint8)", "function mintId() view returns (bytes32)", "function mintCreated() view returns (bool)", "function factory() view returns (address)", "function wrapper() view returns (address)",
]);
export const helperAbi = parseAbi(["function pda(address user) view returns (bytes32)", "function ata(address user, bytes32 mint) view returns (bytes32)"]);
/** The Helper program precompile: the PDA of a contract is what its SPL mints are authorised to. */
export const HELPER: Address = "0xff00000000000000000000000000000000000009";
/** The System program precompile: `find_program_address` is a pure read. */
const SYSTEM_PROGRAM: Address = "0xff00000000000000000000000000000000000007";
const systemAbi = parseAbi(["function find_program_address(bytes32 program, (bytes item)[] seeds) view returns (bytes32, uint8)"]);
/** The Token Metadata program, metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s, as 32 bytes. */
const METAPLEX_PROGRAM: Hex = "0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946";

/** The mint's Metaplex metadata account and its bump, as the chain's own System precompile derives them: what the factory's `metadataEth` takes. */
export async function readMetadataAccount(pub: Pub, mint: Hex): Promise<{ account: Hex; bump: number }> {
  const seeds = [{ item: toHex("metadata") }, { item: METAPLEX_PROGRAM }, { item: mint }];
  const [account, bump] = (await pub.readContract({ address: SYSTEM_PROGRAM, abi: systemAbi, functionName: "find_program_address", args: [METAPLEX_PROGRAM, seeds] })) as [Hex, number];
  return { account, bump };
}
const DEFAULT_ADMIN_ROLE: Hex = ZERO32;
// The mint of the ETH adapter: ETH is 18 decimals on its origin and 9 as an SPL mint, "Ether" and "ETH".
const ETH_ADAPTER = { name: "Ether", symbol: "ETH", originDecimals: 18, splDecimals: 9 } as const;
const grandfatherType = {
  type: "tuple[]",
  components: [
    { name: "network", type: "uint32" },
    { name: "mint", type: "bytes32" },
    { name: "wrapper", type: "address" },
  ],
} as const;

export interface GrandfatherEntry {
  network: number;
  mint: Hex;
  wrapper: Address;
}

export interface AssetBookConfig {
  network: "testnet" | "mainnet";
  bridge: Address;
  /** Rome's E1 wrapper factory: the factory of every new wrapper (it takes no name from a caller). */
  romeSplFactory: Address;
  /** Rome's earlier wrapper factory (3.0.0 on Rubicon, 9.0.0 on the Rome test chain): the book reads it only for a grandfathered mint. */
  legacySplFactory: Address;
  /** The AggLayer network id of the home Rome chain (74 for the Rome test chain): it must be the bridge's own. */
  homeNetwork: number;
  /** The key that runs these scripts: it deploys and holds the timelock's admin role until the run renounces it. It proposes nothing. */
  deployer: Address;
  /** The Admin Safe (3 of 5): the timelock's proposer, executor and canceller. */
  adminSafe: Address;
  /** The fast Safe (2 of 3): a canceller of the timelock, and the book's refuser. */
  fastSafe: Address;
  /** The timelock's minimum delay, in seconds: the deploy's parameter. Nothing is built in (set per deploy). */
  timelockDelaySeconds: number;
  /** The base of the metadata `uri` in the factory's constructor (empty: no `uri`). */
  uriBase: string;
  /** Rome's tokens that keep the names they have, fixed at deploy: no setter, the hash is published. */
  grandfather: GrandfatherEntry[];
  /**
 * A SUCCESSOR book (`--predecessor`): the book this one follows. It is the book's constructor `predecessor`, so the old book can hand the bridge-manager role over
 * (`setBridgeManager` accepts only a book whose `predecessor` is itself). The successor keeps the predecessor's timelock and MintReader: the run neither deploys
 * nor changes them, and reads both off the predecessor. Unset: the first book of a chain (no predecessor).
 */
  predecessor?: Address;
  /**
 * The transaction that created the timelock: where `verify` starts its replay of the timelock's role events. A first book's own run records it (`txs.timelock`), so
 * it is not needed there. A SUCCESSOR book keeps its predecessor's timelock (the test chain's book' keeps the first book's), so the config must name that creation
 * transaction; `verify` refuses a successor book without it.
 */
  timelockCreationTx?: Hex;
  /**
 * The block the bridge was deployed in: `verify` scans the bridge's own `SetSovereignTokenAddress` and `NewWrappedToken` events from it, so every origin the bridge ever
 * mapped (by any earlier manager, before any book held the role) is probed for its canonical adapter. Without it the canonical-adapter rows are a FAIL row: the origin
 * list would only be as complete as the books' `Mapped` events.
 */
  bridgeDeploymentBlock?: number;
  /**
 * The transaction that created the bridge (optional): `verify` takes the block from its receipt (the receipt's `contractAddress` must be the bridge), so `bridgeDeploymentBlock` is checked,
 * not trusted. With it, a `bridgeDeploymentBlock` later than that block is a FAIL row, and with no `bridgeDeploymentBlock` the creation block is the scan's start. Without it the check is that
 * the bridge has no code at `bridgeDeploymentBlock - 1`, which needs a node that serves old state (a node that does not is a FAIL row that asks for this field).
 */
  bridgeCreationTx?: Hex;
  /** The wSOL mint (base58 or 32 bytes of hex): with it the escrow checks include the wrapper factory's wSOL wrapper. Unset: the wSOL wrapper's escrow row is a FAIL row, never skipped. */
  wsolMint?: Hex;
  /**
 * What `verify` expects of the settings that the timelock may change after day one. A legitimate timelock change is a change of these two lines, not a red verify; `verify` prints the live value either way.
 * `minOpenSplDecimals`: the factory's floor of the requester's SPL decimals (day one: 9). `mintReader`: the book's MintReader (unset: the one in the output file).
 * `originAttester`: factory v8's origin attester (unset or the zero address: none, as at launch). `openSetup`: whether the factory's open setup is on (unset: off).
 * `olderFactories`: factories that came before this one (a legacy factory whose open setup the cutover closed), each with the `openSetup` it must read (unset: off).
 * `openPathLegacy`: how many canonical adapters answer a predecessor book and are left exit-only on it (tokens made through the open path; unset: none are expected, and each is a FAIL row).
 * `uriBase`: the expected metadata uri base, written out in full (Rubicon's is `https://solgate.romeprotocol.xyz/v1/token-json/`). The config is refused unless `uriBase` EQUALS it, and `verify` adds a row that the factory's live `uriBase` EQUALS it (exact match, case included). Unset: only the config row.
 */
  expect?: { minOpenSplDecimals?: number; mintReader?: Address; originAttester?: Address; openSetup?: boolean; olderFactories?: OlderFactory[]; openPathLegacy?: number; uriBase?: string };
}

/** A factory that came before the live one: `verify` reads its `openSetup` and compares it with `openSetup` (unset: off). `label` only names the row. */
export interface OlderFactory { address: Address; label?: string; openSetup?: boolean }

const EXPECT_KEYS = ["minOpenSplDecimals", "mintReader", "originAttester", "openSetup", "olderFactories", "openPathLegacy", "uriBase"];

/** The factory's day-one floor of the requester's SPL decimals: what `verify` expects when the config names no other. */
export const DAY_ONE_MIN_OPEN_SPL_DECIMALS = 9;

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A Solana public key in base58 as 32 bytes. */
export function base58ToBytes32(s: string): Hex {
  const text = s.trim();
  let n = 0n;
  for (const ch of text) {
    const d = BASE58.indexOf(ch);
    if (d < 0) throw new Error(`"${ch}" is not a base58 character`);
    n = n * 58n + BigInt(d);
  }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  const hex = n === 0n ? "" : n.toString(16);
  const bytes = zeros + Math.ceil(hex.length / 2);
  if (text.length === 0 || bytes !== 32) throw new Error(`a Solana key is 32 bytes, "${text}" is ${text.length === 0 ? 0 : bytes}`);
  return `0x${"00".repeat(zeros)}${hex.padStart(Math.ceil(hex.length / 2) * 2, "0")}` as Hex;
}

/** keccak256 of `abi.encode(list)`, as the book computes `grandfatherHash` in its constructor. */
export function grandfatherHash(list: GrandfatherEntry[]): Hex {
  return keccak256(encodeAbiParameters([grandfatherType], [list]));
}

export function parseAssetBookConfig(input: unknown): AssetBookConfig {
  const raw = (input ?? {}) as Record<string, unknown>;
  const errors: string[] = [];
  const addr = (v: unknown, name: string): Address => {
    if (typeof v !== "string" || !isAddress(v, { strict: false }) || same(v, ZERO)) {
      errors.push(`${name} must be a non-zero address`);
      return ZERO;
    }
    return v as Address;
  };
  const network = raw["network"] ?? "testnet";
  if (network !== "testnet" && network !== "mainnet") errors.push('network must be "testnet" or "mainnet"');
  const bridge = addr(raw["bridge"], "bridge");
  const romeSplFactory = addr(raw["romeSplFactory"], "romeSplFactory (E1)");
  const legacySplFactory = addr(raw["legacySplFactory"], "legacySplFactory");
  const home = raw["homeNetwork"];
  if (typeof home !== "number" || !Number.isInteger(home) || home <= 0 || home > 0xffff_ffff) errors.push("homeNetwork must be the AggLayer network id, a positive whole number");
  const deployer = addr(raw["deployer"], "deployer");
  const adminSafe = addr(raw["adminSafe"], "adminSafe");
  const fastSafe = addr(raw["fastSafe"], "fastSafe");
  const roles = [deployer, adminSafe, fastSafe].map((a) => a.toLowerCase());
  if (new Set(roles).size !== 3 && roles.every((r) => r !== ZERO)) errors.push("deployer, adminSafe and fastSafe must be three different addresses: the deployer renounces its admin role, and the two Safes are separate holders");
  // The timelock's delay is a deploy-time parameter with no default: 1 hour and 3 days are both fine, and the mainnet value is set per deploy, so it stays unset.
  const given = raw["timelockDelaySeconds"];
  let delay = 0;
  if (typeof given !== "number" || !Number.isInteger(given) || given <= 0) {
    errors.push(`timelockDelaySeconds must be a positive whole number of seconds, set in the config (no default is built in${network === "mainnet" ? "; the mainnet value has to be chosen" : ""})`);
  } else delay = given;
  const uriBase = raw["uriBase"] ?? "";
  if (typeof uriBase !== "string") errors.push("uriBase must be a string (empty: no uri)");
  else if (Buffer.byteLength(uriBase) + 42 > 200) errors.push("uriBase and the adapter's address (42 bytes) must fit Metaplex's 200 bytes");
  let predecessor: Address | undefined;
  if (raw["predecessor"] !== undefined && raw["predecessor"] !== null && raw["predecessor"] !== "") predecessor = addr(raw["predecessor"], "predecessor");
  let timelockCreationTx: Hex | undefined;
  const creation = raw["timelockCreationTx"];
  if (creation !== undefined && creation !== null && creation !== "") {
    if (typeof creation !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(creation)) errors.push("timelockCreationTx must be a transaction hash (0x and 64 hex digits)");
    else timelockCreationTx = creation.toLowerCase() as Hex;
  }
  let bridgeDeploymentBlock: number | undefined;
  const bridgeBlock = raw["bridgeDeploymentBlock"];
  if (bridgeBlock !== undefined && bridgeBlock !== null && bridgeBlock !== "") {
    if (typeof bridgeBlock !== "number" || !Number.isSafeInteger(bridgeBlock) || bridgeBlock < 0) errors.push("bridgeDeploymentBlock must be the block number the bridge was deployed in, a whole number");
    else bridgeDeploymentBlock = bridgeBlock;
  }
  let bridgeCreationTx: Hex | undefined;
  const bridgeCreation = raw["bridgeCreationTx"];
  if (bridgeCreation !== undefined && bridgeCreation !== null && bridgeCreation !== "") {
    if (typeof bridgeCreation !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(bridgeCreation)) errors.push("bridgeCreationTx must be a transaction hash (0x and 64 hex digits)");
    else bridgeCreationTx = bridgeCreation.toLowerCase() as Hex;
  }
  let wsolMint: Hex | undefined;
  const wsol = raw["wsolMint"];
  if (wsol !== undefined && wsol !== null && wsol !== "") {
    try {
      if (typeof wsol !== "string") throw new Error("not a string");
      wsolMint = /^0x[0-9a-fA-F]{64}$/.test(wsol) ? (wsol.toLowerCase() as Hex) : base58ToBytes32(wsol);
      if (wsolMint === ZERO32) throw new Error("the zero key");
    } catch (err) {
      errors.push(`wsolMint must be a Solana mint in base58 or 32 bytes of hex (${(err as Error).message})`);
    }
  }
  const grandfather: GrandfatherEntry[] = [];
  const list = raw["grandfather"] ?? [];
  if (!Array.isArray(list)) errors.push("grandfather must be a list");
  else {
    const seen = new Set<string>();
    list.forEach((e: unknown, i: number) => {
      const entry = (e ?? {}) as Record<string, unknown>;
      let mint: Hex = ZERO32;
      const m = entry["mint"];
      try {
        if (typeof m !== "string") throw new Error("not a string");
        mint = /^0x[0-9a-fA-F]{64}$/.test(m) ? (m.toLowerCase() as Hex) : base58ToBytes32(m);
        if (mint === ZERO32) throw new Error("the zero key");
      } catch (err) {
        errors.push(`grandfather[${i}].mint must be a Solana mint in base58 or 32 bytes of hex (${(err as Error).message})`);
      }
      const wrapper = addr(entry["wrapper"], `grandfather[${i}].wrapper`);
      if (seen.has(mint)) errors.push(`grandfather: the mint ${String(m)} is listed twice`);
      seen.add(mint);
      grandfather.push({ network: typeof home === "number" ? home : 0, mint, wrapper });
    });
  }
  const expect: NonNullable<AssetBookConfig["expect"]> = {};
  const rawExpect = raw["expect"];
  if (rawExpect !== undefined && rawExpect !== null) {
    if (typeof rawExpect !== "object" || Array.isArray(rawExpect)) errors.push(`expect must be an object: { ${EXPECT_KEYS.map((k) => `${k}?`).join(", ")} }`);
    else {
      const e = rawExpect as Record<string, unknown>;
      // A misspelt key would leave its default in force and read as a pass: an unknown key is an error.
      for (const k of Object.keys(e)) if (!EXPECT_KEYS.includes(k)) errors.push(`expect.${k} is not a setting (the settings are ${EXPECT_KEYS.join(", ")})`);
      const d = e["minOpenSplDecimals"];
      if (d !== undefined) {
        if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 255) errors.push("expect.minOpenSplDecimals must be a whole number from 0 to 255");
        else expect.minOpenSplDecimals = d;
      }
      if (e["mintReader"] !== undefined) expect.mintReader = addr(e["mintReader"], "expect.mintReader");
      // The attester may be the zero address (none: Rubicon's day one), so it is read here, not through `addr`.
      const att = e["originAttester"];
      if (att !== undefined) {
        if (typeof att !== "string" || !isAddress(att, { strict: false })) errors.push("expect.originAttester must be an address (the zero address: none)");
        else expect.originAttester = att as Address;
      }
      const open = e["openSetup"];
      if (open !== undefined) {
        if (typeof open !== "boolean") errors.push("expect.openSetup must be true or false");
        else expect.openSetup = open;
      }
      const older = e["olderFactories"];
      if (older !== undefined) {
        if (!Array.isArray(older)) errors.push("expect.olderFactories must be a list of { address, label?, openSetup? }");
        else {
          const seenOlder = new Set<string>();
          const list: OlderFactory[] = [];
          older.forEach((o: unknown, i: number) => {
            const entry = (o ?? {}) as Record<string, unknown>;
            const address = addr(entry["address"], `expect.olderFactories[${i}].address`);
            const label = entry["label"];
            const flag = entry["openSetup"];
            if (label !== undefined && (typeof label !== "string" || !/^[\w .'-]{1,40}$/.test(label))) errors.push(`expect.olderFactories[${i}].label must be a short name (letters, digits, space, . _ - ')`);
            if (flag !== undefined && typeof flag !== "boolean") errors.push(`expect.olderFactories[${i}].openSetup must be true or false`);
            if (seenOlder.has(address.toLowerCase())) errors.push(`expect.olderFactories: ${address} is listed twice`);
            seenOlder.add(address.toLowerCase());
            list.push({ address, ...(typeof label === "string" ? { label } : {}), ...(typeof flag === "boolean" ? { openSetup: flag } : {}) });
          });
          expect.olderFactories = list;
        }
      }
      const pathLegacy = e["openPathLegacy"];
      if (pathLegacy !== undefined) {
        if (typeof pathLegacy !== "number" || !Number.isInteger(pathLegacy) || pathLegacy < 0) errors.push("expect.openPathLegacy must be a whole number, 0 or more");
        else expect.openPathLegacy = pathLegacy;
      }
      const ruledUri = e["uriBase"];
      if (ruledUri !== undefined) {
        if (typeof ruledUri !== "string" || !/^https:\/\/[^\s]+$/.test(ruledUri)) errors.push("expect.uriBase must be the expected https uri base, written out in full (no spaces)");
        else if (typeof uriBase === "string" && uriBase !== ruledUri) errors.push(`uriBase "${uriBase}" is not the expected uri base expect.uriBase "${ruledUri}" (an exact match is required, a typo in the config is refused here)`);
        else expect.uriBase = ruledUri;
      }
    }
  }
  if (errors.length > 0) throw new Error(`invalid config:\n- ${errors.join("\n- ")}`);
  return {
    network: network as "testnet" | "mainnet", bridge, romeSplFactory, legacySplFactory, homeNetwork: home as number, deployer, adminSafe, fastSafe,
    timelockDelaySeconds: delay, uriBase: uriBase as string, grandfather, ...(predecessor ? { predecessor } : {}),
    ...(timelockCreationTx ? { timelockCreationTx } : {}),
    ...(bridgeDeploymentBlock !== undefined ? { bridgeDeploymentBlock } : {}),
    ...(bridgeCreationTx ? { bridgeCreationTx } : {}),
    ...(wsolMint ? { wsolMint } : {}),
    ...(Object.keys(expect).length > 0 ? { expect } : {}),
  };
}

export interface AssetBookArtifacts {
  mintReader: Artifact;
  timelock: Artifact;
  book: Artifact;
  factory: Artifact;
}

/** One transaction of the Admin Safe, for a Safe executor. This package builds it and never signs it. */
export interface SafeStep {
  name: string;
  safe: "admin" | "fast";
  to: Address;
  data: Hex;
  /** The call in words. */
  decoded: string;
  /** The timelock operation behind a schedule or an execute: its id, target, call data, predecessor and salt. */
  operation?: { id: Hex; target: Address; data: Hex; predecessor: Hex; salt: Hex };
}

/** A call any funded key may send, no Safe and no timelock: the factory's `metadata` and `metadataEth` are open once the adapter is canonical. */
export interface DirectStep {
  name: string;
  to: Address;
  data: Hex;
  /** The call in words. */
  decoded: string;
}

/** The direct call of a metadata step; the Safe's schedule and execute of the same call stay in the plan as the fallback. */
export function directMetadataStep(arts: AssetBookArtifacts, factory: Address, name: string, data: Hex): DirectStep {
  return { name, to: factory, data, decoded: `factory.${decodedCall(arts.factory.abi, data)}, from any funded key once the adapter is canonical` };
}

/** A direct metadata call from a funded key reverts `UriBaseEmpty` while the factory's uri base is empty: only the owner (the Safe's schedule and execute) can name then. */
export function warnEmptyUriBase(cfg: AssetBookConfig, log: (line: string) => void): void {
  if (cfg.uriBase === "") log("WARNING: the config's uriBase is empty, so a direct metadata call from a funded key reverts UriBaseEmpty; set the base first (setUriBase), or use the Safe's schedule and execute");
}

export interface AssetBookOutput {
  schema: 2;
  chainId: number;
  deployer: Address;
  bridge: Address;
  romeSplFactory: Address;
  legacySplFactory: Address;
  adminSafe: Address;
  fastSafe: Address;
  mintReader?: Address;
  timelock?: Address;
  /** A successor book's predecessor (`--predecessor`): its timelock and MintReader are read off it, never deployed. */
  predecessor?: Address;
  book?: Address;
  /** The address the book lists as a writer: the deployer's next contract after the book. */
  factory?: Address;
  /** The nonce the factory must be sent with, kept so that a resumed run deploys it where the book expects it. */
  factoryNonce?: number;
  grandfatherHash?: Hex;
  /**
 * The ETH adapter's `prepare`: the fresh random salt (kept once the node has estimated the call, so the send is the call the dry run showed), the hash of the
 * send (kept before the wait, so a run that lost the receipt adopts the adapter it made and never makes a second) and the adapter. A salt whose call the
 * node refuses, or whose send reverted, is dropped: the next run draws a fresh one.
 */
  ethPrepare?: { salt: Hex; txHash?: Hex; adapter?: Address };
  /** The ERC-20 adapters' `prepare`, by token label (`prepare-erc20`): the same record as `ethPrepare`. */
  erc20?: Record<string, { salt: Hex; txHash?: Hex; adapter?: Address }>;
  /** The Admin Safe's single-operation schedules and executes of the ERC-20 `finish` and metadata calls (`schedule-erc20`), by step name, for `rome-safe-cli.ts exec --plan --step`. */
  erc20Plan?: SafeStep[];
  /** The Admin Safe's single-operation schedule and execute of the book's `unblockMint(mint)` (`schedule-unblock-mint`, only when the guard passes), by step name. */
  unblockPlan?: SafeStep[];
  /** The escrow accounts `ensure-escrow` created, by label: the account and the signature of the send. */
  escrow?: Record<string, { ata: string; signature: string }>;
  /** The pass-through accounts `ensure-passthrough` made, by label: P and the transaction that made it. */
  throughAccounts?: Record<string, { address: Address; txHash: Hex }>;
  /** The Admin Safe's transactions once the last deployer step is done: schedule `finishEth(adapter)`, then `metadataEth(account, bump)` chained to it, then their two executes. The metadataEth pair is the fallback of `directPlan`. */
  safePlan?: SafeStep[];
  /** The calls a funded key sends itself: `metadataEth` once the Safe's `execute:finishEth` is done. */
  directPlan?: DirectStep[];
  txs: Record<string, string>;
  gasUsed: Record<string, string>;
}

export interface AssetBookOptions {
  log: (line: string) => void;
  outPath?: string;
  gasLimit?: bigint;
  legacyTx?: boolean;
  /** The rent of an 82-byte mint, and what a metadata account costs the payer, on the Solana chain now: the factory's constructor takes them. */
  readRent: () => Promise<bigint>;
  readMetadataRent: () => Promise<bigint>;
  /** Random bytes for the ETH `prepare` salt; the default is the operating system's. */
  randomSalt?: () => Hex;
  waitMs?: number;
  pollMs?: number;
  /** `verify`'s window of blocks per `eth_getLogs` call when it replays the timelock's roles (default 5,000); a node that refuses the range makes it halve the window. */
  logWindow?: bigint;
  /** The escrow-account rows of `verify` for the canonical adapters it read. `verify` always runs them for a v6 book (`wireVerifyRows`); absent is a FAIL row. */
  escrowRows?: (probes: AdapterProbe[]) => Promise<Row[]>;
  /** The pass-through rows of `verify` for the canonical adapters it read. `verify` always runs them for a v6 book (`wireVerifyRows`); absent is a FAIL row. */
  throughRows?: (probes: AdapterProbe[]) => Promise<Row[]>;
}

export interface Row {
  check: string;
  got: string;
  want: string;
  ok: boolean;
}

export function loadAssetBookOutput(path: string): AssetBookOutput {
  if (!existsSync(path)) throw new Error(`${path} does not exist: run deploy first`);
  return JSON.parse(readFileSync(path, "utf8")) as AssetBookOutput;
}

function assertOutputMatches(out: AssetBookOutput, chainId: number, cfg: AssetBookConfig, path: string | undefined): void {
  if (
    out.chainId !== chainId || !same(out.deployer, cfg.deployer) || !same(out.bridge, cfg.bridge) || !same(out.romeSplFactory, cfg.romeSplFactory)
    || !same(out.legacySplFactory, cfg.legacySplFactory) || !same(out.adminSafe, cfg.adminSafe) || !same(out.fastSafe, cfg.fastSafe)
  ) {
    throw new Error(`${path ?? "the output file"} belongs to another chain, deployer, bridge, factory or Safe${path ? "; use a new --out" : ""}`);
  }
  if ((out.predecessor?.toLowerCase() ?? "") !== (cfg.predecessor?.toLowerCase() ?? "")) {
    throw new Error(`${path ?? "the output file"} was made for ${out.predecessor ? `the predecessor ${out.predecessor}` : "a first book (no predecessor)"}, the config says ${cfg.predecessor ? `the predecessor ${cfg.predecessor}` : "a first book (no predecessor)"}${path ? "; use a new --out" : ""}`);
  }
}

function freshOutput(chainId: number, cfg: AssetBookConfig, o: AssetBookOptions): AssetBookOutput {
  const fresh: AssetBookOutput = {
    schema: 2, chainId, deployer: cfg.deployer, bridge: cfg.bridge, romeSplFactory: cfg.romeSplFactory, legacySplFactory: cfg.legacySplFactory,
    adminSafe: cfg.adminSafe, fastSafe: cfg.fastSafe, txs: {}, gasUsed: {},
  };
  if (!o.outPath || !existsSync(o.outPath)) return fresh;
  const prev = loadAssetBookOutput(o.outPath);
  assertOutputMatches(prev, chainId, cfg, o.outPath);
  return prev;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One step of the deploy, in order. `data` is what is sent: a creation's init code with its arguments, or a call's data. */
export interface Step {
  name: string;
  kind: "create" | "call";
  /** The target of a call; a creation has none. */
  to?: Address;
  data: Hex;
  /** The call in words, with its decoded arguments. */
  decoded: string;
}

/** The deployer's steps, in order. */
export type StepName = "mintReader" | "timelock" | "timelock:grantCancellerToFastSafe" | "timelock:renounceDeployerAdmin" | "book" | "factory" | "ethPrepare";

interface Facts {
  gasNetwork: number;
  gasToken: Address;
  /** A successor book: what the predecessor says its timelock and MintReader are (the successor keeps both). */
  predecessor?: { timelock: Address; mintReader: Address };
}

const handoverBookAbi = parseAbi(["function romeSplFactory() view returns (address)"]);
const olderFactoryAbi = parseAbi(["function openSetup() view returns (bool)"]);
const predecessorAbi = parseAbi([
  "function owner() view returns (address)", "function mintReader() view returns (address)", "function bridge() view returns (address)",
  "function legacySplFactory() view returns (address)", "function homeNetwork() view returns (uint32)", "function refuser() view returns (address)",
  "function predecessor() view returns (address)",
]);

/** The checks before anything is sent: all read only. They stop a deploy for a wrong chain, a wrong network id, a grandfathered pair the legacy factory does not know, or a wrapper factory made for another list. */
async function preflight(pub: Pub, cfg: AssetBookConfig, o: AssetBookOptions): Promise<Facts> {
  for (const [what, a] of [["the bridge", cfg.bridge], ["romeSplFactory (E1)", cfg.romeSplFactory], ["legacySplFactory", cfg.legacySplFactory]] as const) {
    if (!hasCode(await pub.getCode({ address: a }))) throw new Error(`${what} ${a} has no code on this chain; stopping`);
  }
  const bridge = <T>(fn: string) => pub.readContract({ address: cfg.bridge, abi: bridgeAbi, functionName: fn as never }) as Promise<T>;
  // The home network is the bridge's own: a book for another network would refuse every write for ever (the registry is read too).
  const networkID = await bridge<number>("networkID");
  if (networkID !== cfg.homeNetwork) throw new Error(`the config's homeNetwork is ${cfg.homeNetwork} but the bridge's networkID() is ${networkID}; stopping`);
  const gasNetwork = await bridge<number>("gasTokenNetwork");
  const gasToken = await bridge<Address>("gasTokenAddress");
  if (same(gasToken, ZERO)) throw new Error("the bridge has no gas token address: the book needs the gas key `(gasTokenNetwork, gasTokenAddress)` as deployed; stopping");
  o.log(`gas key of the bridge: (${gasNetwork}, ${gasToken}); home network ${networkID}`);
  // Every grandfathered pair is real: the LEGACY wrapper factory knows the mint and its wrapper is the one listed (the book reads it there).
  for (const g of cfg.grandfather) {
    const known = (await pub.readContract({ address: cfg.legacySplFactory, abi: romeFactoryAbi, functionName: "token_by_mint", args: [g.mint] })) as Address;
    if (!same(known, g.wrapper)) {
      throw new Error(`grandfather: the legacy factory does not know ${g.wrapper} as the token of ${g.mint} (token_by_mint is ${known}); stopping before anything is deployed`);
    }
  }
  // The wrapper factory was made with the same list: one preimage, one hash. A mismatch means a book and a wrapper factory that disagree on what is grandfathered.
  let e1Hash: Hex;
  try {
    e1Hash = (await pub.readContract({ address: cfg.romeSplFactory, abi: e1Abi, functionName: "grandfatherHash" })) as Hex;
  } catch {
    throw new Error(`E1 ${cfg.romeSplFactory} does not answer grandfatherHash(): it is not E1; stopping`);
  }
  if (e1Hash.toLowerCase() !== grandfatherHash(cfg.grandfather).toLowerCase()) {
    throw new Error(`E1's grandfatherHash() is ${e1Hash}, the config's list hashes to ${grandfatherHash(cfg.grandfather)}: E1 was made for another list; stopping`);
  }
  if (cfg.predecessor) return { gasNetwork, gasToken, predecessor: await readPredecessor(pub, cfg, cfg.predecessor) };
  return { gasNetwork, gasToken };
}

/**
 * A successor book follows a live book: the predecessor has code and is a book of this bridge and home network, with the same legacy factory and refuser. Its timelock
 * and MintReader are what the successor uses (the run deploys neither): a successor with another timelock would split the Admin Safe's power over two clocks. Read only.
 */
async function readPredecessor(pub: Pub, cfg: AssetBookConfig, predecessor: Address): Promise<{ timelock: Address; mintReader: Address }> {
  if (!hasCode(await pub.getCode({ address: predecessor }))) throw new Error(`the predecessor ${predecessor} has no code on this chain; stopping`);
  const p = async <T>(fn: string): Promise<T> => {
    try {
      return (await pub.readContract({ address: predecessor, abi: predecessorAbi, functionName: fn as never })) as T;
    } catch {
      throw new Error(`the predecessor ${predecessor} does not answer ${fn}(): it is not a book; stopping`);
    }
  };
  const [timelock, mintReader, bridge, legacy, home, refuser] = [await p<Address>("owner"), await p<Address>("mintReader"), await p<Address>("bridge"), await p<Address>("legacySplFactory"), await p<number>("homeNetwork"), await p<Address>("refuser")];
  if (!same(bridge, cfg.bridge)) throw new Error(`the predecessor's bridge() is ${bridge}, the config's is ${cfg.bridge}: not a book of this bridge; stopping`);
  if (!same(legacy, cfg.legacySplFactory)) throw new Error(`the predecessor's legacySplFactory() is ${legacy}, the config's is ${cfg.legacySplFactory}; stopping`);
  if (home !== cfg.homeNetwork) throw new Error(`the predecessor's homeNetwork() is ${home}, the config's is ${cfg.homeNetwork}; stopping`);
  if (!same(refuser, cfg.fastSafe)) throw new Error(`the predecessor's refuser() is ${refuser}, the config's fast Safe is ${cfg.fastSafe}; stopping`);
  return { timelock, mintReader };
}

export const decodedCall = (abi: Abi, data: Hex): string => {
  try {
    const d = decodeFunctionData({ abi, data });
    return `${d.functionName}(${(d.args ?? []).map((a) => (typeof a === "bigint" ? a.toString() : Array.isArray(a) ? JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) : String(a))).join(", ")})`;
  } catch {
    return `${data.slice(0, 10)} (${(data.length - 2) / 2} bytes)`;
  }
};

/** The next pending step, or undefined when the deployer has nothing left to send. Reads the chain and the output file; sends nothing. May record the ETH salt in `out`. */
export async function nextStep(pub: Pub, cfg: AssetBookConfig, arts: AssetBookArtifacts, out: AssetBookOutput, o: AssetBookOptions, facts: Facts): Promise<Step | undefined> {
  const has = async (a: Address | undefined) => (a ? hasCode(await pub.getCode({ address: a })) : false);
  const t = <R>(f: string, a: unknown[] = []) => pub.readContract({ address: out.timelock as Address, abi: arts.timelock.abi, functionName: f, args: a }) as Promise<R>;
  if (!(await has(out.mintReader))) return { name: "mintReader", kind: "create", data: encodeDeployData({ abi: arts.mintReader.abi, bytecode: arts.mintReader.bytecode, args: [] }), decoded: "create MintReader (no owner, no state, no upgrade)" };
  if (!(await has(out.timelock))) {
    // The Admin Safe proposes (and so cancels) and executes; the deployer is the TEMPORARY admin, so the run can add the fast Safe as a canceller and then renounce; nobody else administers it but itself.
    const args = [BigInt(cfg.timelockDelaySeconds), [cfg.adminSafe], [cfg.adminSafe], cfg.deployer];
    return { name: "timelock", kind: "create", data: encodeDeployData({ abi: arts.timelock.abi, bytecode: arts.timelock.bytecode, args }), decoded: `create TimelockController(minDelay ${cfg.timelockDelaySeconds} s, proposers [${cfg.adminSafe}], executors [${cfg.adminSafe}], admin ${cfg.deployer} (temporary))` };
  }
  const cancellerRole = await t<Hex>("CANCELLER_ROLE");
  if (!(await t<boolean>("hasRole", [cancellerRole, cfg.fastSafe]))) {
    const data = encodeFunctionData({ abi: arts.timelock.abi, functionName: "grantRole", args: [cancellerRole, cfg.fastSafe] });
    return { name: "timelock:grantCancellerToFastSafe", kind: "call", to: out.timelock as Address, data, decoded: `timelock.${decodedCall(arts.timelock.abi, data)}: the fast Safe may cancel` };
  }
  if (await t<boolean>("hasRole", [DEFAULT_ADMIN_ROLE, cfg.deployer])) {
    const data = encodeFunctionData({ abi: arts.timelock.abi, functionName: "renounceRole", args: [DEFAULT_ADMIN_ROLE, cfg.deployer] });
    return { name: "timelock:renounceDeployerAdmin", kind: "call", to: out.timelock as Address, data, decoded: `timelock.${decodedCall(arts.timelock.abi, data)}: the timelock keeps no admin but itself` };
  }
  if (!(await has(out.book))) {
    // The book lists the factory as its writer: the factory is the deployer's next contract after the book, so its address is worked out from the nonce.
    const nonce = await pub.getTransactionCount({ address: cfg.deployer });
    const predicted = getContractAddress({ from: cfg.deployer, nonce: BigInt(nonce + 1) });
    const bookConfig = {
      bridge: cfg.bridge, mintReader: out.mintReader, romeSplFactory: cfg.romeSplFactory, legacySplFactory: cfg.legacySplFactory, homeNetwork: cfg.homeNetwork,
      timelock: out.timelock, refuser: cfg.fastSafe, predecessor: cfg.predecessor ?? ZERO, gasNetwork: facts.gasNetwork, gasToken: facts.gasToken,
    };
    out.factory = predicted;
    out.factoryNonce = nonce + 1;
    out.grandfatherHash = grandfatherHash(cfg.grandfather);
    const data = encodeDeployData({ abi: arts.book.abi, bytecode: arts.book.bytecode, args: [bookConfig, [predicted], cfg.grandfather] });
    return { name: "book", kind: "create", data, decoded: `create AssetBook(E1 ${cfg.romeSplFactory}, legacy ${cfg.legacySplFactory}, home ${cfg.homeNetwork}, owner the timelock, refuser the fast Safe, writers [${predicted}], ${cfg.grandfather.length} grandfathered)` };
  }
  if (!(await has(out.factory))) {
    const rent = await o.readRent();
    const metadataRent = await o.readMetadataRent();
    const args = [cfg.bridge, cfg.romeSplFactory, cfg.legacySplFactory, out.timelock, out.book, rent, metadataRent, cfg.uriBase];
    return { name: "factory", kind: "create", data: encodeDeployData({ abi: arts.factory.abi, bytecode: arts.factory.bytecode, args }), decoded: `create SplAdapterFactory(owner the timelock, mint rent ${rent}, metadata rent ${metadataRent}, uri base "${cfg.uriBase}")` };
  }
  const factory = out.factory as Address;
  const prepareEvent = keccak256(toHex("Prepared(address,address)"));
  // A send whose receipt a run never read: the receipt says whether the adapter exists. Never a second prepare while the first is unknown (a lost receipt is not a reason to make another adapter).
  if (out.ethPrepare?.txHash && !out.ethPrepare.adapter) {
    const hash = out.ethPrepare.txHash;
    const receipt = await pub.getTransactionReceipt({ hash }).catch(() => undefined);
    if (!receipt) throw new Error(`ethPrepare was sent in ${hash} and its receipt is not there yet: wait and run again. Nothing is sent`);
    if (receipt.status !== "success") {
      o.log(`ethPrepare reverted in ${hash}: its salt is dropped and the next call takes a new one`);
      delete out.ethPrepare;
    } else {
      const made = receipt.logs.find((l) => same(l.address, factory) && l.topics[0] === prepareEvent);
      if (!made?.topics[1]) throw new Error(`ethPrepare succeeded in ${hash} but the receipt has no Prepared event of the factory: stopping`);
      out.ethPrepare.adapter = getAddress(`0x${made.topics[1].slice(26)}`);
    }
  }
  const prepared = out.ethPrepare?.adapter;
  if (!prepared || !(await pub.readContract({ address: factory, abi: arts.factory.abi, functionName: "prepared", args: [prepared] }))) {
    // A fresh random salt: the mint is made in this one transaction, so the salt is never published ahead of it. It stays in the file only while the node estimates its call (the caller drops it otherwise).
    out.ethPrepare ??= { salt: (o.randomSalt ?? (() => toHex(randomBytes(32))))() };
    const data = encodeFunctionData({ abi: arts.factory.abi, functionName: "prepare", args: [ETH_ADAPTER.name, ETH_ADAPTER.symbol, ETH_ADAPTER.originDecimals, ETH_ADAPTER.splDecimals, out.ethPrepare.salt] });
    return { name: "ethPrepare", kind: "call", to: factory, data, decoded: `factory.${decodedCall(arts.factory.abi, data)}: the ETH adapter and its mint, mapping nothing` };
  }
  return undefined;
}

export interface RunOptions {
  /** Send the next step. Off: a dry run, which prints it and sends nothing. */
  send: boolean;
  /** The deployer's transaction count the reviewed dry run printed. Required with `send`. */
  expectNonce?: bigint | undefined;
}

export interface RunResult {
  /** The step that was sent (or, on a dry run, the one that would be); undefined when nothing is left. */
  step?: Step | undefined;
  sent: boolean;
  /** The Admin Safe's plan, once nothing is left for the deployer. */
  safePlan?: SafeStep[] | undefined;
  /** The direct calls that follow the Safe's `execute:finishEth`. */
  directPlan?: DirectStep[] | undefined;
}

export const persistOut = (out: AssetBookOutput, o: AssetBookOptions) => {
  if (!o.outPath) return;
  mkdirSync(dirname(o.outPath), { recursive: true });
  writeFileSync(o.outPath, `${JSON.stringify(out, null, 2)}\n`);
};

/** `--send` needs `--expect-nonce`: nothing is sent from a dry run's reading that was not reviewed. */
export function requireNonceForSend(send: boolean, expectNonce: bigint | undefined): void {
  if (send && expectNonce === undefined) throw new Error("--send needs --expect-nonce <n> (the signer's transaction count the dry run printed): run the dry run, read the nonce it prints, and pass it. Nothing is sent");
}

/** The timelock's `hashOperation` of a call with no value. */
export const operationId = (target: Address, data: Hex, predecessor: Hex, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "bytes32" }, { type: "bytes32" }], [target, 0n, data, predecessor, salt]));

/**
 * The Admin Safe's transactions: schedule `finishEth(adapter)`, then `metadataEth(account, bump)` chained to it by the timelock's predecessor, then their two executes
 * `metadata` is the ETH mint's Metaplex metadata account and bump (`readMetadataAccount`): the factory checks them with one `create_program_address`.
 * The `metadataEth` pair is the fallback: the default is `buildDirectPlan`'s direct call, and once it has run the pair's execute reverts `AlreadySet`.
 */
export function buildSafePlan(cfg: AssetBookConfig, arts: AssetBookArtifacts, out: AssetBookOutput, metadata: { account: Hex; bump: number }): SafeStep[] {
  const timelock = out.timelock as Address;
  const factory = out.factory as Address;
  const adapter = (out.ethPrepare as { adapter: Address }).adapter;
  const ops = [
    { name: "finishEth", data: encodeFunctionData({ abi: arts.factory.abi, functionName: "finishEth", args: [adapter] }), predecessor: ZERO32 },
    { name: "metadataEth", data: encodeFunctionData({ abi: arts.factory.abi, functionName: "metadataEth", args: [metadata.account, metadata.bump] }), predecessor: undefined as Hex | undefined },
  ];
  const steps: SafeStep[] = [];
  let previous: Hex = ZERO32;
  const built = ops.map((op) => {
    const salt = keccak256(toHex(`solgate-assetbook:${op.name}:${adapter.toLowerCase()}`));
    const predecessor = op.predecessor ?? previous;
    const id = operationId(factory, op.data, predecessor, salt);
    previous = id;
    return { ...op, salt, predecessor, id };
  });
  for (const op of built) {
    const data = encodeFunctionData({ abi: arts.timelock.abi, functionName: "schedule", args: [factory, 0n, op.data, op.predecessor, op.salt, BigInt(cfg.timelockDelaySeconds)] });
    steps.push({ name: `schedule:${op.name}`, safe: "admin", to: timelock, data, decoded: `timelock.schedule(factory.${decodedCall(arts.factory.abi, op.data)}, predecessor ${op.predecessor === ZERO32 ? "none" : op.predecessor}, delay ${cfg.timelockDelaySeconds} s)`, operation: { id: op.id, target: factory, data: op.data, predecessor: op.predecessor, salt: op.salt } });
  }
  for (const op of built) {
    const data = encodeFunctionData({ abi: arts.timelock.abi, functionName: "execute", args: [factory, 0n, op.data, op.predecessor, op.salt] });
    steps.push({ name: `execute:${op.name}`, safe: "admin", to: timelock, data, decoded: `timelock.execute(factory.${decodedCall(arts.factory.abi, op.data)}), once the delay has passed`, operation: { id: op.id, target: factory, data: op.data, predecessor: op.predecessor, salt: op.salt } });
  }
  return steps;
}

/** The ETH adapter's `metadataEth(account, bump)` as a direct call: open to anyone once the adapter is canonical, so no schedule and no wait. */
export function buildDirectPlan(arts: AssetBookArtifacts, out: AssetBookOutput, metadata: { account: Hex; bump: number }): DirectStep[] {
  const data = encodeFunctionData({ abi: arts.factory.abi, functionName: "metadataEth", args: [metadata.account, metadata.bump] });
  return [directMetadataStep(arts, out.factory as Address, "metadataEth", data)];
}

export interface AdapterValues {
  name: string;
  symbol: string;
  originDecimals: number;
  splDecimals: number;
}

/** What a prepared adapter must read back: its values, a mint that exists with `splDecimals`, authorised to the adapter's PDA, no supply and no freeze authority. */
export async function readAdapter(
  pub: Pub, out: AssetBookOutput, arts: AssetBookArtifacts, adapter: Address, want: AdapterValues, label: string, finishCall: string, finished = false,
): Promise<Row[]> {
  const rows: Row[] = [];
  const add = (check: string, got: unknown, wantValue: unknown) => rows.push({ check, got: String(got), want: String(wantValue), ok: String(got).toLowerCase() === String(wantValue).toLowerCase() });
  const a = <T>(fn: string) => pub.readContract({ address: adapter, abi: adapterAbi, functionName: fn as never }) as Promise<T>;
  add(`the ${label} adapter's name`, await a<string>("name"), want.name);
  add(`the ${label} adapter's symbol`, await a<string>("symbol"), want.symbol);
  add(`the ${label} adapter's decimals`, await a<number>("decimals"), want.originDecimals);
  add(`the ${label} adapter's SPL decimals`, await a<number>("splDecimals"), want.splDecimals);
  add(`the ${label} adapter's factory is this deploy's factory`, await a<Address>("factory"), out.factory as Address);
  const wrapper = await a<Address>("wrapper");
  if (finished) add(`the ${label} adapter has its wrapper (${finishCall} ran)`, !same(wrapper, ZERO), true);
  else add(`the ${label} adapter has no wrapper yet (prepare binds nothing)`, wrapper, ZERO);
  const mint = await a<Hex>("mintId");
  add(`the ${label} adapter's mint exists`, await a<boolean>("mintCreated"), true);
  const [info] = (await pub.readContract({ address: out.mintReader as Address, abi: arts.mintReader.abi, functionName: "inspect", args: [mint] })) as [{ decimals: number; supply: bigint; freezeAuthority: Hex; mintAuthority: Hex }];
  add(`the mint has ${want.splDecimals} decimals`, info.decimals, want.splDecimals);
  add("the mint's supply is 0", info.supply, 0n);
  add("the mint has no freeze authority", info.freezeAuthority, ZERO32);
  const pda = (await pub.readContract({ address: HELPER, abi: helperAbi, functionName: "pda", args: [adapter] })) as Hex;
  add("the mint's authority is the adapter's PDA", info.mintAuthority, pda);
  return rows;
}

/** What the ETH adapter must read back after `prepare`. */
export const readEthAdapter = (pub: Pub, out: AssetBookOutput, arts: AssetBookArtifacts, adapter: Address, finished = false): Promise<Row[]> =>
  readAdapter(pub, out, arts, adapter, ETH_ADAPTER, "ETH", "finishEth", finished);

/**
 * Runs the next step: a dry run prints it, `send` sends it (and only it), then reads its effect back. Returns what happened. After the last step the
 * Admin Safe's plan is written to the output file. A creation on a Rome chain takes no --gas-limit (the same rule as foreign.ts): refused before anything
 * is sent when a creation is the next step. Rome is asked of the node, and an undecided chain counts as Rome.
 */
export async function runAssetBook(pub: Pub, wallet: Wallet | undefined, cfg: AssetBookConfig, arts: AssetBookArtifacts, o: AssetBookOptions, run: RunOptions): Promise<RunResult> {
  requireNonceForSend(run.send, run.expectNonce);
  if (run.send) {
    if (!wallet) throw new Error("--send needs the deployer's key");
    if (!same(cfg.deployer, wallet.account.address)) throw new Error("the key in the env file is not the deployer in the config: nothing is sent");
  }
  const facts = await preflight(pub, cfg, o);
  const chainId = await pub.getChainId();
  const out = freshOutput(chainId, cfg, o);
  if (facts.predecessor) {
    // A successor keeps the predecessor's timelock and MintReader: they are put in the file, so the steps that deploy them and set up the timelock find nothing to do.
    if ((out.timelock && !same(out.timelock, facts.predecessor.timelock)) || (out.mintReader && !same(out.mintReader, facts.predecessor.mintReader))) {
      throw new Error(`${o.outPath ?? "the output file"} holds a timelock or MintReader that is not the predecessor's; use a new --out`);
    }
    out.predecessor = cfg.predecessor as Address;
    out.timelock = facts.predecessor.timelock;
    out.mintReader = facts.predecessor.mintReader;
  }
  const step = await nextStep(pub, cfg, arts, out, o, facts);
  if (!step) {
    // Nothing left for the deployer: the Admin Safe's turn. The plan names the ETH adapter, so it is written only for an adapter that reads back as `prepare` should make it
    // (once the Safe has finished it, supply and a wrapper are the bridge's to have: nothing to check then).
    const adapter = out.ethPrepare?.adapter;
    if (!adapter) throw new Error("no ETH adapter is recorded in the output file: nothing to plan");
    const done = (await pub.readContract({ address: out.factory as Address, abi: arts.factory.abi, functionName: "finished", args: [adapter] })) as boolean;
    if (!done) {
      const rows = await readEthAdapter(pub, out, arts, adapter);
      o.log(rows.map((x) => `${x.ok ? "ok  " : "FAIL"} ${x.check}: ${x.got}${x.ok ? "" : ` (want ${x.want})`}`).join("\n"));
      if (rows.some((x) => !x.ok)) {
        persistOut(out, o);
        throw new Error(`the prepared ETH adapter ${adapter} does not read back as it should: no Admin Safe plan is written for it. Look at the rows above; to replace it, delete ethPrepare from the output file and run again`);
      }
    }
    const mint = (await pub.readContract({ address: adapter, abi: adapterAbi, functionName: "mintId" })) as Hex;
    const metadata = await readMetadataAccount(pub, mint);
    out.safePlan = buildSafePlan(cfg, arts, out, metadata);
    out.directPlan = buildDirectPlan(arts, out, metadata);
    persistOut(out, o);
    o.log("nothing left to send from the deployer. The Admin Safe's transactions are in the output file (safePlan):");
    for (const s of out.safePlan) o.log(`  ${s.name}: to ${s.to}: ${s.decoded}`);
    o.log("the name (metadataEth) is open to any funded key once the Safe's execute:finishEth is done (directPlan); the Safe's schedule and execute of it are the fallback:");
    for (const s of out.directPlan) o.log(`  ${s.name}: to ${s.to}: ${s.decoded}`);
    warnEmptyUriBase(cfg, o.log);
    return { sent: false, safePlan: out.safePlan, directPlan: out.directPlan };
  }
  persistOut(out, o); // a plan: the book's predicted factory and the ETH salt are kept before any send, never a send
  const nonce = await pub.getTransactionCount({ address: cfg.deployer });
  const gasPrice = await pub.getGasPrice().catch(() => 0n);
  const balance = await pub.getBalance({ address: cfg.deployer });
  o.log(`next step: ${step.name}`);
  o.log(`  ${step.decoded}`);
  o.log(`  deployer ${cfg.deployer}: transaction count (nonce) ${nonce}, balance ${balance} wei`);
  const target = step.kind === "create" ? undefined : step.to;
  const estimate = await pub.estimateGas({ account: cfg.deployer, ...(target ? { to: target } : {}), data: step.data }).then((g) => g, () => undefined);
  if (estimate !== undefined) o.log(`  estimated gas ${estimate}${gasPrice > 0n ? `, about ${estimate * gasPrice} wei at gas price ${gasPrice}` : ""}`);
  else o.log("  estimated gas: unavailable (the node refused the estimate): a send will be refused");
  if (estimate === undefined && step.name === "ethPrepare" && out.ethPrepare && !out.ethPrepare.txHash) {
    // A salt whose call the node will not run (a mint address that already holds lamports) is dropped: the next run draws a fresh one, never the same.
    delete out.ethPrepare;
    persistOut(out, o);
    o.log("  the ETH salt is dropped: the next run draws a fresh one");
  }
  if (step.kind === "create" && o.gasLimit !== undefined) refuseGasLimitForRomeCreation(step.name, chainId, o.gasLimit, await treatAsRome(pub));
  const enough = estimate !== undefined && (gasPrice === 0n || balance >= estimate * gasPrice);
  if (estimate !== undefined && !enough) o.log(`  NOT ENOUGH: the deployer's balance does not cover the estimate`);
  if (!run.send) {
    o.log(`dry run: nothing sent. To send this step, add --send --expect-nonce ${nonce}.`);
    return { step, sent: false };
  }
  if (estimate === undefined) throw new Error(`the node refused the gas estimate: nothing is sent (${step.name})`);
  if (!enough) throw new Error("the deployer's balance does not cover the estimated gas: nothing is sent");
  if (run.expectNonce !== BigInt(nonce)) throw new Error(`the deployer's nonce is ${nonce}, --expect-nonce is ${run.expectNonce}: the deployer moved since the dry run was read. Run the dry run again; nothing is sent`);
  if (step.name === "factory" && out.factoryNonce !== nonce) {
    throw new Error(`the factory must be sent with nonce ${String(out.factoryNonce)} (the address the book lists), but the deployer's next nonce is ${nonce}: another transaction was sent in between. Deploy again with a new --out`);
  }
  const opts = async () => ({
    ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }),
    ...(o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {}),
  });
  const w = wallet as Wallet;
  const hash = step.kind === "create"
    ? await w.sendTransaction({ data: step.data, ...(await opts()) } as never)
    : await w.sendTransaction({ to: step.to as Address, data: step.data, ...(await opts()) } as never);
  // "latest" only: the Rome proxy rejects the finalized and safe tags.
  // The hash is kept before the wait: a run that loses the receipt reads it from the file and never sends a second ETH prepare.
  if (step.name === "ethPrepare" && out.ethPrepare) {
    out.ethPrepare.txHash = hash;
    persistOut(out, o);
  }
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
  if (r.status !== "success") {
    if (step.name === "ethPrepare") {
      // A revert made its salt public: the next run draws a fresh one.
      delete out.ethPrepare;
      persistOut(out, o);
    }
    throw new Error(`${step.name} reverted in ${hash}`);
  }
  out.txs[step.name] = hash;
  out.gasUsed[step.name] = r.gasUsed.toString();
  o.log(`sent ${step.name}: ${hash}, gas used ${r.gasUsed}`);
  // Read the effect back before saying done.
  const addr = r.contractAddress ?? undefined;
  if (step.name === "mintReader" || step.name === "timelock" || step.name === "book" || step.name === "factory") {
    if (!addr) throw new Error(`${step.name}: no contract address in the receipt`);
    if (step.name === "factory" && !same(addr, out.factory as Address)) throw new Error(`the factory is at ${addr}, not at ${String(out.factory)} where the book lists its writer; stopping`);
    out[step.name] = addr;
    const deadline = Date.now() + (o.waitMs ?? 120_000);
    while (!hasCode(await pub.getCode({ address: addr }))) {
      if (Date.now() > deadline) throw new Error(`${step.name}: sent, but its code did not show on the read-back in time; run again to resume`);
      await sleep(o.pollMs ?? 3_000);
    }
  } else if (step.name === "ethPrepare") {
    const prepared = r.logs.find((l) => same(l.address, out.factory as Address) && l.topics[0] === keccak256(toHex("Prepared(address,address)")));
    if (!prepared?.topics[1]) throw new Error("ethPrepare: the receipt has no Prepared event of the factory");
    const adapter = getAddress(`0x${prepared.topics[1].slice(26)}`);
    (out.ethPrepare as { salt: Hex; adapter?: Address }).adapter = adapter;
    const rows = await readEthAdapter(pub, out, arts, adapter);
    o.log(rows.map((x) => `${x.ok ? "ok  " : "FAIL"} ${x.check}: ${x.got}${x.ok ? "" : ` (want ${x.want})`}`).join("\n"));
    if (rows.some((x) => !x.ok)) {
      persistOut(out, o);
      throw new Error("the prepared ETH adapter does not read back as it should: look at the rows above; to replace it, delete ethPrepare from the output file and run again (no Admin Safe plan is written for it)");
    }
  } else {
    const after = await nextStep(pub, cfg, arts, out, o, facts);
    if (after?.name === step.name) throw new Error(`${step.name}: sent, but its effect did not show on the read-back; run again to resume`);
  }
  persistOut(out, o);
  return { step, sent: true };
}

// ----- the timelock's role holders, replayed from its creation -----
//
// `hasRole` answers only for the accounts a verify names, so a stray proposer or executor that nobody thought to ask about would pass. The replay reads the
// timelock's own `RoleGranted` and `RoleRevoked` events from the block that created it (the constructor's grants are in that block), folds them in order into the live
// holder set of every role, and checks that set against the exact expected one. It is only as complete as the chain's log index: a transaction the index misses
// (a CPI-issued Rome transaction) is invisible to it, and `hasRole` of every account the replay saw is read back as the cross-check.

const roleEventsAbi = parseAbi([
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleAdminChanged(bytes32 indexed role, bytes32 indexed previousAdminRole, bytes32 indexed newAdminRole)",
]);

export interface RoleLog {
  blockNumber: bigint;
  logIndex: number;
  eventName: "RoleGranted" | "RoleRevoked" | "RoleAdminChanged";
  args: { role?: Hex; account?: Address; previousAdminRole?: Hex; newAdminRole?: Hex };
}

export interface ChainLog {
  blockNumber: bigint;
  logIndex: number;
  eventName: string;
  args: Record<string, unknown>;
}

/** The events of `address` from `from` to `to`, both inclusive, in windows of `window` blocks; a window the node refuses is halved and tried again. */
export async function scanLogs(pub: Pub, address: Address, events: Abi, from: bigint, to: bigint, window: bigint, what: string): Promise<ChainLog[]> {
  const found: ChainLog[] = [];
  let size = window < 1n ? 1n : window;
  let start = from;
  while (start <= to) {
    const end = start + size - 1n < to ? start + size - 1n : to;
    try {
      const logs = (await pub.getLogs({ address, events, fromBlock: start, toBlock: end } as never)) as unknown as ChainLog[];
      for (const l of logs) found.push({ blockNumber: l.blockNumber, logIndex: l.logIndex, eventName: l.eventName, args: l.args });
      start = end + 1n;
    } catch (e) {
      if (size <= 1n) throw new Error(`the node refused ${what} for block ${start} even alone: ${(e as Error).message.split("\n")[0] ?? "no reason"}`, { cause: e });
      size = size / 2n;
    }
  }
  return found;
}

/** The timelock's role events from `from` to `to` (see `scanLogs`). */
export async function scanRoleLogs(pub: Pub, timelock: Address, from: bigint, to: bigint, window: bigint): Promise<RoleLog[]> {
  return (await scanLogs(pub, timelock, roleEventsAbi as Abi, from, to, window, "the timelock's role logs")) as unknown as RoleLog[];
}

export interface RoleReplay {
  /** The live holders of each role (lowercase role id to lowercase accounts) after folding every event in (block, logIndex) order. */
  holders: Map<string, Set<string>>;
  /** Every (role, account) pair any event named. */
  seen: Map<string, Set<string>>;
  /** Every `RoleAdminChanged`: OpenZeppelin 5.1's timelock never emits it, so a single one means the replay cannot be trusted. */
  adminChanged: RoleLog[];
}

/** Folds the role events, ordered by (block, logIndex), into the live holder set. */
export function foldRoleLogs(logs: RoleLog[]): RoleReplay {
  const ordered = [...logs].sort((x, y) => (x.blockNumber === y.blockNumber ? x.logIndex - y.logIndex : x.blockNumber < y.blockNumber ? -1 : 1));
  const holders = new Map<string, Set<string>>();
  const seen = new Map<string, Set<string>>();
  const adminChanged: RoleLog[] = [];
  const set = (m: Map<string, Set<string>>, role: string) => {
    let v = m.get(role);
    if (!v) m.set(role, (v = new Set()));
    return v;
  };
  for (const l of ordered) {
    if (l.eventName === "RoleAdminChanged") {
      adminChanged.push(l);
      continue;
    }
    const role = (l.args.role ?? ZERO32).toLowerCase();
    const account = (l.args.account ?? ZERO).toLowerCase();
    set(seen, role).add(account);
    if (l.eventName === "RoleGranted") set(holders, role).add(account);
    else set(holders, role).delete(account);
  }
  return { holders, seen, adminChanged };
}

export interface TimelockReplay extends RoleReplay {
  fromBlock: bigint;
  toBlock: bigint;
  /** Accounts whose `hasRole` disagrees with the replay. */
  mismatches: string[];
}

/**
 * The block of the transaction that created `address`. The transaction must be the contract's own (its receipt's `contractAddress`) and must have succeeded, else this
 * throws: a wrong or missing one is an error, never a pass.
 */
export async function creationBlockOf(pub: Pub, creationTx: Hex, address: Address, what: string): Promise<bigint> {
  let receipt: { contractAddress?: Address | null | undefined; blockNumber: bigint; status?: string | undefined };
  try {
    receipt = await pub.getTransactionReceipt({ hash: creationTx });
  } catch (e) {
    throw new Error(`the ${what}'s creation transaction ${creationTx} cannot be read: ${(e as Error).message.split("\n")[0] ?? "no reason"}`, { cause: e });
  }
  if (!receipt.contractAddress || !same(receipt.contractAddress, address)) {
    throw new Error(`the creation transaction ${creationTx} did not create the ${what} ${address} (it created ${receipt.contractAddress ?? "no contract"})`);
  }
  if (receipt.status !== undefined && receipt.status !== "success") throw new Error(`the creation transaction ${creationTx} did not succeed`);
  return receipt.blockNumber;
}

/**
 * The block the bridge's own mapping events are scanned from, checked rather than trusted: a `bridgeDeploymentBlock` later than the bridge's real creation silently drops every earlier mapping.
 * With `bridgeCreationTx` the block comes from the creation receipt (its `contractAddress` must be the bridge), and a configured block later than it is refused. Without it the bridge must have NO code at
 * `bridgeDeploymentBlock - 1`, read where the node serves old state; a node that cannot answer is an error too (never a pass), and the message names `bridgeCreationTx` as the way out. Throws on anything else.
 */
export async function bridgeScanStart(pub: Pub, bridge: Address, cfg: { bridgeDeploymentBlock?: number | undefined; bridgeCreationTx?: Hex | undefined }): Promise<{ block: bigint; how: string }> {
  if (cfg.bridgeCreationTx) {
    const created = await creationBlockOf(pub, cfg.bridgeCreationTx, bridge, "bridge");
    if (cfg.bridgeDeploymentBlock === undefined) return { block: created, how: `the bridge's creation block ${created}, from its creation receipt` };
    if (BigInt(cfg.bridgeDeploymentBlock) > created) throw new Error(`bridgeDeploymentBlock ${cfg.bridgeDeploymentBlock} is later than the bridge's creation block ${created}: the mappings before it would be dropped`);
    return { block: BigInt(cfg.bridgeDeploymentBlock), how: `bridgeDeploymentBlock ${cfg.bridgeDeploymentBlock}, not later than the bridge's creation block ${created} (its creation receipt)` };
  }
  if (cfg.bridgeDeploymentBlock === undefined) throw new Error("the config has no bridgeDeploymentBlock: the bridge's own mapping events cannot be read, so the origin list would only be as complete as the books' Mapped events");
  const at = BigInt(cfg.bridgeDeploymentBlock);
  if (at === 0n) return { block: 0n, how: "bridgeDeploymentBlock 0, nothing is before it" };
  let early: boolean;
  try {
    early = hasCode(await pub.getCode({ address: bridge, blockNumber: at - 1n }));
  } catch (e) {
    throw new Error(`bridgeDeploymentBlock ${at} cannot be checked: the node does not serve the bridge's code at block ${at - 1n} (${(e as Error).message.split("\n")[0] ?? "no reason"}); name the bridge's creation transaction in bridgeCreationTx`, { cause: e });
  }
  if (early) throw new Error(`bridgeDeploymentBlock ${at} is later than the bridge's deployment: the bridge already has code at block ${at - 1n}, so the mappings before block ${at} would be dropped`);
  return { block: at, how: `bridgeDeploymentBlock ${at}, the bridge has no code at block ${at - 1n}` };
}

/** What the replay holds the timelock's code against: the pinned artifact's runtime, and for a first book the exact creation input the deploy sends. */
export interface TimelockCodeProof {
  /** The pinned TimelockController artifact's `deployedBytecode`: the code at the timelock's address must be exactly this. */
  runtime: Hex;
  /** The creation transaction's input must equal this (`encodeDeployData(artifact, args)`). Set for a first book, whose run deployed the timelock with known arguments; a successor book keeps its predecessor's timelock, so only the runtime is held. */
  creationInput?: Hex;
  /** For a SUCCESSOR book (the timelock was deployed by an earlier run, with arguments this config does not know): the creation transaction's input must START WITH this, the artifact's creation bytecode; the arguments are free. The genuine constructor emits an event for every grant, so the replay sees them; creation code that wrote a role straight into storage would not start with these bytes. */
  creationPrefix?: Hex;
}

/**
 * Replays the timelock's roles from its creation transaction. The creation transaction must be the timelock's own (its receipt's `contractAddress`), else this throws: a wrong
 * or missing one is an error, never a pass. So is a timelock that is not the pinned TimelockController: its code must equal the artifact's runtime, and for a first
 * book the creation transaction's input must equal the deploy data the run sends: a compromised deployer's look-alike that emits the expected events and answers `hasRole`
 * as expected would otherwise pass. The scan ends at a head read first; `hasRole` is then read for every pair the replay saw; the tail up to the new head is scanned last.
 */
export async function replayTimelockRoles(
  pub: Pub, timelock: Address, creationTx: Hex | undefined, hasRole: (role: Hex, account: Address) => Promise<boolean>, proof: TimelockCodeProof, window: bigint = 5_000n,
): Promise<TimelockReplay> {
  if (!creationTx) throw new Error("no creation transaction of the timelock is recorded: a first book's output file has txs.timelock, a successor book's config needs timelockCreationTx");
  const fromBlock = await creationBlockOf(pub, creationTx, timelock, "timelock");
  const code = await pub.getCode({ address: timelock });
  if (!hasCode(code) || (code as string).toLowerCase() !== proof.runtime.toLowerCase()) {
    const got = hasCode(code) ? ((code as string).length - 2) / 2 : 0;
    const want = (proof.runtime.length - 2) / 2;
    throw new Error(`the code at the timelock ${timelock} is not the pinned TimelockController's runtime (${got === 0 ? "no code" : got === want ? `${got} bytes, the same length but other bytes` : `${got} bytes, the artifact's is ${want}`})`);
  }
  if (proof.creationInput !== undefined) {
    const tx = await pub.getTransaction({ hash: creationTx });
    if (tx.input.toLowerCase() !== proof.creationInput.toLowerCase()) {
      throw new Error(`the timelock's creation transaction ${creationTx} did not carry the pinned TimelockController's creation code and this config's arguments (its input is ${(tx.input.length - 2) / 2} bytes, not ${(proof.creationInput.length - 2) / 2})`);
    }
  } else if (proof.creationPrefix !== undefined) {
    const tx = await pub.getTransaction({ hash: creationTx });
    if (!tx.input.toLowerCase().startsWith(proof.creationPrefix.toLowerCase())) {
      throw new Error(`the timelock's creation transaction ${creationTx} did not start with the pinned TimelockController's creation code (${(proof.creationPrefix.length - 2) / 2} bytes): its input is ${(tx.input.length - 2) / 2} bytes of other code`);
    }
  }
  const head = await pub.getBlockNumber();
  if (head < fromBlock) throw new Error(`the node's head ${head} is before the timelock's creation block ${fromBlock}`);
  const logs = await scanRoleLogs(pub, timelock, fromBlock, head, window);
  let replay = foldRoleLogs(logs);
  const mismatches: string[] = [];
  const checked = new Set<string>();
  const crossCheck = async (r: RoleReplay, pairs: Map<string, Set<string>>) => {
    for (const [role, accounts] of pairs) {
      for (const account of accounts) {
        const key = `${role}/${account}`;
        if (checked.has(key)) continue;
        checked.add(key);
        const live = await hasRole(role as Hex, account as Address);
        const replayed = r.holders.get(role)?.has(account) ?? false;
        if (live !== replayed) mismatches.push(`hasRole(${role}, ${account}) is ${live}, the replayed events say ${replayed}`);
      }
    }
  };
  await crossCheck(replay, replay.seen);
  // The tail: whatever happened while the reads above ran.
  const newHead = await pub.getBlockNumber();
  let toBlock = head;
  if (newHead > head) {
    const tail = await scanRoleLogs(pub, timelock, head + 1n, newHead, window);
    toBlock = newHead;
    if (tail.length > 0) {
      logs.push(...tail);
      replay = foldRoleLogs(logs);
      await crossCheck(replay, foldRoleLogs(tail).seen);
    }
  }
  return { ...replay, fromBlock, toBlock, mismatches };
}

export interface ExpectedRole {
  role: Hex;
  label: string;
  holders: { name: string; account: Address }[];
}

/** One summary row per expected role, and one FAIL row per extra holder (naming the role and the account), per missing holder and per unexpected role id. */
export function timelockHolderRows(replay: RoleReplay, expected: ExpectedRole[]): Row[] {
  const rows: Row[] = [];
  const names = new Map<string, string>();
  for (const e of expected) names.set(e.role.toLowerCase(), e.label);
  const label = (role: string) => names.get(role) ?? `unknown role ${role}`;
  const describe = (account: string) => (account === ZERO ? "address(0)" : account);
  for (const e of expected) {
    const live = replay.holders.get(e.role.toLowerCase()) ?? new Set<string>();
    const want = new Set(e.holders.map((h) => h.account.toLowerCase()));
    for (const account of live) {
      if (!want.has(account)) rows.push({ check: `timelock ${e.label}: ${describe(account)} holds it and is not expected to (replayed from the creation block)`, got: "a holder", want: "none", ok: false });
    }
    for (const h of e.holders) {
      if (!live.has(h.account.toLowerCase())) rows.push({ check: `timelock ${e.label}: ${h.name} ${h.account} does not hold it (replayed from the creation block)`, got: "no holder", want: h.name, ok: false });
    }
    const exact = live.size === want.size && [...live].every((a) => want.has(a));
    rows.push({
      check: `timelock ${e.label}: its holders, replayed from the creation block, are exactly ${e.holders.map((h) => h.name).join(" and ")}`,
      got: [...live].sort().join(",") || "none", want: [...want].sort().join(","), ok: exact,
    });
  }
  for (const [role, live] of replay.holders) {
    if (names.has(role)) continue;
    for (const account of live) rows.push({ check: `timelock ${label(role)}: ${describe(account)} holds a role that is not expected to have a holder (replayed from the creation block)`, got: "a holder", want: "none", ok: false });
  }
  for (const l of replay.adminChanged) {
    rows.push({ check: `timelock: RoleAdminChanged for ${label((l.args.role ?? ZERO32).toLowerCase())} in block ${l.blockNumber} (OpenZeppelin 5.1's timelock never emits it)`, got: "emitted", want: "never", ok: false });
  }
  return rows;
}

// ----- the book's writers, and the adapters the bridge calls canonical (the handover rule) -----
//
// The per-token stop lives in each adapter's immutable `book`. A book handover moves the bridge-manager role to a successor book, and an adapter bound to the old book
// would then ignore the successor's refusals. THE HANDOVER RULE (an order that can be followed): freeze the bridge (the emergency state), move the manager role to the
// successor (the old book's `setBridgeManager`, through the timelock), cut over every canonical adapter and the WETH slot (the successor can do it only now: the bridge
// accepts a remap only from its manager), run this verifier with `--role-moved`, every row green, and only then unfreeze. A canonical adapter is any bridge mapping of any
// origin the bridge ever mapped, so the origins come from the bridge's OWN events (`SetSovereignTokenAddress` and `NewWrappedToken`, from `bridgeDeploymentBlock` in the
// config) in union with the books' `Mapped` events, and each is then read live off the bridge (`tokenInfoToWrappedToken`) and probed. A mapping that is still a pre-v5
// adapter (it has `mintId` and no `book`), one that answers another book, and a WETH slot that does not answer `book` are all FAIL rows. The rows read FAIL on a
// successor until the cutover is done: that is the point of the gate.

const bookEventsAbi = parseAbi([
  "event Mapped(uint32 indexed originNetwork, address indexed originToken, address adapter, address previous, bool cutover)",
  "event WriterSet(address indexed factory, bool allowed)",
]);
const adapterBookAbi = parseAbi(["function book() view returns (address)", "function mintId() view returns (bytes32)"]);
const bridgeMappingAbi = parseAbi([
  "function tokenInfoToWrappedToken(bytes32 key) view returns (address)", "function WETHToken() view returns (address)",
  "function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) view returns (address)",
]);
/** The bridge's own events of a mapping: a remap by its manager, and the default wrapper it deploys for a first claim. Neither is indexed. */
const bridgeOriginEventsAbi = parseAbi([
  "event SetSovereignTokenAddress(uint32 originNetwork, address originTokenAddress, address sovereignTokenAddress, bool isNotMintable)",
  "event NewWrappedToken(uint32 originNetwork, address originTokenAddress, address wrappedTokenAddress, bytes metadata)",
]);

/** The key a bridge and a book record an origin under: `keccak256(abi.encodePacked(originNetwork, originToken))`. */
export const originKeyOf = (network: number, asset: Address): Hex => keccak256(encodePacked(["uint32", "address"], [network, asset]));

/** Every factory a `WriterSet` event named, from `fromBlock` (the book's creation: the constructor's writers are in it) to the head, lowercase. The live `isWriter` of each is what counts. */
export async function writersEverNamed(pub: Pub, book: Address, fromBlock: bigint, window: bigint): Promise<{ factories: Set<string>; toBlock: bigint }> {
  const head = await pub.getBlockNumber();
  const logs = fromBlock <= head ? await scanLogs(pub, book, bookEventsAbi as Abi, fromBlock, head, window, "the book's writer logs") : [];
  const factories = new Set<string>();
  for (const l of logs) if (l.eventName === "WriterSet") factories.add(String(l.args["factory"]).toLowerCase());
  return { factories, toBlock: head };
}

/** One summary row, and one FAIL row per factory other than the configured one that is a writer now. Only a factory a `WriterSet` named can be one: writers are set nowhere else. */
export async function writerRows(factories: Set<string>, expected: Address, isWriter: (a: Address) => Promise<boolean>, range: string): Promise<Row[]> {
  const rows: Row[] = [];
  let extra = 0;
  for (const f of [...factories].sort()) {
    if (same(f, expected)) continue;
    if (await isWriter(f as Address)) {
      extra++;
      rows.push({ check: `book writers: ${f} is a writer and is not the configured factory (replayed from the book's creation block)`, got: "a writer", want: "none", ok: false });
    }
  }
  rows.push({ check: `book writers: no factory other than the configured one is a writer (WriterSet replayed ${range})`, got: extra === 0 ? "none" : `${extra} extra`, want: "none", ok: extra === 0 });
  return rows;
}

/**
 * The origins named by `Mapped` (a book's) and by the bridge's own `SetSovereignTokenAddress` and `NewWrappedToken`, in the order first seen: unique by key. The bridge keeps
 * no list of its mappings, and a token mapped before any book held the role has no `Mapped` event, so the bridge's events are what make the list complete.
 */
export function mappedOrigins(logs: ChainLog[]): { network: number; asset: Address; key: Hex }[] {
  const seen = new Map<string, { network: number; asset: Address; key: Hex }>();
  for (const l of logs) {
    let network: number;
    let asset: Address;
    if (l.eventName === "Mapped") {
      network = Number(l.args["originNetwork"]);
      asset = String(l.args["originToken"]) as Address;
    } else if (l.eventName === "SetSovereignTokenAddress" || l.eventName === "NewWrappedToken") {
      network = Number(l.args["originNetwork"]);
      asset = String(l.args["originTokenAddress"]) as Address;
    } else continue;
    const key = originKeyOf(network, asset);
    if (!seen.has(key)) seen.set(key, { network, asset, key });
  }
  return [...seen.values()];
}

/**
 * A read of a view function that may be missing: its answer, or `undefined` when the call reverted or returned nothing (the contract has no such function, or no code). Any other
 * error (a node that did not answer) is thrown: a read that failed is not an answer of "missing", which would let a transport error read as a pass.
 */
export async function readIfAnswered<T>(pub: Pub, address: Address, abi: Abi, functionName: string, args: unknown[] = []): Promise<T | undefined> {
  try {
    return (await pub.readContract({ address, abi, functionName, args })) as T;
  } catch (e) {
    if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError) !== null) return undefined;
    throw e;
  }
}

export interface AdapterProbe {
  label: string;
  adapter: Address;
  /** The mapped address has code. */
  hasCode: boolean;
  /** What `book` answered, or undefined when it did not answer (a pre-v5 adapter, or not an adapter). */
  book: Address | undefined;
  /** Whether `mintId` answered: an SPL adapter of some version. With no `book` it is a pre-v5 adapter. */
  isSplAdapter: boolean;
  /** The mapping is the bridge's own default wrapper for this origin (`computeTokenProxyAddress`): not an adapter, nothing for a book to stop. Never true for the WETH slot. */
  isBridgeDefault: boolean;
  /** The bridge's WETH slot (not an origin's mapping). */
  weth?: boolean;
}

/**
 * One row per canonical adapter: `book` must be the verified book. FAIL rows: no code at the mapped address; a pre-v5 adapter (`mintId` answers, no `book`: "pre-v5
 * adapter still canonical"); an adapter of another book; a WETH slot that does not answer `book`, with no exception for a first book (the ETH adapter is cut over by `finishEth`,
 * which runs once the book holds the role); and a contract that is none of these (not a v5 adapter, and not the bridge's own default wrapper for the origin). The bridge's own
 * default wrapper of an origin nobody set up is no adapter and reads ok.
 */
export function canonicalAdapterRows(probes: AdapterProbe[], book: Address, range: string, openPath?: OpenPathExpectation): Row[] {
  const rows: Row[] = [];
  const order = "after the role has moved to this book and before the unfreeze";
  let legacyOpenPath = 0;
  for (const p of probes) {
    const name = `canonical adapter ${p.label} ${p.adapter}`;
    if (!p.hasCode) {
      rows.push({ check: `${name}: the mapped address has no code`, got: "no code", want: book, ok: false });
    } else if (openPath && !p.weth && p.book !== undefined && !same(p.book, book) && openPath.predecessors.some((b) => same(b, p.book as Address))) {
      // An adapter made through the open path stays on its own book and exits only: it is counted, and the count is held against the config's expectation below.
      legacyOpenPath++;
      rows.push({ check: `${name}: open-path legacy adapter, still answers the predecessor book ${p.book} (exit-only, counted against expect.openPathLegacy)`, got: p.book, want: p.book, ok: true });
    } else if (p.book !== undefined) {
      rows.push({ check: `${name}: book() is this book${same(p.book, book) ? "" : ` (it answers ${p.book}: cut it over ${order})`}`, got: p.book, want: book, ok: same(p.book, book) });
    } else if (p.isSplAdapter) {
      rows.push({ check: `${name}: pre-v5 adapter still canonical (it answers no book(): cut it over ${order})`, got: "no book()", want: book, ok: false });
    } else if (p.weth) {
      rows.push({ check: `${name}: the WETH slot does not answer book() (it holds no v5 adapter: finish the ETH adapter ${order})`, got: "no book()", want: book, ok: false });
    } else if (p.isBridgeDefault) {
      rows.push({ check: `${name}: the bridge's own default wrapper of this origin (no adapter, nothing for the book to stop)`, got: "default wrapper", want: "default wrapper", ok: true });
    } else {
      rows.push({ check: `${name}: neither a v5 adapter nor the bridge's own default wrapper of this origin (it answers no book() and no mintId())`, got: "unknown contract", want: book, ok: false });
    }
  }
  if (openPath) rows.push({ check: `canonical adapters: ${legacyOpenPath} open-path legacy adapter(s) still answer a predecessor book (expect.openPathLegacy; a different count is a FAIL row)`, got: String(legacyOpenPath), want: String(openPath.expected), ok: legacyOpenPath === openPath.expected });
  rows.push({ check: `canonical adapters: ${probes.length} read (every origin the bridge's own events and the books' Mapped events name, read live off the bridge, and its WETH slot; ${range})`, got: String(probes.length), want: String(probes.length), ok: true });
  return rows;
}

/** What `canonicalAdapterRows` needs to count the open-path legacy adapters: the predecessor books (not this one) and the count the config expects. */
export interface OpenPathExpectation { predecessors: Address[]; expected: number }

// ----- the successor book's inherited state : a book keeps no state across a handover -----

const handoverEventsAbi = parseAbi([
  "event EvmBornMint(bytes32 indexed mint, bytes32 indexed originKey)",
  "event MintRefused(bytes32 indexed mint, string reason, string url)",
  "event OriginRefused(uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, string reason, string url)",
  "event IssuerRouteSet(uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, uint8 evidence, bytes32 evidenceHash)",
  "event LegacyMarked(bytes32 indexed key, address indexed legacy)",
]);

export interface HandoverNames {
  /** Solana mints a refusal or an issuer route named (the book's `mintBlocked`). */
  mints: Set<string>;
  /** EVM-born mints (the book's `evmBornKey`). */
  evmBorn: Set<string>;
  /** Origin keys a refusal or an issuer route named (the book's route). */
  keys: Set<string>;
  /** Tokens marked legacy. */
  legacy: Set<string>;
}

/** What the predecessor books' events name: the state a successor must hold before it takes the role. Lowercase. */
export function handoverNames(logs: ChainLog[]): HandoverNames {
  const n: HandoverNames = { mints: new Set(), evmBorn: new Set(), keys: new Set(), legacy: new Set() };
  const mint = (m: unknown) => {
    if (typeof m === "string" && m.toLowerCase() !== ZERO32) n.mints.add(m.toLowerCase());
  };
  for (const l of logs) {
    if (l.eventName === "MintRefused") mint(l.args["mint"]);
    else if (l.eventName === "EvmBornMint") n.evmBorn.add(String(l.args["mint"]).toLowerCase());
    else if (l.eventName === "LegacyMarked") n.legacy.add(String(l.args["legacy"]).toLowerCase());
    else if (l.eventName === "OriginRefused" || l.eventName === "IssuerRouteSet") {
      mint(l.args["solanaMint"]);
      n.keys.add(originKeyOf(Number(l.args["originNetwork"]), String(l.args["originToken"]) as Address).toLowerCase());
    }
  }
  return n;
}

/** What a book answers about its security state; undefined: it has no such function (an older book), so it holds nothing of that kind. */
export interface BookState {
  mintBlocked(mint: Hex): Promise<boolean | undefined>;
  evmBornKey(mint: Hex): Promise<Hex | undefined>;
  route(key: Hex): Promise<{ kind: number; solanaMint: string } | undefined>;
  isLegacy(legacy: Address): Promise<boolean | undefined>;
}

export function bookState(pub: Pub, book: Address, abi: Abi): BookState {
  const r = <T>(fn: string, args: unknown[]) => readIfAnswered<T>(pub, book, abi, fn, args);
  return {
    mintBlocked: (m) => r<boolean>("mintBlocked", [m]),
    evmBornKey: (m) => r<Hex>("evmBornKey", [m]),
    route: async (k) => {
      const v = await r<{ kind: number; solanaMint: string }>("routeOf", [k]);
      return v === undefined ? undefined : { kind: Number(v.kind), solanaMint: v.solanaMint };
    },
    isLegacy: (t) => r<boolean>("isLegacy", [t]),
  };
}

/**
 * One FAIL row per refusal, issuer route, legacy mark and EVM-born mint that a predecessor book holds now and the successor does not, and one summary row. A successor starts empty
 * (its storage is its own), so each must be entered on the successor (through the timelock or the refuser) before the role moves; an EVM-born mint may be blocked instead, and a legacy form is held once the successor's factory did not make it (it cannot map it). Live state decides: a refusal the predecessor
 * later reopened needs nothing.
 */
export async function handoverRows(
  names: HandoverNames, predecessors: BookState[], successor: BookState, range: string, successorMakes: (adapter: Address) => Promise<boolean>,
): Promise<Row[]> {
  const rows: Row[] = [];
  let held = 0;
  const first = async <T>(read: (b: BookState) => Promise<T | undefined>, has: (v: T) => boolean): Promise<T | undefined> => {
    for (const p of predecessors) {
      const v = await read(p);
      if (v !== undefined && has(v)) return v;
    }
    return undefined;
  };
  const fail = (check: string) => rows.push({ check: `handover: ${check}`, got: "missing", want: "held", ok: false });
  for (const m of [...names.mints].sort()) {
    if (!(await first((b) => b.mintBlocked(m as Hex), Boolean))) continue;
    held++;
    if (!(await successor.mintBlocked(m as Hex))) fail(`the Solana mint ${m} is blocked in a predecessor book and not in this one`);
  }
  for (const m of [...names.evmBorn].sort()) {
    const key = await first((b) => b.evmBornKey(m as Hex), (v) => v.toLowerCase() !== ZERO32);
    if (!key) continue;
    held++;
    // A successor learns an EVM-born mint only from an adapter its own factory makes, so a predecessor's mint is held by blocking it here (`refuseMint`): `record` then refuses it too.
    if ((await successor.evmBornKey(m as Hex))?.toLowerCase() !== key.toLowerCase() && !(await successor.mintBlocked(m as Hex))) {
      fail(`the mint ${m} is EVM-born (origin key ${key}) in a predecessor book and is neither EVM-born nor blocked in this one (block it with refuseMint, or \`record\` could list it as a Solana-native token)`);
    }
  }
  for (const k of [...names.keys].sort()) {
    const route = await first((b) => b.route(k as Hex), (v) => v.kind !== 0);
    if (!route) continue;
    held++;
    const now = await successor.route(k as Hex);
    if (now?.kind !== route.kind || now.solanaMint.toLowerCase() !== route.solanaMint.toLowerCase()) fail(`the origin ${k} has a route of kind ${route.kind} in a predecessor book and not the same in this one`);
  }
  for (const t of [...names.legacy].sort()) {
    if (!(await first((b) => b.isLegacy(t as Address), Boolean))) continue;
    held++;
    // `isLegacy` is written only by `map` for the token the bridge maps at that moment, so a form the successor's factory did not make can never be marked here: it is held once the successor cannot map it.
    if (!(await successor.isLegacy(t as Address)) && (await successorMakes(t as Address))) fail(`the token ${t} is legacy in a predecessor book, and this book's factory made it and has not marked it legacy`);
  }
  const missing = rows.length;
  rows.push({ check: `handover: this book holds the ${held} refusals, issuer routes, legacy marks and EVM-born mints its predecessors hold (${range})`, got: missing === 0 ? "all held" : `${missing} missing`, want: "all held", ok: missing === 0 });
  return rows;
}

/** The books before a successor, newest first: `first`, its `predecessor`, and so on. Only the oldest may answer none (it has no `predecessor`). */
export async function predecessorBooks(pub: Pub, first: Address | undefined): Promise<Address[]> {
  const books: Address[] = [];
  for (let p = first; p;) {
    if (books.length >= 16) throw new Error("the chain of predecessor books is longer than 16 or loops");
    books.push(p);
    const next = await readIfAnswered<Address>(pub, p, predecessorAbi as Abi, "predecessor");
    p = next === undefined || same(next, ZERO) ? undefined : next;
  }
  return books;
}

/** Every canonical adapter of the chain: the origins the bridge's own events (from `scanFrom`) and the books' Mapped events (from `lowest`) name, read live off the bridge, and its WETH slot. Every read is strict. */
export async function readCanonicalAdapters(pub: Pub, cfg: AssetBookConfig, books: Address[], scanFrom: bigint, lowest: bigint, win: bigint): Promise<{ probes: AdapterProbe[]; head: bigint }> {
  const rd = <T>(address: Address, abi: Abi, fn: string, args: unknown[] = []) => pub.readContract({ address, abi, functionName: fn, args }) as Promise<T>;
  const head = await pub.getBlockNumber();
  const logs: ChainLog[] = await scanLogs(pub, cfg.bridge, bridgeOriginEventsAbi as Abi, scanFrom, head, win, "the bridge's mapping logs");
  for (const bk of books) logs.push(...(await scanLogs(pub, bk, bookEventsAbi as Abi, lowest, head, win, "the books' Mapped logs")));
  const probe = async (label: string, adapter: Address, weth: boolean, origin?: { network: number; asset: Address }): Promise<AdapterProbe> => {
    const hasCode_ = hasCode(await pub.getCode({ address: adapter }));
    if (!hasCode_) return { label, adapter, hasCode: false, book: undefined, isSplAdapter: false, isBridgeDefault: false, weth };
    const book_ = await readIfAnswered<Address>(pub, adapter, adapterBookAbi as Abi, "book");
    const isSpl = (await readIfAnswered<Hex>(pub, adapter, adapterBookAbi as Abi, "mintId")) !== undefined;
    const isDefault = !weth && origin !== undefined && same(await rd<Address>(cfg.bridge, bridgeMappingAbi as Abi, "computeTokenProxyAddress", [origin.network, origin.asset]), adapter);
    return { label, adapter, hasCode: true, book: book_, isSplAdapter: isSpl, isBridgeDefault: isDefault, weth };
  };
  const probes: AdapterProbe[] = [];
  for (const origin of mappedOrigins(logs)) {
    const adapter = await rd<Address>(cfg.bridge, bridgeMappingAbi as Abi, "tokenInfoToWrappedToken", [origin.key]);
    if (!same(adapter, ZERO)) probes.push(await probe(`(origin ${origin.network}/${origin.asset})`, adapter, false, origin));
  }
  const weth = await rd<Address>(cfg.bridge, bridgeMappingAbi as Abi, "WETHToken");
  if (!same(weth, ZERO)) probes.push(await probe("(the WETH slot)", weth, true));
  return { probes, head };
}

/** True when the runtime code dispatches on `signature` (a PUSH4 of its selector): the deployed contract carries that function. */
export const codeHasSelector = (code: string | undefined, signature: string): boolean => code !== undefined && code.toLowerCase().includes(`63${toFunctionSelector(signature).slice(2)}`);

/** One verify row: the deployed code of `address` has the function `signature` (the contract is the build that has it). */
async function selectorRow(pub: Pub, address: Address, what: string, signature: string, meaning: string): Promise<Row> {
  const ok = codeHasSelector(await readCode(pub, address), signature);
  return { check: `${what} ${address} has ${signature}: ${meaning}`, got: ok ? "present" : "absent", want: "present", ok };
}

/** The reads `openSetupRows` and the other settings rows make: any contract, any ABI. */
export type ReadContract = <T>(address: Address, abi: Abi, fn: string, args?: unknown[]) => Promise<T>;

/**
 * The factory's open-setup rows (factory v8): `openSetup` against the config's expectation (off unless `expect.openSetup`), `originAttester` against `expect.originAttester`
 * (none unless set), the order of the two (an attester is set whenever open setup is on), and one row per older factory of `expect.olderFactories` (its `openSetup`, off unless
 * its entry says otherwise). A read that fails is a FAIL row; the factory's own `openSetup` is read strictly, as before.
 */
export async function openSetupRows(rd: ReadContract, factory: Address, factoryAbi: Abi, expect: AssetBookConfig["expect"]): Promise<Row[]> {
  const rows: Row[] = [];
  const add = (check: string, got: unknown, want: unknown) => {
    const g = String(got);
    const w = String(want);
    rows.push({ check, got: g, want: w, ok: g.toLowerCase() === w.toLowerCase() });
  };
  const first = (e: unknown) => (e as Error).message.split("\n")[0] ?? "no reason";
  // Open setup ships off (Rubicon day one, and an older factory after the cutover) and is on where the config says so (the Rome test chain after the recut's switch step).
  const expectOpen = expect?.openSetup ?? false;
  const liveOpen = await rd<boolean>(factory, factoryAbi, "openSetup");
  add(expectOpen ? "factory.openSetup() is on (the config's expect.openSetup)" : "factory.openSetup() is off", liveOpen, expectOpen);
  // Factory version 8: the origin attester confirms an open setup's name, symbol and decimals; it is unset at launch (the config's expect.originAttester names the key's address
  // where one is set), and setting it is its own step before openSetup.
  const expectAttester = expect?.originAttester ?? ZERO;
  let liveAttester: Address | undefined;
  try {
    liveAttester = await rd<Address>(factory, factoryAbi, "originAttester");
    add(
      same(expectAttester, ZERO)
        ? "factory.originAttester() is 0 (v8: unset at launch; setOriginAttester comes before setOpenSetup(true), each its own go)"
        : "factory.originAttester() is the config's expect.originAttester (v8: setOriginAttester is the owner's setting, so a change is a config update)",
      liveAttester, expectAttester);
  } catch (e) {
    rows.push({ check: `factory.originAttester() could not be read (this is not factory version 8: ${first(e)})`, got: "not read", want: expectAttester, ok: false });
  }
  // The order of the two switches, read live: an attester is set before open setup is on, so an open setup never runs unconfirmed.
  if (liveAttester !== undefined) {
    rows.push({
      check: "factory: open setup is on only with an origin attester set (setOriginAttester comes before setOpenSetup(true))",
      got: `openSetup ${liveOpen}, attester ${same(liveAttester, ZERO) ? "none" : "set"}`, want: "attester set whenever open setup is on", ok: !liveOpen || !same(liveAttester, ZERO),
    });
  }
  // The factories that came before this one: their open setup is closed by the cutover (each row reads the one factory, so v6 and v7 are named apart).
  for (const [i, older] of (expect?.olderFactories ?? []).entries()) {
    const name = `older factory ${older.label ?? `#${i + 1}`} ${older.address}`;
    const want = older.openSetup ?? false;
    if (same(older.address, factory)) {
      rows.push({ check: `${name}: expect.olderFactories names the live factory`, got: "the live factory", want: "an older factory", ok: false });
      continue;
    }
    try {
      add(`${name}: openSetup() is ${want ? "on" : "off"}`, await rd<boolean>(older.address, olderFactoryAbi as Abi, "openSetup"), want);
    } catch (e) {
      rows.push({ check: `${name}: openSetup() could not be read (${first(e)})`, got: "not read", want: String(want), ok: false });
    }
  }
  return rows;
}

/** One verify row: the reader's runtime code is the pinned MintReader build's, byte for byte (the contract has no constructor and no immutable). */
export function mintReaderBuildRow(liveCode: string | undefined, pinnedRuntime: string): Row {
  const ok = liveCode !== undefined && liveCode.toLowerCase() === pinnedRuntime.toLowerCase();
  return { check: "book.mintReader() runtime code is the pinned MintReader build", got: ok ? "the pinned build" : liveCode === undefined ? "no code" : "other code", want: "the pinned build", ok };
}

/** Read only. Every row must match; the caller exits non-zero otherwise. `expectRole`: the cutover has moved the bridge-manager role to the book. */
export async function verifyAssetBook(pub: Pub, cfg: AssetBookConfig, out: AssetBookOutput, arts: AssetBookArtifacts, o: AssetBookOptions, expectRole = false): Promise<Row[]> {
  for (const k of ["mintReader", "timelock", "book", "factory"] as const) if (!out[k]) throw new Error(`the output file has no ${k}: run deploy first`);
  assertOutputMatches(out, await pub.getChainId(), cfg, undefined);
  const book = out.book as Address;
  const factory = out.factory as Address;
  const timelock = out.timelock as Address;
  const reader = out.mintReader as Address;
  const rd = <T>(address: Address, abi: Abi, fn: string, args: unknown[] = []) => pub.readContract({ address, abi, functionName: fn, args }) as Promise<T>;
  const b = <T>(fn: string, args: unknown[] = []) => rd<T>(book, arts.book.abi, fn, args);
  const f = <T>(fn: string, args: unknown[] = []) => rd<T>(factory, arts.factory.abi, fn, args);
  const t = <T>(fn: string, args: unknown[] = []) => rd<T>(timelock, arts.timelock.abi, fn, args);
  const rows: Row[] = [];
  const add = (check: string, got: unknown, want: unknown) => {
    const g = String(got);
    const w = String(want);
    rows.push({ check, got: g, want: w, ok: g.toLowerCase() === w.toLowerCase() });
  };

  // The timelock: the Admin Safe proposes, executes and cancels; the fast Safe cancels; nobody holds the admin role but the timelock itself.
  add("timelock.getMinDelay() is the config's delay", await t<bigint>("getMinDelay"), BigInt(cfg.timelockDelaySeconds));
  const role = (fn: string) => t<Hex>(fn);
  const proposer = await role("PROPOSER_ROLE");
  const executor = await role("EXECUTOR_ROLE");
  const canceller = await role("CANCELLER_ROLE");
  add("timelock: the Admin Safe holds PROPOSER_ROLE", await t<boolean>("hasRole", [proposer, cfg.adminSafe]), true);
  add("timelock: the Admin Safe holds EXECUTOR_ROLE", await t<boolean>("hasRole", [executor, cfg.adminSafe]), true);
  add("timelock: the Admin Safe holds CANCELLER_ROLE", await t<boolean>("hasRole", [canceller, cfg.adminSafe]), true);
  add("timelock: the fast Safe holds CANCELLER_ROLE", await t<boolean>("hasRole", [canceller, cfg.fastSafe]), true);
  add("timelock: the fast Safe does not propose", await t<boolean>("hasRole", [proposer, cfg.fastSafe]), false);
  add("timelock: the fast Safe does not execute", await t<boolean>("hasRole", [executor, cfg.fastSafe]), false);
  add("timelock: the deployer holds no proposer role", await t<boolean>("hasRole", [proposer, cfg.deployer]), false);
  add("timelock: the deployer holds no executor role", await t<boolean>("hasRole", [executor, cfg.deployer]), false);
  add("timelock: the deployer holds no canceller role", await t<boolean>("hasRole", [canceller, cfg.deployer]), false);
  add("timelock: the deployer holds no admin role (it renounced it)", await t<boolean>("hasRole", [DEFAULT_ADMIN_ROLE, cfg.deployer]), false);
  add("timelock: no Safe holds the admin role either (no admin but itself)", (await t<boolean>("hasRole", [DEFAULT_ADMIN_ROLE, cfg.adminSafe])) || (await t<boolean>("hasRole", [DEFAULT_ADMIN_ROLE, cfg.fastSafe])), false);
  add("timelock: it administers itself", await t<boolean>("hasRole", [DEFAULT_ADMIN_ROLE, timelock]), true);
  // The same, for EVERY account that ever held any role: the events are replayed from the timelock's creation transaction.
  // While the deployer's executor key is still in its window this reads FAIL by design: run it after the key renounces.
  const creationTx = cfg.predecessor ? cfg.timelockCreationTx : (out.txs["timelock"] as Hex | undefined);
  // The block the role replay started from (the timelock's creation block): the adapter scan below reuses it, with no second read that could fail open.
  let timelockBlock: bigint | undefined;
  try {
    // The timelock must be the pinned TimelockController: its code is the artifact's runtime, and a first book's creation input is the deploy data of this config.
    const proof: TimelockCodeProof = {
      runtime: arts.timelock.deployedBytecode,
      ...(cfg.predecessor ? { creationPrefix: arts.timelock.bytecode } : { creationInput: encodeDeployData({ abi: arts.timelock.abi, bytecode: arts.timelock.bytecode, args: [BigInt(cfg.timelockDelaySeconds), [cfg.adminSafe], [cfg.adminSafe], cfg.deployer] }) }),
    };
    const replay = await replayTimelockRoles(pub, timelock, creationTx, (r, a) => t<boolean>("hasRole", [r, a]), proof, o.logWindow ?? 5_000n);
    timelockBlock = replay.fromBlock;
    for (const m of replay.mismatches) rows.push({ check: `timelock: hasRole disagrees with the replayed role events: ${m}`, got: "disagree", want: "agree", ok: false });
    rows.push(...timelockHolderRows(replay, [
      { role: DEFAULT_ADMIN_ROLE, label: "DEFAULT_ADMIN_ROLE", holders: [{ name: "the timelock", account: timelock }] },
      { role: proposer, label: "PROPOSER_ROLE", holders: [{ name: "the Admin Safe", account: cfg.adminSafe }] },
      { role: executor, label: "EXECUTOR_ROLE", holders: [{ name: "the Admin Safe", account: cfg.adminSafe }] },
      { role: canceller, label: "CANCELLER_ROLE", holders: [{ name: "the Admin Safe", account: cfg.adminSafe }, { name: "the fast Safe", account: cfg.fastSafe }] },
    ]));
    rows.push({ check: `timelock: the role replay read blocks ${replay.fromBlock} to ${replay.toBlock}`, got: "read", want: "read", ok: true });
  } catch (e) {
    rows.push({ check: `timelock: the role replay could not run (${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "no replay", want: "a replay", ok: false });
  }

  // The book.
  add("book.owner() is the timelock", await b<Address>("owner"), timelock);
  add("book.refuser() is the fast Safe", await b<Address>("refuser"), cfg.fastSafe);
  add("book.bridge()", await b<Address>("bridge"), cfg.bridge);
  add("book.romeSplFactory() is E1", await b<Address>("romeSplFactory"), cfg.romeSplFactory);
  add("book.legacySplFactory()", await b<Address>("legacySplFactory"), cfg.legacySplFactory);
  // A setting of the timelock: the live reader is compared with the configured expected one (the output file's when the config names none), and printed.
  add(`book.mintReader() is the expected reader (${cfg.expect?.mintReader ? "the config's expect.mintReader" : "the output file's"}; a timelock setMintReader is a config update)`, await b<Address>("mintReader"), cfg.expect?.mintReader ?? reader);
  add("book.homeNetwork() is the config's", await b<number>("homeNetwork"), cfg.homeNetwork);
  add("book.homeNetwork() is the bridge's networkID()", await rd<number>(cfg.bridge, bridgeAbi as Abi, "networkID"), await b<number>("homeNetwork"));
  add("book.isHomeChain()", await b<boolean>("isHomeChain"), true);
  add(cfg.predecessor ? "book.predecessor() is the config's predecessor (a successor book)" : "book.predecessor() is none (the first book)", await b<Address>("predecessor"), cfg.predecessor ?? ZERO);
  if (cfg.predecessor) {
    add("the predecessor's owner() is this book's timelock (the successor keeps it)", await rd<Address>(cfg.predecessor, predecessorAbi as Abi, "owner"), timelock);
    add("the predecessor's mintReader() is this book's MintReader (the successor keeps it)", await rd<Address>(cfg.predecessor, predecessorAbi as Abi, "mintReader"), reader);
    // The predecessor's refuser keeps the power to stop every adapter still bound to the predecessor: it must be the one this book has.
    add("the predecessor's refuser() is this book's refuser (the successor keeps it)", await rd<Address>(cfg.predecessor, predecessorAbi as Abi, "refuser"), await b<Address>("refuser"));
    // A successor replaces the predecessor and its the wrapper factory: the same grandfather list, hashed the same.
    add("the predecessor's grandfatherHash() is this book's", await rd<Hex>(cfg.predecessor, e1Abi as Abi, "grandfatherHash"), await b<Hex>("grandfatherHash"));
    add("E1 has the grandfatherHash of the predecessor's E1 (the replaced factory)", await rd<Hex>(cfg.romeSplFactory, e1Abi as Abi, "grandfatherHash"), await rd<Hex>(await rd<Address>(cfg.predecessor, handoverBookAbi as Abi, "romeSplFactory"), e1Abi as Abi, "grandfatherHash"));
  }
  add("book.gasNetwork() is the bridge's gasTokenNetwork()", await b<number>("gasNetwork"), await rd<number>(cfg.bridge, bridgeAbi as Abi, "gasTokenNetwork"));
  add("book.gasToken() is the bridge's gasTokenAddress()", await b<Address>("gasToken"), await rd<Address>(cfg.bridge, bridgeAbi as Abi, "gasTokenAddress"));
  add("book.isWriter(factory)", await b<boolean>("isWriter", [factory]), true);
  // No other factory is a writer: the book's `WriterSet` events are replayed from its creation, and every factory they name is read live.
  const win = o.logWindow ?? 5_000n;
  const bookTx = out.txs["book"] as Hex | undefined;
  let bookBlock: bigint | undefined;
  try {
    if (!bookTx) throw new Error("the output file records no creation transaction of the book");
    bookBlock = await creationBlockOf(pub, bookTx, book, "book");
    const w = await writersEverNamed(pub, book, bookBlock, win);
    rows.push(...(await writerRows(w.factories, factory, (a) => b<boolean>("isWriter", [a]), `from block ${bookBlock} to ${w.toBlock}`)));
  } catch (e) {
    rows.push({ check: `book writers: the replay could not run (${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "no replay", want: "a replay", ok: false });
  }
  // No mint is unblocked while a closed route names it, read from the book's own route events and the live routes.
  try {
    if (bookBlock === undefined) throw new Error("the book's creation block is not known");
    rows.push(...(await unblockedMintRows(pub, book, bookBlock, win)));
  } catch (e) {
    rows.push({ check: `book: the unblocked-mint check could not run (${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "not read", want: "read", ok: false });
  }
  // Every canonical adapter answers `book == this book` (the handover rule). The origins come from the bridge's own events (from `bridgeDeploymentBlock`) in union with the
  // Mapped events of this book and its predecessors (from the timelock's creation block: every book of the timelock is later than it). Every read here is strict: an error
  // of the node is a FAIL row, never a shorter list.
  try {
    // The block is checked, not trusted: a later block than the bridge's creation would silently drop every earlier mapping (a FAIL row here, from `bridgeScanStart`).
    const scanFrom = await bridgeScanStart(pub, cfg.bridge, cfg);
    rows.push({ check: `canonical adapters: the scan of the bridge's mapping events starts at ${scanFrom.how}`, got: "checked", want: "checked", ok: true });
    // `book.predecessor` is read strictly. Only the oldest book may answer none (a book from before `predecessor` existed, which has no such function).
    const books: Address[] = [book, ...(await predecessorBooks(pub, cfg.predecessor))];
    // A successor reuses the replay's block (no fallback scan from its own creation, which would miss every predecessor mapping); a first book may start at its own creation.
    const lowest = cfg.predecessor ? timelockBlock : (timelockBlock ?? bookBlock);
    if (lowest === undefined) throw new Error(cfg.predecessor ? "the timelock's creation block is not known (the role replay did not run)" : "neither the timelock's nor the book's creation block is known");
    const { probes, head } = await readCanonicalAdapters(pub, cfg, books, scanFrom.block, lowest, win);
    const openPath = cfg.expect?.openPathLegacy !== undefined ? { predecessors: books.slice(1), expected: cfg.expect.openPathLegacy } : undefined;
    rows.push(...canonicalAdapterRows(probes, book, `bridge events from block ${scanFrom.block}, Mapped events from block ${lowest}, to ${head}`, openPath));
    // A v6 book always has its wrappers' escrow accounts and its adapters' pass-through accounts checked, whatever the env switches say; a caller that wires neither fails closed.
    if (o.escrowRows) rows.push(...(await o.escrowRows(probes)));
    else rows.push({ check: "escrow accounts: no check was wired into this verify", got: "not checked", want: "checked", ok: false });
    if (o.throughRows) rows.push(...(await o.throughRows(probes)));
    else rows.push({ check: "pass-through accounts: no check was wired into this verify", got: "not checked", want: "checked", ok: false });
  } catch (e) {
    rows.push({ check: `canonical adapters: they could not be read (${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "not read", want: "read", ok: false });
  }
  // A successor starts empty: every refusal, issuer route, legacy mark and EVM-born mint of its predecessors must be on it before the role moves (read from their events, then live).
  if (cfg.predecessor) {
    try {
      if (timelockBlock === undefined) throw new Error("the timelock's creation block is not known (the role replay did not run)");
      const olders = await predecessorBooks(pub, cfg.predecessor);
      const head = await pub.getBlockNumber();
      const logs: ChainLog[] = [];
      for (const p of olders) logs.push(...(await scanLogs(pub, p, handoverEventsAbi as Abi, timelockBlock, head, win, "the predecessor books' security-state logs")));
      rows.push(...(await handoverRows(handoverNames(logs), olders.map((p) => bookState(pub, p, arts.book.abi)), bookState(pub, book, arts.book.abi), `${logs.length} events of ${olders.length} predecessor book(s), blocks ${timelockBlock} to ${head}`, (t) => f<boolean>("isAdapter", [t]))));
    } catch (e) {
      rows.push({ check: `handover: the predecessor books' security state could not be read (${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "not read", want: "read", ok: false });
    }
  }
  // The build of Rubicon day one: the book's reader is a setting of the timelock, so its code carries `setMintReader`.
  rows.push(await selectorRow(pub, book, "the book", "setMintReader(address)", "a book whose mint reader is the timelock's setting"));
  add("book.grandfatherHash() is the hash of the config's list", await b<Hex>("grandfatherHash"), grandfatherHash(cfg.grandfather));
  add("book.grandfatherHash() equals E1.grandfatherHash()", await b<Hex>("grandfatherHash"), await rd<Hex>(cfg.romeSplFactory, e1Abi as Abi, "grandfatherHash"));
  for (const g of cfg.grandfather) add(`book.grandfathered(${g.mint})`, await b<Address>("grandfathered", [g.mint]), g.wrapper);

  // The factory.
  add("factory.owner() is the timelock", await f<Address>("owner"), timelock);
  add("factory.book()", await f<Address>("book"), book);
  add("factory.bridge()", await f<Address>("bridge"), cfg.bridge);
  add("factory.romeSplFactory() is E1", await f<Address>("romeSplFactory"), cfg.romeSplFactory);
  add("factory.legacySplFactory()", await f<Address>("legacySplFactory"), cfg.legacySplFactory);
  add("factory.isHome()", await f<boolean>("isHome"), true);
  rows.push(...(await openSetupRows(rd, factory, arts.factory.abi, cfg.expect)));
  // Factory version 6: the requester's SPL decimals have a floor that is the timelock's setting, nine on day one (today's rule); the owner can change a token's metadata uri.
  const expectedFloor = cfg.expect?.minOpenSplDecimals ?? DAY_ONE_MIN_OPEN_SPL_DECIMALS;
  try {
    add(`factory.minOpenSplDecimals() is the expected floor (${cfg.expect?.minOpenSplDecimals === undefined ? `day one: ${DAY_ONE_MIN_OPEN_SPL_DECIMALS}, a requester picks only m = min(d, ${DAY_ONE_MIN_OPEN_SPL_DECIMALS})` : "the config's expect.minOpenSplDecimals"}; a timelock setMinOpenSplDecimals is a config update)`, await f<number>("minOpenSplDecimals"), expectedFloor);
  } catch (e) {
    rows.push({ check: `factory.minOpenSplDecimals() could not be read (this is not factory version 6: ${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "not read", want: String(expectedFloor), ok: false });
  }
  rows.push(await selectorRow(pub, factory, "the factory", "updateMetadataUri(uint32,address,string)", "a factory that can change a token's metadata uri"));
  rows.push(await selectorRow(pub, factory, "the factory", "setMinOpenSplDecimals(uint8)", "a factory with the SPL decimals floor setting"));
  // Contract every new mechanism defaults to today's behaviour (strict names ON, the wrapper factory the only namer and carrying only the cached kind), and the code carries the doors.
  rows.push(await selectorRow(pub, factory, "the factory", "clearVerified(uint32,address)", "a factory whose owner or refuser can clear a token's verified values"));
  rows.push(await selectorRow(pub, factory, "the factory", "updateMetadata(uint32,address,string,string,string,bytes32,bool)", "a factory that can rewrite a token's metadata"));
  rows.push(await selectorRow(pub, factory, "the factory", "setStrictNames(bool)", "a factory with the strict-names switch"));
  rows.push(await selectorRow(pub, book, "the book", "setNamer(address,uint32)", "a book with a timelock-set list of wrapper factories"));
  rows.push(await selectorRow(pub, book, "the book", "setRouteSetter(address,bool)", "a book with delegated issuer-route setters"));
  try {
    add("factory.strictNames() is ON (the switch ships strict)", await f<boolean>("strictNames"), true);
    add("book.strictNames() is ON (the switch ships strict)", await b<boolean>("strictNames"), true);
    add("book.namers(0) is E1", (await b<Address>("namers", [0n])).toLowerCase(), cfg.romeSplFactory.toLowerCase());
    add("book.namerKinds(E1) carries only the cached kind (bit 1)", await b<number>("namerKinds", [cfg.romeSplFactory]), 2);
  } catch (e) {
    rows.push({ check: `the strict-names settings could not be read (this is not the build that has them: ${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "not read", want: "read", ok: false });
  }
  add("factory.mintRentLamports() is the chain's current rent", await f<bigint>("mintRentLamports"), await o.readRent());
  add("factory.metadataRentLamports() is the chain's current metadata cost (rent(607) + the METADATA_CREATE_FEE_LAMPORTS setting)", await f<bigint>("metadataRentLamports"), await o.readMetadataRent());
  rows.push(...uriBaseRows(await f<string>("uriBase"), cfg));
  try {
    rows.push(setupFeeRow(await f<bigint>("setupFeeUsdc"), await f<bigint>("setupFeeLamports")));
  } catch (e) {
    rows.push({ check: `factory.setupFeeUsdc() and setupFeeLamports() could not be read (${(e as Error).message.split("\n")[0] ?? "no reason"})`, got: "not read", want: "read", ok: false });
  }

  // The ETH adapter, prepared and not finished: finishing it is the Admin Safe's timelocked step.
  const prepared = out.ethPrepare?.adapter;
  if (prepared) {
    add("factory.prepared(the ETH adapter)", await f<boolean>("prepared", [prepared]), true);
    // Prepared by the deployer; finished only by the Admin Safe's timelocked `finishEth`, so either state reads back (the rows below follow it).
    rows.push(...(await readEthAdapter(pub, out, arts, prepared, await f<boolean>("finished", [prepared]))));
  } else {
    rows.push({ check: "the ETH adapter is prepared", got: "no", want: "yes", ok: false });
  }

  // The bridge's manager: at deploy the role has not moved (the cutover moves it, as a separate step).
  const manager = await rd<Address>(cfg.bridge, bridgeAbi as Abi, "bridgeManager");
  if (expectRole) add("bridge.bridgeManager() is the book (the cutover has moved the role)", manager, book);
  else add("bridge.bridgeManager() is not the book yet (no role at deploy)", same(manager, book), false);
  if (cfg.predecessor && !expectRole) add("bridge.bridgeManager() is the predecessor (the role moves from it)", manager, cfg.predecessor);
  add("bridge.bridgeManager() is not the factory (version 2 never holds the role)", same(manager, factory), false);

  // The MintReader answers: an 82-byte classic mint is read whole and classed "copied out".
  // The reader the book uses now (a timelock setting), not the one in the output file: it must have code, read a classic mint and class an armed and an armable
  // transfer fee as Solana and Rome only.
  const live = await b<Address>("mintReader");
  const hasReaderCode = (await readCode(pub, live)) !== undefined;
  add("book.mintReader() has code", hasReaderCode, true);
  if (hasReaderCode) {
    // The reader is the pinned MintReader build: its runtime code is the artifact's, byte for byte (the contract has no constructor and no immutable).
    rows.push(mintReaderBuildRow(await readCode(pub, live), arts.mintReader.deployedBytecode));
    const mint = `0x${LIVE_CLASSIC_MINT_BASE("40420f0000000000")}` as Hex;
    const info = await rd<{ status: number; decimals: number }>(live, arts.mintReader.abi, "parse", [CLASSIC_PROGRAM, mint]);
    add("book.mintReader().parse reads a classic mint (status None, 6 decimals)", `${info.status}/${info.decimals}`, "0/6");
    for (const [what, authority, bps] of [["an armed", "00".repeat(32), 100], ["an armable", "cd".repeat(32), 0]] as const) {
      const fee = await rd<{ status: number }>(live, arts.mintReader.abi, "parse", [TOKEN_2022_PROGRAM, transferFeeMintBytes(authority, bps)]);
      const [cls, reason] = await rd<[number, number]>(live, arts.mintReader.abi, "classify", [fee]);
      add(`book.mintReader().classify gives ${what} transfer fee SolanaAndRomeOnly / TransferFee`, `${CLASSES[cls]}/${REASONS[reason]}`, "SolanaAndRomeOnly/TransferFee");
    }
  }

  o.log(rows.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.check}: ${r.got}${r.ok ? "" : ` (want ${r.want})`}`).join("\n"));
  return rows;
}

/** The uri base rows: the live value against the config (as before), and, when the config names `expect.uriBase`, the live value EQUALS the expected string (exact, case included: a typo in the config would pass the first row alone). */
export function uriBaseRows(live: string, cfg: Pick<AssetBookConfig, "uriBase" | "expect">): Row[] {
  const rows: Row[] = [{ check: "factory.uriBase() is the config's", got: live, want: cfg.uriBase, ok: live === cfg.uriBase }];
  const ruled = cfg.expect?.uriBase;
  if (ruled !== undefined) {
    rows.push({ check: "factory.uriBase() EQUALS the expected uri base (expect.uriBase)", got: live, want: ruled, ok: live === ruled });
    rows.push({ check: "the config's uriBase EQUALS the expected uri base (expect.uriBase)", got: cfg.uriBase, want: ruled, ok: cfg.uriBase === ruled });
  }
  return rows;
}

/** The two setup fees are both zero or both set (set both in one timelock batch): one set and the other zero charges a requester in one currency only. */
export function setupFeeRow(usdc: bigint, lamports: bigint): Row {
  const ok = (usdc === 0n) === (lamports === 0n);
  return { check: "factory.setupFeeUsdc() and setupFeeLamports() are both zero or both set (set both in one timelock batch)", got: `usdc ${usdc}, lamports ${lamports}`, want: "both zero or both set", ok };
}

const CLASSES = ["CopiedOut", "SolanaAndRomeOnly", "Refused"] as const;
const REASONS = [
  "None", "Unreadable", "WrongOwner", "NotInitialized", "BadLayout", "UnknownExtension", "NonTransferable", "DefaultFrozen", "Confidential",
  "CloseAuthority", "TransferHook", "DefaultStateWithFreeze", "PermanentDelegate", "Pausable", "InterestBearing", "ScaledUiAmount", "TransferFee",
] as const;
const GAS_REFUSALS = [
  "None", "Unreadable", "BadLayout", "Confidential", "PermanentDelegate", "CloseAuthority", "NonTransferable", "Paused", "DefaultFrozen", "ArmedFee", "ArmedHook",
] as const;
const NAME_SOURCES = ["None", "Token2022", "Metaplex", "ExternalPointer"] as const;

export interface MintReading {
  class: (typeof CLASSES)[number];
  reason: (typeof REASONS)[number];
  token2022: boolean;
  decimals: number;
  freezeAuthority: Hex;
  nameSource: (typeof NAME_SOURCES)[number];
  name: string;
  gas: { ok: boolean; refusal: (typeof GAS_REFUSALS)[number]; stopOnly: number };
  /** `book.record(mint)` estimated from the zero account: the gas it takes, or why it reverts (no wrapper yet, a name that is not the rule's name, a blocked mint). Nothing is sent. */
  record: string;
}

/** What the MintReader the book reads now (its mintReader) says of a Solana mint, by eth_call: its class, its name and the verdict for a gas mint. */
export async function readMint(pub: Pub, out: AssetBookOutput, arts: AssetBookArtifacts, mint: Hex): Promise<MintReading> {
  if (!out.book) throw new Error("the output file has no book: run deploy first");
  const reader = (await pub.readContract({ address: out.book as Address, abi: arts.book.abi, functionName: "mintReader" })) as Address;
  const call = <T>(fn: string, args: unknown[]) => pub.readContract({ address: reader, abi: arts.mintReader.abi, functionName: fn, args }) as Promise<T>;
  const [info, cls, reason, name] = await call<[{ token2022: boolean; decimals: number; freezeAuthority: Hex }, number, number, { source: number; name: string }]>("inspect", [mint]);
  const [ok, refusal, stopOnly] = await call<[boolean, number, number]>("gasVerdict", [mint]);
  let record: string;
  try {
    const gas = await pub.estimateContractGas({ address: out.book as Address, abi: arts.book.abi, functionName: "record", args: [mint], account: ZERO });
    record = `${gas} gas`;
  } catch (e) {
    const reverted = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
    const why = reverted instanceof ContractFunctionRevertedError ? (reverted.data?.errorName ?? reverted.reason ?? "a revert with no reason") : "the estimate failed";
    record = `reverts: ${why}`;
  }
  return {
    class: CLASSES[cls] ?? "Refused",
    reason: REASONS[reason] ?? "Unreadable",
    token2022: info.token2022,
    decimals: info.decimals,
    freezeAuthority: info.freezeAuthority,
    nameSource: NAME_SOURCES[name.source] ?? "None",
    name: name.name,
    gas: { ok, refusal: GAS_REFUSALS[refusal] ?? "Unreadable", stopOnly },
    record,
  };
}
