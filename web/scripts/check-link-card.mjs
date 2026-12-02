// Checks the link card of a running page, the way a crawler sees it: the first HTML with no cookie and no script, then the card image.
// node scripts/check-link-card.mjs http://127.0.0.1:3000 [the public address the server was given in AGGLAYER_PUBLIC_API_URL]
// CI runs it against the built server; the checks themselves (checkHead) are also tested in src/app/linkCardHead.test.ts.
/* global process, console, fetch, URL, Buffer */
import { fileURLToPath } from "node:url";

const decode = (s) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * The meta tags of the head, as { "og:title": content,... } (name or property), entities decoded. The first of a name wins.
 * @param {string} html
 * @returns {Record<string, string>}
 */
export function parseMeta(html) {
  const head = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? "";
  /** @type {Record<string, string>} */
  const out = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const attr = (n) => tag.match(new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`, "i"))?.[1];
    const key = attr("property") ?? attr("name");
    const content = attr("content");
    if (key !== undefined && content !== undefined && !(key in out)) out[key] = decode(content);
  }
  return out;
}

/**
 * What is wrong with the head of the first HTML as a link card: a list of lines, empty when it is right.
 * @param {string} html
 * @returns {string[]}
 */
export function checkHead(html) {
  const m = parseMeta(html);
  /** @type {string[]} */
  const errors = [];
  for (const k of ["og:title", "og:description", "og:image", "og:url", "twitter:card"]) if (!m[k]) errors.push(`${k} is missing from the head`);
  if (m["og:image"] && !/^https?:\/\/[^/]+\//.test(m["og:image"])) errors.push(`og:image is not an absolute address: ${m["og:image"]}`);
  if (m["og:url"] && !/^https?:\/\/[^/]+/.test(m["og:url"])) errors.push(`og:url is not an absolute address: ${m["og:url"]}`);
  if (m["twitter:card"] && m["twitter:card"] !== "summary_large_image") errors.push(`twitter:card is ${m["twitter:card"]}, not summary_large_image`);
  if (m["og:image"] && (m["og:image:width"] !== "1200" || m["og:image:height"] !== "630")) errors.push(`og:image is ${m["og:image:width"]} x ${m["og:image:height"]}, not 1200 x 630`);
  return errors;
}

async function main(base, expected) {
  const page = await fetch(base, { redirect: "manual", headers: { "user-agent": "solgate (rome@romeprotocol.com)" } });
  const html = await page.text();
  const errors = page.status === 200 ? checkHead(html) : [`the page answered ${page.status}`];
  // With an expected public address (the server's AGGLAYER_PUBLIC_API_URL), the card must name it: the setting is used, not the request's host.
  const named = parseMeta(html);
  if (expected && (named["og:url"] !== expected || !named["og:image"]?.startsWith(`${expected}/`))) errors.push(`og:url and og:image are not on ${expected}: ${named["og:url"]} ${named["og:image"]}`);
  const image = parseMeta(html)["og:image"];
  if (image) {
    // The address is the public one; the check asks the server it was given for the same path.
    const res = await fetch(new URL(new URL(image).pathname, base), { headers: { "user-agent": "solgate (rome@romeprotocol.com)" } });
    const type = res.headers.get("content-type") ?? "";
    if (res.status !== 200) errors.push(`the image answered ${res.status}`);
    else if (!/^image\/(png|jpeg)/.test(type)) errors.push(`the image is ${type}, not image/png or image/jpeg`);
    else {
      const b = Buffer.from(await res.arrayBuffer());
      if (type.startsWith("image/png") && (b.readUInt32BE(16) !== 1200 || b.readUInt32BE(20) !== 630)) errors.push("the image is not 1200 x 630");
    }
    console.log(`og:image ${image} -> ${res.status} ${type}`);
  }
  const m = parseMeta(html);
  for (const k of ["og:title", "og:description", "og:image", "og:image:width", "og:image:height", "og:image:alt", "og:url", "og:site_name", "og:type", "twitter:card", "twitter:title", "twitter:image"]) console.log(`${k} = ${m[k] ?? "(missing)"}`);
  if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
  console.log("link card: ok");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2] ?? "http://127.0.0.1:3000", process.argv[3]);
