import { expect, test } from "@playwright/test";
import { openView } from "./helpers";

test("review session supports keep, undo, tag toggles, skip and delete from the keyboard", async ({ page }) => {
  await openView(page, "/review");
  const pending = page.locator(".vc-review-home .vc-kpi").first().locator("strong");
  await expect(page.locator(".vc-review-home .vc-card").first()).toBeVisible();
  const before = Number((await pending.textContent())?.replace(/\D/g, ""));
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  const session = page.locator(".vc-review");
  await expect(session).toBeVisible();
  await expect(page.locator(".vc-review-filmstrip button")).toHaveCount(15);
  const frame = page.locator(".vc-review-frame-count");
  const firstFrame = await frame.textContent();
  await page.keyboard.press("ArrowRight");
  await expect(frame).not.toHaveText(firstFrame ?? "");

  const name = page.locator(".vc-review-file h3");
  const first = await name.textContent();
  await page.keyboard.press("f");
  await expect(name).not.toHaveText(first ?? "");
  await expect(page.locator(".vc-review-last.is-keep")).toBeVisible();
  await expect(page.locator(".vc-review-session strong")).toHaveText("1");
  await page.keyboard.press("z");
  await expect(name).toHaveText(first ?? "");
  await expect(page.locator(".vc-review-session strong")).toHaveText("0");

  const tag = page.locator(".vc-review-tag").first();
  const pressed = await tag.getAttribute("aria-pressed");
  await page.keyboard.press("1");
  await expect(tag).not.toHaveAttribute("aria-pressed", pressed ?? "");
  await page.keyboard.press("1");
  await expect(tag).toHaveAttribute("aria-pressed", pressed ?? "");

  await page.keyboard.press("s");
  await expect(name).not.toHaveText(first ?? "");
  await expect(page.locator(".vc-review-session strong")).toHaveText("0");
  await page.keyboard.press("j");
  await expect(page.locator(".vc-review-last.is-delete")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(session).toHaveCount(0);
  await expect(pending).toHaveText(String(before - 1));
});

test("review gallery shows every frame at once and remembers the layout", async ({ page }) => {
  await openView(page, "/review");
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  const session = page.locator(".vc-review");
  await expect(session).toBeVisible();
  await expect(page.locator(".vc-review-gallery")).toHaveCount(0);

  await page.keyboard.press("g");
  const tiles = page.locator(".vc-review-gallery-tile");
  await expect(tiles).toHaveCount(15);
  await expect(page.locator(".vc-review-filmstrip")).toHaveCount(0);
  await expect(page.locator(".vc-review-layout button").nth(1)).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => localStorage.getItem("videocat-review-layout"))).toBe("gallery");

  await page.keyboard.press("Escape");
  await expect(session).toHaveCount(0);
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  await expect(page.locator(".vc-review-gallery-tile")).toHaveCount(15);

  await page.locator(".vc-review-layout button").first().click();
  await expect(page.locator(".vc-review-filmstrip button")).toHaveCount(15);
  expect(await page.evaluate(() => localStorage.getItem("videocat-review-layout"))).toBe("frame");
  await page.keyboard.press("Escape");
});

test("Space blacks out the session without taking decisions and Enter plays the frames", async ({ page }) => {
  await openView(page, "/review");
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  const name = page.locator(".vc-review-file h3");
  const decisions = page.locator(".vc-review-session strong");
  await expect(name).toBeVisible();

  // The decision is confirmed on desktop too; the clicked button keeps focus afterwards.
  const first = await name.textContent();
  await page.locator(".vc-review-decision.is-keep").click();
  await expect(page.locator(".vc-review-flash.is-keep")).toBeVisible();
  await expect(name).not.toHaveText(first ?? "");
  await expect(decisions).toHaveText("1");
  const second = await name.textContent();

  const privacy = page.locator(".vc-review-privacy");
  await page.keyboard.press(" ");
  await expect(privacy).toBeVisible();
  for (const key of ["j", "f", "s", "Enter", "ArrowRight"]) await page.keyboard.press(key);
  await page.keyboard.press(" ");
  await expect(privacy).toHaveCount(0);
  await expect(name).toHaveText(second ?? "");
  await expect(decisions).toHaveText("1");

  const play = page.locator(".vc-review-stage-controls .vc-review-round.is-primary");
  await expect(play).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await expect(play).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(play).toHaveAttribute("aria-pressed", "false");

  await page.locator(".vc-review-privacy-button").click();
  await expect(privacy).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(privacy).toHaveCount(0);
  await expect(page.locator(".vc-review")).toBeVisible();
  await page.locator(".vc-review-privacy-button").click();
  await privacy.click();
  await expect(privacy).toHaveCount(0);
  await expect(decisions).toHaveText("1");
  await page.keyboard.press("Escape");
});

