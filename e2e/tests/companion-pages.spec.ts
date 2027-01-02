import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { settingsHtml } from "../../apps/agent-windows/src/settings-page";
import { activityKind } from "../../apps/agent-windows/src/activity-kinds";
import { activityHtml } from "../../apps/agent-windows/src/activity-page";

// The Companion's windows in English, by themselves: the pages with a stand-in for the calls to the
// agent (ui-bridge.ts). Nothing the user reads may stay in Spanish; user data (drive names, the
// agent's own log lines) is not checked.
const spanish = /[áéíóúñ¿¡]|\b(de|del|la|las|los|el|que|para|con|sin|una|unidad|unidades|disco|discos|archivo|archivos|carpeta|ruta|rutas|guardar|abrir)\b/i;

async function leftovers(page: Page): Promise<string[]> {
  return page.evaluate((source) => {
    const pattern = new RegExp(source, "i");
    const found: string[] = [];
    const visible = (element: Element) => (element as HTMLElement).offsetParent !== null || element.tagName === "OPTION";
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest("[data-no-i18n], code, script, style") || !visible(parent)) continue;
      const text = (node.nodeValue ?? "").trim();
      if (text && pattern.test(text)) found.push(text);
    }
    for (const element of document.querySelectorAll("[title], [placeholder], [aria-label]")) {
      if (element.closest("[data-no-i18n]")) continue;
      for (const name of ["title", "placeholder", "aria-label"]) {
        const value = element.getAttribute(name);
        if (value && pattern.test(value)) found.push(`${name}: ${value}`);
      }
    }
    return [...new Set(found)];
  }, spanish.source);
}

function pageFile(html: string, name: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "videocat-companion-")), name);
  fs.writeFileSync(file, html);
  return `file://${file}`;
}

type Fake = { config: Record<string, string>; saves: Array<Record<string, string>>; effect: string; pending: boolean; restarts: number; refuse: { key?: string; message: string } | null; drives: unknown[]; folder: string | null; paired: boolean };

