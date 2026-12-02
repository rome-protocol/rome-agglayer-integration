// The name and symbol a wallet shows for a token Solgate sets up on Solana. The same rule the metadata builder applies
// (contracts/src/MplMetadata.sol; the "ro" symbol prefix is dropped, the name keeps " (Rome)"): the origin's name cut to 25 bytes, then " (Rome)",
// and the origin's own symbol cut to 10 bytes (Metaplex's limit), both cuts on a UTF-8 boundary. The picker shows these, so it shows what the wallet will show.
// A token that is already set up is shown by the strings of the token itself (the API gives them as they are on chain): these two functions are only for a token that is not set up yet.

const ORIGIN_NAME_CUT = 25;
const SYMBOL_CUT = 10;
const NAME_SUFFIX = " (Rome)";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** `s` cut to at most `maxBytes` UTF-8 bytes: a cut that would fall inside a character falls before it. A string within the limit is returned as it is. */
export function cutUtf8(s: string, maxBytes: number): string {
  const bytes = encoder.encode(s);
  if (bytes.length <= maxBytes) return s;
  let end = maxBytes;
  // A continuation byte is 10xxxxxx: step back to the first byte of the character the cut is inside.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return decoder.decode(bytes.subarray(0, end));
}

/** The name a wallet shows: the origin's, cut to 25 bytes, then " (Rome)". */
export const romeName = (originName: string): string => `${cutUtf8(originName, ORIGIN_NAME_CUT)}${NAME_SUFFIX}`;

/** The symbol a wallet shows: the origin's own, cut to 10 bytes. */
export const romeSymbol = (originSymbol: string): string => cutUtf8(originSymbol, SYMBOL_CUT);
