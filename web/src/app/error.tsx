"use client";

import { useEffect } from "react";
import { Oops } from "./Oops";
import { PAGE_LINE, PAGE_TITLE } from "./pageErrors";
import { TAB_LINKS } from "./tabUrl";

/** A page that failed while it ran: the line, and a button that draws it again. The cause goes to the console. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <Oops title={PAGE_TITLE} line={PAGE_LINE}>
      <button type="button" className="sg-cta" onClick={reset}>Reload</button>
      <a className="sg-ghost wide" href={TAB_LINKS.activity}>Open Activity</a>
    </Oops>
  );
}
