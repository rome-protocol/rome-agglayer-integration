"use client";

import { useEffect } from "react";
import { Oops } from "./Oops";
import { PAGE_LINE, PAGE_TITLE } from "./pageErrors";
import { TAB_LINKS } from "./tabUrl";
import "./globals.css";
import "./theme.css";

/** The page for a failure in the root layout itself, which replaces the layout: its own document, in the same look. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <html lang="en">
      <body>
        <Oops title={PAGE_TITLE} line={PAGE_LINE}>
          <button type="button" className="sg-cta" onClick={() => window.location.reload()}>Reload</button>
          <a className="sg-ghost wide" href={TAB_LINKS.activity}>Open Activity</a>
        </Oops>
      </body>
    </html>
  );
}
