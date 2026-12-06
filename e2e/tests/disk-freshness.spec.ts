import { expect, test } from "@playwright/test";
import { openView } from "./helpers";

const day = 24 * 60 * 60 * 1000;

// One disconnected drive as if it had not been connected or scanned for 90 days.
async function ageOneDrive(page: import("@playwright/test").Page) {
  let agedName = "";
  await page.route(/\/api\/admin\/disks\/overview$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { disks: Array<{ disk: { name: string; kind?: string; lastScannedAt: string; lastSeenAt?: string | null } }> };
    const target = body.disks.find((item) => item.disk.kind !== "s3" && item.disk.name !== "WD Elements") ?? body.disks[0];
    target.disk.lastScannedAt = new Date(Date.now() - 90 * day).toISOString();
    target.disk.lastSeenAt = null;
    agedName = target.disk.name;
    await route.fulfill({ response, json: body });
  });
  return () => agedName;
}

test("Administración marks drives up to date in green and asks to connect old ones again in red, with days set there", async ({ page }) => {
  const aged = await ageOneDrive(page);
  await openView(page, "/administracion");
  const agedCard = page.locator(".vc-admin-disk", { has: page.locator("header strong", { hasText: new RegExp(`^${aged()}$`) }) });
  await expect(agedCard.locator(".vc-admin-fresh.is-stale")).toHaveText("Reconectar · 90 días");
  await expect(agedCard.locator(".vc-admin-fresh.is-stale")).toHaveAttribute("title", /Conviene conectarlo/);
  await expect(page.locator(".vc-admin-disks .vc-admin-fresh.is-recent").first()).toHaveText("Al día");
  await page.screenshot({ path: "e2e/.results/disk-freshness.png", fullPage: false });

  const form = page.locator(".vc-admin-freshness");
  const save = form.getByRole("button", { name: "Guardar" });
  await expect(save).toBeDisabled();
  await form.getByLabel("Días para recomendar reconectar").fill("10");
  await expect(form.getByRole("alert")).toContainText("no pueden ser menos");
  await expect(save).toBeDisabled();
  try {
    await form.getByLabel("Días para estar al día").fill("100");
    await form.getByLabel("Días para recomendar reconectar").fill("120");
    await save.click();
    await expect(form.getByRole("button", { name: /Guardado/ })).toBeVisible();
    // 90 days is now inside the green window.
    await expect(agedCard.locator(".vc-admin-fresh.is-recent")).toHaveText("Al día");
    await expect(agedCard.locator(".vc-admin-fresh.is-stale")).toHaveCount(0);
  } finally {
    await page.request.put("/api/admin/disk-freshness", { data: { recentDays: 30, staleDays: 60 }, headers: { Origin: new URL(page.url()).origin } });
  }
});

test("on a phone the chips and the days fit without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ageOneDrive(page);
  await openView(page, "/administracion");
  await expect(page.locator(".vc-admin-fresh.is-stale").first()).toBeVisible();
  await page.locator(".vc-admin-freshness").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "e2e/.results/disk-freshness-phone.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
