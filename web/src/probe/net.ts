// The probe's network rules. The probe asks a wallet to SIGN and never sends anything, so every request the page or its server makes goes through one of these
// wrappers: only the listed read methods pass, and anything that could broadcast is refused before it leaves, whatever the list says.

/** A request the probe refuses to make. Thrown before anything is sent. */
export class ProbeRefused extends Error {
  constructor(what: string) {
    super(`The sign-only probe refused ${what}.`);
    this.name = "ProbeRefused";
  }
}

/** Any JSON-RPC method that sends, relays or pays: refused even if a list names it (the lists below hold reads only). */
export const SEND_METHOD = /send|broadcast|relay|airdrop|submit/i;

/** The Solana reads the build needs: the recent blockhash. Nothing else (no simulation: the call's nonce is wrong on purpose, so it could only fail). */
export const SOLANA_READ_METHODS: readonly string[] = ["getLatestBlockhash"];
/** The Rome proxy reads the one-signature build makes (oneSignature.ts: sizeFees, emulateCallAccounts, nextNonce). */
export const ROME_READ_METHODS: readonly string[] = [
  "eth_estimateGas", "eth_getBlockByNumber", "eth_maxPriorityFeePerGas", "eth_gasPrice", "eth_getTransactionCount", "rome_emulateCallAccounts",
];

export type Fetch = typeof fetch;

const urlOf = (input: Parameters<Fetch>[0]): string => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);

/** The JSON-RPC methods named by a request body (one call or a batch), or null when the body is not JSON-RPC. */
export function rpcMethodsOf(body: unknown): string[] | null {
  if (typeof body !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(body);
    const calls = Array.isArray(parsed) ? parsed : [parsed];
    const methods = calls.map((c) => (c as { method?: unknown } | null)?.method);
    return methods.length > 0 && methods.every((m): m is string => typeof m === "string") ? methods : null;
  } catch {
    return null;
  }
}

/** Throws ProbeRefused unless every method is on the list and none is a send. */
export function requireReads(methods: string[] | null, allowed: readonly string[], where: string): void {
  if (methods === null) throw new ProbeRefused(`a request to ${where} that is not JSON-RPC`);
  for (const m of methods) {
    if (SEND_METHOD.test(m)) throw new ProbeRefused(`the method ${m} (${where})`);
    if (!allowed.includes(m)) throw new ProbeRefused(`the method ${m}, which is not a read the probe makes (${where})`);
  }
}

/**
 * `inner` behind a list of JSON-RPC read methods. A refusal names `where` (a fixed label), never the URL: a keyed endpoint's host names the account. A POST must be JSON-RPC with every method on the list; a GET is allowed only with `allowGet` and only for a path that starts
 * with one of its prefixes (the API's reads). Any other verb is refused.
 */
export function guardedFetch(inner: Fetch, o: { methods: readonly string[]; allowGet?: readonly string[]; where?: string }): Fetch {
  return (async (input, init) => {
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const url = urlOf(input);
    if (method === "GET") {
      const path = (() => { try { return new URL(url, "http://probe.invalid").pathname; } catch { return ""; } })();
      if (!o.allowGet?.some((p) => path.startsWith(p))) throw new ProbeRefused(`a GET of ${path || "a malformed address"}`);
      return inner(input, init);
    }
    if (method !== "POST") throw new ProbeRefused(`a ${method} request`);
    requireReads(rpcMethodsOf(init?.body), o.methods, o.where ?? "the probe's endpoint");
    return inner(input, init);
  }) as Fetch;
}

/** What makes the probe's call impossible to land: the EVM nonce the build reads is raised by this much, so Rome refuses the call and the whole transaction fails. */
export const IMPOSSIBLE_NONCE_OFFSET = 1_000_000n;

/**
 * Two changes to what the build reads, so the transaction has the shape of the real send but could never change state if it were sent:
 * the account's next nonce is raised by IMPOSSIBLE_NONCE_OFFSET (Rome runs a call only at the account's next nonce, so the call and with it the Solana transaction fail), and
 * with `emulateFrom` the account discovery and the gas estimate are run as that funded Rome address (the probe's own Rome account holds nothing, so its call would revert: the
 * discovery would list only the accounts touched before the revert and the gas limit would fall back to a default).
 */
export function shapedFetch(inner: Fetch, o: { emulateFrom?: string | undefined; nonceOffset?: bigint } = {}): Fetch {
  const offset = o.nonceOffset ?? IMPOSSIBLE_NONCE_OFFSET;
  return (async (input, init) => {
    const methods = rpcMethodsOf(init?.body);
    const only = methods?.length === 1 ? methods[0] : undefined;
    if (only === "rome_emulateCallAccounts" && o.emulateFrom) {
      const call = JSON.parse(init!.body as string) as { params: [Record<string, unknown>, ...unknown[]] };
      call.params[0] = { ...call.params[0], from: o.emulateFrom };
      return inner(input, { ...init, body: JSON.stringify(call) });
    }
    if (only === "eth_estimateGas" && o.emulateFrom) {
      const call = JSON.parse(init!.body as string) as { params: [Record<string, unknown>, ...unknown[]] };
      call.params[0] = { ...call.params[0], from: o.emulateFrom };
      return inner(input, { ...init, body: JSON.stringify(call) });
    }
    if (only === "eth_getTransactionCount") {
      const res = await inner(input, init);
      const json = (await res.json()) as { result?: unknown };
      if (typeof json.result === "string" && /^0x[0-9a-fA-F]+$/.test(json.result)) json.result = `0x${(BigInt(json.result) + offset).toString(16)}`;
      return new Response(JSON.stringify(json), { status: res.status, headers: { "content-type": "application/json" } });
    }
    return inner(input, init);
  }) as Fetch;
}
