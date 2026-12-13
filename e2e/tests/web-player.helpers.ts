import path from "node:path";
import type { Page } from "@playwright/test";
import { serverHearsEveryDriveConnected } from "./helpers";

// The browser's own player, without a Companion: every drive reported connected (to the page, and
// to the server, which picks the next video that can play), stream sessions
// answered here (the first one after [delayMs], to see it load) and the stream served from a short
// clip in e2e/fixtures.
export async function withWebPlayback(page: Page, delayMs = 0) {
  await serverHearsEveryDriveConnected(page);
  await page.route("**/api/companion/status", async (route) => {
    const { disks } = await (await page.request.get("/api/disks")).json() as { disks: Array<{ id: string }> };
    await route.fulfill({ json: { online: true, staleAfterMs: 60_000, version: 99, mountedDiskCount: disks.length, mountedDiskIds: disks.map((disk) => disk.id) } });
  });
  let sessions = 0;
  await page.route("**/api/stream-sessions**", async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { ok: true } });
    if (sessions === 0 && delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const id = `0b7a3f52-1c2d-4e5f-8a9b-${String(sessions++).padStart(12, "0")}`;
    return route.fulfill({ json: { session: { id, status: "ready", expiresAt: new Date(Date.now() + 900_000).toISOString(), mimeType: "video/mp4", sizeBytes: 1000 } } });
  });
  await page.route("**/api/streams/*/content**", (route) => route.fulfill({ path: path.resolve("e2e/fixtures/clip.mp4"), contentType: "video/mp4" }));
  await page.addInitScript(() => {
    localStorage.setItem("videocat-remote-shuffle", "false");
    // Headless Chromium plays without the browser's fullscreen, which the panel asks for on its own.
    HTMLElement.prototype.requestFullscreen = () => Promise.reject(new Error("not in tests"));
  });
}
