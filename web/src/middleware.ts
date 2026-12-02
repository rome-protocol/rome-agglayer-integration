import { NextResponse, type NextRequest } from "next/server";
import { CSP_HEADER, REPORTING_ENDPOINTS, contentSecurityPolicy, makeNonce } from "./app/csp";

/**
 * The page's policy, with a nonce for each request. The request carries the policy and the nonce on to the page (Next puts the nonce on the scripts it renders; the layout puts it on its own inline script), and the
 * response carries the policy to the browser, enforcing, with the endpoint violations are reported to (app/csp.ts).
 */
export function middleware(req: NextRequest) {
  const nonce = makeNonce();
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV !== "production");
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set(CSP_HEADER, policy);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set(CSP_HEADER, policy);
  res.headers.set("reporting-endpoints", REPORTING_ENDPOINTS);
  return res;
}

// The pages only: not the build's files, the images, the link card, the Solana forwarder or the report endpoint.
export const config = {
  matcher: ["/((?!_next/static|_next/image|rpc/|csp-report|favicon.ico|manifest.webmanifest|icon.svg|apple-icon.png|solgate-card.png|brand/|guide/).*)"],
};
