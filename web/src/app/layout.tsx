import type { ReactNode } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import { WalletProvider } from "../wallet/WalletProvider";
import { THEME_INIT } from "./themeModel";
import { linkCardMetadata, publicOrigin } from "./linkCard";
import { SERVER_BAR_COLOUR, serverRoot, serverThemeOn } from "./themeServer";
import "./globals.css";
import "./theme.css";

// The sans and the serif are the system's: Rome's brand sans and serif are proprietary and not part of this repository, so the page's sans and serif are system families
// (globals.css, --sans and --serif). IBM Plex Mono is IBM's own complete woff2 release, unmodified (the arrows and punctuation the page writes are in it): amounts,
// addresses and tags are Latin, and a glyph outside it takes the fallback monospace. The page swaps in the fallback until the font arrives, so text is never held back.
// The data face: amounts, addresses and tags. Not needed for the first paint, so not preloaded.
const mono = localFont({
  src: [
    { path: "./fonts/IBMPlexMono-Regular.woff2", weight: "400" },
    { path: "./fonts/IBMPlexMono-Medium.woff2", weight: "500" },
  ],
  variable: "--font-mono",
  display: "swap",
  preload: false,
  // The stack after it is a system monospace (globals.css --mono): like Plex Mono it is 0.6 em wide, so the swap moves nothing. An Arial stand-in would not.
  adjustFontFallback: false,
});

// The link card (linkCard.ts): the title, the description and the Open Graph and Twitter tags, made per request from the server setting AGGLAYER_PUBLIC_API_URL (the app's public address).
export async function generateMetadata(): Promise<Metadata> {
  return linkCardMetadata(publicOrigin(process.env["AGGLAYER_PUBLIC_API_URL"]));
}

// Each request reads the theme switch (themeServer.ts), so the page is rendered per request and not once at build.
export const dynamic = "force-dynamic";

/** The nonce the middleware made for this request (csp.ts), for the layout's own inline script. None outside a request. */
async function requestNonce(): Promise<string | undefined> {
  try { return (await headers()).get("x-nonce") ?? undefined; } catch { return undefined; }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = await requestNonce();
  // Switch on for everyone: <html> is Aurora in the first HTML, so a first visit has no cream frame. Off, a list of wallets or a failed read: nothing new, as before.
  const on = await serverThemeOn();
  return (
    <html lang="en" {...serverRoot(on, mono.variable)} suppressHydrationWarning>
      <head>
        {on && <meta name="theme-color" content={SERVER_BAR_COLOUR} data-rome-theme-colour="" />}
        {/* The Rome look (theme switch): paints the remembered theme before the first paint, only when an earlier visit saw the switch on. With the switch off, and on a first visit, it does nothing. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body>
        <WalletProvider>
          {children}
        </WalletProvider>
      </body>
    </html>
  );
}