// An agent that keeps what it is sent; window.fake lets a test change its answers.
async function openSettings(page: Page, language: "es" | "en", change: Partial<Fake> = {}): Promise<void> {
  await page.addInitScript((given) => {
    const fake = {
      config: {
        SERVER_URL: "http://192.168.1.10:8081", WEB_URL: "", AGENT_TOKEN: "", COMPANION_NAME: "", COMPANION_TOKEN: "browser-token-for-tests", COMPANION_LANGUAGE: "auto",
        TRAY_CLICK_ACTION: "open", COMPANION_OPEN_AT_LOGIN: "false", COMPANION_DOWNLOAD_DIR: "D:\\Copies", COMPANION_STAGING_DIR: "", COMPANION_AUTO_DELETE_MARKED: "true",
        COMPANION_REMOTE_REMUX_ENABLED: "false", COMPANION_PORT: "29429", COMPANION_ALLOWED_ORIGINS: "", FFMPEG_PATH: "", FFPROBE_PATH: "", AGENT_STATE_DIR: "",
        COMPANION_FILE_TIMEOUT_SECONDS: "180", COMPANION_DISK_POLL_MS: "5000", COMPANION_SCAN_POLL_MS: "900000", COMPANION_HEARTBEAT_MS: "15000", COMPANION_DELETE_POLL_MS: "60000",
        COMPANION_DOWNLOAD_POLL_MS: "60000", COMPANION_TRANSFER_POLL_MS: "60000", COMPANION_DOWNLOAD_STALL_MS: "30000", TRAY_DISK_POLL_MS: "10000", COMPANION_DISABLED_DISK_IDS: "", COMPANION_NEW_ENGINE_DISK_IDS: "",
        COMPANION_MONITORED_TARGETS: JSON.stringify([
          { id: "letter", name: "Old drive", path: "H:\\", enabled: true },
          { id: "folder", name: "Videos", path: "D:\\Videos", enabled: true }
        ])
      } as Record<string, string>,
      saves: [] as Array<Record<string, string>>, effect: "now", pending: false, restarts: 0, refuse: null, folder: null, paired: true,
      drives: [
        { root: "E:\\", diskId: "e", diskName: "WD Elements", totalBytes: 4e12, freeBytes: 1e12 },
        { root: "H:\\", totalBytes: 2e12, freeBytes: 5e11 },
        { root: "K:\\", totalBytes: 1e12, freeBytes: 2e11 }
      ],
      ...given
    } as Fake;
    const ok = (message: string) => Promise.resolve({ ok: true, message });
    Object.assign(window, {
      fake,
      videocatConfig: {
        load: () => Promise.resolve({ ...fake.config }),
        save: async (values: Record<string, string>) => {
          fake.saves.push(values);
          await new Promise((resolve) => setTimeout(resolve, 30));
          if (fake.refuse) return { ok: false, ...fake.refuse };
          fake.config = { ...fake.config, ...values };
          return { ok: true, config: { ...fake.config }, effect: fake.effect };
        },
        saveLast: (values: Record<string, string>) => localStorage.setItem("last", JSON.stringify(values)),
        restartPending: () => Promise.resolve(fake.pending),
        restartNow: () => { fake.restarts += 1; return Promise.resolve(null); },
        listDrives: () => Promise.resolve(fake.drives),
        checkIdentity: (_id: string, root: string) => Promise.resolve({ ok: true, root, diskName: null, check: { verdict: "mixed", checked: 30, matched: 12, totalFiles: 4210 } }),
        convertDrive: ({ root, name }: { root: string; name: string }) => {
          fake.drives = fake.drives.map((drive) => ((drive as { root: string }).root === root ? { ...(drive as object), diskId: "new", diskName: name } : drive));
          return Promise.resolve({ ok: true, root, diskName: name, pausedTargetIds: [], removedTargetId: null });
        },
        pairingStatus: () => Promise.resolve({ paired: fake.paired, companionId: "c1", serverUrl: fake.paired ? "http://192.168.1.10:8081" : null, issuedAt: null, encryptionAvailable: true }),
        healthStatus: () => Promise.resolve({ supported: true, installed: false, administrator: false, lastCheckedAt: null }),
        updateStatus: () => Promise.resolve({ installed: true, currentVersion: "0.2.23", readyVersion: null }),
        checkForUpdates: () => Promise.resolve({ installed: true, currentVersion: "0.2.23", readyVersion: "0.2.24" }),
        enableHealth: () => ok("Salud de discos activada. La primera revisión llega a VideoCAT en un minuto."),
        onUpdateReady: () => undefined,
        chooseFolder: () => Promise.resolve(fake.folder),
        copyToken: () => Promise.resolve(true)
      }
    });
  }, change as Record<string, unknown>);
  await page.goto(pageFile(settingsHtml("", "0.2.23", language), "settings.html"));
  await expect(page.locator("main .row").first()).toBeVisible();
}
const saves = (page: Page) => page.evaluate(() => (window as unknown as { fake: Fake }).fake.saves);
const setFake = (page: Page, change: Partial<Fake>) => page.evaluate((given) => void Object.assign((window as unknown as { fake: Fake }).fake, given), change as Record<string, unknown>);

test("the Companion's settings window shows nothing in Spanish when its language is English", async ({ page }) => {
  await openSettings(page, "en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const found = new Set<string>();
  const collect = async () => (await leftovers(page)).forEach((text) => found.add(text));
  await collect();
  await page.getByRole("button", { name: "Add…" }).click();
  await collect();
  await page.getByRole("button", { name: "Pin identity…" }).click();
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.locator("#verdict")).toBeVisible();
  await collect();
  for (const name of ["connection", "general", "advanced"]) {
    await page.locator(`#tab-${name}`).click();
    await collect();
    if (name === "connection") await page.locator("#pairAgain").click();
    if (name === "general") await page.locator("#checkUpdates").click();
    if (name === "advanced") await page.locator("#times").click();
    await page.waitForTimeout(100);
    await collect();
  }
  await expect(page.locator("#updateButton")).toHaveText("Update to v0.2.24");
  expect([...found]).toEqual([]);
});

