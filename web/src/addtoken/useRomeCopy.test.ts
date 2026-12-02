import { describe, expect, it } from "vitest";
import { copyKey } from "./useRomeCopy";

describe("the key a copy was found for", () => {
  it("is where the token was born and the Rome chains asked, whatever the case of the address", () => {
    expect(copyKey({ network: 0, token: "0xAB" }, [7, 8])).toBe(copyKey({ network: 0, token: "0xab" }, [7, 8]));
  });
  it("differs for another token, another home chain or other Rome chains, so a copy found for one is never shown for another", () => {
    const base = copyKey({ network: 0, token: "0xab" }, [7]);
    expect(copyKey({ network: 0, token: "0xcd" }, [7])).not.toBe(base);
    expect(copyKey({ network: 9, token: "0xab" }, [7])).not.toBe(base);
    expect(copyKey({ network: 0, token: "0xab" }, [7, 8])).not.toBe(base);
  });
});
