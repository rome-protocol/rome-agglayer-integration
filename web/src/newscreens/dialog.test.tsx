import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Dialog } from "./Dialog";

describe("the dialog frame on the server", () => {
  it("draws in place when there is no document (a server render, and every markup test), so the markup is the same dialog", () => {
    const html = renderToStaticMarkup(<Dialog title="T." onClose={() => {}}><p>body</p></Dialog>);
    expect(html).toContain('role="dialog"');
    expect(html).toContain("<h2>T.</h2>");
    expect(html).toContain('aria-label="Close"');
  });
});