test("each change is saved by itself, and what the agent refuses stays to be corrected", async ({ page }) => {
  await openSettings(page, "es");
  await page.locator("#tab-general").click();
  await page.locator("#COMPANION_LANGUAGE-en").click();
  await expect(page.locator("#noticeText")).toHaveText("Guardado.");
  await page.locator("#COMPANION_LANGUAGE-en").press("ArrowRight");
  await expect(page.locator("#COMPANION_LANGUAGE-auto")).toBeFocused();
  await expect.poll(() => saves(page)).toEqual([{ COMPANION_LANGUAGE: "en" }, { COMPANION_LANGUAGE: "auto" }]);

  // A text is saved when it is left, once, and not if it did not change.
  await page.locator("#tab-advanced").click();
  await setFake(page, { saves: [], refuse: { key: "COMPANION_PORT", message: "COMPANION_PORT debe ser un numero entero mayor a cero." } });
  await page.locator("#COMPANION_PORT").fill("abc");
  await page.locator("#COMPANION_PORT").press("Tab");
  await expect(page.locator(".is-bad")).toHaveText("Puerto local debe ser un numero entero mayor a cero.");
  await expect(page.locator("#COMPANION_PORT")).toHaveValue("abc");
  await setFake(page, { refuse: null });
  await page.locator("#COMPANION_PORT").fill("29500");
  await page.locator("#COMPANION_PORT").press("Enter");
  await expect(page.locator(".is-bad")).toHaveCount(0);
  await page.locator("#COMPANION_PORT").blur();
  await expect.poll(() => saves(page)).toEqual([{ COMPANION_PORT: "abc" }, { COMPANION_PORT: "29500" }]);

  // Times in words; what cannot be read is not sent.
  await setFake(page, { saves: [] });
  await page.locator("#times").click();
  const rescan = page.locator("#COMPANION_SCAN_POLL_MS");
  await expect(rescan).toHaveAttribute("placeholder", "15 min");
  for (const wrong of ["pronto", "5 s", "3 dias"]) {
    await rescan.fill(wrong);
    await rescan.press("Enter");
    await expect(page.locator(".is-bad")).toContainText("Escribe un tiempo de 1 min a 24 h");
  }
  await rescan.fill("1,5 h");
  await rescan.press("Enter");
  await expect(rescan).toHaveValue("90 min");
  await expect(page.locator("#times")).toContainText("1 cambiado");

  // Factory values touch neither the port (connection) nor the folders, and can be taken back.
  await page.locator("#reset").click();
  await expect(page.locator("#times")).toContainText("Valores de fábrica");
  await expect(page.locator("#reset")).toBeDisabled();
  await page.locator("#noticeAction").click();
  await expect(rescan).toHaveValue("90 min");
  await expect.poll(() => saves(page)).toEqual([{ COMPANION_SCAN_POLL_MS: "5400000" }, { COMPANION_SCAN_POLL_MS: "900000" }, { COMPANION_SCAN_POLL_MS: "5400000" }]);

  // Closing the window in the middle of a word does not lose it.
  await page.locator("#tab-connection").click();
  await page.locator("#COMPANION_NAME").pressSequentially("Oficina");
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem("last"))).toBe('{"COMPANION_NAME":"Oficina"}');
});

test("a change that needs a restart waits for the Companion to be free, or for the user", async ({ page }) => {
  await openSettings(page, "es", { effect: "later", pending: true });
  await page.locator("#tab-advanced").click();
  await page.locator("#FFMPEG_PATH").fill("C:\\ffmpeg.exe");
  await page.locator("#FFMPEG_PATH").press("Enter");
  await expect(page.locator("#noticeText")).toContainText("cuando el Companion termine");
  // Another change meanwhile does not hide it for good.
  await setFake(page, { effect: "now" });
  await page.locator("#tab-general").click();
  await page.locator("#TRAY_CLICK_ACTION-activity").click();
  await expect(page.locator("#noticeText")).toHaveText("Guardado.");
  await expect(page.locator("#noticeText")).toContainText("cuando el Companion termine", { timeout: 6_000 });
  await page.locator("#noticeAction").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { fake: Fake }).fake.restarts)).toBe(1);
  await expect(page.locator("#notice")).toBeHidden({ timeout: 8_000 });
});

