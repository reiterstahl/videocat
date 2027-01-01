import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron, expect, test, type ElectronApplication } from "@playwright/test";

// The Electron tray with the real agent (phases 1a and 1b of the move to Tauri): the agent serves both
// windows (ui-server.ts), checks and saves the settings, and gives the drive list and drive health. Needs a display (CI runs the suite under xvfb-run) and the Companion
// built (npm run build and build:tray in apps/agent-windows).
const agentRoot = path.resolve("apps/agent-windows");
const ready = Boolean(process.env.DISPLAY) && fs.existsSync(path.join(agentRoot, "dist", "tray.js")) && process.platform === "linux";

async function launchTray(home: string, page: "settings" | "activity"): Promise<ElectronApplication> {
  return _electron.launch({
    args: ["--no-sandbox", "."],
    cwd: agentRoot,
    env: { ...process.env, HOME: home, VIDEOCAT_TRAY_OPEN: page, COMPANION_LANGUAGE: "es", ELECTRON_RUN_AS_NODE: "" }
  });
}

// The agent the tray started: its child running index.js.
function agentPid(app: ElectronApplication): number | null {
  try {
    return Number(execFileSync("pgrep", ["-P", String(app.process().pid), "-f", "index.js companion"], { encoding: "utf8" }).trim().split("\n")[0]) || null;
  } catch {
    return null;
  }
}

