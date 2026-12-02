// The reading half of the example checker (src/api/openapi/curl.ts, validate.ts): which commands of a guide are examples, which are read-only, and what a live answer is held to.
import { describe, expect, it } from "vitest";
import { CurlError, extractExamples, parseCurl, words } from "../src/api/openapi/curl.js";
import { validate } from "../src/api/openapi/validate.js";
import { buildSpec } from "../src/api/openapi/spec.js";

const V = { SOLGATE: "https://host.test", AGENT: "a (b)", TOKEN: "0xabc" };

describe("extractExamples", () => {
  const text = [
    "Some words with curl in them and a `curl inline` that is not a block.",
    "```bash",
    "export SOLGATE=https://host.test",
    "curl -s \"$SOLGATE/v1/chains\"",
    "```",
    "```json",
    "curl not-an-example",
    "```",
    "```bash",
    "# expect 400 bad_amount",
    "curl -sG \"$SOLGATE/v1/quote\" \\",
    "  --data-urlencode \"amount=0\" \\",
    "  --data-urlencode \"direction=out\"",
    "curl -s -X POST \"$SOLGATE/v1/transfers\" -d '{}' | jq .",
    "```",
  ].join("\n");

  it("finds the curl commands of bash blocks only, joins continued lines, and keeps the expectation and the line", () => {
    const ex = extractExamples(text);
    expect(ex.map((e) => e.line)).toEqual([4, 11, 14]);
    expect(ex[0]!.command).toBe("curl -s \"$SOLGATE/v1/chains\"");
    expect(ex[0]!.expect).toBeNull();
    expect(ex[1]!.command).toBe("curl -sG \"$SOLGATE/v1/quote\" --data-urlencode \"amount=0\" --data-urlencode \"direction=out\"");
    expect(ex[1]!.expect).toEqual({ status: 400, code: "bad_amount" });
    expect(ex[2]!.expect).toBeNull();
  });

  it("finds nothing in a text with no block", () => {
    expect(extractExamples("curl -s x\nno fence")).toEqual([]);
  });
});

describe("parseCurl", () => {
  it("builds a GET from an address in double quotes with variables, and carries the headers", () => {
    const c = parseCurl("curl -s -A \"$AGENT\" -H 'accept: application/json' \"$SOLGATE/v1/tokens/info?address=$TOKEN\"", V);
    expect(c).toEqual({ method: "GET", url: "https://host.test/v1/tokens/info?address=0xabc", headers: [["user-agent", "a (b)"], ["accept", "application/json"]], write: false });
  });

  it("folds -G and --data-urlencode into the query, encoding the values", () => {
    const c = parseCurl("curl -G \"$SOLGATE/v1/quote\" --data-urlencode 'x=a b&c' --data-urlencode \"token=$TOKEN\"", V);
    expect(c.method).toBe("GET");
    expect(c.write).toBe(false);
    expect(c.url).toBe(`https://host.test/v1/quote?x=a%20b%26c&token=${V.TOKEN}`);
  });

  it("reads bundled short switches as each one alone", () => {
    expect(parseCurl("curl -sG \"$SOLGATE/v1/quote\" --data-urlencode a=b", V)).toMatchObject({ method: "GET", url: "https://host.test/v1/quote?a=b", write: false });
    expect(parseCurl("curl -fsS \"$SOLGATE/v1/x\"", V).write).toBe(false);
  });

  it("calls a body, a method other than GET, or --data-urlencode without -G a write, which is never run", () => {
    expect(parseCurl("curl -X POST \"$SOLGATE/v1/transfers\"", V).write).toBe(true);
    expect(parseCurl("curl \"$SOLGATE/v1/transfers\" -H 'content-type: application/json' -d '{\"a\":1}'", V).write).toBe(true);
    expect(parseCurl("curl \"$SOLGATE/v1/quote\" --data-urlencode a=b", V)).toMatchObject({ method: "POST", write: true });
    expect(parseCurl("curl --json '{}' \"$SOLGATE/v1/x\"", V).write).toBe(true);
  });

  it("does not substitute inside single quotes, and ends the command at a pipe", () => {
    expect(parseCurl("curl '$SOLGATE/v1/x' | jq .", V).url).toBe("$SOLGATE/v1/x");
    expect(words("curl \"$SOLGATE/v1/x\" | jq . > out", V)).toEqual(["curl", "https://host.test/v1/x"]);
    expect(words("curl ${SOLGATE}/v1/x", V)).toEqual(["curl", "https://host.test/v1/x"]);
  });

  it("refuses what it cannot read, so nothing is run as something other than what it shows", () => {
    expect(() => parseCurl("curl \"$SOLGATE/v1/$UNKNOWN\"", V)).toThrow(/unbound variable \$UNKNOWN/);
    expect(() => parseCurl("curl --proxy x \"$SOLGATE\"", V)).toThrow(/unsupported curl option --proxy/);
    expect(() => parseCurl("curl 'a", V)).toThrow(CurlError);
    expect(() => parseCurl("curl", V)).toThrow(/no address/);
    expect(() => parseCurl("curl a b", V)).toThrow(/second address/);
  });
});

