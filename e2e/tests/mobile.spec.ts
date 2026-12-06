import { expect, test } from "@playwright/test";
import { expectNoHorizontalScroll, openView } from "./helpers";
import { withWebPlayback } from "./web-player.helpers";

const views = ["catalogo", "review", "a-descargar", "duplicados", "esquema-de-uso", "uso-por-carpeta", "traslados", "auditoria", "administracion", "perfil"];

test("every section fits the phone width without horizontal scrolling", async ({ page }) => {
  await openView(page, "/catalogo");
  for (const view of views) {
    await page.goto(`/${view}`);
    await expect(page.locator(".vc-frame")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expectNoHorizontalScroll(page);
  }
});

test("the full-screen detail stacks on a phone without horizontal scrolling", async ({ page }) => {
  await openView(page, "/catalogo", { "videocat-detail-open": "full" });
  await page.locator(".vc-card-open").first().click();
  const full = page.locator(".vc-detail-full");
  await expect(full).toBeVisible();
  await full.locator(".vc-detail-full-side").scrollIntoViewIfNeeded();
  await expect(full.locator(".vc-detail-full-side .vc-detail-title h2")).toBeVisible();
  const overflow = await full.locator(".vc-detail-full-body").evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expectNoHorizontalScroll(page);
});

test("tab bar and More sheet navigate between sections", async ({ page }) => {
  await openView(page, "/catalogo", { "videocat-catalog-filters-open": "true" });
  const tabs = page.getByRole("navigation", { name: "Secciones" });
  await expect(tabs).toBeVisible();
  await expect(page.locator(".vc-filters")).toHaveCount(0);
  await tabs.getByRole("button", { name: "Review" }).click();
  await expect(page).toHaveURL(/\/review$/);
  await tabs.getByRole("button", { name: "Más" }).click();
  const sheet = page.getByRole("dialog", { name: "Más secciones" });
  await sheet.getByRole("button", { name: "Auditoría" }).click();
  await expect(page).toHaveURL(/\/auditoria$/);
  await expect(sheet).toHaveCount(0);
  await tabs.getByRole("button", { name: "Más" }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("filters open as a sheet with a live result count", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.locator(".vc-header .vc-button", { hasText: "Filtros" }).click();
  await expect(page.locator(".vc-filters.is-sheet")).toBeVisible();
  await page.locator(".vc-filters .folder-select", { hasText: "Drone" }).first().click();
  const show = page.locator(".vc-sheet-footer .vc-button.is-primary");
  await expect(show).toHaveText(/^Ver \d+ videos?$/);
  await show.click();
  await expect(page.locator(".vc-filters")).toHaveCount(0);
  await expect(page.locator(".vc-filter-chip")).toHaveCount(1);
});

test("long press selects cards and docks bulk actions above the tab bar", async ({ page }) => {
  await openView(page, "/catalogo");
  await expect(page.locator(".vc-card-check").first()).toBeHidden();
  await page.locator(".vc-card-open").first().dispatchEvent("contextmenu");
  await page.locator(".vc-card-open").nth(1).dispatchEvent("contextmenu");
  const bulk = page.locator(".bulk-actions");
  await expect(bulk.locator("strong")).toHaveText("2 seleccionados");
  const bulkBox = await bulk.boundingBox();
  const tabsBox = await page.locator(".vc-tabbar").boundingBox();
  expect(bulkBox && tabsBox && bulkBox.y + bulkBox.height <= tabsBox.y).toBeTruthy();
});

test("review pins the file name, confirms each decision and returns to the top", async ({ page }) => {
  await openView(page, "/review");
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  const session = page.locator(".vc-review");
  await expect(session).toBeVisible();

  const title = page.locator(".vc-review-titlebar strong");
  const first = await title.textContent();
  await expect(page.locator(".vc-review-side h3")).toHaveText(first ?? "");
  await session.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect.poll(() => session.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(title).toBeInViewport();

  await page.locator(".vc-review-decision.is-keep").tap();
  await expect(page.locator(".vc-review-flash.is-keep")).toContainText("Mantenido");
  await expect(title).not.toHaveText(first ?? "");
  await expect.poll(() => session.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page.locator(".vc-review-flash")).toHaveCount(0);

  const second = await title.textContent();
  await page.locator(".vc-review-decision.is-skip").tap();
  await expect(page.locator(".vc-review-flash.is-skip")).toContainText("Saltado");
  await expect(title).not.toHaveText(second ?? "");
});

test("the fullscreen gallery moves between frames with horizontal swipes", async ({ page }) => {
  await openView(page, "/review");
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  await expect(page.locator(".vc-review")).toBeVisible();
  await page.locator(".vc-review-frame").tap();
  const gallery = page.locator(".gallery-backdrop");
  const count = gallery.locator(".gallery-count");
  await expect(count).toHaveText("8 / 15");

  const swipe = async (dx: number, dy = 0) => {
    const init = { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: 200, clientY: 420 };
    await gallery.dispatchEvent("pointerdown", init);
    for (const step of [0.3, 0.6, 1]) {
      await gallery.dispatchEvent("pointermove", { ...init, clientX: 200 + dx * step, clientY: 420 + dy * step });
    }
    await gallery.dispatchEvent("pointerup", { ...init, clientX: 200 + dx, clientY: 420 + dy });
  };

  await swipe(-140);
  await expect(count).toHaveText("9 / 15");
  await swipe(140);
  await expect(count).toHaveText("8 / 15");
  await swipe(-30);
  await expect(count).toHaveText("8 / 15");
  await swipe(-120, 200);
  await expect(count).toHaveText("8 / 15");

  for (let index = 0; index < 8; index += 1) await swipe(-140);
  await expect(count).toHaveText("15 / 15");
  await page.locator(".gallery-close").tap();
  await expect(gallery).toHaveCount(0);
});

test("two fingers pinch the fullscreen capture, one finger then moves it instead of swiping", async ({ page }) => {
  await openView(page, "/review");
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  await expect(page.locator(".vc-review")).toBeVisible();
  await page.locator(".vc-review-frame").tap();
  const gallery = page.locator(".gallery-backdrop");
  const count = gallery.locator(".gallery-count");
  const zoom = gallery.locator(".gallery-zoom");
  await expect(count).toHaveText("8 / 15");

  const finger = (pointerId: number, x: number, y: number) => ({ pointerId, pointerType: "touch", isPrimary: pointerId === 1, clientX: x, clientY: y });
  await gallery.dispatchEvent("pointerdown", finger(1, 170, 420));
  await gallery.dispatchEvent("pointerdown", finger(2, 230, 420));
  for (const spread of [50, 80, 110]) {
    await gallery.dispatchEvent("pointermove", finger(1, 200 - spread, 420));
    await gallery.dispatchEvent("pointermove", finger(2, 200 + spread, 420));
  }
  await gallery.dispatchEvent("pointerup", finger(2, 310, 420));
  await gallery.dispatchEvent("pointerup", finger(1, 90, 420));
  await expect(zoom).toBeVisible();
  // 30 px apart to 220: a bit over 3.6×.
  expect(Number(((await zoom.textContent()) ?? "").replace(/\D/g, ""))).toBeGreaterThan(300);

  // Zoomed, a sideways finger moves the image and stays on the same capture.
  const image = gallery.locator(".gallery-stage img");
  const before = await image.evaluate((element) => (element as HTMLElement).style.transform);
  await gallery.dispatchEvent("pointerdown", finger(1, 200, 420));
  for (const step of [0.3, 0.6, 1]) await gallery.dispatchEvent("pointermove", finger(1, 200 - 140 * step, 420));
  await gallery.dispatchEvent("pointerup", finger(1, 60, 420));
  await expect(count).toHaveText("8 / 15");
  expect(await image.evaluate((element) => (element as HTMLElement).style.transform)).not.toBe(before);

  // Back to the fitted size, the same finger swipes to the next capture again.
  await zoom.tap();
  await expect(zoom).toHaveCount(0);
  await gallery.dispatchEvent("pointerdown", finger(1, 200, 420));
  for (const step of [0.3, 0.6, 1]) await gallery.dispatchEvent("pointermove", finger(1, 200 - 140 * step, 420));
  await gallery.dispatchEvent("pointerup", finger(1, 60, 420));
  await expect(count).toHaveText("9 / 15");
});

test("inside the Android app, the More sheet opens the app's settings", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { settings: 0 };
    (window as unknown as { settingsState: typeof state }).settingsState = state;
    (window as unknown as { VideoCatAndroid: object }).VideoCatAndroid = {
      version: () => 3,
      capabilities: () => '["play","settings"]',
      openSettings: () => { state.settings += 1; }
    };
  });
  await openView(page, "/catalogo");
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("button", { name: "Más" }).click();
  const sheet = page.getByRole("dialog", { name: "Más secciones" });
  await sheet.getByRole("button", { name: "Ajustes de la app" }).click();
  expect(await page.evaluate(() => (window as unknown as { settingsState: { settings: number } }).settingsState.settings)).toBe(1);
  await expect(sheet).toHaveCount(0);
});

// A phone with a larger font (Android's font size reaches the WebView): labels wrap, and every
// button grows with them instead of letting the text spill over its border.
test("with a larger phone font, button labels stay inside their buttons", async ({ page }) => {
  await openView(page, "/catalogo");
  for (const view of ["catalogo", "review", "duplicados", "traslados", "administracion", "perfil"]) {
    await page.goto(`/${view}`);
    await expect(page.locator(".vc-frame")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.addStyleTag({ content: "html { font-size: 180% !important; }" });
    const spilled = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".vc-button, .vc-chip-button, .vc-filter-chip, .vc-segmented button"))
        .filter((button) => button.offsetParent !== null && button.clientHeight > 0)
        .filter((button) => button.scrollHeight > button.clientHeight + 1)
        .map((button) => `${button.textContent?.trim()} (${button.scrollHeight}>${button.clientHeight})`)
    );
    expect(spilled, view).toEqual([]);
  }
});

