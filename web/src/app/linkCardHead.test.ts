import { describe, expect, it } from "vitest";
// The check is a plain Node script: it also runs against the built server in CI.
import { checkHead, parseMeta } from "../../scripts/check-link-card.mjs";

const BASE = "https://solgate.example.test";
const IMG = `${BASE}/solgate-card.png`;
const good = `<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/><title>Rome&#x27;s Solgate</title>
<meta name="description" content="Solana ⇄ AggLayer. One market. Move any token both ways between Solana and the AggLayer. Enabled by Rome."/>
<meta property="og:title" content="Rome&#x27;s Solgate"/><meta property="og:description" content="Solana ⇄ AggLayer. One market. Move any token both ways between Solana and the AggLayer. Enabled by Rome."/>
<meta property="og:url" content="${BASE}"/><meta property="og:site_name" content="Rome&#x27;s Solgate"/><meta property="og:image" content="${IMG}"/>
<meta property="og:image:width" content="1200"/><meta property="og:image:height" content="630"/><meta property="og:image:alt" content="Solgate"/><meta property="og:type" content="website"/>
<meta name="twitter:card" content="summary_large_image"/><meta name="twitter:title" content="Rome&#x27;s Solgate"/><meta name="twitter:image" content="${IMG}"/></head><body>x</body></html>`;

describe("the head check of the first HTML", () => {
  it("reads the meta tags of the head, with their entities decoded", () => {
    const m = parseMeta(good);
    expect(m["og:title"]).toBe("Rome's Solgate");
    expect(m["twitter:card"]).toBe("summary_large_image");
  });
  it("passes a head with og:title, og:description, an absolute 1200 x 630 og:image, og:url and the large twitter card", () => {
    expect(checkHead(good)).toEqual([]);
  });
  it("names each tag that is missing", () => {
    const bare = `<html><head><title>Rome Solgate</title><meta name="description" content="x"/></head><body></body></html>`;
    const errors: string[] = checkHead(bare);
    for (const name of ["og:title", "og:description", "og:image", "og:url", "twitter:card"]) expect(errors.join("\n"), name).toContain(name);
  });
  it("refuses a relative image address, another image size and the small twitter card", () => {
    expect(checkHead(good.replace(`property="og:image" content="${IMG}"`, `property="og:image" content="/solgate-card.png"`)).join("\n")).toContain("og:image");
    expect(checkHead(good.replace('"1200"', '"600"')).join("\n")).toContain("1200");
    expect(checkHead(good.replace("summary_large_image", "summary")).join("\n")).toContain("twitter:card");
  });
  it("counts only the head: a tag in the body does not stand in for one", () => {
    const moved = good.replace('<meta property="og:title" content="Rome&#x27;s Solgate"/>', "").replace("</body>", '<meta property="og:title" content="x"/></body>');
    expect(checkHead(moved).join("\n")).toContain("og:title");
  });
});
