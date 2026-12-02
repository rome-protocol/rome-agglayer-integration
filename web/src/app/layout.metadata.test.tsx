import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font-var" }) }));
vi.mock("../wallet/WalletProvider", () => ({ WalletProvider: ({ children }: { children: unknown }) => children }));

afterEach(() => { vi.unstubAllEnvs(); });

describe("the root layout's metadata", () => {
  it("takes the public address from the server setting AGGLAYER_PUBLIC_API_URL at each request, never from a header or a host in the code", async () => {
    const layout = await import("./layout");
    expect("metadata" in layout).toBe(false);
    vi.stubEnv("AGGLAYER_PUBLIC_API_URL", "https://solgate.example.test");
    const a = await layout.generateMetadata();
    expect(a.metadataBase?.toString()).toBe("https://solgate.example.test/");
    expect(a.openGraph).toMatchObject({ url: "https://solgate.example.test" });
    vi.stubEnv("AGGLAYER_PUBLIC_API_URL", "https://solgate.example.org");
    expect((await layout.generateMetadata()).metadataBase?.toString()).toBe("https://solgate.example.org/");
  });
  it("carries the card: title, description, og and twitter", async () => {
    const layout = await import("./layout");
    vi.stubEnv("AGGLAYER_PUBLIC_API_URL", "https://solgate.example.test");
    const m = await layout.generateMetadata();
    expect(m.title).toEqual({ default: "Rome's Solgate", template: "%s · Solgate" });
    expect(m.description).toContain("Enabled by Rome");
    expect(m.openGraph).toBeTruthy();
    expect(m.twitter).toMatchObject({ card: "summary_large_image" });
  });
});
