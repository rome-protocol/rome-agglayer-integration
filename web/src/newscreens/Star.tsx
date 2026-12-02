import { StarIcon } from "./icons";

/** The star on a token row: on when the token is a favorite. A tap adds or removes it and never picks the row it is on. Its label names the token ("Add LINK to favorites"), so a list of stars is told apart by a screen reader. */
export function Star({ on, name, onToggle }: { on: boolean; name: string; onToggle: () => void }) {
  return (
    <button type="button" className={`sg-star${on ? " on" : ""}`} aria-label={on ? `Remove ${name} from favorites` : `Add ${name} to favorites`} onClick={(e) => { e.stopPropagation(); onToggle(); }}>
      <StarIcon filled={on} />
    </button>
  );
}

/** The heading of a group of rows; Recent has a Clear link at its end. */
export function GroupHeading({ children, onClear }: { children: string; onClear?: (() => void) | undefined }) {
  if (!onClear) return <div className="sg-group">{children}</div>;
  return (
    <div className="sg-group with-clear">
      <span>{children}</span>
      <button type="button" className="sg-linkbtn" onClick={onClear}>Clear</button>
    </div>
  );
}
