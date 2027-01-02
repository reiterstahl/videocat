// The server of the comparisons: a small catalog with the rules of apps/server (catalog-scan.ts,
// agent.ts) for one drive, which also notes every request.
import { createHash } from "node:crypto";
import http from "node:http";

export class CatalogServer {
  catalog = new Map(); // relativePath -> { sizeBytes, modifiedAt, present }
  queues = { frames: new Set(), fingerprints: new Set(), retry: new Set() };
  registered = false;
  scan = null;
  asked = [];
  // Called before each answer with the route: what it returns is the answer, as [status, body].
  interfere = () => undefined;

  constructor(diskId, accepts) {
    this.diskId = diskId;
    this.accepts = accepts;
    this.routes = this.#routes();
    this.http = http.createServer((request, response) => this.#attend(request, response).catch((error) => {
      // A fault of the comparison itself: it is told, and the other ones go on.
      console.error(error);
      process.exitCode = 1;
      response.destroy();
    }));
  }

  async open() {
    await new Promise((resolve) => this.http.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${this.http.address().port}`;
    return this;
  }

  close() {
    this.http.close();
    this.http.closeAllConnections();
  }

  #routes() {
    const { catalog, queues, diskId } = this;
    const inScope = (file, roots) => roots.some((root) => root === "." || file.startsWith(`${root}/`));
    return {
      "POST register-disk": (drive) => {
        this.registered = true;
        this.drive = drive;
        return { disk: { id: diskId } };
      },
      [`GET disks/${diskId}/scan-index`]: () => this.registered && {
        files: [...catalog].filter(([, file]) => file.present)
          .map(([relativePath, { sizeBytes, modifiedAt }]) => ({ relativePath, sizeBytes, modifiedAt }))
          .sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1)),
        readRetry: [...queues.retry]
      },
      [`GET disks/${diskId}/thumbnail-repair-queue`]: () => this.registered && {
        thumbnailWidth: 320, files: [...queues.frames].map((relativePath) => ({ relativePath, missingKinds: [] }))
      },
      [`GET disks/${diskId}/fingerprint-repair-queue`]: () => this.registered && {
        files: [...queues.fingerprints].map((relativePath) => ({ relativePath }))
      },
      "POST scan/start": (started) => {
        this.scan = { started, records: new Map(), read: [], frames: new Map(), pictures: new Set(), problems: [], moved: [], moves: [], seen: new Set(), absent: null, finished: null };
        return { scan: { id: diskId } };
      },
      "POST files/batch": ({ files, ...rest }) => {
        this.scan.batch = rest;
        for (const file of files) {
          const { relativePath, sizeBytes, modifiedAt } = file;
          catalog.set(relativePath, { sizeBytes, modifiedAt, present: true });
          for (const queue of Object.values(queues)) queue.delete(relativePath);
          this.scan.records.set(relativePath, file);
          this.scan.read.push(relativePath);
          this.scan.seen.add(relativePath);
        }
        return { ok: true };
      },
      "POST errors/batch": ({ errors }) => {
        if (errors.length > 200) return null; // the real one refuses them all
        this.scan.problems.push(...errors);
        return { ok: true };
      },
      [`POST scans/${diskId}/relocate`]: ({ moves }) => {
        const relocated = [];
        this.scan.moves.push(...moves);
        for (const { from, to, sizeBytes, modifiedAt } of moves) {
          const file = catalog.get(from);
          if (!file || catalog.has(to) || file.sizeBytes !== sizeBytes || file.modifiedAt !== modifiedAt) continue;
          catalog.delete(from);
          catalog.set(to, { ...file, present: true });
          this.scan.seen.add(to);
          this.scan.moved.push([from, to]);
          relocated.push(to);
        }
        return { relocated };
      },
      [`POST scans/${diskId}/seen`]: ({ paths }) => {
        for (const file of paths) {
          this.scan.seen.add(file);
          if (catalog.has(file)) catalog.get(file).present = true;
        }
        return { reactivated: 0 };
      },
      "POST scan/finish": (finished) => {
        const { scan } = this;
        scan.finished = finished;
        scan.absent = !finished.reconcile ? [] : [...catalog]
          .filter(([file, { present }]) => present && inScope(file, finished.scanRoots) && !scan.seen.has(file)).map(([file]) => file);
        for (const file of scan.absent) catalog.get(file).present = false;
        return { reconciliation: { markedAbsent: scan.absent.length } };
      }
    };
  }

  async #attend(request, response) {
    const chunks = [];
    try {
      for await (const chunk of request) chunks.push(chunk);
    } catch {
      return; // whoever asked was stopped in the middle
    }
    const body = Buffer.concat(chunks);
    const answer = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    this.asked.push(`${request.method} ${request.url}`);
    if (!this.accepts.includes(request.headers.authorization?.replace("Bearer ", ""))) return answer(401, { message: "Invalid agent credentials" });
    const route = `${request.method} ${request.url.split("?")[0].replace("/api/agent/", "")}`;
    const interfered = await this.interfere(route);
    if (interfered) return answer(...interfered);
    if (route === "POST thumbnails/upload") {
      const form = await new Response(body, { headers: { "content-type": request.headers["content-type"] } }).formData();
      const { file, ...fields } = Object.fromEntries(form);
      this.scan.pictures.add(fields.relativePath);
      const picture = createHash("sha256").update(Buffer.from(await file.arrayBuffer())).digest("hex");
      this.scan.frames.set(`${fields.relativePath}|${fields.kind}`, { ...fields, type: file.type, picture });
      return answer(200, { ok: true });
    }
    if (!this.routes[route]) return answer(404, { message: `Route ${route} not found` });
    const value = this.routes[route](body.length ? JSON.parse(body) : null);
    return value ? answer(200, value) : answer(404, { message: "Disk not found" });
  }
}

// FFmpeg's own words change from one run to the next: memory addresses, the temporary folder and the
// order in which its threads complain. The rest of a message must be the same.
export function sameWords(message) {
  if (message == null) return null;
  const [first, detail] = message.split("\nDetalle: ");
  const lineEnds = message.includes("\r") ? " (\\r\\n)" : "";
  return `${first.startsWith("Command failed") ? "Command failed" : first}${detail === undefined ? "" : " +"}${lineEnds}`;
}
