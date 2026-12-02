import { useState } from "react";
import { ChainMark } from "./Marks";
import { Dialog } from "./Dialog";
import { ChevronDown } from "./icons";
import { EndChoice, type EndEntry } from "./EndChoice";

/**
 * The From or To of the Messages form: a button that shows the chosen chain (its mark, its name, the wallet kind it uses) and opens the chain dialog. A tile picks and closes; Escape, the ground and Close close it, picking nothing.
 * `title`: "Message from." or "Message to.".
 */
export function EndField({ label, title, entries, picked, onPick, disabled = false }: { label: string; title: string; entries: readonly EndEntry[]; picked: string; onPick: (key: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const now = entries.find((e) => e.key === picked) ?? entries[0];
  if (!now) return null;
  return (
    <div className="sg-msg-field">
      <span className="sg-mono-label">{label}</span>
      <button type="button" className="sg-endbtn" disabled={disabled} aria-haspopup="dialog" aria-label={`${label}: ${now.name}${now.sub ? `, ${now.sub}` : ""}`} onClick={() => setOpen(true)}>
        <ChainMark chain={now.chain} />
        <span className="t"><b>{now.name}</b>{now.sub && <small>{now.sub}</small>}</span>
        <ChevronDown />
      </button>
      {open && (
        <Dialog title={title} label={title} onClose={() => setOpen(false)}>
          <EndChoice entries={entries} picked={picked} onPick={(key) => { onPick(key); setOpen(false); }} />
        </Dialog>
      )}
    </div>
  );
}
