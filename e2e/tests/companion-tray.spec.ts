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
    // The agent answers: the browser token it generated shows up in the window.
    await expect.poll(() => win.locator("#companionToken").inputValue(), { timeout: 30_000 }).toMatch(/^.{16,}$/);

    // Served by the agent, with nothing from Electron in the page and no script it did not write.
    expect(win.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/ui\/settings$/);
    expect(await win.evaluate(() => [typeof (globalThis as { require?: unknown }).require, typeof (globalThis as { process?: unknown }).process])).toEqual(["undefined", "undefined"]);
    expect(await win.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.injected = true";
      document.head.append(script);
      return (window as { injected?: boolean }).injected ?? false;
    })).toBe(false);
    await win.locator('[aria-controls="page-browser"]').click();
    await win.locator("#copyToken").click();
    await expect(win.locator("#status")).toContainText("Token copiado");
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(await win.locator("#companionToken").inputValue());
    await win.locator('[aria-controls="page-connection"]').click();

    await win.fill("input[name=SERVER_URL]", "http://127.0.0.1:9");
    await win.locator("details.legacy summary").click();
    await win.fill("input[name=AGENT_TOKEN]", "shared-token-for-test");
    await win.fill("input[name=COMPANION_NAME]", "Prueba Electron");
    await win.locator('[aria-controls="page-advanced"]').click();
    await win.fill("input[name=COMPANION_PORT]", "abc");
    await win.locator("button[type=submit]").click();
    await expect(win.locator("#status")).toContainText("COMPANION_PORT debe ser un numero entero", { timeout: 30_000 });

    await win.fill("input[name=COMPANION_PORT]", "");
    await win.locator("button[type=submit]").click();
    await expect(win.locator("#status")).toContainText("Configuración guardada", { timeout: 30_000 });
    const saved = fs.readFileSync(path.join(userData, ".env"), "utf8");
    expect(saved).toContain('COMPANION_NAME="Prueba Electron"');
    expect(saved).toContain("SERVER_URL=http://127.0.0.1:9");

    // The tray restarted the agent after saving; the window keeps working against the new one.
    await win.locator('[aria-controls="page-routes"]').click();
    await expect(win.locator("#healthText")).toHaveText("Solo disponible en Windows.", { timeout: 30_000 });
    await win.locator("#addDrive").click();
    await expect(win.locator("#status")).toContainText("No se detectaron unidades accesibles", { timeout: 30_000 });

    // Pairing without Windows' encryption (none here): the credential is not kept, the page says why
    // and the shared token stays in the settings.
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ credential: "secret-credential", issuedAt: "2026-12-27T00:00:00.000Z" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await win.locator('[aria-controls="page-connection"]').click();
    await win.fill("input[name=SERVER_URL]", `http://127.0.0.1:${(server.address() as { port: number }).port}`);
    await win.fill("#pairCode", "ABCDE-23456");
    await win.locator("#pair").click();
    await expect(win.locator("#status")).toContainText("Windows no permite cifrar la credencial", { timeout: 30_000 });
    server.close();
    await win.fill("input[name=SERVER_URL]", "http://127.0.0.1:9");
    expect(fs.readFileSync(path.join(userData, ".env"), "utf8")).toContain("shared-token-for-test");

    // Another language: the window is drawn again in it, by the agent that speaks it.
    await win.locator('[aria-controls="page-advanced"]').click();
    await win.selectOption("select[name=COMPANION_LANGUAGE]", "en");
    await win.locator("button[type=submit]").click();
    await expect(win.locator("html")).toHaveAttribute("lang", "en", { timeout: 30_000 });
    await expect(win.locator("button[type=submit]")).toHaveText("Save changes");
    const closed = win.waitForEvent("close");
    await win.locator("#close").click();
    await closed;
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the activity window goes on when the agent restarts, and tells why while it is down", async () => {
  test.skip(!ready, "Needs a display and the Companion built");
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-tray-"));
  const app = await launchTray(home, "activity");
  try {
    const win = await app.firstWindow();
    const rows = (text: string | RegExp) => win.locator("#log .row", { hasText: text });
    await expect(rows(/Iniciando companion v/)).toHaveCount(1, { timeout: 30_000 });
    await expect(rows(/VideoCAT Companion escuchando en/)).toHaveCount(1, { timeout: 30_000 });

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
    await expect(win.locator("#log")).toHaveText("Log limpio.", { timeout: 10_000 });
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(home, { recursive: true, force: true });
  }
});
