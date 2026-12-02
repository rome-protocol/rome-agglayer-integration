/* global URL */
import { fileURLToPath } from "node:url";

// No build setting names a network or a Rome chain: the page reads the chain ids, the Rome chains' proxies and programs, the Solana cluster and the explorer from the API.

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The image ships only what the server needs.
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("..", import.meta.url)),
  // The link card's tags (app/linkCard.ts) are made per request (from AGGLAYER_PUBLIC_API_URL, read at run), and Next streams such tags into the <body> for a browser. Every visitor gets them in the <head> of the first HTML instead:
  // an unfurler (a chat app or a social site) reads only the head, and must not depend on a list of crawler names. They cost the page nothing: the tags are made from one server setting.
  htmlLimitedBots: /.*/,
  // The server does not name its framework in a header.
  poweredByHeader: false,
  // No file imports next/image, so the image optimizer (/_next/image) is switched off: nothing of ours goes through it.
  images: { unoptimized: true },
  // What the browser may use of its own features (camera, microphone, location, payment): none. The page's Content-Security-Policy is made per request in src/middleware.ts.
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" }] }];
  },
};

export default nextConfig;
