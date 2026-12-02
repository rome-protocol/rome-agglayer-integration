import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font-var" }) }));
vi.mock("../wallet/WalletProvider", () => ({ WalletProvider: ({ children }: { children: unknown }) => children }));

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const sw = (theme?: unknown) => ({ outbound: true, inbound: true, ...(theme === undefined ? {} : { theme }) });

/** The first HTML the server sends for the page: the root layout, rendered as the server renders it. */
async function firstHtml(): Promise<string> {
  vi.resetModules();
  const { default: RootLayout } = await import("./layout");
  return renderToStaticMarkup(await RootLayout({ children: <main>page</main> }));
}
const root = (html: string): string => html.match(/<html[^>]*>/)![0];

beforeEach(() => { vi.stubEnv("API_INTERNAL_URL", "http://api.example"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the first HTML of a first visit", () => {
  it("is already Aurora when the switch is on for everyone: no cream frame before the script runs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(sw("on"))));
    const tag = root(await firstHtml());
    expect(tag).toContain('data-rome-theme="dark"');
    expect(tag).toContain('data-theme="dark"');
    expect(tag).toMatch(/class="[^"]*\bdark\b/);
    expect(tag).toContain("color-scheme:dark");
  });
  it("sets the phone bar colour of Aurora in the head", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(sw("on"))));
    expect(await firstHtml()).toContain('<meta name="theme-color" content="#0A0421"');
  });
  it("carries nothing when the switch is off", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(sw("off"))));
    const html = await firstHtml();
    expect(root(html)).not.toContain("data-rome-theme");
    expect(root(html)).not.toContain("data-theme");
    expect(root(html)).not.toMatch(/class="[^"]*\bdark\b/);
    expect(html).not.toContain('<meta name="theme-color"');
  });
  it("carries nothing when the switch is a list of wallets: the page cannot know the visitor yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(sw({ wallets: ["abc"] }))));
    const html = await firstHtml();
    expect(root(html)).not.toContain("data-rome-theme");
    expect(html).not.toContain('<meta name="theme-color"');
  });
  it("carries nothing when the API cannot be asked, as before", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(root(await firstHtml())).not.toContain("data-rome-theme");
  });
  it("carries nothing when no API address is set for the server", async () => {
    vi.unstubAllEnvs();
    const f = vi.fn(async () => ok(sw("on")));
    vi.stubGlobal("fetch", f);
    expect(root(await firstHtml())).not.toContain("data-rome-theme");
    expect(f).not.toHaveBeenCalled();
  });
  it("still has the head script, which paints a saved Light or System before the first paint", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(sw("on"))));
    const html = await firstHtml();
    expect(html).toContain("rome-solgate-theme");
    expect(html).toContain("prefers-color-scheme");
  });
  it("keeps the fonts' classes on the root element", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok(sw("off"))));
    expect(root(await firstHtml())).toContain("font-var");
  });
});