// Holds the catalog's first answers until the test lets them through.
async function holdCatalogData(page: import("@playwright/test").Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/api\/(files|stats)(\?|$)/, async (route) => {
    await gate;
    try {
      await route.continue();
    } catch {
      // The page went away while the answer was held.
    }
  });
  return () => release();
}

test("inside the Android app, the catalog shows loading shapes while its data arrives", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.addInitScript(() => {
    (window as unknown as { VideoCatAndroid: object }).VideoCatAndroid = { version: () => 3, capabilities: () => '["play","settings"]' };
  });
  const release = await holdCatalogData(page);
  await page.goto("/catalogo");
  await expect(page.locator(".vc-card-skeleton").first()).toBeVisible();
  await expect(page.locator(".vc-kpis .vc-skel-number")).toHaveCount(4);
  await expect(page.getByText("Cargando...", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: "e2e/.results/skeleton-app.png" });
  release();
  await expect(page.locator(".vc-card-open").first()).toBeVisible();
  await expect(page.locator(".vc-skel")).toHaveCount(0);
});

test("in a browser the catalog shows the same loading shapes, never a loading text", async ({ page }) => {
  await openView(page, "/catalogo");
  const release = await holdCatalogData(page);
  await page.goto("/catalogo");
  await expect(page.locator(".vc-card-skeleton").first()).toBeVisible();
  await expect(page.getByText("Cargando...", { exact: true })).toHaveCount(0);
  release();
  await expect(page.locator(".vc-card-open").first()).toBeVisible();
  await expect(page.locator(".vc-skel")).toHaveCount(0);
});

