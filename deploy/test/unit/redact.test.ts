import { describe, expect, it } from "vitest";
import { redact, secretsFor } from "../../src/redact.ts";

const key = `0x${"ab".repeat(32)}`;

describe("redact", () => {
  it("scrubs the raw RPC URL", () => {
    const url = "https://rpc.example/v1/TOKENVALUE";
    const out = redact(`request to ${url} failed`, secretsFor(url, key));
    expect(out).not.toContain("TOKENVALUE");
    expect(out).toContain("<redacted>");
  });

  it("scrubs the normalised URL that viem prints for a query token with no path", () => {
    const url = "https://rpc.example?token=TOKENVALUE";
    const out = redact("URL: https://rpc.example/?token=TOKENVALUE", secretsFor(url, key));
    expect(out).not.toContain("TOKENVALUE");
  });

  it("scrubs the key with and without 0x, and survives an unparseable URL", () => {
    const secrets = secretsFor("not a url", key);
    const out = redact(`a ${key} b ${key.slice(2)}`, secrets);
    expect(out).not.toContain("abab");
  });
});