test("drives and folders are one list: pause, remove and take back, add, and drives show up by themselves", async ({ page }) => {
  await openSettings(page, "es");
  await expect(page.locator("#count-disks")).toHaveText("3");
  await page.locator("#follow-e").click();
  await expect(page.locator('[data-drive="e"]')).toContainText("en pausa");
  await expect(page.locator("#count-disks")).toHaveText("2");
  await page.locator("#remove-folder").click();
  await expect(page.locator('[data-drive="folder"]')).toHaveCount(0);
  await page.locator("#noticeAction").click();
  await expect(page.locator('[data-drive="folder"]')).toContainText("D:\\Videos");

  await setFake(page, { folder: "D:\\Fotos\\2026" });
  await page.locator("#addFolder").click();
  await expect(page.locator(".drive b", { hasText: "2026" })).toBeVisible();
  // A whole drive picked as a folder goes through its marker.
  await setFake(page, { folder: "K:\\" });
  await page.locator("#addFolder").click();
  await expect(page.locator("#driveName")).toBeFocused();
  // The list asks again every 5 seconds: what is being typed stays, and so does the focus.
  await page.locator("#driveName").pressSequentially("Respa");
  await page.evaluate(() => { const { fake } = window as unknown as { fake: Fake }; fake.drives = [...fake.drives, { root: "M:\\", diskId: "m", diskName: "Seagate" }]; });
  await expect(page.locator('[data-drive="m"]')).toBeVisible({ timeout: 8_000 });
  await page.keyboard.type("ldo");
  await expect(page.locator("#driveName")).toHaveValue("Respaldo");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-drive="new"]')).toContainText("Respaldo");
  await expect(page.locator("#noticeText")).toContainText("K:\\ ahora es el disco VideoCAT «Respaldo»");
});

test("the new engine is chosen drive by drive, and the way back is always there", async ({ page }) => {
  await openSettings(page, "es");
  await page.locator("#tab-advanced").click();
  await page.locator("#engine-e").click();
  await expect(page.locator("#noticeText")).toHaveText("«WD Elements» se escanea con el motor nuevo.");
  await expect(page.locator("#engine-e")).toHaveAttribute("aria-checked", "true");
  await page.locator("#engine-folder").click();
  await expect(page.locator("#engine-folder")).toHaveAttribute("aria-checked", "true");
  // Unplugged, it can still go back to the current one.
  await setFake(page, { drives: [] });
  await expect(page.locator(".row", { hasText: "Disco sin conectar" })).toBeVisible({ timeout: 8_000 });
  await page.locator("#engine-e").click();
  await expect.poll(() => saves(page)).toEqual(["e", "e,folder", "folder"].map((ids) => ({ COMPANION_NEW_ENGINE_DISK_IDS: ids })));
});

test("first use: it opens where the server and the code go, and another server asks for a code", async ({ page }) => {
  await openSettings(page, "es", { paired: false });
  await expect(page.locator("#tab-disks")).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => void ((window as unknown as { fake: Fake }).fake.config.SERVER_URL = ""));
  await expect(page.locator("#stateText")).toHaveText("Sin emparejar");
  await page.locator("#tab-connection").click();
  await expect(page.locator("#pairCode")).toBeVisible();
  await page.locator("#pair").click();
  await expect(page.locator("#notice")).toHaveClass("is-error");

  await openSettings(page, "es", { paired: true });
  await page.locator("#tab-connection").click();
  await expect(page.locator("#pairCode")).toHaveCount(0);
  await setFake(page, { refuse: { key: "SERVER_URL", message: "Este equipo está emparejado con otro." } });
  await page.locator("#SERVER_URL").fill("http://192.168.1.20:8081");
  await page.locator("#SERVER_URL").press("Enter");
  await expect(page.locator("#pairCode")).toBeVisible();
  await expect(page.locator("#SERVER_URL")).toHaveValue("http://192.168.1.20:8081");
  await expect(page.locator(".is-bad")).toHaveText("Este equipo está emparejado con otro.");
});

