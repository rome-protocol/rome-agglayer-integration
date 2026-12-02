// The contract errors a person can meet (api/reverts.ts): each is decoded from its revert data, or from the name in a message, into the API's own plain words; any other revert is none of them.
import { encodeAbiParameters, encodeErrorResult, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { REVERT_CODES, revertAbi, revertAnswer, revertNameOf, type RevertName } from "../src/api/reverts.js";

const A = "0x00000000000000000000000000000000000000a1";
const ARGS: Partial<Record<RevertName, readonly unknown[]>> = { ERC20InvalidReceiver: [A], RecipientRefused: [A], NameUnavailable: [0] };
const dataOf = (errorName: RevertName): Hex => encodeErrorResult({ abi: revertAbi, errorName, ...(ARGS[errorName] && { args: ARGS[errorName] }) } as never);

describe("revert decoding", () => {
  it.each(Object.keys(REVERT_CODES) as RevertName[])("%s: decoded from its data into the API's code, with the error's name for Details", (name) => {
    const e = { message: "execution reverted", data: dataOf(name) };
    expect(revertNameOf(e)).toBe(name);
    const answer = revertAnswer(e);
    expect(answer).toBeInstanceOf(ApiError);
    expect([answer?.status, answer?.code]).toEqual([REVERT_CODES[name].status, REVERT_CODES[name].code]);
    // The API sends no prose of its own for it: the name goes to Details, and the web words the code.
    expect(answer?.message).toBe(`Contract error ${name}.`);
    expect(answer?.extra).toEqual({ revert: name });
  });

  it.each(Object.keys(REVERT_CODES) as RevertName[])("%s: read from the name in a message when the node gives no data", (name) => {
    expect(revertNameOf({ message: `execution reverted: ${name}()` })).toBe(name);
  });

  it("the owner check is a 403 and the receiver a 400; the rest are conflicts the page words", () => {
    expect(REVERT_CODES.OnlyOwner.status).toBe(403);
    expect(REVERT_CODES.ERC20InvalidReceiver.status).toBe(400);
    expect(REVERT_CODES.MetaplexUnreadable.code).toBe("metadata_unreadable");
    expect(REVERT_CODES.SolanaAccountNotListed.code).toBe("solana_account_not_listed");
  });

  it("is none of them for any other revert", () => {
    expect(revertAnswer({ message: "execution reverted: something else" })).toBeUndefined();
    expect(revertAnswer({ message: "execution reverted", data: "0x08c379a0" })).toBeUndefined();
    expect(revertNameOf({ message: "NotVerifiedOther" })).toBeUndefined();
  });

  it("is none of them for a require string or a panic, whose data viem decodes", () => {
    const errorString: Hex = `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["not allowed"]).slice(2)}`;
    const panic: Hex = `0x4e487b71${encodeAbiParameters([{ type: "uint256" }], [17n]).slice(2)}`;
    for (const data of [errorString, panic]) {
      expect(revertNameOf({ message: "execution reverted", data })).toBeUndefined();
      expect(revertAnswer({ message: "execution reverted", data })).toBeUndefined();
    }
  });
});
