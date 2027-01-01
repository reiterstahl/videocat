import { trayLocalizerScript, type TrayLanguage } from "./tray-i18n.js";

// The Companion's activity window as a self-contained page (settings: settings-page.ts). Its texts are
// written in Spanish and shown in the chosen language by trayLocalizerScript (tray-i18n.ts).

export function logHtml(version: string, language: TrayLanguage): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>VideoCAT Actividad v${version}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Segoe UI, Arial, sans-serif; background: #0f1519; color: #eef5f7; }
    main { height: 100vh; display: grid; grid-template-rows: auto 1fr auto; }
    header { padding: 16px 18px; border-bottom: 1px solid #26343c; background: #121b20; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    h1 { margin: 0; font-size: 18px; }
    .actions { display: flex; align-items: center; gap: 10px; }
    label { color: #b1c4ce; font-size: 12px; font-weight: 800; display: flex; align-items: center; gap: 6px; }
    button { min-height: 34px; border: 1px solid #33444e; border-radius: 7px; padding: 0 12px; font-weight: 900; color: #fff; background: #162128; }
    button.primary { border-color: #fc6121; background: #fc6121; }
    #log { overflow: auto; padding: 12px 14px; font-family: Consolas, "Cascadia Mono", monospace; font-size: 12px; line-height: 1.45; }
    .row { display: grid; grid-template-columns: 74px 86px 110px 1fr; gap: 10px; align-items: start; padding: 5px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.04); }
    .time { color: #78909c; }
    .source { color: #dce8ed; font-weight: 800; }
    .message { color: #c8d5db; white-space: pre-wrap; overflow-wrap: anywhere; }
    .level { width: 64px; height: 22px; display: inline-flex; align-items: center; justify-content: center; align-self: start; border: 1px solid transparent; border-radius: 4px; padding: 0 7px; font-size: 11px; line-height: 1; font-weight: 900; text-transform: uppercase; }
    .info .level { color: #bde8cd; background: rgba(39, 174, 96, 0.16); }
    .warn .level { color: #ffdf8f; background: rgba(245, 158, 11, 0.18); }
    .error .level { color: #ffb4a4; background: rgba(239, 68, 68, 0.2); }
    footer { padding: 10px 18px; color: #78909c; border-top: 1px solid #26343c; background: #121b20; font-size: 12px; font-weight: 700; }
    .empty { color: #78909c; padding: 20px; text-align: center; font-family: Segoe UI, Arial, sans-serif; }
    .version { color: #fc6121; font-size: 12px; font-weight: 800; vertical-align: middle; }
  </style>
${trayLocalizerScript(language)}
</head>
<body>
  <main>
    <header>
      <h1>Actividad de VideoCAT Companion <span class="version">v${version}</span></h1>
      <div class="actions">
        <label><input id="follow" type="checkbox" checked /> Seguir</label>
        <button id="copyTimes" type="button" title="Cuánto tardó cada parte de los últimos escaneos y traslados, sin nombres ni rutas">Copiar tiempos</button>
        <button id="clear" type="button">Limpiar</button>
        <button id="close" class="primary" type="button">Cerrar</button>
      </div>
    </header>
    <section id="log"><div class="empty">Cargando actividad...</div></section>
    <footer id="count">${language === "en" ? "0 events" : "0 eventos"}</footer>
  </main>
  <script>
    const tr = window.vcTr || ((text) => text);
    const numberLocale = window.vcLanguage || "es";
    const log = document.getElementById("log");
    const count = document.getElementById("count");
    const follow = document.getElementById("follow");
    let total = 0;

    function renderCount() {
      count.textContent = total === 1 ? tr("1 evento") : tr("{count} eventos", { count: total });
    }

    function appendEntry(entry) {
      if (log.querySelector(".empty")) log.textContent = "";
      const row = document.createElement("div");
      row.className = "row " + entry.level;
      // The agent's own lines stay as written.
      row.dataset.noI18n = "";
      const time = new Date(entry.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const cells = [
        ["time", time],
        ["level", entry.level],
        ["source", entry.source],
        ["message", entry.message]
      ];
      for (const [className, text] of cells) {
        const cell = document.createElement("div");
        cell.className = className;
        cell.textContent = text;
        row.appendChild(cell);
      }
      log.appendChild(row);
      total += 1;
      renderCount();
      if (follow.checked) log.scrollTop = log.scrollHeight;
    }

    async function loadLogs() {
      if (!window.videocatLog) {
        log.innerHTML = '<div class="empty">No se pudo cargar la actividad.</div>';
        return;
      }
      const entries = await window.videocatLog.load();
      log.textContent = "";
      total = 0;
      if (entries.length === 0) {
        log.innerHTML = '<div class="empty">Todavia no hay actividad registrada.</div>';
      } else {
        for (const entry of entries) appendEntry(entry);
      }
      renderCount();
    }

    void loadLogs();
    window.videocatLog?.onEntry((entry) => appendEntry(entry));
    window.videocatLog?.onCleared(() => {
      total = 0;
      log.innerHTML = '<div class="empty">Log limpio.</div>';
      renderCount();
    });
    let noticeTimer = 0;
    function notice(message) {
      count.textContent = message;
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(renderCount, 5000);
    }

    document.getElementById("copyTimes").addEventListener("click", async () => {
      try {
        const lines = await window.videocatLog.times();
        if (lines.length === 0) {
          notice("Todavía no hay tiempos: aparecen al terminar un escaneo con videos nuevos o un traslado.");
          return;
        }
        await navigator.clipboard.writeText(["VideoCAT Companion v${version}", ...lines].join("\\n"));
        notice(tr("Tiempos copiados: {count} línea(s), sin nombres ni rutas.", { count: lines.length }));
      } catch (error) {
        notice(error?.message || "No se pudieron copiar los tiempos.");
      }
    });
    document.getElementById("clear").addEventListener("click", () => window.videocatLog?.clear());
    document.getElementById("close").addEventListener("click", () => window.videocatLog?.close());
  </script>
</body>
</html>`;
}
