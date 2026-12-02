import { ApiError } from "./errors.js";
import type { TokenService } from "./tokens.js";

/** Case, spaces and punctuation do not tell two names apart (width forms are folded too): "Rome SOL", "ROME-sol" and "rome.s.o.l" are one. */
export const plain = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * A mint with no metadata is named by the person adding it: a name or a symbol that matches the name or the symbol of a curated or listed token is refused, so a
 * token cannot be dressed as another. Rome's own tokens, the tokens set up from other chains and the tokens people added are all on the list.
 */
export async function assertNameFree(tokens: TokenService, given: { name: string; symbol: string }): Promise<void> {
  const taken = new Set((await tokens.list()).tokens.flatMap((t) => [plain(t.name), plain(t.symbol)]).filter((p) => p !== ""));
  if (taken.has(plain(given.name)) || taken.has(plain(given.symbol))) {
    throw new ApiError(409, "name_taken", "That name or symbol is too close to one a listed token already has. Choose another.");
  }
}
