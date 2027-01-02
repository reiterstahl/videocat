import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { resolveTrayLanguage, translateTray } from "../../apps/agent-windows/src/tray-i18n.ts";
import { trayEnglish } from "../../apps/agent-windows/src/tray-i18n-en.ts";

const source = (file: string) => fs.readFileSync(new URL(file.startsWith("../") ? `../../packages/shared/src/${file.slice(3)}` : `../../apps/agent-windows/src/${file}`, import.meta.url), "utf8");
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const unescape = (text: string) => JSON.parse(`"${text}"`) as string;

test("the Companion follows Windows' language unless one is chosen", () => {
  assert.equal(resolveTrayLanguage("auto", ["es-CR", "en-US"]), "es");
  assert.equal(resolveTrayLanguage(undefined, ["en-US"]), "en");
  assert.equal(resolveTrayLanguage("", ["de-DE"]), "en");
  assert.equal(resolveTrayLanguage("es", ["en-US"]), "es");
  assert.equal(resolveTrayLanguage("en", ["es-ES"]), "en");
});

test("texts translate with their values, and Spanish stays as written", () => {
  assert.equal(translateTray("Escaneo de {name}", "en", { name: "WD 4TB" }), "Scan of WD 4TB");
  assert.equal(translateTray("Escaneo de {name}", "es", { name: "WD 4TB" }), "Escaneo de WD 4TB");
  assert.equal(translateTray("Texto sin traducción", "en"), "Texto sin traducción");
});

test("every text the Companion's code translates, log lines included, has its English, with the same values", () => {
  const used = new Set<string>();
  for (const [file, pattern] of [
    ["tray.ts", /\bt\("((?:[^"\\]|\\.)*)"/g],
    ...(["ui-bridge.ts", "shell-pages.ts"].map((file) => [file, /translateTray\("((?:[^"\\]|\\.)*)"/g] as const)),
    ["tray-animation.ts", /translateTray\("((?:[^"\\]|\\.)*)"/g],
    ...(["activity-page.ts", "settings-page.ts"].map((file) => [file, /\btr\("((?:[^"\\]|\\.)*)"/g] as const)),
    // The agent's log lines and those of the transfers and the video pipeline.
    ["index.ts", /\btl\("((?:[^"\\]|\\.)*)"/g],
    ["transfer-engine.ts", /\btl\("((?:[^"\\]|\\.)*)"/g],
    ...(["config-store.ts", "drive-identity.ts", "pairing.ts", "disk-health-control.ts", "tray-api.ts", "stage-times.ts", "ui-server.ts", "control-tunnel.ts", "new-engine.ts"].map((file) => [file, /\btl\("((?:[^"\\]|\\.)*)"/g] as const)),
    ...(["config-store.ts"].map((file) => [file, /translate\("((?:[^"\\]|\\.)*)"/g] as const)),
    ["../media.ts", /fill\(log, "((?:[^"\\]|\\.)*)"/g]
  ] as const) {
    for (const match of source(file).matchAll(pattern)) used.add(unescape(match[1]));
  }
  // What the new engine says, in Rust.
  for (const crate of ["core", "engine"]) {
    const folder = new URL(`../../apps/companion/${crate}/src/`, import.meta.url);
    for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".rs"))) {
      const code = fs.readFileSync(new URL(file, folder), "utf8").split("#[cfg(test)]")[0].replaceAll(/^\s*\/\/.*$/gm, "");
      for (const match of code.matchAll(/said!\(\s*"((?:[^"\\]|\\.)*)"/g)) used.add(unescape(match[1]));
    }
  }
  // What the tray in Rust says to the user.
  const tray = new URL("../../apps/companion/companion/src/", import.meta.url);
  for (const file of fs.readdirSync(tray, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".rs"))) {
    const code = fs.readFileSync(new URL(file.replaceAll("\\", "/"), tray), "utf8").split("#[cfg(test)]")[0].replaceAll(/^\s*\/\/.*$/gm, "");
    const text = '"((?:[^"\\\\]|\\\\.)*)"';
    for (const pattern of [
      `\\b(?:say|say_with|tell_user|call|item|task)\\(\\s*${text}`,
      // One or the other, said or translated just after.
      `if \\w+ \\{\\s*${text}\\s*\\} else \\{\\s*${text}\\s*\\}`,
      // The names of each phase.
      ...(file === "status.rs" ? [`=> ${text},`] : [])
    ]) {
      for (const match of code.matchAll(new RegExp(pattern, "g"))) for (const one of match.slice(1)) used.add(unescape(one));
    }
  }
  for (const text of ["Copiando al destino", "Companion detenido", "{task}: falló.", "Salir"]) assert.ok(used.has(text), text);
  assert.ok(used.has("Escaneo con el motor nuevo (versión {version})."));
  const missing = [...used].filter((text) => !(text in trayEnglish));
  assert.deepEqual(missing, [], "texts without English");
  for (const text of used) assert.deepEqual(placeholders(trayEnglish[text]), placeholders(text), `values of «${text}»`);
});