test("the tray's settings window is read, checked and saved by the agent", async () => {
  test.skip(!ready, "Needs a display and the Companion built");
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-tray-"));
  const app = await launchTray(home, "settings");
  try {
    const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
    const win = await app.firstWindow();
    // The agent answers: with no server yet, the window opens where it goes.
    await expect(win.locator("#SERVER_URL")).toBeVisible({ timeout: 30_000 });
    await win.locator("#showToken").click();
    await expect(win.locator("#token")).toHaveText(/^.{16,}$/);

    // Served by the agent, with nothing from Electron in the page and no script it did not write.
    expect(win.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/ui\/settings$/);
    expect(await win.evaluate(() => [typeof (globalThis as { require?: unknown }).require, typeof (globalThis as { process?: unknown }).process])).toEqual(["undefined", "undefined"]);
    expect(await win.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.injected = true";
      document.head.append(script);
      return (window as { injected?: boolean }).injected ?? false;
    })).toBe(false);
    await win.locator("#copyToken").click();
    await expect(win.locator("#noticeText")).toContainText("Token copiado");
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(await win.locator("#token").textContent());

    // Each field is saved when it is left. Most are in use at once: the agent is still the same.
    const settings = () => fs.readFileSync(path.join(userData, ".env"), "utf8");
    const write = async (key: string, value: string) => {
      await win.fill(`#${key}`, value);
      await win.locator(`#${key}`).press("Enter");
    };
    const first = agentPid(app);
    await write("COMPANION_NAME", "Prueba Electron");
    await expect.poll(settings).toContain('COMPANION_NAME="Prueba Electron"');
    await win.locator("#tab-advanced").click();
    await write("AGENT_TOKEN", "shared-token-for-test");
    await expect.poll(settings).toContain("AGENT_TOKEN=shared-token-for-test");
    await win.locator("#tab-general").click();
    await win.locator("#TRAY_CLICK_ACTION-activity").click();
    await expect.poll(settings).toContain("TRAY_CLICK_ACTION=activity");
    await expect.poll(() => app.evaluate(() => process.env.TRAY_CLICK_ACTION)).toBe("activity");
    expect(agentPid(app)).toBe(first);

    // What is wrong is not saved and says why; what is only read at start restarts the agent.
    await win.locator("#tab-advanced").click();
    await write("COMPANION_PORT", "abc");
    await expect(win.locator(".is-bad")).toContainText("Puerto local debe ser un numero entero");
    expect(settings()).toContain("COMPANION_PORT=29429");
    await write("COMPANION_PORT", "");
    await expect(win.locator(".is-bad")).toHaveCount(0);
    await win.locator("#tab-connection").click();
    await write("SERVER_URL", "http://127.0.0.1:9");
    await expect.poll(settings).toContain("SERVER_URL=http://127.0.0.1:9");
    await expect.poll(() => agentPid(app), { timeout: 30_000 }).not.toBe(first);

    // The window keeps working against the new agent.
    await win.locator("#tab-disks").click();
    await expect(win.locator("main")).toContainText("Solo disponible en Windows.", { timeout: 30_000 });

    // Pairing without Windows' encryption (none here): the credential is not kept, the page says why
    // and the shared token stays in the settings.
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ credential: "secret-credential", issuedAt: "2026-12-27T00:00:00.000Z" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await win.locator("#tab-connection").click();
    const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await write("SERVER_URL", address);
    await expect.poll(settings).toContain(`SERVER_URL=${address}`);
    await win.fill("#pairCode", "ABCDE-23456");
    await win.locator("#pair").click();
    await expect(win.locator("#noticeText")).toContainText("Windows no permite cifrar la credencial", { timeout: 30_000 });
    server.close();
    expect(settings()).toContain("shared-token-for-test");

    // Another language: the window is drawn again in it, with the same agent.
    await win.waitForTimeout(1_000);
    const second = agentPid(app);
    await win.locator("#tab-general").click();
    await win.locator("#COMPANION_LANGUAGE-en").click();
    await expect(win.locator("html")).toHaveAttribute("lang", "en", { timeout: 30_000 });
    await expect(win.locator("#tab-general")).toHaveAttribute("aria-selected", "true");
    await expect(win.locator("#tab-disks")).toContainText("Drives");
    expect(agentPid(app)).toBe(second);

    // Closed in the middle of a word: it is saved too.
    await win.locator("#tab-connection").click();
    await win.locator("#WEB_URL").pressSequentially("http://127.0.0.1:8080");
    const closed = win.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await closed;
    await expect.poll(settings).toContain("WEB_URL=http://127.0.0.1:8080");
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the activity window goes on when the agent restarts, and tells why while it is down", async () => {
  test.skip(!ready, "Needs a display and the Companion built");
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-tray-"));
  // The port is somebody else's: the Companion takes another one and says so, as a warning.
  const other = http.createServer((_request, response) => response.writeHead(404).end());
  await new Promise<void>((resolve) => other.once("error", () => resolve()).listen(29429, "127.0.0.1", resolve));
  const app = await launchTray(home, "activity");
  try {
    const win = await app.firstWindow();
    const rows = (text: string | RegExp) => win.locator("#log .row", { hasText: text });
    await expect(rows(/Iniciando companion v/)).toHaveCount(1, { timeout: 30_000 });
    await expect(rows(/VideoCAT Companion escuchando en/)).toHaveCount(1, { timeout: 30_000 });

    await expect(win.locator("#log .row.is-warn", { hasText: "El puerto 29429 esta ocupado por otra aplicacion" })).toHaveCount(1);
    // Only FFmpeg, which the machine of the tests may not have, is an error.
    await expect(win.locator("#log .row.is-error", { hasNotText: /^.*(ffmpeg|ffprobe) no disponible/ })).toHaveCount(0);
    // The cat is drawn by its outline: its eyes have to let the background through.
    expect(await win.evaluate(async () => {
      const image = new Image();
      image.src = "/ui/icon.png";
      await image.decode();
      const canvas = new OffscreenCanvas(128, 128).getContext("2d")!;
      canvas.drawImage(image, 0, 0, 128, 128);
      const clear = (x: number, y: number) => canvas.getImageData(x, y, 1, 1).data[3] < 20;
      return [image.naturalWidth, clear(32, 67), clear(64, 50)];
    })).toEqual([128, true, false]);

    // It stops by itself: the tray starts another one in 2 seconds and the same page shows it all.
    await win.evaluate(() => { (window as { samePage?: boolean }).samePage = true; });
    process.kill(agentPid(app)!, "SIGKILL");
    await expect(rows(/Companion detenido con código/)).toHaveCount(1, { timeout: 30_000 });
    await expect(rows(/Iniciando companion v/)).toHaveCount(2, { timeout: 30_000 });
    await expect(rows(/VideoCAT Companion escuchando en/)).toHaveCount(2, { timeout: 30_000 });
    expect(await win.evaluate(() => (window as { samePage?: boolean }).samePage)).toBe(true);

    // Down for longer (the third time it waits 15 seconds): a notice with the last lines, and the
    // page again when it is back.
    process.kill(agentPid(app)!, "SIGKILL");
    await expect(rows(/VideoCAT Companion escuchando en/)).toHaveCount(3, { timeout: 30_000 });
    process.kill(agentPid(app)!, "SIGKILL");
    await expect(win.locator("h1")).toHaveText("El Companion no está respondiendo", { timeout: 30_000 });
    await expect(win.locator("li", { hasText: "Reinicio automático programado en 15 segundo(s)." })).toBeVisible();
    await expect(rows(/VideoCAT Companion escuchando en/)).toHaveCount(4, { timeout: 30_000 });

    await win.locator("#copyTimes").click();
    await expect(win.locator("#count")).toContainText("Todavía no hay tiempos");
    const stateRoot = path.join(home, ".local", "state", "videocat-agent");
    fs.mkdirSync(stateRoot, { recursive: true });
    fs.writeFileSync(path.join(stateRoot, "times.log"), "2026-12-27T00:00:00.000Z Tiempos del escaneo: 1.0 s\n");
    await win.locator("#copyTimes").click();
    await expect(win.locator("#count")).toContainText("Tiempos copiados: 1 línea(s)");
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^VideoCAT Companion v.+\n2026-12-27T00:00:00\.000Z Tiempos del escaneo: 1\.0 s$/);

    await win.locator("#clear").click();
    await expect(win.locator("#log")).toHaveText("Todavía no hay actividad.", { timeout: 10_000 });
  } finally {
    await app.close().catch(() => undefined);
    other.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