test("nothing is cut or hidden sideways, from the smallest window up", async ({ page }) => {
  await openSettings(page, "en");
  for (const width of [560, 740]) {
    await page.setViewportSize({ width, height: 460 });
    for (const name of ["disks", "connection", "general", "advanced"]) {
      await page.locator(`#tab-${name}`).click();
      if (name === "advanced" && (await page.locator(".times").count()) === 0) await page.locator("#times").click();
      const over = await page.evaluate(() => [document.documentElement, document.querySelector("main")!, document.querySelector("nav")!, ...document.querySelectorAll(".end, .segments")]
        .filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.className || element.tagName));
      expect(over, `${name} at ${width}`).toEqual([]);
    }
  }
});

type Line = { level?: "info" | "warn" | "error"; message: string; minutesAgo?: number };

// An agent that keeps the lines it is given; window.feed adds more, as if they were just written.
async function openActivity(page: Page, language: "es" | "en", lines: Line[]): Promise<void> {
  const entry = (line: Line, index: number) => {
    const { level = "info", message, minutesAgo = 0 } = line;
    return { id: index + 1, timestamp: new Date(Date.UTC(2027, 0, 1, 18) - minutesAgo * 60_000).toISOString(), level, source: "companion", message, ...activityKind({ level, message }) };
  };
  await page.addInitScript((entries) => {
    let show: (entry: unknown) => void = () => undefined;
    let empty = () => undefined as void;
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void copied.push(text) } });
    Object.assign(window, {
      copied,
      feed: (more: unknown[]) => more.forEach((entry) => show(entry)),
      videocatLog: {
        load: () => Promise.resolve(entries),
        times: () => Promise.resolve([]),
        onEntry: (handler: typeof show) => { show = handler; },
        onCleared: (handler: typeof empty) => { empty = handler; },
        clear: () => empty()
      }
    });
  }, lines.map(entry));
  await page.goto(pageFile(activityHtml("icon.png", "0.2.31", language), "activity.html"));
}
const feed = (page: Page, count: number, message: string) => page.evaluate(([count, message]) => {
  const more = Array.from({ length: count as number }, (_, index) => ({ id: 5000 + index, timestamp: "2027-01-01T18:05:00.000Z", level: "info", source: "companion", message: `${message} ${index}`, topic: "scan", routine: false }));
  (window as unknown as { feed: (more: unknown[]) => void }).feed(more);
}, [count, message] as const);

const quietScan: Line[] = [
  "Revision periodica de ruta VideoCAT: B:\\ -> DISCO-A", "Escaneo iniciado: 7c1", "Raiz del disco: B:\\", "Concurrencia: 2",
  "Videos encontrados: 465. Pendientes: 0. Ya omitidos por estado local: 465.", "Omitiendo carpeta de sistema: B:\\$RECYCLE.BIN",
  "DISCO-A: 465 video(s), nada nuevo.", "Conciliacion terminada: 0 ausente(s), 0 reactivado(s).", "Revision B:\\ (DISCO-A): sin descargas pendientes."
].map((message) => ({ message }));

