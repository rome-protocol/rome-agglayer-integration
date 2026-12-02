// Does an address have contract code? A node answers "0x" (or nothing) for an empty account, and "0x" is a non-empty string: every code-existence check
// goes through this one helper, never through the truthiness of what getCode returned.
export const hasCode = (code: string | undefined | null): boolean => code !== undefined && code !== null && code !== "0x";

/** The runtime code at `address`, or undefined when there is none: a read that goes through `hasCode`, for a caller that needs the bytes (a dispatcher check). */
export const readCode = (pub: { getCode(args: { address: `0x${string}` }): Promise<`0x${string}` | undefined> }, address: `0x${string}`): Promise<`0x${string}` | undefined> =>
  pub.getCode({ address }).then((c) => (hasCode(c) ? c : undefined));
