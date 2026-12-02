import { RowError } from "../errors/classes";
import { wordsOf } from "../errors/explain";
// A read-only eth_call against an EVM endpoint (Rome's proxy). No wallet is involved.
/** The raw answer (0x…; "0x" for a call to an address with no code). */
export async function ethCallRaw(url: string, to: string, data: string, f: typeof fetch = fetch): Promise<string> {
  const res = await f(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
  });
  const body = (await res.json()) as { result?: string };
  if (!res.ok || typeof body.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(body.result)) throw new RowError("C30", {}, `status ${res.status}`);
  return body.result;
}

/** The same, answered as a number. */
export async function ethCall(url: string, to: string, data: string, f: typeof fetch = fetch): Promise<bigint> {
  const result = await ethCallRaw(url, to, data, f).catch((e: unknown) => { throw e instanceof RowError ? e : new RowError("C30", {}, wordsOf(e)); });
  return BigInt(result === "0x" ? "0x0" : result);
}
