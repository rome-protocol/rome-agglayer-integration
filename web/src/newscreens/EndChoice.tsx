import { useState } from "react";
import { SearchIcon } from "./icons";
import { ChainMark, type ChainRef } from "./Marks";
import { CHAIN_TILES_MAX, matchChains } from "./TokenPicker";

/** One chain the Messages form's From or To offers: its mark, its name, a small line (the wallet kind it uses) and whether it can be picked now. */
export interface EndEntry {
  key: string;
  name: string;
  chain: ChainRef;
  /** The small line under the name: the wallet kind the chain uses. */
  sub?: string | undefined;
  /** The entry cannot be picked yet: it reads "Not yet open". */
  closed?: boolean | undefined;
}

/** What an entry that cannot be picked says in the place of its small line (the words for an option that is not open). */
export const NOT_YET_OPEN = "Not yet open";

/**
 * The chains of a From or To, drawn as the Bridge's token picker draws its chain choice: up to CHAIN_TILES_MAX tiles (the same `sg-tile`, the chain's mark and name), and above that a search box over a scrolling list of rows (`sg-crow`).
 * The token picker is not changed; this takes its constants and its search and draws the same classes.
 */
export function EndChoice({ entries, picked, onPick }: { entries: readonly EndEntry[]; picked: string; onPick: (key: string) => void }) {
  const [query, setQuery] = useState("");
  const small = (e: EndEntry): string | undefined => (e.closed ? NOT_YET_OPEN : e.sub);
  if (entries.length <= CHAIN_TILES_MAX) {
    return (
      <div className="sg-sides sg-end-pick">
        <div className="sg-mono-label">Chain</div>
        <div className="sg-tiles">
          {entries.map((e) => (
            <button key={e.key} type="button" className="sg-tile" aria-pressed={e.key === picked} disabled={e.closed === true} onClick={() => onPick(e.key)}>
              <ChainMark chain={e.chain} />
              <span className="t"><b>{e.name}</b>{small(e) && <small>{small(e)}</small>}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  // The search reads the name and the small line together, so a Solana entry is found by its Rome chain's name.
  const rows = matchChains(entries.map((e) => ({ e, name: `${e.name} ${small(e) ?? ""}` })), query).map((x) => x.e);
  return (
    <div className="sg-sides sg-end-pick">
      <div className="sg-mono-label">Chain</div>
      <div className="sg-chainpick">
        <label className="sg-search sg-chain-search">
          <SearchIcon />
          <span className="sg-sr">Search chains</span>
          <input placeholder="Search a chain" autoComplete="off" autoCapitalize="off" spellCheck={false} value={query} onChange={(ev) => setQuery(ev.target.value)} />
        </label>
        <div className="sg-chainlist" role="listbox" aria-label="Chains">
          {rows.length === 0 && <p className="sg-empty">No chain matches that.</p>}
          {rows.map((e) => (
            <button key={e.key} type="button" role="option" aria-selected={e.key === picked} className="sg-crow" disabled={e.closed === true} onClick={() => onPick(e.key)}>
              <ChainMark chain={e.chain} />
              <span className="name">{e.name}</span>
              {small(e) && <small className="sg-end-note">{small(e)}</small>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
