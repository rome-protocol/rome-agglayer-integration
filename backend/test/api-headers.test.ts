import { describe, expect, it } from "vitest";
import { makeApi } from "./api-helpers.js";

describe("HTTP cache headers", () => {
  it("lets the browser keep the token list for 30 seconds and the chain config for 10", async () => {
    const api = makeApi();
    const header = async (url: string) => (await api.app.inject({ method: "GET", url })).headers["cache-control"];
    expect(await header("/v1/tokens")).toBe("public, max-age=30");
    expect(await header("/v1/chains")).toBe("public, max-age=600");
  });
});