// On a phone the disks are one summary line; «Elegir» opens them as a vertical list in a sheet,
// so they never scroll sideways.
test("on a phone the disks open as a list in a sheet instead of a sideways strip", async ({ page }) => {
  await openView(page, "/catalogo");
  const panel = page.locator(".vc-disks.is-compact");
  await expect(panel).toBeVisible();
  await expect(page.locator(".vc-disk-strip")).toHaveCount(0);
  const total = Number((await panel.locator(".vc-disks-count").textContent())?.split(" de ")[1]);
  expect(total).toBeGreaterThan(1);

  const open = panel.getByRole("button", { name: "Elegir discos" });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "Discos" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".vc-disk-row")).toHaveCount(total);
  const overflow = await sheet.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: "e2e/.results/disks-sheet.png" });

  await sheet.getByRole("button", { name: "Ninguno" }).click();
  await expect(sheet.locator(".vc-disks-count")).toHaveText(`0 de ${total}`);
  await expect(sheet.locator(".vc-sheet-footer .vc-button")).toHaveText("Listo");
  const first = sheet.locator(".vc-disk-row").first();
  const name = (await first.locator(".vc-disk-row-name").textContent())?.trim() ?? "";
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.locator(".vc-sheet-footer .vc-button")).toHaveText("Ver 1 disco");
  await sheet.locator(".vc-sheet-footer .vc-button").click();
  await expect(sheet).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(panel.locator(".vc-disks-count")).toHaveText(`1 de ${total}`);
  await expect(panel.locator(".vc-disks-summary-text")).toHaveText(name);
  await expect(panel.locator(".vc-disk-initials .is-active")).toHaveCount(1);

  await open.click();
  await sheet.getByRole("button", { name: "Todos" }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(panel.locator(".vc-disks-summary-text")).toHaveText("Todos los discos");
  await page.screenshot({ path: "e2e/.results/disks-summary.png" });
  await expectNoHorizontalScroll(page);
});

