// The Messages page redesign (messagesScreens), laid out in a real browser (jsdom cannot lay out). The /v1 answers are stubbed in the page.
// Each case: 1280 and 390 wide, light and dark. It checks the tab row, the form's chain pickers and text field, the Sent tab and the Look up tab with a long list and a long text: no horizontal scroll, the Claim button reachable, the dialog inside the window.
// No wallet is connected in the page (the Sent tab then asks for one); the lists are read by the Look up tab, which needs none. The groups of Sent are tested mounted (messagesTabs.mounted.test.tsx).
// The shots are kept in web/test-results/browser (CI uploads them).
import { expect, test, type Page, type Route } from "@playwright/test";

const chains = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://solscan.example" }, explorerUrl: "https://rome.scan.example" },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://sepolia.scan.example" },
  { networkId: 37, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 129399 },
];
const switches = { outbound: true, inbound: true, messages: true, messagesScreens: true, messagesNetworks: [0, 37], theme: "on", screens: "new" };
const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";
const LONG = `0x${Buffer.from(`A long message with an unbroken run of letters ${"x".repeat(160)}`).toString("hex")}`;
const hex = (n: number): string => `0x${n.toString(16).padStart(2, "0").repeat(32)}`;
const row = (i: number, status: string) => ({
  id: `m-${i}`, status, needsAttention: false, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" },
  sender: { networkId: 0, address: EVM, solanaWallet: false }, receiver: `0x${(i + 1).toString(16).padStart(40, "6")}`, value: "0", dataHash: hex(i), data: LONG, dataTooLarge: false, claimAfter: null,
  createdAt: new Date(Date.UTC(2026, 10, 20, 0, i)).toISOString(), updatedAt: new Date(Date.UTC(2026, 10, 20, 0, i)).toISOString(),
});
const ready = Array.from({ length: 6 }, (_, i) => row(i, "ready_to_claim"));
const others = [...Array.from({ length: 6 }, (_, i) => row(10 + i, "sent")), ...Array.from({ length: 8 }, (_, i) => row(20 + i, "claimed"))];
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function stub(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.addInitScript((choice) => { window.localStorage.setItem("rome-solgate-theme", JSON.stringify({ state: { preference: choice }, version: 0 })); }, theme);
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/v1/switches") return json(route, switches);
    if (url.pathname === "/v1/chains") return json(route, { chains });
    if (url.pathname === "/v1/tokens") return json(route, { tokens: [] });
    if (url.pathname === "/v1/messages/code") return json(route, { hasCode: true, hasHandler: true });
    if (url.pathname === "/v1/messages") return json(route, { items: url.searchParams.get("status") === "claimable" ? ready : url.searchParams.has("sender") || url.searchParams.has("receiver") ? [...ready, ...others] : [], next: null });
    return json(route, { error: "not_stubbed" }, 404);
  });
}

const noSideScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
};

for (const theme of ["light", "dark"] as const) {
  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    test(`the Send tab at ${width}px, ${theme}: the tab row, the pickers and the text field`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height });
      await stub(page, theme);
      await page.goto("/?tab=messages");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const tabs = page.locator('[role="tablist"] [role="tab"]');
      await expect(tabs.first()).toBeVisible();
      await expect(tabs).toHaveCount(3);
      await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
      // The chosen tab is the top bar's pill: the same fill as the chosen top-bar tab (its sliding pill when it has one)
      const fill = (loc: ReturnType<Page["locator"]>) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
      const bar = page.locator(".sg-tabs .sg-pill-bg");
      const barFill = (await bar.count()) > 0 ? await fill(bar.first()) : await fill(page.locator('.sg-tab[aria-current="page"]').first());
      expect(await fill(tabs.first())).toBe(barFill);
      const form = page.locator("form.sg-msg-send");
      await expect(form).toBeVisible();
      // No native dropdown: the From and To fields are buttons that open the chain dialog.
      await expect(form.locator("select")).toHaveCount(0);
      const area = form.locator("textarea");
      await area.fill("Hello");
      await expect(form.getByText("5 of 8,192 bytes")).toBeVisible();
      // No wallet is connected: the form says which wallet the From entry needs, and the button asks for it
      await expect(form.locator(".sg-msg-by")).toHaveText("Sending from Ethereum Sepolia needs an EVM wallet.");
      await expect(form.locator("button.sg-cta")).toHaveText("Connect an EVM wallet");
      await form.locator("button.sg-endbtn").first().click();
      const dialog = page.locator(".sg-dialog");
      await expect(dialog).toBeVisible();
      // Solana is an entry; the Solana-wallet switch is not on in the stub, so it reads Not yet open
      await expect(dialog.getByText("Not yet open")).toBeVisible();
      const d = (await dialog.boundingBox())!;
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.x + d.width).toBeLessThanOrEqual(width + 0.5);
      expect(d.y + d.height).toBeLessThanOrEqual(height + 0.5);
      // The last row of tiles keeps its own space under it (the dialog's padding, not the edge)
      const lastTile = (await dialog.locator(".sg-tile").last().boundingBox())!;
      expect(d.y + d.height - (lastTile.y + lastTile.height)).toBeGreaterThanOrEqual(16);
      await page.screenshot({ path: testInfo.outputPath(`send-picker-${width}-${theme}.png`) });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      for (const el of await form.locator("button, input, textarea").all()) {
        const b = (await el.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(width + 0.5);
      }
      await noSideScroll(page);
      await page.screenshot({ path: testInfo.outputPath(`send-tab-${width}-${theme}.png`), fullPage: true });
    });

    test(`the Sent tab at ${width}px, ${theme}: with no wallet it asks for one, and the page does not scroll sideways`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height });
      await stub(page, theme);
      await page.goto("/?tab=messages");
      await page.getByRole("tab", { name: /^Sent/ }).click();
      await expect(page.getByText("Connect a wallet to see the messages sent from it.")).toBeVisible();
      await expect(page.getByRole("tab", { name: /^Sent/ })).toHaveAttribute("aria-selected", "true");
      await noSideScroll(page);
      await page.screenshot({ path: testInfo.outputPath(`sent-tab-${width}-${theme}.png`), fullPage: true });
    });

    test(`the Look up tab at ${width}px, ${theme}: a long list and a long text, the Claim button reachable`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height });
      await stub(page, theme);
      await page.goto("/?tab=messages");
      await page.getByRole("tab", { name: "Look up" }).click();
      await page.getByLabel("Contract address").fill("0x67326ebaf507ac3990e0206f094fee20f2eebc1c");
      await page.getByRole("button", { name: "Look up", exact: true }).click();
      await expect(page.getByRole("heading", { name: /^Sent from it/ })).toBeVisible();
      // The contract card: the address, the chain it was seen on with what its code says, and the counts
      const card = page.locator(".sg-ccard");
      await expect(card).toBeVisible();
      await expect(card.getByText("Has a message handler").first()).toBeVisible();
      const c = (await card.boundingBox())!;
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.x + c.width).toBeLessThanOrEqual(width + 0.5);
      await noSideScroll(page);
      // A ready row says who the message is for in full (the address tail is not cut), the status on its own line at 390
      const who = page.locator("li .sg-lrow .sg-amt").first();
      await expect(who).toContainText(/^A message to 0x[0-9a-f]{4}…[0-9a-f]{4}/);
      expect(await who.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const claim = page.locator("li .sg-lrow button.sg-act").first();
      await expect(claim).toBeVisible();
      const b = (await claim.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(width + 0.5);
      await page.screenshot({ path: testInfo.outputPath(`look-up-${width}-${theme}.png`), fullPage: true });
    });
  }
}
