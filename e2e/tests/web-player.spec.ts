import { expect, test } from "@playwright/test";
import { openView } from "./helpers";
import { withWebPlayback } from "./web-player.helpers";

test("the browser's player keeps the picture's size, loads over it and has the app's controls", async ({ page }) => {
  await withWebPlayback(page, 1500);
  await openView(page, "/catalogo");
  await page.locator(".vc-card", { hasText: ".mp4", has: page.locator(".vc-card-thumb img") }).first().locator(".vc-card-open").click();
  const detail = page.locator(".vc-detail");
  const title = (await detail.locator(".vc-detail-title h2").textContent()) ?? "";
  const hero = await detail.locator(".vc-detail-hero").boundingBox();

  await detail.locator(".vc-detail-play").click();
  const player = detail.locator(".remote-player");
  // While it connects: the picture as the poster, the loading circle, and the same box.
  await expect(player.locator(".remote-player-poster")).toBeVisible();
  await expect(player.locator(".remote-loading-overlay")).toContainText("Conectando con tu Companion");
  expect(await player.boundingBox()).toEqual(hero);
  await expect(player.getByRole("button", { name: "Detener" })).toBeVisible();

  // Playing: still the same box, the poster gives way to the video.
  await expect(player.locator("video.is-ready")).toHaveCount(1, { timeout: 10_000 });
  await expect(player.locator(".remote-player-poster")).toHaveCount(0);
  expect(await player.boundingBox()).toEqual(hero);
  await expect(player.locator(".remote-player-title strong")).toHaveText(title);

  const video = player.locator("video");
  // The mouse over the video shows the controls, and leaving it hides them while it plays.
  await page.mouse.move(10, 10);
  await expect(player).not.toHaveClass(/is-controls-visible/, { timeout: 5_000 });
  await video.hover();
  await expect(player).toHaveClass(/is-controls-visible/);
  await page.mouse.move(10, 10);
  await expect(player).not.toHaveClass(/is-controls-visible/);
  // A click keeps them (a tap on a phone toggles them).
  await video.hover();
  await video.click();
  await page.waitForTimeout(450);
  await expect(player).toHaveClass(/is-controls-visible/);
  await player.getByRole("button", { name: "Pausar" }).click();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  await expect(player.getByRole("button", { name: "Reanudar" })).toBeVisible();

  await player.getByRole("button", { name: "Silenciar" }).click();
  expect(await video.evaluate((element: HTMLVideoElement) => element.muted)).toBe(true);
  await player.getByRole("button", { name: "Activar el sonido" }).click();

  await player.getByRole("button", { name: "Ajuste: Ajustar a la pantalla" }).click();
  await expect(player.locator(".remote-player-notice")).toHaveText("Llenar la pantalla");
  await expect(video).toHaveClass(/is-fit-cover/);
  await player.getByRole("button", { name: "Ajuste: Llenar la pantalla" }).click();
  await expect(video).toHaveClass(/is-fit-fill/);

  // Anterior after 3 seconds: back to the start of the same video.
  await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 5; });
  await player.getByRole("button", { name: "Anterior" }).click();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeLessThan(1);
  await expect(detail.locator(".vc-detail-title h2")).toHaveText(title);

  // Next, then Anterior within its first seconds: back to the video played before.
  await player.getByRole("button", { name: "Reproducir el siguiente video" }).click();
  await expect(detail.locator(".vc-detail-title h2")).not.toHaveText(title);
  await expect(player.locator("video.is-ready")).toHaveCount(1, { timeout: 10_000 });
  await player.locator("video").click();
  await player.getByRole("button", { name: "Anterior" }).click();
  await expect(detail.locator(".vc-detail-title h2")).toHaveText(title);
  await expect(player.locator("video.is-ready")).toHaveCount(1, { timeout: 10_000 });

  await player.locator("video").click();
  await player.getByRole("button", { name: "Detener" }).click();
  await expect(player).toHaveCount(0);
  await expect(detail.locator(".vc-detail-hero")).toBeVisible();
});
