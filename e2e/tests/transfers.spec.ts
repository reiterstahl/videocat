import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { processTransferItem, type TransferWorkItem } from "../../apps/agent-windows/src/transfer-engine";
import { openView } from "./helpers";

const agentToken = process.env.AGENT_TOKEN ?? "";
const origin = process.env.E2E_BASE_URL ?? "http://localhost:5173";

// A Companion made of the real transfer engine working on temporary folders and the real agent API.
function simulatedCompanion(request: APIRequestContext, stagingDir: string, roots: Map<string, string>) {
  const companionId = randomUUID();
  const headers = { authorization: `Bearer ${agentToken}`, "x-videocat-companion-id": companionId };
  const agent = async <T>(url: string, data?: unknown): Promise<T> => {
    const response = data === undefined ? await request.get(url, { headers }) : await request.post(url, { headers, data });
    if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`);
    return response.json() as Promise<T>;
  };
  const heartbeat = (mounted: string[]) => agent("/api/agent/companion/heartbeat", {
    companionId,
    mountedDiskIds: mounted,
    staging: { configured: true, path: stagingDir, freeBytes: 400_000_000_000, totalBytes: 500_000_000_000 }
  });
  return {
    agent,
    heartbeat,
    async run(mounted: string[]) {
      await heartbeat(mounted);
      const { items } = await agent<{ items: TransferWorkItem[] }>(`/api/agent/transfers/work?mounted=${encodeURIComponent(mounted.join(","))}`);
      for (const item of items) {
        await processTransferItem({
          stagingDir,
          resolveRoot: (identifiers) => identifiers.filter((identifier) => mounted.includes(identifier)).map((identifier) => roots.get(identifier)).find(Boolean) ?? null,
          freeSpace: async () => ({ freeBytes: 400_000_000_000, totalBytes: 500_000_000_000 }),
          transition: async (current, to, extra) => {
            const response = await request.post(`/api/agent/transfers/items/${current.id}/transition`, { headers, data: { from: current.state, to, ...extra } });
            if (response.status() === 409) return (await response.text()).includes("path_taken") ? "path_taken" : "conflict";
            if (!response.ok()) throw new Error(`${response.status()} ${await response.text()}`);
            return "ok";
          }
        }, item);
      }
      return items.length;
    }
  };
}

test("a consolidation travels through a simulated Companion: source drive, staging, destination drive", async ({ page, request }) => {
  test.skip(!agentToken, "Needs AGENT_TOKEN to act as the Companion");
  const suffix = randomUUID().slice(0, 6);
  const folder = `Proyecto${suffix}`;
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "vc-e2e-transfer-"));
  const sourceRoot = path.join(base, "F");
  const targetRoot = path.join(base, "E");
  const stagingDir = path.join(base, "staging");
  const content = randomBytes(256 * 1024);
  const digest = createHash("sha256").update(content).digest("hex");
  await fs.mkdir(path.join(sourceRoot, folder), { recursive: true });
  await fs.mkdir(path.join(targetRoot, folder), { recursive: true });
  await fs.writeFile(path.join(sourceRoot, folder, "toma-01.mp4"), content);
  await fs.writeFile(path.join(targetRoot, folder, "existente.mp4"), randomBytes(512 * 1024));

  const sourceVolume = `e2e-src-${suffix}`;
  const targetVolume = `e2e-dst-${suffix}`;
  const roots = new Map([[sourceVolume, sourceRoot], [targetVolume, targetRoot]]);
  const companion = simulatedCompanion(request, stagingDir, roots);
  const diskIds: string[] = [];

  try {
    // The Companion registers both drives and catalogs what is on them.
    for (const [name, volumeId, root] of [[`Origen ${suffix}`, sourceVolume, sourceRoot], [`Destino ${suffix}`, targetVolume, targetRoot]]) {
      const { disk } = await companion.agent<{ disk: { id: string } }>("/api/agent/register-disk", { name, volumeId, totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 });
      diskIds.push(disk.id);
      const { scan } = await companion.agent<{ scan: { id: string } }>("/api/agent/scan/start", { diskId: disk.id, rootPath: root });
      const files = [];
      for (const entry of await fs.readdir(path.join(root, folder))) {
        const stats = await fs.stat(path.join(root, folder, entry));
        files.push({ filename: entry, extension: ".mp4", absolutePath: path.join(root, folder, entry), relativePath: `${folder}/${entry}`, sizeBytes: stats.size, modifiedAt: stats.mtime.toISOString(), status: "scanned" });
      }
      await companion.agent("/api/agent/files/batch", { scanId: scan.id, diskId: disk.id, files });
      await companion.agent("/api/agent/scan/finish", { scanId: scan.id });
    }

    // Star the larger location and consolidate the other one into it.
    await openView(page, "/uso-por-carpeta");
    await page.getByRole("textbox", { name: "Buscar carpeta repetida" }).fill(folder);
    const group = page.locator(".vc-folders-list > li", { hasText: folder });
    const targetRow = group.locator(".vc-folders-locations li", { hasText: `Destino ${suffix}` });
    await targetRow.getByRole("button", { name: /Marcar con estrella/ }).click();
    await group.getByRole("button", { name: /^Consolidar en / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Crear traslado" }).click();
    await expect(page).toHaveURL(/\/traslados$/);
    await expect(page.locator(".vc-needs-group.is-sending")).toContainText(`Conecta Origen ${suffix} para continuar`);
    await expect(page.locator(".vc-needs-group.is-receiving")).not.toContainText(`Origen ${suffix}`);

    // The source drive is plugged in: Actividad says what is left before it can be unplugged.
    await companion.heartbeat([sourceVolume]);
    await page.reload();
    await page.locator(".vc-activity-button").click();
    const connected = page.locator(".vc-activity-connected");
    await expect(connected).toContainText("Faltan 1 de 1 por mover");
    const sourceRow = connected.locator(".vc-activity-drives li", { hasText: `Origen ${suffix}` });
    await expect(sourceRow.locator(".vc-badge")).toHaveText("Espera");
    await expect(sourceRow).toContainText("1 archivo por salir");
    await page.keyboard.press("Escape");

    // Only the source drive is connected: the file leaves it, verified, and waits in staging.
    expect(await companion.run([sourceVolume])).toBe(1);
    await expect(fs.access(path.join(sourceRoot, folder, "toma-01.mp4"))).rejects.toThrow();
    const staged = await fs.readdir(stagingDir);
    expect(staged).toHaveLength(1);
    expect(createHash("sha256").update(await fs.readFile(path.join(stagingDir, staged[0]))).digest("hex")).toBe(digest);

    await page.reload();
    await page.locator(".vc-activity-button").click();
    await expect(connected).toContainText("Listo: 1 archivo movido");
    await expect(connected.locator(".vc-activity-drives li", { hasText: `Origen ${suffix}` }).locator(".vc-badge")).toHaveText("Puedes desconectarlo");
    await page.keyboard.press("Escape");
    const job = page.locator(".vc-transfers-list > li", { hasText: folder });
    // Receiving drives come first; the destination now waits for its file there.
    await expect(page.locator(".vc-needs-group").first()).toHaveClass(/is-receiving/);
    await expect(page.locator(".vc-needs-group.is-receiving")).toContainText(`Conecta Destino ${suffix} para continuar`);
    await expect(job).toContainText("Esperando el disco de destino: 1");
    await expect(page.locator(".vc-transfers-staging")).toContainText(stagingDir);

    // The destination drive arrives: the file is delivered, verified, and the staging copy goes away.
    expect(await companion.run([targetVolume])).toBe(1);
    expect(createHash("sha256").update(await fs.readFile(path.join(targetRoot, folder, "toma-01.mp4"))).digest("hex")).toBe(digest);
    expect(await fs.readdir(stagingDir)).toEqual([]);

    await page.reload();
    await expect(job.locator(".vc-badge")).toHaveText("Terminado");
    await expect(job).toContainText("1 de 1 archivos");
    await expect(page.locator(".vc-transfers-needs")).toHaveCount(0);

    // The catalog now points at the destination drive.
    await openView(page, "/uso-por-carpeta");
    await page.getByRole("textbox", { name: "Buscar carpeta repetida" }).fill(folder);
    await expect(page.locator(".vc-folders-list > li", { hasText: folder })).toHaveCount(0);
  } finally {
    const listed = await request.get("/api/transfers/destinations").then((response) => response.json()).catch(() => ({ destinations: [] }));
    for (const destination of (listed.destinations ?? []) as Array<{ id: string; diskId: string }>) {
      if (diskIds.includes(destination.diskId)) await request.delete(`/api/transfers/destinations/${destination.id}`, { headers: { origin } }).catch(() => undefined);
    }
    for (const id of diskIds) {
      await request.delete(`/api/admin/disks/${id}/catalog`, { headers: { origin } }).catch(() => undefined);
    }
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("the header shows what the Companion is doing and opens the live movement panel", async ({ page, request }) => {
  test.skip(!agentToken, "Needs AGENT_TOKEN to act as the Companion");
  const companionId = randomUUID();
  const headers = { authorization: `Bearer ${agentToken}`, "x-videocat-companion-id": companionId };
  // Without the PIN, only a name the catalogue knows (and knows to be outside a protected folder) shows.
  const { files: [catalogued] } = await (await request.get("/api/files?pageSize=1")).json() as { files: Array<{ filename: string }> };
  const report = (bytesDone: number, filename = catalogued.filename) => request.post("/api/agent/companion/activity", {
    headers,
    data: { companionId, activities: [{ kind: "transfer", phase: "staging", filename, from: "LaCie Rugged", to: "Carpeta temporal", bytesDone, bytesTotal: 1000, bytesPerSecond: 250, startedAt: Date.now() }] }
  });
  expect((await report(400)).ok()).toBe(true);

  await openView(page, "/catalogo");
  const indicator = page.locator(".vc-activity-button");
  await expect(indicator).toHaveClass(/is-busy/);
  await expect(indicator).toContainText("Copiando 40 %");
  await indicator.click();
  const panel = page.getByRole("dialog", { name: "Actividad" });
  await expect(panel).toContainText("Copiando a la carpeta temporal");
  await expect(panel).toContainText(catalogued.filename);
  await expect(panel).toContainText("LaCie Rugged");
  expect((await report(500, "sin_catalogar.mp4")).ok()).toBe(true);
  await expect(panel).toContainText("Nombre oculto", { timeout: 8000 });
  await expect(panel).not.toContainText("sin_catalogar.mp4");

  // When the Companion reports it is done, the indicator goes quiet again.
  expect((await request.post("/api/agent/companion/activity", { headers, data: { companionId, activities: [] } })).ok()).toBe(true);
  await expect(panel).toContainText("Sin actividad en este momento", { timeout: 8000 });
  await page.keyboard.press("Escape");
  await expect(indicator).not.toHaveClass(/is-busy/);
});

test("a starred folder groups matching videos on its own, now and when new ones are scanned", async ({ page, request }) => {
  test.skip(!agentToken, "Needs AGENT_TOKEN to act as the Companion");
  const suffix = randomUUID().replace(/[^a-z]/g, "").slice(0, 6).padEnd(6, "q");
  const folder = `Boda${suffix}`;
  const sourceVolume = `e2e-auto-src-${suffix}`;
  const targetVolume = `e2e-auto-dst-${suffix}`;
  const companion = simulatedCompanion(request, os.tmpdir(), new Map());
  const diskIds: string[] = [];
  const scan = async (diskId: string, root: string, relativePaths: string[]) => {
    const { scan: started } = await companion.agent<{ scan: { id: string } }>("/api/agent/scan/start", { diskId, rootPath: root });
    const files = relativePaths.map((relativePath) => ({
      filename: relativePath.split("/").pop()!, extension: ".mp4", absolutePath: `${root}/${relativePath}`, relativePath, sizeBytes: 1_000_000, modifiedAt: new Date().toISOString(), status: "scanned"
    }));
    await companion.agent("/api/agent/files/batch", { scanId: started.id, diskId, files });
    await companion.agent("/api/agent/scan/finish", { scanId: started.id });
  };

  try {
    for (const [name, volumeId] of [[`Auto origen ${suffix}`, sourceVolume], [`Auto destino ${suffix}`, targetVolume]]) {
      const { disk } = await companion.agent<{ disk: { id: string } }>("/api/agent/register-disk", { name, volumeId, totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 });
      diskIds.push(disk.id);
    }
    const [sourceId, targetId] = diskIds;
    await scan(targetId, "E:", [`Proyectos/${folder}/${folder} base.mp4`]);
    await scan(sourceId, "F:", [`Sueltos/${folder}_toma1.mp4`, `Sueltos/${folder} toma2.mp4`, `Sueltos/Bodas${suffix} parecida.mp4`]);
    const starred = await request.post("/api/transfers/destinations", { headers: { origin }, data: { diskId: targetId, path: `Proyectos/${folder}` } });
    expect(starred.ok()).toBe(true);

    await openView(page, "/traslados");
    const card = page.locator(".vc-starred-card", { hasText: folder });
    // The "?" explains what it does before turning it on.
    await card.getByRole("button", { name: "Qué hace Agrupar automáticamente" }).click();
    await expect(page.locator(".vc-help-hint-panel")).toContainText("como palabras completas");
    await page.keyboard.press("Escape");
    await expect(page.locator(".vc-help-hint-panel")).toHaveCount(0);

    // The switch stays off until the confirmation: a plain click opens it.
    await card.getByRole("switch", { name: "Agrupar automáticamente" }).click();
    await expect(card.getByRole("switch", { name: "Agrupar automáticamente" })).not.toBeChecked();
    const dialog = page.getByRole("dialog", { name: folder });
    await expect(dialog).toContainText("Ya hay 2 videos");
    await expect(dialog).toContainText(`Busca como palabras completas: ${folder}.`);
    await dialog.getByRole("button", { name: "Activar" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toContainText("2 videos se sumaron a un traslado");
    await expect(card.getByRole("switch", { name: "Agrupar automáticamente" })).toBeChecked();
    await expect(card.locator(".vc-autogroup-status")).toContainText("2 en camino");
    await expect(page.locator(".vc-transfers-list > li", { hasText: folder }).locator(".vc-kind-tag")).toHaveText("Agrupar · automático");

    // New material on the source drive joins by itself as soon as its scan finishes.
    await scan(sourceId, "F:", [`Sueltos/${folder}_toma1.mp4`, `Sueltos/${folder} toma2.mp4`, `Sueltos/Bodas${suffix} parecida.mp4`, `Nuevo/${folder}-final.mp4`]);
    await companion.heartbeat([sourceVolume]);
    await expect.poll(async () => {
      const { items } = await companion.agent<{ items: Array<{ filename: string }> }>(`/api/agent/transfers/work?mounted=${sourceVolume}`);
      return items.map((item) => item.filename).sort();
    }, { timeout: 15_000 }).toEqual([`${folder} toma2.mp4`, `${folder}-final.mp4`, `${folder}_toma1.mp4`].sort());

    // Turned off: what had not left its drive stays where it is.
    await page.reload();
    await card.getByRole("switch", { name: "Agrupar automáticamente" }).click();
    await expect(card).toContainText("3 archivos que no habían salido de su disco se quedan donde están");
  } finally {
    const listed = await request.get("/api/transfers/destinations").then((response) => response.json()).catch(() => ({ destinations: [] }));
    for (const destination of (listed.destinations ?? []) as Array<{ id: string; diskId: string }>) {
      if (diskIds.includes(destination.diskId)) await request.delete(`/api/transfers/destinations/${destination.id}`, { headers: { origin } }).catch(() => undefined);
    }
    for (const id of diskIds) await request.delete(`/api/admin/disks/${id}/catalog`, { headers: { origin } }).catch(() => undefined);
  }
});

test("Uso por carpeta tells what a favorite folder does, and that it is not the star", async ({ page }) => {
  await openView(page, "/uso-por-carpeta");
  const chip = page.locator(".vc-usage-favorites");
  await expect(chip).toContainText(/favorita/);
  await chip.getByRole("button", { name: "Qué hace una carpeta favorita" }).click();
  const panel = page.locator(".vc-help-hint-panel");
  await expect(panel).toContainText("nunca se ofrecen para moverse");
  await expect(panel).toContainText("No es lo mismo que la estrella");
  const box = await panel.boundingBox();
  const width = await page.evaluate(() => window.innerWidth);
  expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
  // A click outside closes it.
  await page.locator(".vc-folders-title h2").click();
  await expect(panel).toHaveCount(0);
});