// The catalog numbers are a 2 × 2 grid on a phone: all four in view, none cut off or scrolling sideways.
test("the catalog numbers fit the phone as a 2 by 2 grid", async ({ page }) => {
  await openView(page, "/catalogo");
  const kpis = page.locator(".vc-kpis").first();
  await expect(kpis.locator(".vc-kpi strong").first()).not.toHaveText("");
  expect(await kpis.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  const boxes = await kpis.locator(".vc-kpi").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect()).map(({ left, top, right }) => ({ left, top, right })));
  const frame = await kpis.boundingBox();
  expect(boxes).toHaveLength(4);
  expect(new Set(boxes.map((box) => Math.round(box.top))).size).toBe(2);
  for (const box of boxes) expect(box.right).toBeLessThanOrEqual((frame?.x ?? 0) + (frame?.width ?? 0) + 1);
  await page.screenshot({ path: "e2e/.results/kpis-grid.png" });
});

// «Carpetas»: every folder by name with an instant search; a folder opens its videos, each with the
// disk it is on as a chip. Nothing scrolls sideways.
test("the catalog's folder view lists folders by name and opens one with its disks in sight", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.getByRole("group", { name: "Vista" }).getByRole("button", { name: "Carpetas" }).click();
  const rows = page.locator(".vc-folder-row");
  await expect(rows.first()).toBeVisible();
  const all = await rows.count();
  expect(all).toBeGreaterThan(1);
  await expect(rows.first().locator(".vc-disk-chiplet").first()).toBeVisible();
  await page.screenshot({ path: "e2e/.results/folders-list.png" });

  await page.getByRole("searchbox", { name: "Buscar carpeta por nombre" }).fill("drone");
  await expect.poll(() => rows.count()).toBeLessThan(all);
  const names = await rows.locator("strong").allTextContents();
  expect(names.length).toBeGreaterThan(0);
  const first = rows.first();
  const name = (await first.locator("strong").textContent())?.trim() ?? "";
  await first.click();

  await expect(page.locator(".vc-folder-header strong")).toHaveText(name);
  const cards = page.locator(".vc-card-open");
  await expect(cards.first()).toBeVisible();
  await expect(page.locator(".vc-card .vc-disk-chiplet.is-card")).toHaveCount(await page.locator(".vc-card").count());
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: "e2e/.results/folders-videos.png" });

  // Back to the list, with the search still there.
  await page.locator(".vc-folder-header").getByRole("button", { name: "Carpetas" }).click();
  await expect(page.getByRole("searchbox", { name: "Buscar carpeta por nombre" })).toHaveValue("drone");
  await expect(rows.first()).toBeVisible();
  await expectNoHorizontalScroll(page);
});

// Inside the app, «Modo visualización» in the More sheet sets the app's brightness through the bridge.
test("inside the Android app, the More sheet's viewing mode sets and remembers a brightness", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.addInitScript(() => {
    const state = { enabled: false, level: 0.8 };
    (window as unknown as { displayCalls: Array<[boolean, number]> }).displayCalls = [];
    (window as unknown as { VideoCatAndroid: object }).VideoCatAndroid = {
      version: () => 5,
      capabilities: () => '["play","settings","display-mode"]',
      displayMode: () => JSON.stringify(state),
      setDisplayMode: (enabled: boolean, level: number) => {
        state.enabled = enabled;
        state.level = level;
        (window as unknown as { displayCalls: Array<[boolean, number]> }).displayCalls.push([enabled, level]);
      }
    };
  });
  await page.goto("/catalogo");
  const tabs = page.getByRole("navigation", { name: "Secciones" });
  await tabs.getByRole("button", { name: "Más" }).click();
  const more = page.getByRole("dialog", { name: "Más secciones" });
  await expect(more.getByRole("button", { name: /Modo visualización/ })).toContainText("Apagado");
  await more.getByRole("button", { name: /Modo visualización/ }).click();
  const sheet = page.getByRole("dialog", { name: "Modo visualización" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("slider", { name: "Brillo" }).fill("95");
  await expect(sheet.locator("output")).toHaveText("95 %");
  await expect(sheet.getByRole("checkbox")).toBeChecked();
  await page.screenshot({ path: "e2e/.results/display-mode.png" });
  await sheet.getByRole("button", { name: "Listo" }).click();
  expect(await page.evaluate(() => (window as unknown as { displayCalls: Array<[boolean, number]> }).displayCalls.at(-1))).toEqual([true, 0.95]);
  await tabs.getByRole("button", { name: "Más" }).click();
  await expect(more.getByRole("button", { name: /Modo visualización/ })).toContainText("95 %");
  await expectNoHorizontalScroll(page);
});

test("Novedades opens from the More sheet and fits the phone", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("button", { name: "Más" }).click();
  await page.getByRole("dialog", { name: "Más secciones" }).getByRole("button", { name: "Novedades" }).click();
  await expect(page).toHaveURL(/\/novedades$/);
  await expect(page.locator(".vc-changelog-entry").first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: "e2e/.results/changelog-mobile.png" });
});

