import type { MetadataRoute } from "next";

// The web app manifest: the name and the icons a wallet's connect screen reads (the purple mark on white, public/brand).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Rome's Solgate",
    short_name: "Solgate",
    start_url: "/",
    display: "browser",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
