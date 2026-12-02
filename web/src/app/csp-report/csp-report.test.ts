import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { originOnly, pathOnly, violationsOf } from "./report";

const post = (body: unknown, type = "application/csp-report", ip = "203.0.113.7") =>
  POST(new Request("https://solgate.example/csp-report", { method: "POST", headers: { "content-type": type, "x-real-ip": ip }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const legacy = { "csp-report": { "document-uri": "https://solgate.example/?tab=claim&addr=zzqq#frag", "violated-directive": "connect-src 'self' https:", "effective-directive": "connect-src", "blocked-uri": "http://evil.example/path?q=zzqq", disposition: "enforce", "script-sample": "sample-code-zzqq" } };
afterEach(() => vi.restoreAllMocks());

describe("what a report keeps", () => {
  it("reduces a URL to its origin, or its scheme for inline, data and extension resources, and an address to its path", () => {
    expect(originOnly("https://cdn.example/a/b.png?x=1")).toBe("https://cdn.example");
    expect(originOnly("inline")).toBe("inline");
    expect(originOnly("data:image/png;base64,AAAA")).toBe("data:");
    expect(originOnly("chrome-extension://abcdef/inpage.js")).toBe("chrome-extension:");
    expect(originOnly(undefined)).toBe("");
    expect(pathOnly("https://solgate.example/how-it-works?x=1#y")).toBe("/how-it-works");
    expect(pathOnly("not a url")).toBe("");
  });
  it("reads both report formats and nothing else", () => {
    expect(violationsOf(legacy)).toEqual([{ directive: "connect-src", blocked: "http://evil.example", page: "/", disposition: "enforce" }]);
    const api = [{ type: "csp-violation", body: { effectiveDirective: "img-src", blockedURL: "https://x.example/p.png", documentURL: "https://solgate.example/risk", disposition: "report" } }, { type: "deprecation", body: {} }];
    expect(violationsOf(api)).toEqual([{ directive: "img-src", blocked: "https://x.example", page: "/risk", disposition: "report" }]);
    expect(violationsOf("nope")).toEqual([]);
    expect(violationsOf(null)).toEqual([]);
  });
  it("never keeps a query, a fragment or a script sample", () => {
    const line = JSON.stringify(violationsOf(legacy));
    for (const s of ["zzqq", "frag", "tab=claim", "/path"]) expect(line).not.toContain(s);
  });
});

describe("the report endpoint", () => {
  it("answers 204 with no body and logs one line of the kept fields", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post(legacy, "application/csp-report", "198.51.100.1");
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toEqual({ event: "csp_violation", directive: "connect-src", blocked: "http://evil.example", page: "/", disposition: "enforce" });
  });
  it("takes the Reporting API's type too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await post([], "application/reports+json", "198.51.100.2")).status).toBe(204);
  });
  it("refuses another content type and a body over the cap, and answers 204 to junk without logging it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await post("x", "text/plain", "198.51.100.3")).status).toBe(415);
    const big = await POST(new Request("https://solgate.example/csp-report", { method: "POST", headers: { "content-type": "application/json", "content-length": "99999" }, body: "{}" }));
    expect(big.status).toBe(413);
    expect((await post("{not json", "application/json", "198.51.100.3")).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });
  it("limits a client: after a burst the reports are answered and dropped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 40; i++) expect((await post(legacy, "application/csp-report", "198.51.100.99")).status).toBe(204);
    expect(warn.mock.calls.length).toBe(20);
  });
});
