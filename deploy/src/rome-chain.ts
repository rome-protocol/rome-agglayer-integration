// "Rome" means any Rome chain, so no chain id is written here. A Rome proxy answers its own Rome-only RPC methods; any other node answers an unknown method
// with JSON-RPC "method not found" (-32601). The probe asks one Rome-only method with no parameters, which changes nothing and reads nothing:
// - an answer, or "invalid params" (-32602) from a Rome proxy that wants parameters: a Rome chain;
// - "method not found" (-32601): not a Rome chain;
// - anything else (a transport failure, a timeout, a provider's own refusal, a client with no request): not decided.
// The creation rule (--gas-limit is refused for a creation on a Rome chain, because Rome's eth_call of a creation answers ok even when it reverts) FAILS CLOSED: a chain that is
// not decided is treated as Rome there, because refusing an override is safe. A guard that must not block the L1 (the placeholder goes to the L1) refuses only on a definite answer.

export type RomeProbe = "rome" | "not-rome" | "unknown";

/** A Rome-only method of the proxy (it asks for parameters: with none it answers "invalid params", which no other node does). */
export const ROME_PROBE_METHOD = "rome_emulateCallAccounts";

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

interface Requester {
  request(args: { method: string; params?: unknown }, options?: { retryCount?: number }): Promise<unknown>;
}

// A client error carries the JSON-RPC code itself (viem's RpcRequestError) or on its cause.
function rpcCode(e: unknown): number | undefined {
  for (let x: unknown = e, i = 0; x && typeof x === "object" && i < 4; x = (x as { cause?: unknown }).cause, i++) {
    const c = (x as { code?: unknown }).code;
    if (typeof c === "number") return c;
  }
  return undefined;
}

const probes = new WeakMap<object, Promise<RomeProbe>>();

async function ask(pub: object): Promise<RomeProbe> {
  const request = (pub as Partial<Requester>).request;
  if (typeof request !== "function") return "unknown";
  try {
    await request.call(pub, { method: ROME_PROBE_METHOD, params: [] }, { retryCount: 0 });
    return "rome";
  } catch (e) {
    const code = rpcCode(e);
    if (code === METHOD_NOT_FOUND) return "not-rome";
    if (code === INVALID_PARAMS) return "rome";
    return "unknown";
  }
}

/** What the node says it is. Asked once per client. */
export function probeRome(pub: object): Promise<RomeProbe> {
  let p = probes.get(pub);
  if (!p) {
    p = ask(pub);
    probes.set(pub, p);
  }
  return p;
}

/** Fail closed: a Rome chain unless the node says plainly it is not. For rules where refusing is the safe side. */
export async function treatAsRome(pub: object): Promise<boolean> {
  return (await probeRome(pub)) !== "not-rome";
}

/** The one refusal for every CLI: a creation on a Rome chain takes no --gas-limit, only the node's estimate. `rome` is treatAsRome of the chain. */
export function refuseGasLimitForRomeCreation(what: string, chainId: number, gasLimit: bigint | undefined, rome: boolean): void {
  if (rome && gasLimit !== undefined) {
    throw new Error(`${what}: --gas-limit is refused for a creation on a Rome chain (chain ${chainId}): an eth_call of a creation answers ok there even when the creation would revert, so nothing can vouch for a limit. Run without --gas-limit: the node's estimate must answer; nothing sent`);
  }
}
