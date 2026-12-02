// Reads a contract that `forge build` wrote to contracts/out (test doubles included).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Artifact } from "../../src/artifacts.ts";
import type { Abi, Hex } from "viem";

export function forgeArtifact(name: string): Artifact {
  const path = fileURLToPath(new URL(`../../../contracts/out/${name}.sol/${name}.json`, import.meta.url));
  const j = JSON.parse(readFileSync(path, "utf8")) as { abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex } };
  return { abi: j.abi, bytecode: j.bytecode.object, deployedBytecode: j.deployedBytecode.object };
}
