import { expect, test } from "@playwright/test";
import { openView } from "./helpers";

test("Capturas estimates a new frame width before saving it, in general and per disk", async ({ page }) => {
  await openView(page, "/administracion");
  const panel = page.locator(".vc-thumb-size");
  await expect(panel.getByRole("heading", { name: "Capturas" })).toBeVisible();
  // The seeded frames are measured in the background; the panel refreshes until they are.
  await expect(panel.locator(".vc-thumb-summary")).toContainText(/Ocupan .+ en el servidor/);
  await expect(panel.locator(".vc-thumb-summary")).not.toContainText("Midiendo", { timeout: 30_000 });
  const widths = panel.getByRole("group", { name: "Tamaño general" });
  await expect(widths.getByRole("button", { name: /640 px/ })).toHaveAttribute("aria-pressed", "true");
  await expect(widths.getByRole("button", { name: /3840 px/ })).toContainText("2160p");

  // A bigger general width: the estimate first, nothing saved until «Guardar».
  await widths.getByRole("button", { name: /1920 px/ }).click();
  const estimate = panel.locator(".vc-thumb-general .vc-thumb-estimate");
  await expect(estimate.locator(".vc-status-banner")).toContainText(/Ocuparía unos .+ más/);
  await expect(estimate).toContainText(/Se rehacen las capturas de .+ videos al conectar cada disco/);
  await estimate.getByRole("button", { name: "Cancelar" }).click();
  await expect(estimate).toHaveCount(0);
  await expect(widths.getByRole("button", { name: /640 px/ })).toHaveAttribute("aria-pressed", "true");

  await widths.getByRole("button", { name: /1920 px/ }).click();
  await panel.locator(".vc-thumb-general").getByRole("button", { name: "Guardar" }).click();
  await expect(panel.locator(".vc-notice")).toContainText("Tamaño general: 1920 px");
  await expect(widths.getByRole("button", { name: /1920 px/ })).toHaveAttribute("aria-pressed", "true");
  const firstDisk = panel.locator(".vc-thumb-disk").first();
  await expect(firstDisk).toContainText(/0 de .+ videos en 1920 px/);
  // Until its frames are made again the disk says when that happens, and the figures refresh by themselves.
  await expect(firstDisk.locator(".vc-thumb-disk-hint")).toContainText(/^Se rehacen en (la próxima revisión del Companion|el próximo escaneo del bucket)/);
  await page.waitForRequest((request) => request.method() === "GET" && request.url().endsWith("/api/admin/thumbnail-size"), { timeout: 25_000 });

  // One disk on its own: smaller frames free space.
  const select = firstDisk.locator("select");
  await expect(select.locator("option").first()).toHaveText("General (1920 px)");
  await select.selectOption("480");
  await expect(firstDisk.locator(".vc-status-banner")).toContainText(/Liberaría unos/);
  await firstDisk.getByRole("button", { name: "Guardar" }).click();
  await expect(panel.locator(".vc-notice")).toContainText(": 480 px. Sus capturas se rehacen cuando se conecte.");
  await expect(firstDisk).toContainText(/videos en 480 px/);

  // Back as it was: the disk follows the general width, and the general width is 640 again.
  await firstDisk.locator("select").selectOption("general");
  await firstDisk.getByRole("button", { name: "Guardar" }).click();
  await expect(panel.locator(".vc-notice")).toContainText("vuelve al tamaño general");
  await widths.getByRole("button", { name: /640 px/ }).click();
  await panel.locator(".vc-thumb-general").getByRole("button", { name: "Guardar" }).click();
  await expect(panel.locator(".vc-notice")).toContainText("Tamaño general: 640 px");
  await expect(firstDisk).toContainText(/(\d[\d\s.,]*) de \1 videos en 640 px/);
  await expect(firstDisk.locator(".vc-thumb-disk-hint")).toHaveCount(0);
});