test("the fullscreen capture zooms with the wheel, moves when dragged and comes back", async ({ page }) => {
  await openView(page, "/review");
  await page.locator(".vc-review-hero .vc-button.is-primary").click();
  await expect(page.locator(".vc-review")).toBeVisible();
  await page.locator(".vc-review-frame").click();
  const gallery = page.locator(".gallery-backdrop");
  const image = gallery.locator(".gallery-stage img");
  const zoom = gallery.locator(".gallery-zoom");
  const count = gallery.locator(".gallery-count");
  await expect(image).toBeVisible();
  await expect(zoom).toHaveCount(0);
  const before = await image.boundingBox();
  if (!before) throw new Error("no image box");
  const transform = () => image.evaluate((element) => (element as HTMLElement).style.transform);

  // Three notches on the image's right part: it grows, and the point under the pointer stays put.
  const pointer = { x: before.x + before.width * 0.75, y: before.y + before.height * 0.5 };
  await page.mouse.move(pointer.x, pointer.y);
  for (let notch = 0; notch < 3; notch += 1) await page.mouse.wheel(0, -100);
  await expect(zoom).toBeVisible();
  const zoomedText = (await zoom.textContent()) ?? "";
  expect(Number(zoomedText.replace(/\D/g, ""))).toBeGreaterThan(140);
  // Wait for the easing before measuring the drawn box.
  await expect.poll(async () => (await image.boundingBox())?.width ?? 0).toBeGreaterThan(before.width * 1.4);
  await page.waitForTimeout(250);
  const zoomed = await image.boundingBox();
  if (!zoomed) throw new Error("no zoomed box");
  const anchored = (pointer.x - zoomed.x) / zoomed.width;
  expect(Math.abs(anchored - 0.75)).toBeLessThan(0.02);
  // The page behind did not scroll and the capture is the same one.
  await expect(count).toHaveText("8 / 15");

  // Dragging moves it, and a press beside the image does not close the gallery while zoomed.
  const moved = await transform();
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await page.mouse.move(pointer.x - 120, pointer.y - 40, { steps: 6 });
  await page.mouse.up();
  expect(await transform()).not.toBe(moved);
  await page.mouse.click(720, 10);
  await expect(gallery).toBeVisible();

  // The buttons keep working while zoomed; another capture starts at the fitted size.
  await gallery.locator(".gallery-nav-next").click();
  await expect(count).toHaveText("9 / 15");
  await expect(zoom).toHaveCount(0);
  expect(await transform()).toBe("");

  // Keyboard: + zooms, 0 comes back. Double click toggles 2.5× and back.
  await page.keyboard.press("+");
  await expect(zoom).toHaveText(/140 %/);
  await page.keyboard.press("0");
  await expect(zoom).toHaveCount(0);
  const box = await image.boundingBox();
  if (!box) throw new Error("no image box");
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(zoom).toHaveText(/250 %/);
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(zoom).toHaveCount(0);

  // Wheel out never shrinks below the fitted size; the % button resets.
  await page.mouse.wheel(0, 400);
  await expect(zoom).toHaveCount(0);
  await page.mouse.wheel(0, -300);
  await zoom.click();
  await expect(zoom).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(gallery).toHaveCount(0);
});