test("the activity window tells what happened in one line each, and filters it", async ({ page }) => {
  await openActivity(page, "es", [
    { message: "Iniciando companion v0.2.31.", minutesAgo: 60 * 24 },
    ...quietScan,
    { message: "Llevando Año nuevo.mp4 a WD 6TB." },
    { level: "warn", message: "Archivo dañado .mp4 ...ana: se ven 11 de 15 capturas" },
    { level: "error", message: "Fallo revisando traslados: fetch failed" }
  ]);
  const rows = page.locator("#log .row");
  const messages = page.locator("#log .message");
  await expect(messages).toHaveText([/^Iniciando/, "DISCO-A: 465 video(s), nada nuevo.", /^Llevando/, /^Archivo dañado/, /^Fallo revisando/]);
  await expect(page.locator("#log .day")).toHaveCount(2);
  await expect(page.locator("#count")).toHaveText("5 de 13 líneas");
  await expect(page.locator("#problemCount")).toHaveText("2");
  const height = await rows.first().evaluate((row) => row.getBoundingClientRect().height);
  expect(height).toBeLessThan(26);

  await page.locator("#details").click();
  await expect(rows).toHaveCount(13);
  await page.locator("#details").click();
  await page.locator("#topic-transfer").click();
  await expect(messages).toHaveText([/^Llevando/, /^Fallo revisando traslados/]);
  await expect(page.locator("#problemCount")).toHaveText("1");
  await page.locator("#topic-transfer").press("ArrowLeft");
  await expect(page.locator("#topic-scan")).toBeFocused();
  await expect(messages).toHaveText(["DISCO-A: 465 video(s), nada nuevo.", /^Archivo dañado/]);
  await page.locator("#problems").click();
  await expect(messages).toHaveText([/^Archivo dañado/]);
  await page.locator("#topic-delete").click();
  await expect(page.locator(".empty")).toContainText("Ninguna línea coincide");
  await page.locator("#clearFilters").click();
  await expect(rows).toHaveCount(5);

  // The search finds routine lines and does not mind accents.
  await page.keyboard.press("Control+f");
  await page.keyboard.type("ANO NUEVO");
  await expect(messages).toHaveText([/^Llevando Año nuevo/]);
  await page.locator("#copyShown").click();
  await expect(page.locator("#count")).toHaveText("1 línea copiada.");
  expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied[0])).toMatch(/^VideoCAT Companion v0\.2\.31\n2027-01-01 \d\d:\d\d:\d\d  Llevando Año nuevo\.mp4 a WD 6TB\.$/);
  await page.locator("#search").fill("recycle");
  await expect(rows).toHaveCount(1);
  await page.locator("#search").fill("");
  await page.locator("#clear").click();
  await expect(page.locator(".empty")).toHaveText("Todavía no hay actividad.");
});

test("the activity window follows what is written, unless one is reading further up", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 620 });
  await openActivity(page, "es", Array.from({ length: 990 }, (_, index) => ({ message: `Procesando ${index + 1}/990 (faltan ${989 - index}): .mp4 ...abc` })));
  const gap = () => page.locator("#log").evaluate((log) => log.scrollHeight - log.scrollTop - log.clientHeight);
  await expect(page.locator("#log .row")).toHaveCount(990);
  await expect.poll(gap).toBeLessThan(2);
  await feed(page, 5, "nueva");
  await expect.poll(gap).toBeLessThan(2);
  await expect(page.locator("#latest")).toBeHidden();

  await page.locator("#log").hover();
  await page.mouse.wheel(0, -3000);
  await expect.poll(gap).toBeGreaterThan(1000);
  const before = await page.locator("#log").evaluate((log) => log.scrollTop);
  await feed(page, 3, "otra");
  await expect(page.locator("#latest")).toHaveText("3 líneas nuevas");
  expect(await page.locator("#log").evaluate((log) => log.scrollTop)).toBe(before);
  await page.locator("#latest").click();
  await expect.poll(gap).toBeLessThan(2);
  await expect(page.locator("#latest")).toBeHidden();
  // As many lines as the log keeps.
  await feed(page, 40, "más");
  await expect(page.locator("#log .row")).toHaveCount(1000);
  await page.setViewportSize({ width: 900, height: 420 });
  await expect.poll(gap).toBeLessThan(2);
});

test("the activity window fits from its smallest size up, and shows nothing in Spanish in English", async ({ page }) => {
  await openActivity(page, "en", [
    ...quietScan, { level: "warn", message: `Ruta muy larga ${"carpeta\\".repeat(60)}${"x".repeat(300)}` }
  ]);
  for (const width of [560, 900]) {
    await page.setViewportSize({ width, height: 420 });
    const over = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("#log, nav, nav button, header, footer, .filters, .chip")]
      .filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => element.id || element.tagName));
    expect(over, `at ${width}`).toEqual([]);
  }
  expect(await leftovers(page)).toEqual([]);
  await page.locator("#topic-delete").click();
  await expect(page.locator(".empty")).toContainText("Nothing new here");
  expect(await leftovers(page)).toEqual([]);
  await page.locator("#problems").click();
  await expect(page.locator(".empty")).toContainText("No line matches");
  await page.locator("#clear").click();
  await expect(page.locator(".empty")).toHaveText("No activity yet.");
  expect(await leftovers(page)).toEqual([]);
});
