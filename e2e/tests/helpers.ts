import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";

// Opens a section with a clean per-browser preference state.
const spanishPages = new WeakSet<Page>();

export async function openView(page: Page, path: string, storage: Record<string, string> = {}) {
  // The language is set before any page script runs, on every load of this page.
  if (!spanishPages.has(page)) {
    spanishPages.add(page);
    await page.addInitScript(() => localStorage.setItem("videocat-language", "es"));
  }
  await page.goto(path);
  await page.evaluate((values) => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("videocat-") && key !== "videocat-language") localStorage.removeItem(key);
    }
    localStorage.setItem("videocat-language", "es");
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, storage);
  await page.reload();
  await expect(page.locator(".vc-frame")).toBeVisible();
}

export async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

// The server hears a Companion with every drive connected (a real heartbeat, with AGENT_TOKEN): it
// is the server that picks the next and random videos that can play. False without the token.
export async function serverHearsEveryDriveConnected(page: Page): Promise<boolean> {
  const agentToken = process.env.AGENT_TOKEN ?? "";
  if (!agentToken) return false;
  const companionId = randomUUID();
  const { disks } = await (await page.request.get("/api/disks")).json() as { disks: Array<{ id: string }> };
  const heartbeat = await page.request.post("/api/agent/companion/heartbeat", {
    headers: { authorization: `Bearer ${agentToken}`, "x-videocat-companion-id": companionId },
    data: { companionId, mountedDiskIds: disks.map((disk) => disk.id) }
  });
  if (!heartbeat.ok()) throw new Error(`Companion heartbeat failed: ${heartbeat.status()} ${await heartbeat.text()}`);
  return true;
}
