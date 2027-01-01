import type { LogEntry } from "./activity-log.js";
import type { CompanionPage } from "./shell-link.js";
import { translateTray, type TrayLanguage } from "./tray-i18n.js";

// What the tray shows by itself while the agent does not answer, since the agent serves the
// windows: a notice and, in Actividad, the latest lines, which tell why it stopped.

const shownEntries = 300;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function waitingPageHtml(page: CompanionPage, language: TrayLanguage, entries: LogEntry[]): string {
  const title = translateTray("El Companion no está respondiendo", language);
  const detail = translateTray("Esta ventana se abre sola en cuanto vuelva. Si no vuelve, reinícialo desde el menú de la bandeja.", language);
  const lines = page === "activity"
    ? entries.slice(-shownEntries).reverse().map((entry) =>
      `<li class="${entry.level}"><time>${escapeHtml(new Date(entry.timestamp).toLocaleTimeString(language))}</time> ${escapeHtml(entry.message)}</li>`).join("")
    : "";
  return `<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
  <title>VideoCAT Companion</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; padding: 28px 24px; font-family: Segoe UI, Arial, sans-serif; background: #0f1519; color: #eef5f7; }
    /* Settings has no title bar: this page too can be moved by its top. */
    body::before { content: ""; position: fixed; inset: 0 0 auto; height: 28px; -webkit-app-region: drag; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; color: #b1c4ce; font-size: 14px; line-height: 1.5; }
    ol { margin: 22px 0 0; padding: 0; list-style: none; font-family: Consolas, "Cascadia Mono", monospace; font-size: 12px; line-height: 1.5; }
    li { padding: 4px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.05); color: #c8d5db; white-space: pre-wrap; overflow-wrap: anywhere; }
    li.warn { color: #ffdf8f; }
    li.error { color: #ffb4a4; }
    time { color: #78909c; }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(detail)}</p>
  ${lines ? `<ol>${lines}</ol>` : ""}
</body>
</html>`;
}
