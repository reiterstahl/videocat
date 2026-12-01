import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

// Google Play's phone screenshots, in each listing language, inside the Android app (its bridge
// stands in), in the dark theme. Written to apps/android/play/images/<language>/phone-N.png.
const languages = [
  { listing: "es-419", web: "es" },
  { listing: "en-US", web: "en" }
] as const;

const companionId = randomUUID();

// A Companion with every demo drive plugged in (the same heartbeat the real one sends), so the
// screens look as they do at home rather than with the PC off.
async function companionOnline(page: Page) {
  const response = await page.request.get("/api/disks");
  const body = await response.json() as { disks?: Array<{ id: string; volumeId?: string }> } | Array<{ id: string; volumeId?: string }>;
  const disks = Array.isArray(body) ? body : body.disks ?? [];
  const mounted = disks.flatMap((disk) => [disk.id, disk.volumeId].filter((value): value is string => Boolean(value)));
  const heartbeat = await page.request.post("/api/agent/companion/heartbeat", {
    headers: { authorization: `Bearer ${process.env.AGENT_TOKEN ?? ""}`, "x-videocat-companion-id": companionId },
    data: { companionId, mountedDiskIds: mounted }
  });
  expect(heartbeat.ok(), await heartbeat.text()).toBe(true);
}

async function setView(page: Page, values: Record<string, string>) {
  await page.evaluate((values) => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, values);
}

// Scrolls [selector] to just under the sticky header.
async function scrollUnderHeader(page: Page, selector: string) {
  await page.locator(selector).first().evaluate((element) => {
    const header = document.querySelector(".vc-header");
    const offset = (header ? header.getBoundingClientRect().height : 0) + 10;
    window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - offset);
  });
}

// Scrolls past [selector] (the drives and numbers above a section), up to the sticky header.
async function scrollPast(page: Page, selector: string) {
  await page.locator(selector).first().evaluate((element) => {
    const header = document.querySelector(".vc-header");
    const offset = (header ? header.getBoundingClientRect().height : 0) - 2;
    window.scrollTo(0, element.getBoundingClientRect().bottom + window.scrollY - offset);
  });
}

async function prepare(page: Page, web: string) {
  await page.addInitScript(({ web }) => {
    localStorage.setItem("videocat-language", web);
    localStorage.setItem("videocat-appearance", "dark");
    (window as unknown as { VideoCatAndroid: object }).VideoCatAndroid = {
      version: () => 6,
      capabilities: () => '["play","settings","device-login","display-mode","protected-unlock"]',
      displayMode: () => '{"enabled":false,"level":0.8}',
      setDisplayMode: () => undefined,
      signedIn: () => undefined,
      signedOut: () => undefined,
      openSettings: () => undefined,
      // Never answers: «Videos privados» stays on its locked screen with «Use my fingerprint».
      unlockProtected: () => undefined
    };
  }, { web });
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    await document.fonts.ready;
    // The images on screen (lazy ones below never load until scrolled to), for at most 5 s.
    const visible = Array.from(document.images).filter((image) => {
      const box = image.getBoundingClientRect();
      return !image.complete && box.bottom > 0 && box.top < window.innerHeight;
    });
    await Promise.race([
      Promise.all(visible.map((image) => new Promise((done) => { image.onload = image.onerror = done; }))),
      new Promise((done) => setTimeout(done, 5000))
    ]);
  });
  await page.waitForTimeout(400);
}

for (const language of languages) {
  test(`Play screenshots ${language.listing}`, async ({ page }) => {
    test.setTimeout(180_000);
    let index = 0;
    const shot = async () => {
      index += 1;
      await settle(page);
      await page.screenshot({ path: `apps/android/play/images/${language.listing}/phone-${index}.png` });
    };

    // 1. The catalog.
    await prepare(page, language.web);
    await companionOnline(page);
    await page.goto("/catalogo");
    await setView(page, { "videocat-catalog-view": "grid", "videocat-detail-open": "full" });
    await page.reload();
    await expect(page.locator(".vc-card img").first()).toBeVisible();
    await scrollUnderHeader(page, ".vc-kpis");
    await shot();

    // 2. A video, full screen, with its frames.
    await page.locator(".vc-card-open").nth(3).click();
    await expect(page.locator(".vc-detail-full")).toBeVisible();
    await shot();
    await page.keyboard.press("Escape");

    // 3. Folders, with the drives each one is on.
    await setView(page, { "videocat-catalog-view": "folders" });
    await companionOnline(page);
    await page.goto("/catalogo");
    await expect(page.locator(".vc-folder-row").first()).toBeVisible();
    await scrollUnderHeader(page, ".vc-results-toolbar");
    await shot();

    // 4. The drives, chosen from a sheet.
    await setView(page, { "videocat-catalog-view": "grid" });
    await page.goto("/catalogo");
    await page.locator(".vc-disks-open").click();
    await expect(page.locator(".vc-disk-sheet")).toBeVisible();
    await shot();

    // 5. Duplicates.
    await companionOnline(page);
    await page.goto("/duplicados");
    await expect(page.locator(".vc-kpis")).toBeVisible();
    await scrollPast(page, ".vc-kpis");
    await shot();

    // 6. Review.
    await page.goto("/review");
    await expect(page.locator(".vc-kpis").first()).toBeVisible();
    await scrollPast(page, ".vc-kpis");
    await shot();

    // 7. Private videos, behind the fingerprint.
    await page.goto("/privados");
    await expect(page.locator(".vc-private-locked")).toBeVisible();
    await scrollPast(page, ".vc-kpis");
    await shot();
  });
}
