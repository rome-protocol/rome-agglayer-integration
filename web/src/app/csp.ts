// The page's Content-Security-Policy, built per request (middleware.ts). It is enforcing: a script, a connection or an image the policy does not allow is blocked, and the browser reports it to /csp-report (csp-report/route.ts).
//
// What the page needs, and why each directive is what it is:
// - Scripts: the ones the server renders (they carry the request's nonce) and the chunks those load ('strict-dynamic'). Every inline script of ours carries the nonce, and nothing needs eval. EVM wallets (every
// EIP-6963 provider, and the injected one) and Solana wallets (every wallet-standard wallet) put their provider into the page from their extension (a content script in the page's main world, or a
// chrome-extension:// file), which the page's policy does not govern; the page then only talks to the provider object, so a wallet needs no entry here.
// - Connections: `connect-src` is `'self' https:`. The API and /rpc/solana (the Solana forwarder) are the page's own origin; the Rome proxies are the https addresses the API's chain list gives (publicRpcUrl), so no host
// is written here and a second Rome chain needs no change. Wallet extensions make their own calls outside the page's policy.
// - Images: the page's own origin (the logos are served by the API at /v1/logos, the marks and the guide's screens are files of the app) and data: and blob: (a wallet's icon is a data: URL by the EIP-6963 and
// wallet-standard specifications). No image comes from a third party.
// - Styles: 'unsafe-inline', because React sets style attributes. Fonts: the app's own files. No frames, plugins or foreign forms, and the page cannot be framed.

/** The nonce for a request: 16 random bytes, base64. */
export function makeNonce(random: (a: Uint8Array) => Uint8Array = (a) => crypto.getRandomValues(a)): string {
  return btoa(String.fromCharCode(...random(new Uint8Array(16))));
}

/** The policy's text for one request's nonce. `dev` (next dev) adds what hot reload needs. */
export function contentSecurityPolicy(nonce: string, dev = false): string {
  const directives: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    // The nonce marks the scripts the server renders; 'strict-dynamic' lets those load the chunks they need. 'unsafe-eval' only in development.
    ["script-src", ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'", "data:"]],
    ["connect-src", ["'self'", "https:", ...(dev ? ["http://localhost:*", "ws://localhost:*"] : [])]],
    ["frame-src", ["'none'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
    // Both report channels: report-uri (the older, a JSON `csp-report` body) and report-to (the Reporting API, the group named in REPORTING_ENDPOINTS).
    ["report-uri", [REPORT_PATH]],
    ["report-to", [REPORT_GROUP]],
  ];
  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}

/** The header that carries it: enforcing. */
export const CSP_HEADER = "content-security-policy";

/** Where a browser sends a violation: a route of the app itself (csp-report/route.ts), the same origin as the page. */
export const REPORT_PATH = "/csp-report";
export const REPORT_GROUP = "csp";
/** The Reporting API's endpoint list, for `report-to`. */
export const REPORTING_ENDPOINTS = `${REPORT_GROUP}="${REPORT_PATH}"`;
