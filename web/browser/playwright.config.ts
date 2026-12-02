// The browser check of the Messages page's send form (CI only). It serves the built web app and stubs every /v1 answer in the page, so no API and no chain is read.
import { defineConfig } from "@playwright/test";

const port = Number(process.env["BROWSER_CHECK_PORT"] ?? 3217);

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  reporter: "list",
  retries: 0,
  workers: 1,
  outputDir: "../test-results/browser",
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -p ${port} -H 127.0.0.1`,
    cwd: "..",
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { NEXT_TELEMETRY_DISABLED: "1", AGGLAYER_PUBLIC_API_URL: "https://solgate.example" },
  },
});
