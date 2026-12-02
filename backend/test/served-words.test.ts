// The words the API serves, held to the bridge model: the description, llms.txt, the OpenAPI file and the error catalog say no key
// is held by Solgate that is not, give no cause the model does not, and name no receiver for a failure the API cannot attribute.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "../src/api/openapi/errors.js";
import { buildLlmsTxt } from "../src/api/openapi/llms.js";
import { buildSpec } from "../src/api/openapi/spec.js";

const spec = JSON.stringify(buildSpec());
const llms = buildLlmsTxt();
const yaml = readFileSync(new URL("../../docs/openapi/messages.yaml", import.meta.url), "utf8");

describe("served words against the bridge model", () => {
  it("says Solgate never asks for a key, not that it never holds one (it holds its own: the claim worker's, the attester's and each listed receiver's prepaid key)", () => {
    for (const text of [spec, llms]) {
      expect(text).toContain("Solgate never asks for your key");
      expect(text).not.toMatch(/never holds a key/);
    }
  });

  it("calls the SPL mint the token's mint on Solana, never what it is 'backed by'", () => {
    expect(spec).toContain("The token's SPL mint on Solana.");
    expect(spec).not.toMatch(/backed by/);
  });

  it("gives the zero address one cause in every text: nothing sent there reaches anyone", () => {
    for (const code of ["bad_recipient", "bad_receiver"]) {
      expect(ERROR_CODES[code]?.meaning).toMatch(/zero address: nothing sent there reaches anyone, so nothing is built\.$/);
    }
    for (const text of [spec, llms, yaml]) expect(text).not.toMatch(/nobody could ever claim|can never be claimed|its value is lost|the adapter refuses it|cannot be claimed by anyone/);
    expect(yaml).toContain("nothing sent there reaches anyone");
  });

  it("names receiver_call_failed beside receiver_rejects in every text of message_would_fail, with the receiver's way out", () => {
    const meaning = ERROR_CODES["message_would_fail"]?.meaning ?? "";
    expect(meaning).toContain("`receiver_call_failed`");
    expect(meaning).toContain("one-track rule");
    expect(ERROR_CODES["message_would_fail"]?.action).toContain("cached track");
    for (const text of [spec, yaml]) expect(text).toContain("`receiver_call_failed`");
  });
});
