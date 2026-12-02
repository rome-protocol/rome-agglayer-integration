// Build-time settings. Only NEXT_PUBLIC names reach the browser, and none of them is secret. The Solana endpoint carries a key, so it stays on the server behind /rpc/solana.
//
// No network is chosen here, and no Rome chain: the Rome chain id, its proxy and program, Ethereum's chain id and the Solana cluster with its explorer all come from the API (app/network.ts, app/rome.ts),
// which reads them from the registry. Each name is read as a literal, because Next replaces `process.env.NEXT_PUBLIC_X` in the page only where it is written out.

export const config = {
  /** Where the API lives. Empty: the same origin, which is how the edge routes it. */
  apiBase: (process.env["NEXT_PUBLIC_API_BASE_URL"] ?? "").replace(/\/+$/, ""),
} as const;
