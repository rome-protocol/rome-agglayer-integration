// The link card: what a chat app or a social site shows when the page is shared (Open Graph and Twitter tags in the head of the first HTML).
// The card is a static file in public/ (solgate-card.png, 1200 x 630; its source is card/solgate-card.html), so a crawler gets it as it is: no cookie, no script, nothing rendered at request time.
import type { Metadata } from "next";

export const TITLE = "Rome's Solgate";
export const DESCRIPTION = "Solana ⇄ AggLayer. One market. Move any token both ways between Solana and the AggLayer. Enabled by Rome.";
export const CARD_PATH = "/solgate-card.png";
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const CARD_ALT = "Rome's Solgate. Solana ⇄ AggLayer. One market. Move any token both ways between Solana and the AggLayer. Enabled by Rome.";

/**
 * The public address of the page: the app's own server setting AGGLAYER_PUBLIC_API_URL (the deployment config writes it into env.app, which the web container reads as well as the API; the API is on the
 * page's origin). Read on the server at each request, never at build, and never from the request's headers (a client can send any Host or X-Forwarded-Host). Undefined when it is unset or
 * is not an https origin with no path, query, hash or credentials (the API refuses such a value at start): the tags then name no address of their own.
 */
export function publicOrigin(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && u.pathname === "/" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The title, description, Open Graph card and Twitter card of the page, with every address resolved against the public address (so absolute in the HTML). */
export function linkCardMetadata(origin: string | undefined): Metadata {
  const image = { url: CARD_PATH, width: CARD_WIDTH, height: CARD_HEIGHT, alt: CARD_ALT };
  return {
    metadataBase: origin ? new URL(origin) : null,
    // A page's own title reads "<page> · Solgate"; the front page keeps the card's title.
    title: { default: TITLE, template: "%s · Solgate" },
    description: DESCRIPTION,
    openGraph: { type: "website", title: TITLE, description: DESCRIPTION, ...(origin ? { url: origin } : {}), siteName: TITLE, images: [image] },
    twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [{ url: CARD_PATH, alt: CARD_ALT }] },
  };
}
