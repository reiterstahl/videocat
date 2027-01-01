import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { logEntriesFrom, warnLines } from "../../apps/agent-windows/src/activity-log.ts";
import { activityKind, activityTopics, type ActivityTopic } from "../../apps/agent-windows/src/activity-kinds.ts";
import { translateTray } from "../../apps/agent-windows/src/tray-i18n.ts";

const info = (message: string) => activityKind({ level: "info", message });

test("every line the agent writes is told apart the same in both languages", () => {
  const source = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const texts = new Set<string>();
  for (const [file, pattern] of [
    ["apps/agent-windows/src/index.ts", /\btl\("((?:[^"\\]|\\.)*)"/g],
    ["apps/agent-windows/src/control-tunnel.ts", /\btl\("((?:[^"\\]|\\.)*)"/g],
    ["apps/agent-windows/src/transfer-engine.ts", /\btl\("((?:[^"\\]|\\.)*)"/g],
    ["packages/shared/src/media.ts", /fill\(log, "((?:[^"\\]|\\.)*)"/g]
  ] as const) for (const match of source(file).matchAll(pattern)) texts.add(JSON.parse(`"${match[1]}"`) as string);
  assert.ok(texts.size > 120);

  const byTopic = Object.fromEntries(activityTopics.map((topic) => [topic, [] as string[]])) as Record<ActivityTopic, string[]>;
  for (const text of texts) {
    // A name that says what other lines say must not change the answer.
    const values = Object.fromEntries([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name, "Descarga del traslado borrado.mp4"]));
    const [spanish, english] = (["es", "en"] as const).map((language) => info(translateTray(text, language, values)));
    assert.deepEqual(english, spanish, text);
    byTopic[spanish.topic].push(text);
  }
  const about = (topic: ActivityTopic, words: RegExp) => {
    for (const text of byTopic[topic]) assert.match(text, words, `${topic}: ${text}`);
  };
  about("transfer", /traslad|temporal|Llevando|llegó a/i);
  about("download", /descarg/i);
  about("delete", /borr|Ruta|ya no existe/i);
  for (const text of [...byTopic.scan, ...byTopic.system]) assert.doesNotMatch(text, /traslad|descarg|borrad/i, text);
  for (const text of byTopic.system) assert.doesNotMatch(text, /escaneo|miniatura|huella|fotograma/i, text);
});

test("checks that found nothing and technical details are routine; what happened, and every warning, is not", () => {
  for (const message of [
    "Revision periodica de ruta VideoCAT: B:\\ -> DISCO-A", "diskId marcador: 5d2c7c1e", "Concurrencia: 2", "Omitiendo carpeta de sistema: B:\\$RECYCLE.BIN",
    "Videos encontrados: 465. Pendientes: 0. Ya omitidos por estado local: 465.", "Videos found: 465. Pending: 0. Already skipped by local state: 465.",
    "Conciliacion terminada: 0 ausente(s), 0 reactivado(s).", "Revision B:\\ (DISCO-A): sin archivos marcados para borrar.",
    "Check B:\\ (DISCO-A): no pending downloads.", "Salud de discos enviada: 1 disco(s).", "Tiempos de traslado. Del disco a la carpeta temporal (1 archivo(s), 2 GB): copiar 1 s.",
    "Discos VideoCAT montados:", "- B:\\ -> DISCO-A (5d2c7c1e)", "Traslados activos cada 60000ms con carpeta temporal E:\\VideoCAT-TMP.", "Token local requerido por este companion; configúralo en Perfil del navegador, no en el servidor."
  ]) assert.equal(info(message).routine, true, message);
  for (const message of [
    "DISCO-A: 10 de 465 video(s) por leer.", "Conciliacion terminada: 12 ausente(s), 0 reactivado(s).",
    "DISCO-A: 465 video(s), nada nuevo.", "Borrado automatico: Viajes/a.mp4", "Traslado de a.mp4 detenido: x. Se reintentará.", "Iniciando companion v0.2.31.", "algo que nadie conoce"
  ]) assert.equal(info(message).routine, false, message);
  assert.equal(activityKind({ level: "warn", message: "Concurrencia: 2" }).routine, false);
  assert.deepEqual(info("Tiempos de traslado. Del disco a la carpeta temporal (1 archivo(s), 2 GB)."), { topic: "transfer", routine: true });
  assert.deepEqual(info("Procesando 2/59 (faltan 57): .mp4 ...oda"), { topic: "scan", routine: false });
  assert.deepEqual(info("Disco: Borrados y descargas"), { topic: "scan", routine: true });
  assert.deepEqual(info("algo que nadie conoce"), { topic: "system", routine: false });
});

test("a full log is told apart quickly", () => {
  const started = performance.now();
  for (let index = 0; index < 1000; index += 1) info(`Procesando ${index}/1000 (faltan ${1000 - index}): .mp4 ...${"x".repeat(1800)}`);
  assert.ok(performance.now() - started < 1000);
});

test("the agent's warnings reach the log as warnings, line by line", () => {
  assert.deepEqual(logEntriesFrom(["a", ...warnLines("no space\non E:").split("\n"), "b"]), [
    { level: "info", text: "a" }, { level: "warn", text: "no space" }, { level: "warn", text: "on E:" }, { level: "info", text: "b" }
  ]);
});
