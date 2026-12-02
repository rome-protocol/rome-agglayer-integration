// The mint rent the factory funds each new SPL mint with is a fixed number (SplAdapterFactory.mintRentLamports). If Solana's rent-exempt minimum for a
// mint account moves, every setup reverts with a generic reason. This check compares the two once an hour and says so: a log event and a gauge. It writes nothing:
// the owner sets the new value (setMintRentLamports). The metadata account's cost (rent of 607 bytes plus Metaplex's create fee, setMetadataRentLamports) is watched the same way.
import { USER_AGENT } from "../aggkit/client.js";
import { scrub } from "../text.js";

/** The size of an SPL mint account: the rent-exempt minimum is asked for this many bytes. */
export const MINT_ACCOUNT_BYTES = 82;
/** The size of a Metaplex metadata account. */
export const METADATA_ACCOUNT_BYTES = 607;

/** The rent-exempt minimum of an account of `bytes` bytes on the Solana chain now, from the node's getMinimumBalanceForRentExemption. A failure never carries the URL (it can carry a key). */
async function solanaRentFor(bytes: number, url: string, doFetch: typeof fetch): Promise<bigint> {
  const res = await doFetch(url, {
    method: "POST", headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMinimumBalanceForRentExemption", params: [bytes, { commitment: "confirmed" }] }), signal: AbortSignal.timeout(15_000),
  }).catch((e: unknown) => {
    throw new Error(`getMinimumBalanceForRentExemption: the node did not answer (${e instanceof Error ? e.name : "error"})`);
  });
  if (!res.ok) throw new Error(`getMinimumBalanceForRentExemption: the node answered ${res.status}`);
  const body = (await res.json()) as { result?: unknown };
  if (typeof body.result !== "number" || !Number.isSafeInteger(body.result) || body.result <= 0) throw new Error("getMinimumBalanceForRentExemption: no rent in the answer");
  return BigInt(body.result);
}

/** The rent-exempt minimum of a mint account on the Solana chain now. */
export const solanaMintRent = (url: string, doFetch: typeof fetch = fetch): Promise<bigint> => solanaRentFor(MINT_ACCOUNT_BYTES, url, doFetch);

/** What a metadata account costs the factory on the Solana chain now: the rent-exempt minimum of 607 bytes plus Metaplex's create fee (METADATA_CREATE_FEE_LAMPORTS, a setting). */
export async function solanaMetadataRent(url: string, createFee: bigint, doFetch: typeof fetch = fetch): Promise<bigint> {
  return (await solanaRentFor(METADATA_ACCOUNT_BYTES, url, doFetch)) + createFee;
}

export const RENT_CHECK_EVERY_MS = 60 * 60 * 1000;

export function createRentWatch(o: {
  /** Solana's rent-exempt minimum for a mint account, in lamports. */
  solanaRent(): Promise<bigint>;
  /** The factory's `mintRentLamports`. */
  factoryRent(): Promise<bigint>;
  /** Solana's cost of a metadata account (rent of 607 bytes plus the create fee) and the factory's `metadataRentLamports`. Absent: the metadata is not watched. */
  solanaMetadataRent?(): Promise<bigint>;
  factoryMetadataRent?(): Promise<bigint>;
  log(event: string, fields?: Record<string, unknown>): void;
}) {
  // 0 until a check finds a difference; a failed read leaves it as it was.
  const differs = { mint: 0, metadata: 0 };
  const watchesMetadata = o.solanaMetadataRent !== undefined && o.factoryMetadataRent !== undefined;
  async function compare(kind: "mint" | "metadata", solanaRent: () => Promise<bigint>, factoryRent: () => Promise<bigint>, fix: string): Promise<"same" | "differs" | "unknown"> {
    let solana: bigint, factory: bigint;
    try {
      [solana, factory] = await Promise.all([solanaRent(), factoryRent()]);
    } catch (e) {
      o.log(`${kind} rent check failed`, { reason: scrub(e) });
      return "unknown";
    }
    differs[kind] = solana === factory ? 0 : 1;
    if (differs[kind]) o.log(`${kind} rent differs: setups will revert until the owner sets the new rent (${fix})`, { solanaLamports: solana.toString(), factoryLamports: factory.toString() });
    return differs[kind] ? "differs" : "same";
  }
  return {
    /** One comparison of each watched rent. Never throws: a failed read is logged and the next check tries again. */
    async check(): Promise<"same" | "differs" | "unknown"> {
      const results = [await compare("mint", o.solanaRent, o.factoryRent, "setMintRentLamports")];
      if (watchesMetadata) results.push(await compare("metadata", o.solanaMetadataRent!, o.factoryMetadataRent!, "setMetadataRentLamports"));
      return results.includes("differs") ? "differs" : results.includes("unknown") ? "unknown" : "same";
    },
    /** Checks now and then every `everyMs`, until `stop` is aborted. */
    async run(stop: AbortSignal, everyMs = RENT_CHECK_EVERY_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
      while (!stop.aborted) {
        await this.check();
        await sleep(everyMs);
      }
    },
    /** Prometheus text: 1 when the factory's rent is not Solana's current figure. */
    metrics(): string {
      const g = (name: string, what: string, v: number) => `# HELP ${name} 1 when the factory's ${what} rent is not the Solana figure now.\n# TYPE ${name} gauge\n${name} ${v}\n`;
      return g("agglayer_worker_mint_rent_differs", "mint", differs.mint) + (watchesMetadata ? g("agglayer_worker_metadata_rent_differs", "metadata", differs.metadata) : "");
    },
  };
}
