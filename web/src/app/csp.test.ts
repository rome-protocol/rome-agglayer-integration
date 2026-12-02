import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config.mjs";
import { middleware, config as middlewareConfig } from "../middleware";
import { CSP_HEADER, REPORTING_ENDPOINTS, REPORT_PATH, contentSecurityPolicy, makeNonce } from "./csp";

const directive = (policy: string, name: string): string[] => (policy.split("; ").find((d) => d.startsWith(`${name} `)) ?? "").split(" ").slice(1);

describe("the page's policy", () => {
  const policy = contentSecurityPolicy("abc123");
  it("carries the request's nonce on scripts, with strict-dynamic, and no eval or inline script in production", () => {
    expect(directive(policy, "script-src")).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
  });
  it("lets the page reach what it reaches today: its own origin (the API, /rpc/solana) and the https proxies of the chain list; wallets need no entry", () => {
    expect(directive(policy, "connect-src")).toEqual(["'self'", "https:"]);
    // No host is named: a second Rome chain, or a new proxy, needs no change here.
    expect(policy).not.toMatch(/romeprotocol|solana\.com/i);
  });
  it("keeps plugins, a changed base address, foreign forms and framing out", () => {
    expect(directive(policy, "object-src")).toEqual(["'none'"]);
    expect(directive(policy, "base-uri")).toEqual(["'self'"]);
    expect(directive(policy, "form-action")).toEqual(["'self'"]);
    expect(directive(policy, "frame-ancestors")).toEqual(["'none'"]);
  });
  it("allows the images the page draws: its own origin (the logos come from the API) and data: and blob: (a wallet's icon is a data: URL), none from a third party", () => {
    expect(directive(policy, "img-src")).toEqual(["'self'", "data:", "blob:"]);
    expect(directive(policy, "frame-src")).toEqual(["'none'"]);
    expect(directive(policy, "font-src")).toEqual(["'self'", "data:"]);
  });
  it("reports a violation to the app's own endpoint, by both report channels", () => {
    expect(directive(policy, "report-uri")).toEqual(["/csp-report"]);
    expect(directive(policy, "report-to")).toEqual(["csp"]);
    expect(REPORT_PATH).toBe("/csp-report");
    expect(REPORTING_ENDPOINTS).toBe('csp="/csp-report"');
  });
  it("adds eval and the local hot-reload sockets in development only", () => {
    const dev = contentSecurityPolicy("n", true);
    expect(directive(dev, "script-src")).toContain("'unsafe-eval'");
    expect(directive(dev, "connect-src")).toContain("ws://localhost:*");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).not.toContain("localhost");
  });
  it("makes a new 16-byte nonce each time", () => {
    const a = makeNonce();
    expect(a).not.toBe(makeNonce());
    expect(atob(a)).toHaveLength(16);
  });
});

describe("the middleware", () => {
  const run = () => middleware(new NextRequest("https://solgate.example/"));
  it("ships the policy enforcing, with the reporting endpoint, and never as Report-Only", () => {
    const res = run();
    expect(CSP_HEADER).toBe("content-security-policy");
    expect(res.headers.get("content-security-policy")).toContain("script-src");
    expect(res.headers.get("reporting-endpoints")).toBe('csp="/csp-report"');
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
    expect(readFileSync(new URL("../middleware.ts", import.meta.url), "utf8")).not.toMatch(/report-only/i);
  });
  it("hands the page the same nonce and policy on the request, and a new nonce for each request", () => {
    const a = run();
    const nonce = a.headers.get("x-middleware-request-x-nonce")!;
    expect(a.headers.get("content-security-policy")).toContain(`'nonce-${nonce}'`);
    expect(a.headers.get("x-middleware-request-content-security-policy")).toContain(`'nonce-${nonce}'`);
    expect(run().headers.get("x-middleware-request-x-nonce")).not.toBe(nonce);
  });
  it("covers the pages (the Terms and the Risk Notice too), not the build's files, the images, the link card, the Solana forwarder or the report endpoint", () => {
    const re = new RegExp(`^${middlewareConfig.matcher[0]}$`);
    for (const path of ["/", "/how-it-works", "/activity", "/transfers/abc", "/terms", "/risk"]) expect(re.test(path), path).toBe(true);
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/rpc/solana", "/csp-report", "/favicon.ico", "/manifest.webmanifest", "/icon.svg", "/apple-icon.png", "/solgate-card.png", "/brand/logomark-purple.svg", "/guide/card.webp"]) expect(re.test(path), path).toBe(false);
  });
});

describe("the server's headers", () => {
  it("names no framework, and takes the browser's camera, microphone, location and payment away", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    const rules = await nextConfig.headers!();
    const policy = rules.flatMap((r) => r.headers).find((h) => h.key === "Permissions-Policy");
    expect(policy?.value).toBe("camera=(), microphone=(), geolocation=(), payment=()");
  });
  it("switches the image optimizer off: no file imports next/image", () => {
    expect(nextConfig.images).toEqual({ unoptimized: true });
  });
});
