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
    :root { color-scheme: light dark; --soft: light-dark(#5c6067, #a3a7af); }
    body { margin: 0; padding: 56px 24px 28px; font-family: Segoe UI, Arial, sans-serif; background: light-dark(#ffffff, #1b1c20); color: light-dark(#17181b, #f1f2f4); }
    /* The windows have no title bar: this page too can be moved by its top. */
    body::before { content: ""; position: fixed; inset: 0 0 auto; height: 50px; -webkit-app-region: drag; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; color: var(--soft); font-size: 14px; line-height: 1.5; }
    ol { margin: 22px 0 0; padding: 0; list-style: none; font-size: 13px; line-height: 1.38; }
    li { padding: 2px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    li.warn { color: light-dark(#8f5300, #f2b84b); }
    li.error { color: light-dark(#b91c1c, #ff8c8c); }
    time { color: var(--soft); font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(detail)}</p>
  ${lines ? `<ol>${lines}</ol>` : ""}
</body>
</html>`;
}
