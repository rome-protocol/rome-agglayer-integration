import { describe, expect, it, vi } from "vitest";
import { SERVER_CACHE_MS, SERVER_TIMEOUT_MS, createThemeOn, serverRoot } from "./themeServer";

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const switches = (theme?: unknown) => ({ outbound: true, inbound: true, ...(theme === undefined ? {} : { theme }) });

describe("the server reads the theme switch for the first HTML", () => {
  it("asks the API's /v1/switches, fresh, as the project's own contact", async () => {
    const f = vi.fn(async () => ok(switches("on")));
    const on = createThemeOn({ base: "http://api.example:8080", fetch: f as unknown as typeof fetch });
    expect(await on()).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.example:8080/v1/switches");
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get("user-agent")).toContain("rome@romeprotocol.com");
  });
  it("a trailing slash on the base is dropped", async () => {
    const f = vi.fn(async () => ok(switches("on")));
    await createThemeOn({ base: "http://api.example/", fetch: f as unknown as typeof fetch })();
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("http://api.example/v1/switches");
  });
  it("is on only when the switch is on for everyone", async () => {
    const answer = async (theme: unknown) => createThemeOn({ base: "http://api", fetch: (async () => ok(switches(theme))) as unknown as typeof fetch })();
    expect(await answer("on")).toBe(true);
    expect(await answer("off")).toBe(false);
    expect(await answer(undefined)).toBe(false);
    expect(await answer({ wallets: ["abc"] })).toBe(false);
    expect(await answer(true)).toBe(false);
    expect(await answer(["on"])).toBe(false);
  });
  it("a failure renders nothing new: an error, a refusal, a body that is not JSON, a hang", async () => {
    const bad: Array<() => Promise<Response>> = [
      async () => { throw new Error("down"); },
      async () => ok({ error: "x" }, 503),
      async () => new Response("<html>", { status: 200 }),
      () => new Promise<Response>(() => undefined),
    ];
    for (const b of bad) {
      let clock = 0;
      const f = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((res, rej) => { init.signal?.addEventListener("abort", () => rej(new Error("aborted"))); b().then(res, rej); }));
      const on = createThemeOn({ base: "http://api", fetch: f as unknown as typeof fetch, now: () => clock, timeoutMs: 20 });
      expect(await on()).toBe(false);
      clock += 1;
    }
  });
  it("with no API address set it asks nothing and renders nothing new", async () => {
    const f = vi.fn();
    expect(await createThemeOn({ base: undefined, fetch: f as unknown as typeof fetch })()).toBe(false);
    expect(await createThemeOn({ base: "  ", fetch: f as unknown as typeof fetch })()).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("keeps the answer a few seconds, then asks again", async () => {
    let clock = 1000;
    let theme: "on" | "off" = "on";
    const f = vi.fn(async () => ok(switches(theme)));
    const on = createThemeOn({ base: "http://api", fetch: f as unknown as typeof fetch, now: () => clock });
    expect(await on()).toBe(true);
    theme = "off";
    clock += SERVER_CACHE_MS - 1;
    expect(await on()).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    clock += 1;
    expect(await on()).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("keeps a failure the same few seconds, so a down API does not hold every request", async () => {
    let clock = 0;
    const f = vi.fn(async () => { throw new Error("down"); });
    const on = createThemeOn({ base: "http://api", fetch: f as unknown as typeof fetch, now: () => clock });
    expect(await on()).toBe(false);
    expect(await on()).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
    clock += SERVER_CACHE_MS;
    expect(await on()).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("requests that arrive together share one ask", async () => {
    const f = vi.fn(async () => ok(switches("on")));
    const on = createThemeOn({ base: "http://api", fetch: f as unknown as typeof fetch });
    expect(await Promise.all([on(), on(), on()])).toEqual([true, true, true]);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("the wait is short", () => {
    expect(SERVER_CACHE_MS).toBeLessThanOrEqual(5000);
    expect(SERVER_TIMEOUT_MS).toBeLessThanOrEqual(2000);
  });
});

describe("the root element the server renders", () => {
  it("is Aurora when the switch is on: the theme attribute, data-theme, the dark class and the colour scheme", () => {
    const r = serverRoot(true, "fonts");
    expect(r["data-rome-theme"]).toBe("dark");
    expect(r["data-theme"]).toBe("dark");
    expect(r.className).toBe("fonts dark");
    expect(r.style).toEqual({ colorScheme: "dark" });
  });
  it("carries nothing new when it is off", () => {
    const r = serverRoot(false, "fonts");
    expect(r).toEqual({ className: "fonts" });
  });
});

describe("the server's own reader", () => {
  it("keeps one answer across requests for a few seconds", async () => {
    vi.resetModules();
    vi.stubEnv("API_INTERNAL_URL", "http://api.example");
    const f = vi.fn(async () => ok(switches("on")));
    vi.stubGlobal("fetch", f);
    const { serverThemeOn } = await import("./themeServer");
    expect(await serverThemeOn()).toBe(true);
    expect(await serverThemeOn()).toBe(true);
    expect(await serverThemeOn()).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("starts a new reader when the address it is given changes, and never asks with none", async () => {
    vi.resetModules();
    vi.stubEnv("API_INTERNAL_URL", "http://one.example");
    const f = vi.fn(async () => ok(switches("on")));
    vi.stubGlobal("fetch", f);
    const { serverThemeOn } = await import("./themeServer");
    await serverThemeOn();
    vi.stubEnv("API_INTERNAL_URL", "http://two.example");
    await serverThemeOn();
    expect(f.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual(["http://one.example/v1/switches", "http://two.example/v1/switches"]);
    vi.stubEnv("API_INTERNAL_URL", "");
    expect(await serverThemeOn()).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
});
