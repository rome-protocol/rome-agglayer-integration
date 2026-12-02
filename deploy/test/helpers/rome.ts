// A node's answer to the Rome probe (src/rome-chain.ts), for the fakes of the unit tests.
import { ROME_PROBE_METHOD } from "../../src/rome-chain.ts";

export type FakeNode = "rome" | "not-rome" | "unreachable" | "refuses";

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { name: "RpcRequestError", code });

/** A viem-shaped request: a Rome proxy answers the Rome-only method with "invalid params", any other node says "method not found". */
export const fakeRequest = (node: FakeNode, calls?: string[]) => async ({ method }: { method: string }): Promise<unknown> => {
  calls?.push(method);
  if (method !== ROME_PROBE_METHOD) throw rpcError(-32601, `the method ${method} does not exist`);
  switch (node) {
    case "rome": throw rpcError(-32602, "Invalid params");
    case "not-rome": throw rpcError(-32601, `the method ${method} does not exist/is not available`);
    case "refuses": throw rpcError(-32005, "rate limited");
    case "unreachable": throw Object.assign(new Error("HTTP request failed: fetch failed"), { name: "HttpRequestError" });
  }
};
