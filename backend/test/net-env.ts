import { loadConfig, type Config } from "../src/config.js";

/** The settings a deploy must name (the testnet's, as the committed testnet record says them). The code has no defaults for them. */
export const TESTNET_ENV: Record<string, string> = {
  ROME_CHAIN_ID: "200010",
  REGISTRY_CHAIN_DIR: "200010-hadrian",
  REGISTRY_REF: "main",
  REGISTRY_AUTH_TOKEN: "pat-for-tests",
};

/** A mainnet-like deployment: another chain, another registry entry and ref. Nothing in it is a testnet name or id. */
export const MAINNET_ENV: Record<string, string> = {
  ROME_CHAIN_ID: "7531",
  REGISTRY_CHAIN_DIR: "7531-rubicon",
  REGISTRY_REF: "v0.40.0",
  REGISTRY_AUTH_TOKEN: "pat-for-tests",
};

/** loadConfig over the testnet's required settings plus `env`. */
export const testConfig = (env: Record<string, string | undefined> = {}): Config => loadConfig({ ...TESTNET_ENV, ...env });
