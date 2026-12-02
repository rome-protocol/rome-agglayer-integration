// The description of the whole public API, OpenAPI 3.1, built from code: the routes (paths.ts, paths-messages.ts), the schemas, and the table of error codes (errors.ts).
// Served at GET /v1/openapi.json and GET /v1/openapi.yaml with AGGLAYER_AGENT_ACCESS on. backend/test/openapi.test.ts holds it to the router, to the error codes in the source, and to the rule that no internal name is served.
import { ERROR_CODES } from "./errors.js";
import { messagePaths, messageSchemas } from "./paths-messages.js";
import { paths } from "./paths.js";
import { schemas } from "./schemas.js";

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

const INTRO = `Solgate bridges tokens and messages between a Rome chain and the other chains Solgate serves (Ethereum and other AggLayer chains), and between a Solana wallet or an EVM wallet and the Rome chain.

**No key, token or signature is needed to call this API, and Solgate never asks for your key.** Every answer is a list of unsigned **steps**. You sign and send each one yourself, in order, each on its own chain, and you pay that chain's gas.

**The flow**
1. \`GET /v1/switches\`: which features this Solgate has on. A route behind a switch answers 404 while it is off.
2. \`GET /v1/chains\` and \`GET /v1/tokens\`: the chains and the tokens. A token that is not in the list is not sent.
3. \`GET /v1/quote\`: name the direction, token and amount, your wallet (\`account\` for an EVM wallet, \`solanaWallet\` for a Solana wallet) and a \`recipient\`. The answer prices the transfer and carries the \`steps\`.
4. Sign and send each step in order. A step whose \`skipIf\` read already holds is skipped; read it again just before signing, because a quote is a 30 second snapshot with no expiry time.
5. \`POST /v1/transfers\` with the network and the transaction hash of the \`send\` step once it is mined. Recording is idempotent: the same transaction again answers 200.
6. Poll \`GET /v1/transfers/{id}\` until \`status\` is \`ready_to_claim\` (then step 7), or \`claimed\` or \`received\` (done). A deposit with \`autoClaim: true\` is normally claimed for you and goes from \`settled\` to \`claimed\`; when Solgate leaves it, it shows \`ready_to_claim\` and you claim it as in step 7. There are no webhooks or streams. Waits can run to an hour or more.
7. \`GET /v1/transfers/{id}/claim\` returns the claim step. Send it on the destination chain; the claimer pays that chain's gas. An answer with no steps and a \`state\` says nothing is left to sign.

**Steps.** Each step has a \`kind\` that says how to sign and send it (see the \`Step\` schema): \`evm-tx\`, \`rome-call-from-solana\`, \`solana-instructions\` or \`solana-receive\`. A step's \`value\` is in wei of the chain's coin and every amount is in base units, as text.

**Errors.** Every error is \`{ "error": <code>, "message": <words>, ... }\`. The \`ErrorCode\` schema lists every code with its status, what it means and what to do. A program branches on the code, never on the words. A 429 \`rate_limited\` means wait a minute and back off further on each repeat; a 503 \`upstream_unavailable\` means ask again in a few seconds.

**Limits.** Requests are limited per client address. Name yourself in the \`User-Agent\` header. Browsers on other origins cannot call these routes: no CORS header is sent, except by the read routes of the token logos and token JSON.`;

const TAGS = [
  ["Discovery", "What this Solgate offers: its switches, its chains, this description and a short guide for programs (`GET /v1/llms.txt`)."],
  ["Tokens", "The token list, and facts about a token or a Solana mint."],
  ["Bridging", "Quotes, the steps of a transfer, and balances."],
  ["Transfers", "Record a deposit, follow it, and finish it with a claim."],
  ["Messages", "Cross-chain messages: build the send, record it, follow it, claim it."],
  ["Listing a token", "Making a token born on another chain bridgeable, and adding a Solana token."],
  ["Page only", "Used by the Solgate page; a program calling the API does not need them."],
].map(([name, description]) => ({ name: name!, description: description! }));

/** The shared answer of an error status: the codes it comes with, from the table. */
function errorAnswers(): Record<string, Json> {
  const out: Record<string, Json> = {};
  const framework = "A path that is not a route, a body that is not valid JSON, a body sent with a content type other than application/json, or a failure nobody planned for is answered by the server itself as `{ statusCode, error, message }`, with no code from the table.";
  for (const status of [400, 401, 403, 404, 409, 415, 429, 500, 503]) {
    const codes = Object.entries(ERROR_CODES).filter(([, i]) => i.status.includes(status)).map(([c]) => `\`${c}\``);
    out[`Error${status}`] = {
      description: `Status ${status}. Codes: ${codes.join(", ")}. What each means and what to do is in the \`ErrorCode\` schema.${[400, 404, 415, 500].includes(status) ? ` ${framework}` : ""}`,
      content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
    };
  }
  return out;
}

export function buildSpec(): { [k: string]: Json } {
  return {
    openapi: "3.1.0",
    info: { title: "Solgate API", version: "1.0.0", description: INTRO },
    servers: [{ url: "/" }],
    tags: TAGS,
    paths: { ...paths(), ...messagePaths() },
    components: { schemas: { ...schemas(), ...messageSchemas() }, responses: errorAnswers() },
  };
}
