// Loads the compiled contracts that agglayer-contracts publishes at the pinned commit. They are
// built by Polygon with the Shanghai target and size-tuned settings for sovereign chains, and are
// deployed as they are. Nothing is compiled or copied here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Abi, Hex } from "viem";

export const AGGLAYER_CONTRACTS_PIN = "110bda5";
// EIP-170 and EIP-3860 limits. Rome's EVM may differ: see the compiled output of `forge build`.
export const MAX_RUNTIME_BYTES = 24_576;
export const MAX_INITCODE_BYTES = 49_152;

export interface Artifact {
  abi: Abi;
  bytecode: Hex;
  deployedBytecode: Hex;
  /** A forge artifact's immutable slots in the runtime code (byte offset and length): the live code differs from the artifact's only there. Absent: none known. */
  immutableReferences?: Record<string, { start: number; length: number }[]>;
}

export interface Artifacts {
  proxyAdmin: Artifact;
  proxy: Artifact;
  bridge: Artifact;
  ger: Artifact;
}

export function defaultArtifactsDir(): string {
  return fileURLToPath(new URL("../../contracts/lib/agglayer-contracts/compiled-contracts", import.meta.url));
}

function load(dir: string, name: string): Artifact {
  let raw: string;
  try {
    raw = readFileSync(`${dir}/${name}.json`, "utf8");
  } catch {
    throw new Error(`cannot read ${name}.json in ${dir}; run "git submodule update --init" first`);
  }
  const a = JSON.parse(raw) as Artifact;
  if (!/^0x[0-9a-f]+$/i.test(a.bytecode) || !/^0x[0-9a-f]+$/i.test(a.deployedBytecode)) {
    throw new Error(`${name}.json has no bytecode`);
  }
  return a;
}

const byteLength = (hex: string): number => (hex.length - 2) / 2;

export function loadArtifacts(dir: string = defaultArtifactsDir()): Artifacts {
  const artifacts: Artifacts = {
    proxyAdmin: load(dir, "ProxyAdmin"),
    proxy: load(dir, "TransparentUpgradeableProxy"),
    bridge: load(dir, "AgglayerBridgeL2"),
    ger: load(dir, "AgglayerGERL2"),
  };
  for (const [name, a] of Object.entries(artifacts)) {
    if (byteLength(a.deployedBytecode) > MAX_RUNTIME_BYTES) throw new Error(`${name} runtime exceeds ${MAX_RUNTIME_BYTES} bytes`);
    if (byteLength(a.bytecode) > MAX_INITCODE_BYTES) throw new Error(`${name} init code exceeds ${MAX_INITCODE_BYTES} bytes`);
  }
  return artifacts;
}

export function sizes(artifacts: Artifacts): Record<string, { runtime: number; initcode: number }> {
  return Object.fromEntries(
    Object.entries(artifacts).map(([k, a]) => [k, { runtime: byteLength(a.deployedBytecode), initcode: byteLength(a.bytecode) }]),
  );
}

// Our own contracts are built with `forge build` in contracts/.
const forgePath = (name: string): string => fileURLToPath(new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url));
export const defaultPlaceholderPath = (): string => forgePath("RomeGasPlaceholder");
// Factory version 1, the one live on the Rome test chain since 2026-11-03: frozen in contracts/test/legacy, deployed by foreign.ts.
export const defaultFactoryPath = (): string => forgePath("SplAdapterFactoryV1");
// Factory v7: reads the asset book. Deployed by assetbook.ts.
export const defaultFactoryV2Path = (): string => forgePath("SplAdapterFactory");
export const defaultMintReaderPath = (): string => forgePath("MintReader");
export const defaultAssetBookPath = (): string => forgePath("AssetBook");

// OpenZeppelin's TimelockController 5.1.0 is deployed from its published compiled artifact (the npm package
// @openzeppelin/contracts@5.1.0, build/contracts/TimelockController.json, solc 0.8.24), never copied into contracts/src and never
// recompiled: see NOTICE. The file is checked against its sha256 before anything is deployed.
export const TIMELOCK_ARTIFACT_SHA256 = "215103a689a5c1036f06ea30d7d099ae2cb65e685844cd835a52b4d8ecf217d9";
export const defaultTimelockPath = (): string =>
  fileURLToPath(new URL("../../contracts/lib/openzeppelin-timelock-5.1.0/TimelockController.json", import.meta.url));

function loadForge(name: string, path: string): Artifact {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`cannot read ${path}; run "forge build" in contracts/ first`);
  }
  const j = JSON.parse(raw) as { abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex; immutableReferences?: Record<string, { start: number; length: number }[]> } };
  const a: Artifact = { abi: j.abi, bytecode: j.bytecode.object, deployedBytecode: j.deployedBytecode.object, ...(j.deployedBytecode.immutableReferences ? { immutableReferences: j.deployedBytecode.immutableReferences } : {}) };
  if (!/^0x[0-9a-f]+$/i.test(a.bytecode) || !/^0x[0-9a-f]+$/i.test(a.deployedBytecode)) throw new Error(`${name} has no bytecode`);
  return a;
}

export const loadPlaceholder = (path: string = defaultPlaceholderPath()): Artifact => loadForge("RomeGasPlaceholder", path);

// RomeGasPlaceholder as pinned by the RGP on Ethereum mainnet: the runtime code read from the chain, committed, and the one every RGP check compares with. Today's
// `forge build` is not it (the optimizer is on); `FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol` in contracts/ writes out-rgp/, whose runtime is.
export const defaultPlaceholderRuntimePath = (): string => fileURLToPath(new URL("../../contracts/pinned/RomeGasPlaceholder.runtime.hex", import.meta.url));
export const defaultPinnedPlaceholderPath = (): string => fileURLToPath(new URL("../../contracts/out-rgp/RomeGasPlaceholder.sol/RomeGasPlaceholder.json", import.meta.url));
export function loadPlaceholderRuntime(path: string = defaultPlaceholderRuntimePath()): Hex {
  const code = readFileSync(path, "utf8").trim();
  if (!/^0x[0-9a-f]+$/i.test(code) || code.length % 2 !== 0) throw new Error(`${path}: not a runtime hex string`);
  return code as Hex;
}
export const loadFactory = (path: string = defaultFactoryPath()): Artifact => loadForge("SplAdapterFactoryV1", path);
export const loadFactoryV2 = (path: string = defaultFactoryV2Path()): Artifact => loadForge("SplAdapterFactory", path);
export const loadMintReader = (path: string = defaultMintReaderPath()): Artifact => loadForge("MintReader", path);
export const loadAssetBook = (path: string = defaultAssetBookPath()): Artifact => loadForge("AssetBook", path);

// The TimelockController's hardhat artifact: abi, bytecode, deployedBytecode. Refused when its sha256 is not the pinned one.
export function loadTimelock(path: string = defaultTimelockPath(), sha256: string = TIMELOCK_ARTIFACT_SHA256): Artifact {
  let raw: Buffer;
  try {
    raw = readFileSync(path);
  } catch {
    throw new Error(`cannot read ${path}`);
  }
  const got = createHash("sha256").update(raw).digest("hex");
  if (got !== sha256) throw new Error(`the TimelockController artifact is not the pinned one: sha256 ${got}, expected ${sha256}`);
  const a = JSON.parse(raw.toString("utf8")) as Artifact;
  if (!/^0x[0-9a-f]+$/i.test(a.bytecode) || !/^0x[0-9a-f]+$/i.test(a.deployedBytecode)) throw new Error("the TimelockController artifact has no bytecode");
  return a;
}
