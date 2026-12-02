// llms.txt: the short guide a program reads first, served at GET /v1/llms.txt with AGGLAYER_AGENT_ACCESS on.
// It carries no host, address or setting name (backend/test/llms.test.ts holds it to the same gate as the description): the examples take the host from `$SOLGATE`.
// The error table is generated from the description's own table (errors.ts), here and in the public guide. The examples are run against a fake host in the tests.
import { ERROR_CODES, type Retry } from "./errors.js";

const RETRY: Record<Retry, string> = { never: "Fix the request", later: "Wait, then repeat", after: "Do the named thing, then repeat" };

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

/** The error table as markdown, one row per code, from the description's table. The public guide embeds the same text between two marker comments. */
export function errorTableMarkdown(): string {
  const rows = Object.entries(ERROR_CODES).map(([code, i]) => `| \`${code}\` | ${i.status.join(", ")} | ${cell(i.meaning)} | ${cell(i.action)} | ${RETRY[i.retry]} |`);
  return ["| Code | Status | What it means | What to do | Retry |", "|---|---|---|---|---|", ...rows].join("\n");
}

const HEAD = `# Solgate

> Solgate bridges tokens and messages between a Rome chain and the other chains it serves (Ethereum and other AggLayer chains). This file is for a program that calls the API. It is the Solgate API under \`/v1\`, not the Rome Bridge API, which is a different service that has some routes with the same names.

**No key, token or signature is needed to call the API, and Solgate never asks for your key.** Every answer is a list of unsigned steps. You sign and send each one yourself, each on its own chain, and you pay that chain's gas.

- The host: the one you read this file from. The examples write it as \`$SOLGATE\`.
- The whole API as a machine-readable description (OpenAPI 3.1): \`GET /v1/openapi.json\` or \`GET /v1/openapi.yaml\`. It lists every route, the step kinds, the statuses and every error code with what to do.
- Name yourself in the \`User-Agent\` header, with a way to reach you (the examples write it as \`$AGENT\`). Requests are limited per client address: a 429 means wait a minute and back off further on each repeat.
- Browsers on other origins cannot call these routes (no CORS header is sent). A server or a command line can.
- There are no webhooks or streams. You poll.
- Amounts are whole numbers as text, in the token's base units (its \`decimals\`).
- Use only the routes in the description. A route behind a switch answers 404 while the switch is off; read \`GET /v1/switches\` first.

The examples below use these names: \`$SOLGATE\` (the host), \`$AGENT\` (your User-Agent), \`$ACCOUNT\` (your EVM wallet), \`$RECIPIENT\` (who receives), \`$TOKEN\` (a token's address on the Rome chain, from \`/v1/tokens\`), \`$OTHER_NET\` (another chain's network id, from \`/v1/chains\`), \`$OTHER_TOKEN\` (the token's address on that chain), \`$AMOUNT\` (in base units), \`$TRANSFER\` and \`$MESSAGE\` (an id the API gave you).

## 1. Which features are on

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/switches"
\`\`\`

A boolean per feature. \`outbound\` and \`inbound\` say whether sending out of and into the Rome chain is open; \`messages\` says whether the message routes answer.

## 2. Chains

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/chains"
\`\`\`

Each chain has a \`networkId\` (the AggLayer id, used in every route), a \`name\`, a \`chainId\` (the EVM id, for your wallet), the coin, an explorer, often a public node (\`publicRpcUrl\`), and measured transfer times in seconds (\`etaInSeconds\` into the Rome chain, \`etaOutSeconds\` out of it). The Rome chain has \`kind: "rome"\`. \`claimOnChain: "user"\` means you send the claim on that chain and pay its gas. Bring your own node for chains with no \`publicRpcUrl\`.

## 3. Tokens

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/tokens"
\`\`\`

The tokens Solgate carries. Each has \`address\` (its address on the Rome chain), \`mint\` (the Solana mint behind it), \`decimals\`, and \`evm\` (its address on each other chain, by network id, null where it is not carried). A token that is not in this list is not sent. Every amount in this API is in the token's \`decimals\`. A token born on another chain may also carry \`splDecimals\`: the token at \`address\` on the Rome chain counts in those on chain, so a balance you read from the chain yourself is smaller by 10^(decimals - splDecimals); \`GET /v1/balances\` answers in \`decimals\`. For a token not in the list, \`GET /v1/tokens/info\`, \`/v1/tokens/origin\` and \`GET /v1/rome/copy\` say what Solgate knows of it.

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/tokens/info?network=$OTHER_NET&address=$OTHER_TOKEN"
\`\`\`

## 4. Balances

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/balances?token=$TOKEN&evm=$ACCOUNT"
\`\`\`

The token's balance of the address on the Rome chain and on every other chain. A chain that did not answer has \`amount: null\` and \`error: "unavailable"\`; the others still answer.

## 5. Quote: what a transfer costs and the steps to make it

Out of the Rome chain: the token is named by its Rome address, \`destination\` is the other chain.

\`\`\`bash
curl -s -G -A "$AGENT" "$SOLGATE/v1/quote" --data-urlencode "direction=out" --data-urlencode "amount=$AMOUNT" --data-urlencode "token=$TOKEN" --data-urlencode "destination=$OTHER_NET" --data-urlencode "account=$ACCOUNT" --data-urlencode "recipient=$RECIPIENT"
\`\`\`

Into the Rome chain: the token is named by its address on the other chain (\`source\`), with where it was born.

\`\`\`bash
curl -s -G -A "$AGENT" "$SOLGATE/v1/quote" --data-urlencode "direction=in" --data-urlencode "amount=$AMOUNT" --data-urlencode "token=$OTHER_TOKEN" --data-urlencode "source=$OTHER_NET" --data-urlencode "originNetwork=$OTHER_NET" --data-urlencode "originToken=$OTHER_TOKEN" --data-urlencode "account=$ACCOUNT" --data-urlencode "recipient=$RECIPIENT"
\`\`\`

\`account\` is your EVM wallet and \`recipient\` the address that receives. Without both, the answer prices the transfer and \`steps\` is null. Into the Rome chain only an EVM wallet signs. The answer's \`sourceGas\` and \`claimCost\` are estimates, \`etaSeconds\` the measured time, and \`unavailable\` says why a line could not be priced.

## 6. Sign and send the steps, in order

\`steps\` is the exact list to sign, with what is already done left out. For an EVM wallet every step has \`kind: "evm-tx"\`: send a transaction on the chain \`networkId\`, to \`to\`, with \`data\` and \`value\` (wei, as text) from your wallet, and wait for it to be mined before the next. A one-time grant (\`oneTime: true\`) comes first when it is short. A quote is a 30 second snapshot with no expiry time: before you sign a step, run its \`skipIf\` read again (\`read: "evm-call"\`: call \`to\` with \`data\` on \`networkId\`; if the answer, read as a number, is at least \`atLeast\`, the step is done and you skip it). The last step of a quote is \`send\`.

## 7. Record the send

\`\`\`json
POST /v1/transfers
{ "networkId": <the network the transaction was sent on>, "txHash": "<the mined send transaction>" }
\`\`\`

Send it as JSON (\`content-type: application/json\`). Everything else is read from the transaction's receipt. The answer is 201 with \`transfer.id\`; the same transaction again answers 200 with the same row.

## 8. Follow it

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/transfers/$TRANSFER"
curl -s -A "$AGENT" "$SOLGATE/v1/transfers?wallet=$ACCOUNT&limit=20"
\`\`\`

Poll the first until \`transfer.status\` is \`ready_to_claim\` (then claim), or \`claimed\` or \`received\` (nothing is left to do). A deposit Solgate claims for you (\`autoClaim: true\`) normally goes from \`settled\` to \`claimed\`; if Solgate leaves it, it reaches \`ready_to_claim\` and you claim it. The statuses, in order: \`sent\` (recorded), \`certified\` (the origin chain's block is final), \`settled\` (the certificate is on Ethereum), \`ready_to_claim\` (claim now), \`claimed\`, \`received\` (delivered; the record is closed). Waits run from minutes to over an hour: use \`etaSeconds\` and back off. \`needsAttention: true\` means look at the record. The second route lists a wallet's transfers, newest first; \`status=claimable\` lists only those that need you.

## 9. Claim

\`\`\`bash
# expect 409 not_claimable
curl -s -A "$AGENT" "$SOLGATE/v1/transfers/$TRANSFER/claim"
\`\`\`

A transfer that is not ready, or is already complete, is refused as 409 \`not_claimable\` with a \`reason\` (the example above is a complete one, \`complete\`). Once a transfer is \`ready_to_claim\`, the same call returns the step that finishes it: send it on the destination chain from your EVM wallet; the claimer pays that chain's gas. Into the Rome chain the claim is on the Rome chain, and some deposits are claimed for you (\`autoClaim: true\` on the transfer). An answer with \`steps: []\` and a \`state\` or \`message\` says nothing is left to sign.

## 10. Messages

A message goes from a contract on one chain to a contract on another, and one end is the Rome chain. They answer only while \`messages\` is on in \`GET /v1/switches\`.

\`\`\`json
POST /v1/messages/send
{ "from": <source network id>, "to": <destination network id>, "receiver": "<contract on the destination>", "data": "<0x hex>", "wallet": "<your EVM wallet>" }
\`\`\`

The answer has \`steps\` to sign as in step 6 (an \`evm-tx\` to the source chain's bridge). Then record the mined transaction with \`POST /v1/messages\` and \`{ "networkId", "txHash" }\`, follow it, and claim it:

\`\`\`bash
curl -s -A "$AGENT" "$SOLGATE/v1/messages/$MESSAGE"
curl -s -A "$AGENT" "$SOLGATE/v1/messages/$MESSAGE/claim"
\`\`\`

\`GET /v1/messages\` lists by \`wallet\`, \`sender\` or \`receiver\`, or follows a feed with \`since\`. \`GET /v1/messages/{id}/proof\` gives the raw proof. A claim that would fail on the destination comes back as 409 \`message_would_fail\` and nothing is built.

## 11. The SDK

\`@rome-protocol/sdk\` (from the \`rome-protocol/rome-sdk-ts\` repository, tag v0.6.0 or later) has a client for the message routes: \`createMessagesClient({ base })\` from \`@rome-protocol/sdk/messages\`, with \`sendStep\`, \`record\`, \`list\`, \`get\`, \`proof\`, \`claimStep\`, \`claimSteps\` and \`waitReady\`. It never signs: it hands back steps. For the token routes above, call the API with curl or \`fetch\` and sign with your own wallet library. The SDK's \`bridge\` module is for the Rome Bridge API: do not use it with Solgate.

## 12. Errors

Every error is \`{ "error": <code>, "message": <words> }\`, sometimes with more fields. Branch on the code, never on the words. A body that is not JSON came from the edge (a rate limit or a gateway): treat 429 and 5xx as retry. A path that is not a route, or a route whose switch is off, is answered 404 by the server itself as \`{ statusCode, error, message }\`, with no code from the table, as is a body that is not valid JSON (400) or a body sent with a content type other than application/json (415).

`;

/** The whole text. */
export function buildLlmsTxt(): string {
  return `${HEAD}${errorTableMarkdown()}\n`;
}

const ERRORS_BLOCK = /(<!-- errors:begin -->\n)[\s\S]*?(\n<!-- errors:end -->)/;

/** A guide with the text between its two error-table markers replaced by the current table (a guide with no markers is returned as it is). */
export function fillErrorTable(guide: string): string {
  return guide.replace(ERRORS_BLOCK, (_m, begin: string, end: string) => `${begin}${errorTableMarkdown()}${end}`);
}
