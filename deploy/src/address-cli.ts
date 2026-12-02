// Usage: echo '{"admin":"0x<key>","seed":"<mnemonic words>"}' | node src/address-cli.ts
// Reads a JSON object from stdin (never from flags, so nothing shows in a process list). A value that
// starts with 0x is a private key, anything else is a mnemonic. Prints {"name":{"address"}}. For a
// mnemonic it adds the private key of account 0, because the local test network wants it next to the mnemonic.
import { readFileSync } from "node:fs";
import { bytesToHex } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";

const input = JSON.parse(readFileSync(0, "utf8")) as Record<string, string>;
const out: Record<string, { address: string; privateKey?: string }> = {};
for (const [name, v] of Object.entries(input)) {
  try {
    if (v.startsWith("0x")) {
      out[name] = { address: privateKeyToAccount(v as `0x${string}`).address };
    } else {
      const a = mnemonicToAccount(v);
      out[name] = { address: a.address, privateKey: bytesToHex(a.getHdKey().privateKey as Uint8Array) };
    }
  } catch {
    // Name the entry only: an error from the library can quote the value.
    console.error(`address-cli: cannot derive an address for ${name}`);
    process.exit(1);
  }
}
console.log(JSON.stringify(out));
