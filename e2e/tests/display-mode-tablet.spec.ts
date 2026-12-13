import { expect, test, type Page } from "@playwright/test";
import { openView } from "./helpers";

// The Android app with «Modo visualización» (bridge version 5, "display-mode").
async function asAndroidAppWithDisplayMode(page: Page) {
  await page.addInitScript(() => {
    let state = JSON.stringify({ enabled: false, level: 0.8 });
    (window as unknown as { VideoCatAndroid: object }).VideoCatAndroid = {
      version: () => 5,
      capabilities: () => '["display-mode"]',
      displayMode: () => state,
      setDisplayMode: (enabled: boolean, level: number) => { state = JSON.stringify({ enabled, level }); }
    };
  });
}

// On a tablet the sidebar opens the sheet. The sidebar is sticky, so a sheet rendered inside it
// was stacked within the sidebar and the catalog's thumbnails were painted over it.
for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 1366 }]) {
  test(`the display mode sheet shows above the catalog on a ${viewport.width}×${viewport.height} tablet`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await asAndroidAppWithDisplayMode(page);
    await openView(page, "/catalogo");
    await expect(page.locator(".vc-card").first()).toBeVisible();

    await page.locator(".vc-sidebar").getByRole("button", { name: "Modo visualización" }).click();
    const sheet = page.getByRole("dialog", { name: "Modo visualización" });
    await expect(sheet).toBeVisible();

    // What a finger would touch at several points of the sheet is the sheet itself.
    const covered = await sheet.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const points = [[0.5, 0.5], [0.15, 0.3], [0.85, 0.3], [0.5, 0.85]];
      return points.filter(([x, y]) => {
        const hit = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);
        return !hit || !element.contains(hit);
      }).length;
    });
    expect(covered).toBe(0);

    // And its controls answer.
    await sheet.getByRole("checkbox").check();
    await expect(sheet.getByRole("checkbox")).toBeChecked();
  });
}
