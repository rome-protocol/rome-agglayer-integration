import { createContext, useContext, useId, type ReactNode } from "react";

const TextId = createContext<string | undefined>(undefined);

/** The row's own text (symbol, tags, sub-line): the pick button is described by it, so rows of one symbol (a Legacy copy, a Wormhole copy, another origin chain) are told apart. */
export function RowText({ children }: { children: ReactNode }) {
  return <span className="text" id={useContext(TextId)}>{children}</span>;
}

/**
 * A row of a token list. The pick button fills the row (it is drawn over it, empty, named for the token); the row's own text, the explorer link, About, the star and a Bridge button are the row's content,
 * each link or button above it (z-index) with its own label, so a button holds no button or link. A tap on anything else in the row picks: the button is above the row's mark and balance. The picked row carries `picked`, and its button `aria-current`.
 */
export function PickRow({ picked, onPick, label, children, controls }: { picked: boolean; onPick: () => void; /** What the pick button is called: the token's name. */ label: string; /** The row: the token's mark, its name and balance. */ children: ReactNode; /** The controls beside it. */ controls?: ReactNode }) {
  const textId = useId();
  return (
    <li className={picked ? "sg-trow picked" : "sg-trow"}>
      <button type="button" className="sg-pick" aria-label={label} aria-describedby={textId} aria-current={picked ? "true" : undefined} onClick={onPick} />
      <TextId.Provider value={textId}>{children}</TextId.Provider>
      {controls}
    </li>
  );
}

/** The rows of one group, as a list. */
export function Rows({ children }: { children: ReactNode }) {
  return <ul className="sg-trows">{children}</ul>;
}
