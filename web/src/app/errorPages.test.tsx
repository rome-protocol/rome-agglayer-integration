import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ErrorPage from "./error";
import GlobalError from "./global-error";
import NotFound from "./not-found";

const plain = (h: string): string => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

describe("the page for an address the app does not have", () => {
  const html = renderToStaticMarkup(<NotFound />);
  it("is in the app's look, with the mark, one line and a Bridge button that goes home", () => {
    expect(html).toContain('class="sg"');
    expect(html).toContain('src="/brand/logomark-purple.svg"');
    expect(plain(html)).toContain("Page not found.");
    expect(html).toMatch(/<a class="sg-cta" href="\/">Bridge<\/a>/);
  });
});

describe("the page for a failed page", () => {
  it("says so and has a Reload button", () => {
    const html = renderToStaticMarkup(<ErrorPage error={new Error("boom")} reset={() => {}} />);
    expect(plain(html)).toContain("This page did not load.");
    expect(html).toMatch(/<button type="button" class="sg-cta">Reload<\/button>/);
    // A transfer that was sent stays in Activity, and the page says so and links it.
    expect(plain(html)).toContain("Any transfer you sent remains in Activity.");
    expect(html).toMatch(/<a class="sg-ghost wide" href="[^"]*activity[^"]*">Open Activity<\/a>/);
  });
  it("never puts the cause on the screen", () => {
    expect(renderToStaticMarkup(<ErrorPage error={new Error("secret detail")} reset={() => {}} />)).not.toContain("secret detail");
  });
  it("for a failure of the root layout is a whole document in the same look, with a Reload button", () => {
    const html = renderToStaticMarkup(<GlobalError error={new Error("boom")} />);
    expect(html).toMatch(/^<html lang="en">.*<body>/);
    expect(html).toContain('class="sg"');
    expect(html).toMatch(/<button type="button" class="sg-cta">Reload<\/button>/);
  });
  it("imports the page's styles itself, since it replaces the layout that does", () => {
    const src = readFileSync(new URL("./global-error.tsx", import.meta.url), "utf8");
    expect(src).toContain('import "./globals.css"');
    expect(src).toContain('import "./theme.css"');
  });
});
