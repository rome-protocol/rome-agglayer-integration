// A Rome proxy in front of a node, as its own process (the tests run the CLIs with spawnSync, which would stall a server in the test's own process).
// Usage: node rome-front.ts <upstream url>. Prints "Listening on 127.0.0.1:<port>". Loopback only. The Rome-only method is answered the way the proxy
// answers it with no parameters ("invalid params"); everything else goes to the upstream.
import { createServer } from "node:http";
import { ROME_PROBE_METHOD } from "../../src/rome-chain.ts";

const upstream = process.argv[2];
if (!upstream) throw new Error("usage: rome-front.ts <upstream url>");

interface RpcCall { jsonrpc: "2.0"; id: unknown; method: string; params?: unknown }

const forward = async (call: RpcCall): Promise<unknown> => {
  if (call.method === ROME_PROBE_METHOD) return { jsonrpc: "2.0", id: call.id, error: { code: -32602, message: "Invalid params", data: "No more params" } };
  const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call) });
  return res.json();
};

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (d: Buffer) => (body += d.toString()));
  req.on("end", () => {
    const parsed = JSON.parse(body) as RpcCall | RpcCall[];
    const answer = Array.isArray(parsed) ? Promise.all(parsed.map(forward)) : forward(parsed);
    answer.then((a) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(a)), () => res.writeHead(502).end("{}"));
  });
});
server.listen(0, "127.0.0.1", () => console.log(`Listening on 127.0.0.1:${(server.address() as { port: number }).port}`));
