import { defineConfig } from "vitest/config";

export default defineConfig({
  // Components are rendered to static markup in the tests, so JSX is compiled the way Next does it (automatic runtime).
  oxc: { jsx: { runtime: "automatic" } },
  test: { environment: "node", include: ["src/**/*.test.{ts,tsx}"] },
});
