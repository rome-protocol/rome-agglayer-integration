// The Messages page's send form, laid out in a real browser (jsdom cannot lay out). The /v1 answers are stubbed in the page: the switches (messages on, one network named), the chains and empty lists.
// Each case: 1280 and 390 wide, light and dark. It checks the two-column From/To grid and its fold at 520px, that no field is wider than the window and the page does not scroll sideways, and that a chain the deploy did not name is not offered.
// The shots are kept in web/test-results/browser (CI uploads them).
import { expect, test, type Page, type Route } from "@playwright/test";

const chains = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://solscan.example" }, explorerUrl: "https://rome.scan.example" },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://sepolia.scan.example" },
  { networkId: 37, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 129399 },
];
const switches = { outbound: true, inbound: true, messages: true, messagesNetworks: [0], theme: "on", screens: "new" };
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function stub(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.addInitScript((choice) => { window.localStorage.setItem("rome-solgate-theme", JSON.stringify({ state: { preference: choice }, version: 0 })); }, theme);
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/switches") return json(route, switches);
    if (path === "/v1/chains") return json(route, { chains });
    if (path === "/v1/tokens") return json(route, { tokens: [] });
    if (path.startsWith("/v1/messages")) return json(route, { items: [], next: null });
    return json(route, { error: "not_stubbed" }, 404);
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    test(`the send form at ${width}px, ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height });
      await stub(page, theme);
      await page.goto("/?tab=messages");
      const form = page.locator("form.sg-msg-send");
      await expect(form).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      // Only Rome and the named chain are offered.
      await expect(form.locator("select").first().locator("option")).toHaveText(["Rome Hadrian", "Ethereum Sepolia"]);
      await expect(page.getByText("Katana Bokuto")).toHaveCount(0);

      const box = async (selector: string) => (await form.locator(selector).first().boundingBox())!;
      const from = await box(".sg-msg-ends label:nth-child(1) select");
      const to = await box(".sg-msg-ends label:nth-child(2) select");
      if (width > 520) {
        // Two columns: To sits beside From, on the same line.
        expect(Math.abs(to.y - from.y)).toBeLessThan(2);
        expect(to.x).toBeGreaterThan(from.x + from.width - 1);
      } else {
        // Folded: To sits under From, as wide as From.
        expect(to.y).toBeGreaterThan(from.y + from.height - 1);
        expect(Math.abs(to.width - from.width)).toBeLessThan(2);
      }

      // No field is wider than the window, the text areas fill the form, and the page does not scroll sideways.
      const formBox = (await form.boundingBox())!;
      for (const el of await form.locator("select, input, textarea").all()) {
        const b = (await el.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(width + 0.5);
      }
      const area = await box("textarea");
      expect(Math.abs(area.width - formBox.width)).toBeLessThan(2);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // The field text is readable on its own background in this theme.
      const colours = await form.locator("input").first().evaluate((el) => { const s = getComputedStyle(el); return { fg: s.color, bg: s.backgroundColor }; });
      expect(colours.fg).not.toBe(colours.bg);

      await page.screenshot({ path: testInfo.outputPath(`send-form-${width}-${theme}.png`), fullPage: true });
    });
  }
}
