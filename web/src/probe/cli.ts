// The offline guard CLI: `node guard.mjs [--compute-need N] <probe-file.json>...` reads what the page saved, runs the wallet guard over the wallet's returned bytes
// and prints PASS or FAIL for every check, naming each instruction and address the wallet added. Exit 0 when no file fails (PASS, PASS (partial) and PASS-UNCHANGED all exit 0: read the word), 1 when any fails, 2 on a usage or file error.
// It reads files and prints; it opens no connection.
import { readBundle } from "./bundle";
import { formatReport, resultWord, runGuard } from "./guard";

export const USAGE = "usage: guard.mjs [--compute-need <units>] <probe-file.json> [more files]";

export interface CliIo { read(path: string): string; out(line: string): void }

export function runCli(argv: string[], io: CliIo): number {
  const files: string[] = [];
  let computeNeed: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--compute-need") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n <= 0) { io.out(`--compute-need needs a whole number of units\n${USAGE}`); return 2; }
      computeNeed = n;
    } else if (arg.startsWith("--")) { io.out(`unknown option ${arg}\n${USAGE}`); return 2; }
    else files.push(arg);
  }
  if (files.length === 0) { io.out(USAGE); return 2; }
  let code = 0;
  for (const file of files) {
    try {
      const { bundle, sent, signed } = readBundle(io.read(file));
      const report = runGuard(sent, signed, computeNeed === undefined ? {} : { computeNeed });
      io.out(formatReport(report, `${file}: ${bundle.wallet} on ${bundle.chain}, saved ${bundle.createdAt}`));
      if (bundle.shape) io.out(`  build shape: ${bundle.shape.addresses} addresses, ${bundle.shape.wireBytes} wire bytes, ${bundle.shape.instructions} instruction(s), chain id ${bundle.shape.chainId}, compute-unit limit ${bundle.shape.computeUnitLimit ?? "none"}, estimated gas ${bundle.shape.estimatedGas}, funded address ${bundle.shape.fundedAddress ? "used" : "not used"}`);
      else io.out("  build shape: not recorded in this file");
      io.out(`  RESULT ${report.inconclusive ? "PASS-UNCHANGED (inconclusive)" : resultWord(report)}`);
      if (report.verdict === "FAIL") code = Math.max(code, 1);
    } catch (e) {
      io.out(`${file}: ${e instanceof Error ? e.message : String(e)}`);
      code = 2;
    }
  }
  return code;
}
