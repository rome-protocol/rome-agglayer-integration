import type { Pool } from "pg";

/** A token someone added through the page, after the chain showed its wrapper exists. */
export interface AddedToken {
  mint: string;
  /** The wrapper's address on Rome, lowercase. */
  wrapper: string;
  name: string;
  symbol: string;
  decimals: number;
}

export interface AddedTokenStore {
  /** The most tokens `list` reads (AGGLAYER_MAX_ADDED_TOKENS): a list that comes back this long may have dropped older tokens, and the token service says so once. */
  readonly cap?: number;
  /** The newest recorded tokens (up to `cap`, the AGGLAYER_MAX_ADDED_TOKENS setting), oldest first. */
  list(): Promise<AddedToken[]>;
  /** Records a token once per mint and wrapper; false when the mint was already there with this wrapper. A mint recorded with another wrapper (the factory was replaced and the token was added again) gets the new wrapper and its strings: true. */
  add(token: AddedToken): Promise<boolean>;
}

export function createAddedTokenStore(pool: Pool, cap: number): AddedTokenStore {
  return {
    cap,
    async list() {
      const { rows } = await pool.query<{ mint: string; wrapper: string; name: string; symbol: string; decimals: number }>(
        `SELECT mint, wrapper, name, symbol, decimals FROM (
           SELECT mint, wrapper, name, symbol, decimals, created_at FROM added_tokens ORDER BY created_at DESC, mint DESC LIMIT $1
         ) newest ORDER BY created_at, mint`, [cap]);
      return rows;
    },
    async add(t) {
      const { rowCount } = await pool.query(
        `INSERT INTO added_tokens (mint, wrapper, name, symbol, decimals) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (mint) DO UPDATE SET wrapper = EXCLUDED.wrapper, name = EXCLUDED.name, symbol = EXCLUDED.symbol, decimals = EXCLUDED.decimals, created_at = date_trunc('milliseconds', now())
         WHERE added_tokens.wrapper <> EXCLUDED.wrapper`,
        [t.mint, t.wrapper.toLowerCase(), t.name, t.symbol, t.decimals]);
      return rowCount === 1;
    },
  };
}
