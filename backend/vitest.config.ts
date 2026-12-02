import { defineConfig } from "vitest/config";

// The data-layer tests share one Postgres and one Redis, and the performance test measures
// latency: files run one after another.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 60_000, hookTimeout: 60_000 } });
