import { expect, test, type Page } from "@playwright/test";
import { openView } from "./helpers";

// Holds the answers to [pattern] until the test lets them through.
async function hold(page: Page, pattern: RegExp) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(pattern, async (route) => {
    await gate;
    try {
      await route.continue();
    } catch {
      // The page went away while the answer was held.
    }
  });
  return () => release();
}

test("while the session is checked, the page shows the logo's cat closing its eyes", async ({ page }) => {
  await openView(page, "/catalogo");
  const release = await hold(page, /\/api\/auth\/me(\?|$)/);
  await page.goto("/catalogo");
  const cat = page.locator(".boot .vc-blinking-cat");
  await expect(cat).toBeVisible();
  await expect(page.locator(".boot")).not.toContainText("VideoCAT");
  await expect(cat.locator(".vc-cat-lid")).toHaveCount(2);
  release();
  await expect(page.locator(".boot")).toHaveCount(0);
});

test("inside the Android app, the cat has the starting screen's size and background", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.addInitScript(() => {
    (window as unknown as { VideoCatAndroid: object }).VideoCatAndroid = { version: () => 3, capabilities: () => '["play","settings"]' };
  });
  const release = await hold(page, /\/api\/auth\/me(\?|$)/);
  await page.goto("/catalogo");
  const boot = page.locator(".boot.is-app");
  await expect(boot).toBeVisible();
  await expect(boot).toHaveCSS("background-color", "rgb(21, 24, 28)");
  const box = (await boot.locator(".vc-blinking-cat").boundingBox())!;
  expect(Math.round(box.width)).toBe(288);
  // Half way through the cycle the eyelids are down.
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: "e2e/.results/boot-cat-app.png" });
  release();
  await expect(boot).toHaveCount(0);
});

test("Duplicados shows grey groups while they load, never a loading text", async ({ page }) => {
  const release = await hold(page, /\/api\/duplicates\/by-size/);
  await openView(page, "/duplicados");
  await expect(page.locator(".vc-dup-skeleton")).toBeVisible();
  await expect(page.locator(".vc-dup-skeleton .vc-dup-file")).toHaveCount(4);
  await expect(page.getByText(/^(Cargando|Calculando)/)).toHaveCount(0);
  await expect(page.getByText(/0 grupos/)).toHaveCount(0);
  await page.screenshot({ path: "e2e/.results/duplicates-skeleton.png" });
  release();
  await expect(page.locator(".vc-dup-skeleton")).toHaveCount(0);
  await expect(page.locator(".vc-dup-group").first()).toBeVisible();
});
