import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font-var" }) }));
vi.mock("../wallet/WalletProvider", () => ({ WalletProvider: ({ children }: { children: unknown }) => children }));

const html = async (nonce: string | null | "throws"): Promise<string> => {
  vi.resetModules();
  vi.doMock("next/headers", () => ({ headers: async () => { if (nonce === "throws") throw new Error("outside a request"); return new Headers(nonce ? { "x-nonce": nonce } : {}); } }));
  const { default: RootLayout } = await import("./layout");
  return renderToStaticMarkup(await RootLayout({ children: <main>page</main> }));
};
afterEach(() => { vi.doUnmock("next/headers"); vi.unstubAllGlobals(); });

describe("the layout's own inline script", () => {
  it("carries the nonce the middleware made for the request", async () => {
    expect(await html("abc123")).toMatch(/<script nonce="abc123">/);
  });
  it("has none outside a request, or when the request has none", async () => {
    expect(await html("throws")).toMatch(/<script>/);
    expect(await html(null)).toMatch(/<script>/);
  });
});
