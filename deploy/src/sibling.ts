// `verify --sibling-rpc <url>...`: a chain that shares Rubicon's Solana program must hold no code at any adapter, wrapper, pass-through, book, timelock, MintReader or factory address of the output file (the deployer key and
// its nonces are never used there, so no one can place a contract at an address Rubicon's users were given). Pass every Rome chain that shares Rubicon's Solana program; none today.
import { parseAbi, type Address } from "viem";
import { hasCode } from "./code.ts";
import { readIfAnswered, same, ZERO, type AssetBookOutput, type Pub, type Row } from "./assetbook.ts";

const addressesAbi = parseAbi(["function wrapper() view returns (address)", "function passThrough() view returns (address)"]);

export interface SiblingTarget {
  label: string;
  address: Address;
}

/** The contracts the deployer creates besides the adapters, by the output file's field: the book, the timelock, the MintReader and the factory. */
const DEPLOYED = [["book", "book"], ["timelock", "timelock"], ["mintReader", "MintReader"], ["factory", "factory"]] as const;

/**
 * The adapters of the output file (ETH and each ERC-20), with the wrapper and the pass-through account each one answers on this chain (a missing or zero answer is left out),
 * then the book, the timelock, the MintReader and the factory of the file (each only when the file names it: before the deploys the file holds none of them, and the factory's
 * address is the one the book lists as a writer, so it is read as soon as the file has it).
 */
export async function siblingTargets(pub: Pub, out: AssetBookOutput): Promise<SiblingTarget[]> {
  const adapters: SiblingTarget[] = [];
  if (out.ethPrepare?.adapter) adapters.push({ label: "ETH adapter", address: out.ethPrepare.adapter });
  for (const [label, rec] of Object.entries(out.erc20 ?? {})) if (rec.adapter) adapters.push({ label: `${label} adapter`, address: rec.adapter });
  const targets: SiblingTarget[] = [];
  for (const a of adapters) {
    targets.push(a);
    for (const [fn, what] of [["wrapper", "wrapper"], ["passThrough", "pass-through account"]] as const) {
      const got = await readIfAnswered<Address>(pub, a.address, addressesAbi, fn);
      if (got !== undefined && !same(got, ZERO)) targets.push({ label: `${a.label}'s ${what}`, address: got });
    }
  }
  for (const [field, what] of DEPLOYED) {
    const address = out[field];
    if (address && !same(address, ZERO)) targets.push({ label: what, address });
  }
  return targets;
}

/** One row per target per sibling chain: no code. A sibling that is Rubicon's own chain is a FAIL row, since it would read the code that is meant to be there. */
export async function siblingRows(targets: SiblingTarget[], siblings: { name: string; chainId: number; getCode: (a: Address) => Promise<string | undefined> }[], ownChainId: number): Promise<Row[]> {
  const rows: Row[] = [];
  for (const s of siblings) {
    if (s.chainId === ownChainId) {
      rows.push({ check: `${s.name} is this chain itself (chain id ${s.chainId}): pass a sibling chain`, got: "same chain", want: "another chain", ok: false });
      continue;
    }
    for (const t of targets) {
      const code = hasCode(await s.getCode(t.address));
      rows.push({ check: `${s.name}: no code at the ${t.label} ${t.address}`, got: code ? "has code" : "no code", want: "no code", ok: !code });
    }
    rows.push({ check: `${s.name}: ${targets.length} address(es) read`, got: String(targets.length), want: String(targets.length), ok: true });
  }
  return rows;
}