// «Videos privados»: in a browser it asks for the PIN on the way in, then lists the protected folders.
test("Videos privados asks for the PIN and then shows the protected folders", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("button", { name: "Más" }).click();
  await page.getByRole("dialog", { name: "Más secciones" }).getByRole("button", { name: "Videos privados" }).click();
  await expect(page).toHaveURL(/\/privados$/);
  const pin = page.getByLabel("PIN de 4 digitos");
  await expect(pin).toBeVisible();
  await pin.fill("5678");
  await expect(pin).toHaveCount(0);
  await expect(page.getByText("Todas las carpetas protegidas de los discos elegidos.", { exact: false })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: "e2e/.results/private.png" });
});

// «Reproducción aleatoria» with nothing that can play says why, instead of failing in silence.
test("random playback explains when no drive can play", async ({ page }) => {
  await openView(page, "/catalogo");
  await page.getByRole("navigation", { name: "Secciones" }).getByRole("button", { name: "Más" }).click();
  await page.getByRole("dialog", { name: "Más secciones" }).getByRole("button", { name: "Reproducción aleatoria" }).click();
  await expect(page.getByText(/hace falta un disco conectado al Companion|No hay videos para reproducir/)).toBeVisible();
});

// Siguiente sits below the whole page on a phone: the next page starts at its first video.
test("the next page starts at its first video on a phone", async ({ page }) => {
  await openView(page, "/catalogo");
  const firstCard = page.locator(".vc-card").first();
  await expect(firstCard).toBeVisible();
  const before = await firstCard.boundingBox();
  await page.getByRole("button", { name: "Siguiente" }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Siguiente" }).click();
  await expect(page.getByRole("spinbutton")).toHaveValue("2");
  await expect(page.locator(".vc-card-skeleton")).toHaveCount(0);
  // Wait for the smooth scroll to finish before measuring (CLAUDE.md: never mid-transition).
  await expect.poll(async () => {
    const a = await page.evaluate(() => window.scrollY);
    await page.waitForTimeout(150);
    return a === (await page.evaluate(() => window.scrollY));
  }).toBe(true);
  const header = await page.locator(".vc-header").boundingBox();
  const card = await page.locator(".vc-card").first().boundingBox();
  expect(card!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  expect(card!.y).toBeLessThan(header!.y + header!.height + 80);
  // The same layout as before: no gap added above the cards.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Anterior" }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Anterior" }).click();
  // The grey cards of the page on its way are replaced by the real ones: measure those.
  await expect(page.getByRole("spinbutton")).toHaveValue("1");
  await expect(page.locator(".vc-card-skeleton")).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(Math.round((await page.locator(".vc-card").first().boundingBox())!.y)).toBe(Math.round(before!.y));
  await page.screenshot({ path: "e2e/.results/next-page.png" });
});

test("on a phone the browser's player keeps the picture's size and its controls fit", async ({ page }) => {
  await withWebPlayback(page, 1200);
  await openView(page, "/catalogo");
  await page.locator(".vc-card", { hasText: ".mp4", has: page.locator(".vc-card-thumb img") }).first().locator(".vc-card-open").click();
  const detail = page.locator(".vc-detail");
  const hero = await detail.locator(".vc-detail-hero").boundingBox();
  await detail.locator(".vc-detail-play").click();
  const player = detail.locator(".remote-player");
  await expect(player.locator(".remote-loading-overlay")).toBeVisible();
  expect(await player.boundingBox()).toEqual(hero);
  await expect(player.locator("video.is-ready")).toHaveCount(1, { timeout: 10_000 });
  expect(await player.boundingBox()).toEqual(hero);
  await player.locator("video").tap();
  const controls = player.locator(".remote-player-bottom button:visible");
  const box = await player.boundingBox();
  for (const button of await controls.all()) {
    const rect = await button.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(box!.x);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
  }
  await expectNoHorizontalScroll(page);
});
