import { expect, test } from "@playwright/test";
import { openView } from "./helpers";

test("duplicates list shows groups, recommendations and the drive ranking", async ({ page }) => {
  await openView(page, "/duplicados");
  await expect(page.locator(".vc-dup-group").first()).toBeVisible();
  await expect(page.locator(".vc-dup-drives li").first()).toBeVisible();
  await expect(page.locator(".vc-dup-file").first()).toBeVisible();
  const pendingGroups = await page.locator(".vc-dup-group .vc-button.is-small").count();
  await expect(page.locator(".vc-dup-file.is-recommended")).toHaveCount(pendingGroups);
});

test("Resolve starts at the chosen group; S skips and Enter keeps the recommendation", async ({ page }) => {
  await openView(page, "/duplicados");
  const group = page.locator(".vc-dup-group").filter({ has: page.locator(".vc-button.is-small") }).nth(1);
  await expect(group.locator(".vc-dup-file-body strong").first()).toBeVisible();
  const names = await group.locator(".vc-dup-file-body strong").allTextContents();
  await group.locator(".vc-button.is-small").click();
  const assistant = page.locator(".vc-dup-assistant");
  await expect(assistant).toBeVisible();
  await expect(page.locator(".vc-dup-choice-copy strong")).toHaveCount(2);
  for (const shown of await page.locator(".vc-dup-choice-copy strong").allTextContents()) expect(names).toContain(shown);
  await expect(page.locator(".vc-dup-choice.is-recommended")).toHaveCount(1);

  const progress = page.locator(".vc-review-pill");
  const before = await progress.textContent();
  await page.keyboard.press("s");
  await expect(progress).not.toHaveText(before ?? "");

  await expect(page.locator(".vc-dup-choice-copy strong")).toHaveCount(2);
  const pair = await page.locator(".vc-dup-choice-copy strong").allTextContents();
  const recommended = await page.locator(".vc-dup-choice.is-recommended .vc-dup-choice-copy strong").textContent();
  await page.keyboard.press("Enter");
  await expect.poll(async () => {
    const response = await page.request.get("/api/duplicates/by-size");
    const groups = (await response.json()).groups as Array<{ files: Array<{ filename: string; curationStatus: string }> }>;
    const files = groups.flatMap((item) => item.files);
    return pair.map((filename) => files.find((file) => file.filename === filename)?.curationStatus);
  }).toEqual(pair.map((filename) => (filename === recommended ? "keep" : "delete")));
  await page.keyboard.press("Escape");
  await expect(assistant).toHaveCount(0);
});

