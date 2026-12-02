import { describe, expect, it } from "vitest";
import { logoSrc } from "./Marks";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const ADAPTER = `0x${"5d2e".repeat(10)}`;

// A token's logo is the one path the API lists for it (the API resolves one answer for every screen, in the guide's order: the registry's, Jupiter's verified icon, the mint's own metadata
// image, a requester's logo for a token they set up; none: the letter mark), and it is drawn only from this app's own origin.
describe("a token's logo path", () => {
  it("is taken when it is one of the API's own logo routes: a registry asset, a stored mint logo, a requester's logo", () => {
    expect(logoSrc("/v1/logos/msol")).toBe("/v1/logos/msol");
    expect(logoSrc(`/v1/logos/mint/${MINT}`)).toBe(`/v1/logos/mint/${MINT}`);
    expect(logoSrc(`/v1/logos/requester/${ADAPTER}`)).toBe(`/v1/logos/requester/${ADAPTER}`);
  });
  it("is never taken when it names a place outside this origin: another host, a data address, a path that climbs, a bad adapter or mint", () => {
    for (const bad of ["https://cdn.example/logo.png", "data:image/png;base64,AAAA", "/v1/logos/../secret", "//evil.example/x", "/v1/logos/requester/0x123", "/v1/logos/requester/../../x", "/v1/logos/mint/short", undefined, null, ""]) {
      expect(logoSrc(bad as string | null | undefined), String(bad)).toBeNull();
    }
  });
});
