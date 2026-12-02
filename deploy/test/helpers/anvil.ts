// A local anvil for the deploy tests. Anvil has no peer-to-peer networking and no discovery; it
// binds to loopback only and never forks a remote chain. The tests check these arguments.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

// Shanghai is Rome's EVM target. Port 0 picks a free port. The Rome rules follow what the node says it
// is (src/rome-chain.ts), not its chain id: anvil answers "method not found" to the Rome-only method,
// so it is a plain EVM chain; startRomeLike puts a Rome-shaped front on one for the tests that need Rome.
export const anvilArgs = (chainId: number): string[] => ["--host", "127.0.0.1", "--port", "0", "--hardfork", "shanghai", "--chain-id", String(chainId)];
export const ANVIL_ARGS = anvilArgs(31337);

export interface Anvil {
  url: string;
  stop(): void;
}

// `extra` is for a test that needs a looser rule, such as a larger contract size limit.
export async function startAnvil(chainId = 31337, extra: string[] = []): Promise<Anvil> {
  const child: ChildProcess = spawn("anvil", [...anvilArgs(chainId), ...extra], { stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((resolve, reject) => {
    let buf = "";
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      const m = /Listening on 127\.0\.0\.1:(\d+)/.exec(buf);
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`anvil exited with ${code}`)));
  });
  return { url, stop: () => void child.kill() };
}

// A Rome proxy in front of a node (rome-front.ts, its own process): the Rome-only method is answered the way the proxy does ("invalid params" when it gets none),
// everything else goes to the node.
export async function romeFront(upstreamUrl: string): Promise<Anvil> {
  const child: ChildProcess = spawn(process.execPath, [fileURLToPath(new URL("./rome-front.ts", import.meta.url)), upstreamUrl], { stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout?.on("data", (d: Buffer) => {
      const m = /Listening on 127\.0\.0\.1:(\d+)/.exec(d.toString());
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`rome-front exited with ${code}`)));
  });
  return { url, stop: () => void child.kill() };
}

// An anvil behind a Rome-shaped front, for the tests that need a Rome chain; stopping it stops both.
export async function startRomeLike(chainId: number, extra: string[] = []): Promise<Anvil> {
  const anvil = await startAnvil(chainId, extra);
  const front = await romeFront(anvil.url);
  return { url: front.url, stop: () => { front.stop(); anvil.stop(); } };
}