test("the Duplicates badge counts only groups that still need a decision", async ({ page }) => {
  await openView(page, "/duplicados");
  const navBadge = page.locator(".vc-nav-item", { hasText: "Duplicados" }).locator(".vc-nav-badge");
  const pendingInView = page.locator(".vc-count-badge.is-inverse");
  // The count is only meaningful once the groups have loaded.
  await expect(page.locator(".vc-dup-group").first()).toBeVisible();
  await expect(pendingInView).not.toHaveText("0");
  const before = Number(await pendingInView.textContent());
  await expect(navBadge).toHaveText(String(before));

  // A pair is resolved by a single decision; larger groups need one per extra copy.
  const pairIndex = await page.locator(".vc-dup-group").evaluateAll((groups) =>
    groups.findIndex((group) => group.querySelector(".vc-button.is-small") && group.querySelectorAll(".vc-dup-file").length === 2)
  );
  expect(pairIndex).toBeGreaterThanOrEqual(0);
  await page.locator(".vc-dup-group").nth(pairIndex).locator(".vc-button.is-small").click();
  await expect(page.locator(".vc-dup-assistant")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(navBadge).toHaveText(String(before - 1));
  await page.keyboard.press("Escape");
  await expect(pendingInView).toHaveText(String(before - 1));
});

test("a drive selection that leaves out every group says so and shows them all on request", async ({ page }) => {
  await openView(page, "/duplicados");
  await expect(page.locator(".vc-dup-group").first()).toBeVisible();
  // Demo copies always sit on another drive than their original: one drive alone holds no group.
  await page.getByRole("button", { name: "Ninguno" }).click();
  await page.locator(".vc-disk-chip").first().click();
  const notice = page.locator(".vc-dup-scope");
  await expect(notice).toContainText(/dentro de los discos seleccionados \(1 de \d+\)/);
  await expect(notice).toContainText(/Hay \d+ grupos? en todos los discos/);
  await notice.getByRole("button", { name: "Ver todos" }).click();
  await expect(page.locator(".vc-dup-group").first()).toBeVisible();
  await expect(page.locator(".vc-disk-chip:not(.is-active)")).toHaveCount(0);
});

test("copies show their whole names with what differs marked, and a drive at risk gives up its copy", async ({ page }) => {
  await openView(page, "/duplicados");
  // A pending group of two copies.
  const groups = page.locator(".vc-dup-group").filter({ has: page.locator(".vc-button.is-small") });
  await expect(groups.first()).toBeVisible();
  let index = 0;
  while ((await groups.nth(index).locator(".vc-dup-file").count()) !== 2) index += 1;
  const group = groups.nth(index);
  const names = await group.locator(".vc-dup-file-body > strong").allTextContents();

  // Whole names, never cut, and the copy's "(copia)" marked.
  for (const name of await group.locator(".vc-dup-file-body > strong").all()) {
    expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
  await expect(group.locator(".vc-name-diff", { hasText: "copia" })).toBeVisible();

  const recommended = group.locator(".vc-dup-file.is-recommended");
  const recommendedName = (await recommended.locator(".vc-dup-file-body > strong").textContent())!;
  const diskName = (await recommended.locator(".vc-dup-file-body > span").first().textContent())!.split(" · ")[0];
  const { disks } = await (await page.request.get("/api/disks")).json() as { disks: Array<{ id: string; name: string }> };
  const disk = disks.find((item) => item.name === diskName)!;

  try {
    // That copy's drive, marked at risk in Administración.
    await openView(page, "/administracion");
    const card = page.locator(".vc-admin-disk", { has: page.locator("header strong", { hasText: new RegExp(`^${diskName}$`) }) });
    const saved = page.waitForResponse((response) => response.url().endsWith(`/api/disks/${disk.id}/at-risk`) && response.status() === 200);
    const riskButton = card.getByRole("button", { name: "Disco en riesgo" });
    // Discreet beside the pencil: what it does shows on hover.
    await riskButton.hover();
    await expect(card.getByRole("tooltip")).toBeVisible();
    await expect(card.getByRole("tooltip")).toContainText("sus copias se proponen para borrar");
    await riskButton.click();
    await saved;
    await expect(riskButton).toHaveAttribute("aria-pressed", "true");
    await expect(card.locator(".vc-admin-risk-label")).toHaveText("En riesgo");

    // Duplicados now proposes keeping the other copy, and says why.
    await openView(page, "/duplicados");
    const sameGroup = page.locator(".vc-dup-group", { hasText: names[0] }).filter({ hasText: names[1] });
    await expect(sameGroup.locator(".vc-dup-file.is-recommended .vc-dup-file-body > strong")).not.toHaveText(recommendedName);
    await expect(sameGroup.locator(".vc-dup-file", { hasText: recommendedName }).locator(".vc-dup-risk")).toHaveText("Disco en riesgo");
    await sameGroup.getByRole("button", { name: "Resolver" }).click();
    await expect(page.locator(".vc-dup-choice.is-recommended .vc-dup-recommended")).toContainText("El otro disco está en riesgo");
    await expect(page.locator(".vc-dup-choice.is-recommended .vc-dup-choice-copy > strong")).not.toHaveText(recommendedName);
    await page.keyboard.press("Escape");
  } finally {
    await page.request.put(`/api/disks/${disk.id}/at-risk`, { data: { atRisk: false }, headers: { Origin: new URL(page.url()).origin } });
  }
});
