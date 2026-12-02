import type { KeyboardEvent } from "react";

// The tab row of the Messages page (messagesScreens): Send, Sent and Look up, in the top bar's pill style. The page keeps which one is open.

export type MessageTab = "send" | "sent" | "lookup";

/** The id of a tab and of the one panel the chosen tab names (aria-controls and aria-labelledby tie them together). */
export const tabDomId = (t: MessageTab): string => `sg-mtab-${t}`;
export const MESSAGE_PANEL_ID = "sg-mtab-panel";

/** `send`: the Send tab is on offer (the form shows only when the page has signers and the deploy offers a chain besides Rome). `sentCount`: the number on Sent, the messages ready to claim ("20+" when the read goes on); none at zero. */
export function MessageTabs({ tab, onTab, send, sentCount }: { tab: MessageTab; onTab: (t: MessageTab) => void; send: boolean; sentCount: string | null }) {
  const tabs: { id: MessageTab; label: string }[] = [...(send ? [{ id: "send" as const, label: "Send" }] : []), { id: "sent", label: "Sent" }, { id: "lookup", label: "Look up" }];
  // The arrow keys move between the tabs and choose the one they land on (wrapping at the ends); only the chosen tab is in the tab order.
  const move = (ev: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const step = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    ev.preventDefault();
    const next = tabs[(from + step + tabs.length) % tabs.length]!;
    onTab(next.id);
    document.getElementById(tabDomId(next.id))?.focus();
  };
  return (
    <div className="sg-mtabs" role="tablist" aria-label="Messages">
      {tabs.map((t, i) => (
        <button key={t.id} id={tabDomId(t.id)} type="button" role="tab" className="sg-mtab" aria-selected={tab === t.id} aria-controls={MESSAGE_PANEL_ID} tabIndex={tab === t.id ? 0 : -1} onClick={() => onTab(t.id)} onKeyDown={(ev) => move(ev, i)}>
          {t.label}{t.id === "sent" && sentCount !== null && <>{" "}<span className="sg-n">{sentCount}</span></>}
        </button>
      ))}
    </div>
  );
}
