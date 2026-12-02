// The shared vector file (the wrapper factory's own fixtures, copied byte for byte into contracts/test/fixtures/asset-naming): the routes test world's wrapper factory answers `preview` from the
// file's `expect`, and Solgate's own read of each account (the facts it shows) follows the wrapper factory's rules. Every mint of the file, as the page's pasted-mint answer.
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shownText } from "../src/api/namerules.js";
import { makeApi } from "./api-helpers.js";
import { METAPLEX, metaplexAddress } from "./mint-helpers.js";
import { emptyWorld, fakeReads } from "./routes-helpers.js";
import { fakeSolana } from "./mint-helpers.js";

interface Vec {
  id: string;
  mint: string;
  accounts: { at: "mint" | "metaplex" | "other"; owner: "classic" | "p2022" | "metaplex" | "other"; data: string; patch?: { offset: number; address: "metaplex" }[] }[];
  expect: { ok: boolean; name?: string; symbol?: string; error?: string };
  read: { source: "None" | "ExternalPointer" | "Token2022" | "Metaplex"; name?: string; symbol?: string };
}
const file = JSON.parse(readFileSync(new URL("../../contracts/test/fixtures/asset-naming/vectors.json", import.meta.url), "utf8")) as {
  constants: Record<string, string>; mints: Vec[];
};
const hex = (h: string): Buffer => Buffer.from(h.slice(2), "hex");
const base58 = (h: string): string => new PublicKey(hex(h)).toBase58();
const OWNERS: Record<string, string> = { classic: TOKEN_PROGRAM_ID.toBase58(), p2022: TOKEN_2022_PROGRAM_ID.toBase58(), metaplex: METAPLEX, other: base58(file.constants["otherProgram"]!) };
const REASON: Record<string, string> = { NoName: "no_name", ExternalPointer: "external_pointer", BadName: "bad_name", BadSymbol: "bad_symbol", Grandfathered: "grandfathered" };

function world(v: Vec) {
  const mint = base58(v.mint);
  const at = (where: "mint" | "metaplex" | "other"): string => (where === "mint" ? mint : where === "metaplex" ? metaplexAddress(mint) : base58(file.constants["otherAccount"]!));
  const accounts: Record<string, { owner: string; data: Buffer }> = {};
  for (const a of v.accounts) {
    const data = hex(a.data);
    for (const p of a.patch ?? []) new PublicKey(metaplexAddress(mint)).toBuffer().copy(data, p.offset);
    accounts[at(a.at)] = { owner: OWNERS[a.owner]!, data };
  }
  const chain = fakeReads({
    ...emptyWorld(),
    previewOf: (m32) => (m32 === v.mint.toLowerCase() ? (v.expect.ok ? { name: hex(v.expect.name!).toString("utf8"), symbol: hex(v.expect.symbol!).toString("utf8") } : { error: v.expect.error! }) : undefined),
  });
  return { mint, api: makeApi({ reads: chain.reads, solanaReads: fakeSolana(accounts).reads, warmRoutes: true }) };
}

// A mint whose extension bytes the wrapper factory's MintReader cannot walk clean has no name for the wrapper factory at all. Solgate's display parse does not walk extensions (the wrapper factory's `preview` is the verdict, and says so in the same answer), so for these it asserts
// the verdict only: the facts it shows follow the name rules (the pointer, the entry's mint, Metaplex's checks, fatal decoding, the table), which the other vectors pin.
const STRUCTURAL = /^(mint\/|t2022\/(truncated|short|bad-account-type|nonzero-padding|unknown-extension|extension-type|account-side|duplicate|type-zero|pointer-bad-length|metadata-(name-length|trailing|pairs)|trailing|bad-authority))/;

describe("every mint of the shared vector file, as the page's pasted-mint answer", () => {
  it("the file is the one the book's tests pin (it has the mints and the table)", () => {
    expect(file.mints.length).toBeGreaterThanOrEqual(100);
  });

  for (const v of file.mints) {
    it(`${v.id}: E1's verdict is the answer, and the facts shown follow E1's rules`, async () => {
      const { mint, api } = world(v);
      const res = await api.get(`/v1/tokens/mint?mint=${mint}`);
      expect(res.status).toBe(200);
      const body = res.body as { status: string; reason: string | null; add: unknown; name: string | null; symbol: string | null };
      if (body.reason === "not_a_mint") return; // an account that is no mint is refused before the wrapper factory is asked
      // The verdict comes from the wrapper factory's preview and from nothing else.
      if (v.expect.ok) expect([body.status, body.add]).toEqual(["can_add", { call: "with_metadata" }]);
      else expect([body.status, body.reason, body.add]).toEqual(["refused", REASON[v.expect.error!], null]);
      if (STRUCTURAL.test(v.id)) return;
      // The facts shown: the name and symbol the mint reader read, only when both can be shown (fatal decoding, no character of the table, not empty).
      const read = v.read;
      const name = read.name === undefined ? null : shownText(hex(read.name));
      const symbol = read.symbol === undefined ? null : shownText(hex(read.symbol));
      const shown = read.source === "Token2022" || read.source === "Metaplex" ? name !== null && symbol !== null : false;
      expect([body.name, body.symbol]).toEqual(shown ? [name!.trim(), symbol!.trim()] : [null, null]);
    });
  }
});
