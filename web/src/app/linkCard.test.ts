import { describe, expect, it } from "vitest";
import { CARD_ALT, CARD_HEIGHT, CARD_PATH, CARD_WIDTH, DESCRIPTION, TITLE, linkCardMetadata, publicOrigin } from "./linkCard";

describe("the public address of the page: the app's own setting, AGGLAYER_PUBLIC_API_URL", () => {
  it("is the https origin the setting names, with or without a trailing slash", () => {
    expect(publicOrigin("https://solgate.example.test")).toBe("https://solgate.example.test");
    expect(publicOrigin(" https://solgate.example.test/ ")).toBe("https://solgate.example.test");
  });
  it("is nothing when the setting is unset, empty, not https, or has a path, query, hash or credentials", () => {
    for (const bad of [undefined, "", "  ", "http://solgate.example", "https://solgate.example/app", "https://solgate.example/?a=1", "https://solgate.example/#x", "https://u:p@solgate.example", "solgate.example"]) expect(publicOrigin(bad), String(bad)).toBeUndefined();
  });
});

describe("the link card metadata", () => {
  const origin = "https://solgate.example.test";
  const m = linkCardMetadata(origin);
  it("uses the agreed wording, exactly", () => {
    expect(TITLE).toBe("Rome's Solgate");
    expect(DESCRIPTION).toBe("Solana ⇄ AggLayer. One market. Move any token both ways between Solana and the AggLayer. Enabled by Rome.");
    expect(m.title).toEqual({ default: "Rome's Solgate", template: "%s · Solgate" });
    expect(m.description).toBe(DESCRIPTION);
  });
  it("resolves every relative address against the public address", () => {
    expect(m.metadataBase?.toString()).toBe(`${origin}/`);
  });
  it("has the Open Graph card: title, description, url, site name, website, and a 1200 x 630 image with alt text", () => {
    expect(m.openGraph).toMatchObject({
      type: "website", title: "Rome's Solgate", description: DESCRIPTION, url: origin, siteName: "Rome's Solgate",
      images: [{ url: CARD_PATH, width: 1200, height: 630, alt: CARD_ALT }],
    });
    expect(CARD_WIDTH).toBe(1200);
    expect(CARD_HEIGHT).toBe(630);
    expect(CARD_ALT).toContain("Solana ⇄ AggLayer. One market.");
  });
  it("has the large Twitter card, with the same title, description and image", () => {
    expect(m.twitter).toMatchObject({ card: "summary_large_image", title: "Rome's Solgate", description: DESCRIPTION, images: [{ url: CARD_PATH, alt: CARD_ALT }] });
  });
  it("names no address of its own when the setting is unset", () => {
    const bare = linkCardMetadata(undefined);
    expect(bare.metadataBase).toBeNull();
    expect(bare.openGraph).not.toHaveProperty("url");
  });
});