describe("validate", () => {
  const spec = buildSpec() as never;
  const ok = (schema: unknown, v: unknown) => validate(schema as never, v, spec);

  it("checks types, required fields, patterns, enums, consts, items and ranges", () => {
    const s = { type: "object", required: ["a"], properties: { a: { type: "integer", minimum: 1 }, b: { type: "string", pattern: "^0x" }, c: { enum: ["x", "y"] }, d: { type: "array", items: { type: "boolean" } }, e: { const: true } } };
    expect(ok(s, { a: 2, b: "0xaa", c: "x", d: [true], e: true, extra: 1 })).toEqual([]);
    expect(ok(s, {})).toEqual(["$: lacks a"]);
    expect(ok(s, { a: 0 })).toEqual(["$.a: 0 is below 1"]);
    expect(ok(s, { a: 1.5 })[0]).toMatch(/\$\.a: is number/);
    expect(ok(s, { a: 1, b: "zz" })[0]).toMatch(/\$\.b: .* does not match/);
    expect(ok(s, { a: 1, c: "z" })[0]).toMatch(/\$\.c: "z" is not one of/);
    expect(ok(s, { a: 1, d: [true, "no"] })[0]).toMatch(/\$\.d\[1\]: is string/);
    expect(ok(s, { a: 1, e: false })[0]).toMatch(/\$\.e: is not true/);
  });

  it("takes a type list, a null choice in oneOf, allOf, additionalProperties and $ref", () => {
    expect(ok({ type: ["object", "null"] }, null)).toEqual([]);
    expect(ok({ oneOf: [{ type: "string" }, { type: "null" }] }, null)).toEqual([]);
    expect(ok({ oneOf: [{ type: "string" }, { type: "null" }] }, 3)[0]).toMatch(/fits 0 of the oneOf/);
    expect(ok({ allOf: [{ type: "object", required: ["a"] }, { type: "object", required: ["b"] }] }, { a: 1 })).toEqual(["$: lacks b"]);
    expect(ok({ type: "object", additionalProperties: { type: "string" } }, { k: 1 })[0]).toMatch(/\$\.k: is integer/);
    expect(ok({ $ref: "#/components/schemas/Ready" }, { ok: true })).toEqual([]);
    expect(ok({ $ref: "#/components/schemas/Ready" }, {})).toEqual(["$: lacks ok"]);
    expect(ok({ $ref: "#/components/schemas/Nope" }, {})[0]).toMatch(/does not resolve/);
  });

  it("holds a made-up transfer answer to the description's Transfer schema", () => {
    const good = { transfer: { id: "6833d86d-25d3-407f-ae01-ff584828cb34", direction: "in", source: { networkId: 0, name: "x" }, destination: { networkId: 74, name: "y" }, amount: "0", recipient: "r", status: "received", needsAttention: false, toSolanaWallet: false, fromSolanaWallet: false, stages: [], createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" } };
    expect(ok({ $ref: "#/components/schemas/TransferAnswer" }, good)).toEqual([]);
    expect(ok({ $ref: "#/components/schemas/TransferAnswer" }, { transfer: { ...good.transfer, status: "lost" } })[0]).toMatch(/status: "lost" is not one of/);
  });
});
