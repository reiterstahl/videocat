import { pageStyle } from "./page-style.js";
import { trayLocalizerScript, type TrayLanguage } from "./tray-i18n.js";

// The Companion's activity window: one line per entry of the log, filtered by what it is about
// (activity-kinds.ts), by warnings and by text. Checks that found nothing and technical details are
// kept out of the way until asked for. The page talks to the agent through window.videocatLog
// (ui-bridge.ts); the lines are set as text, never as markup, and stay as the agent wrote them.
//
// The script sits inside a template literal: it uses no template literals of its own.
export function activityHtml(logoUrl: string, version: string, language: TrayLanguage): string {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>VideoCAT Actividad v${version}</title>
  <style>
${pageStyle(logoUrl)}

    #search { width: 220px; height: 32px; margin-left: auto; border: 0; border-radius: 8px; background: var(--field); padding: 0 11px; user-select: text; -webkit-app-region: no-drag; }
    #search:hover { background: var(--hover); }
    #search::placeholder { color: var(--soft); opacity: 1; }
    #search::-webkit-search-cancel-button { filter: grayscale(1); }

    .filters { display: flex; flex-wrap: wrap; gap: 8px; flex: none; margin: 2px 18px 8px; }
    .filters nav { flex: 1 1 430px; margin: 0; }
    .filters nav button { padding: 0 8px; white-space: nowrap; }
    .chip { display: flex; align-items: center; gap: 7px; height: 38px; }
    .chip small { font-size: 12px; opacity: 0.7; }
    .chip[aria-pressed="true"], .chip[aria-pressed="true"]:hover:not(:disabled) { background: var(--on); color: var(--on-ink); }

    main { position: relative; flex: 1; min-height: 0; border-top: 1px solid var(--line); }
    #log { height: 100%; overflow-y: auto; padding: 6px 0 8px; font-size: 13px; line-height: 1.38; scrollbar-width: thin; scrollbar-color: var(--edge) transparent; user-select: text; cursor: text; }
    .row { display: grid; grid-template-columns: 58px 78px minmax(0, 1fr); gap: 0 10px; padding: 2px 18px; }
    .row:hover { background: var(--field); }
    .row.is-warn { box-shadow: inset 4px 0 0 var(--warn); }
    .row.is-error { box-shadow: inset 4px 0 0 var(--bad); }
    .time { color: var(--soft); font-variant-numeric: tabular-nums; }
    .topic { overflow: hidden; color: var(--soft); text-overflow: ellipsis; white-space: nowrap; }
    .message { white-space: pre-wrap; overflow-wrap: anywhere; }
    .is-routine .message { color: var(--soft); }
    .is-warn .message { color: var(--warn); }
    .is-error .message { color: var(--bad); }
    .one-topic .row { grid-template-columns: 58px minmax(0, 1fr); }
    .one-topic .topic { display: none; }
    .day { padding: 8px 18px 3px; color: var(--soft); font-size: 12px; font-weight: 600; }
    .empty { display: grid; justify-items: center; gap: 12px; padding: 56px 24px; color: var(--soft); font-size: 14px; text-align: center; cursor: default; user-select: none; }
    #latest { position: absolute; right: 22px; bottom: 14px; box-shadow: 0 2px 10px rgb(0 0 0 / 0.3); }

    footer span { overflow: hidden; color: var(--soft); text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  </style>
${trayLocalizerScript(language)}
</head>
<body>
  <header>
    <span class="cat" aria-hidden="true"></span>
    <h1>Actividad</h1>
    <span class="version">${version}</span>
    <input id="search" type="search" placeholder="Buscar" aria-label="Buscar en la actividad" autocomplete="off" spellcheck="false" />
  </header>
  <div class="filters">
    <nav role="tablist" id="topics"></nav>
    <button type="button" class="button chip" id="problems" aria-pressed="false" title="Solo avisos y errores">Avisos <small id="problemCount"></small></button>
    <button type="button" class="button chip" id="details" aria-pressed="false" title="También las revisiones que no encontraron nada y los datos técnicos">Detalle</button>
  </div>
  <main><div id="log" role="tabpanel" tabindex="0"></div><button type="button" class="button go" id="latest" hidden></button></main>
  <footer>
    <span id="count" role="status"></span>
    <button type="button" class="button quiet" id="copyShown" title="Copia las líneas que se ven, con sus nombres y rutas">Copiar</button>
    <button type="button" class="button quiet" id="copyTimes" title="Cuánto tardó cada parte de los últimos escaneos y traslados, sin nombres ni rutas">Copiar tiempos</button>
    <button type="button" class="button quiet" id="clear">Limpiar</button>
  </footer>
  <script>
  {
    const tr = window.vcTr || ((text) => text);
    const locale = window.vcLanguage || "es";
    const api = window.videocatLog;
    const byId = (id) => document.getElementById(id);
    const log = byId("log");
    const topics = { all: tr("Todo"), scan: tr("Escaneos"), transfer: tr("Traslados"), download: tr("Descargas"), delete: tr("Borrados"), system: tr("Sistema") };
    // As many lines as the log keeps (maxLogEntries).
    const most = 1000;

    let entries = [];
    let loaded = false;
    let topic = "all";
    let onlyProblems = false;
    let details = false;
    let wanted = "";
    // The lines on screen, the day of the last one, and what came while reading further up.
    let shown = [];
    let lastDay = "";
    let unseen = 0;

    const plain = (text) => text.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();
    const isProblem = (entry) => entry.level !== "info";
    const inTopic = (entry) => topic === "all" || entry.topic === topic;
    // A search looks everywhere, routine lines included.
    function passes(entry) {
      if (!inTopic(entry) || (onlyProblems && !isProblem(entry))) return false;
      if (wanted) return plain(entry.message).includes(wanted);
      return details || !entry.routine;
    }

    const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 24;
    function toEnd() {
      log.scrollTop = log.scrollHeight;
      unseen = 0;
      renderLatest();
    }
    function renderLatest() {
      const button = byId("latest");
      button.hidden = unseen === 0;
      button.textContent = unseen === 1 ? tr("1 línea nueva") : tr("{count} líneas nuevas", { count: unseen });
    }

    function box(className, text) {
      const node = document.createElement("div");
      node.className = className;
      node.textContent = text;
      return node;
    }
    const clock = (date) => date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    function addRow(parent, entry) {
      const date = new Date(entry.timestamp);
      const day = date.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });
      if (day !== lastDay) {
        const line = box("day", day);
        line.dataset.noI18n = "";
        parent.append(line);
        lastDay = day;
      }
      const row = box("row" + (isProblem(entry) ? " is-" + entry.level : entry.routine ? " is-routine" : ""), "");
      // The agent's own lines stay as written.
      row.dataset.noI18n = "";
      row.append(box("time", clock(date)), box("topic", topics[entry.topic] || topics.system), box("message", entry.message));
      parent.append(row);
      shown.push(entry);
    }

    let noticeTimer = 0;
    function renderCount() {
      const problems = entries.filter((entry) => inTopic(entry) && isProblem(entry)).length;
      byId("problemCount").textContent = problems > 0 ? problems.toLocaleString(locale) : "";
      if (noticeTimer) return;
      byId("count").textContent = !loaded ? "" : shown.length === entries.length
        ? (entries.length === 1 ? tr("1 línea") : tr("{count} líneas", { count: entries.length.toLocaleString(locale) }))
        : tr("{shown} de {count} líneas", { shown: shown.length.toLocaleString(locale), count: entries.length.toLocaleString(locale) });
    }
    function notice(message) {
      clearTimeout(noticeTimer);
      byId("count").textContent = message;
      noticeTimer = setTimeout(() => { noticeTimer = 0; renderCount(); }, 5000);
    }

    function renderTopics() {
      byId("topics").replaceChildren(...Object.entries(topics).map(([name, label]) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.id = "topic-" + name;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(name === topic));
        tab.tabIndex = name === topic ? 0 : -1;
        tab.textContent = label;
        tab.addEventListener("click", () => choose(name));
        return tab;
      }));
    }
    function choose(name) {
      topic = name;
      renderTopics();
      render();
    }
    byId("topics").addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const names = Object.keys(topics);
      choose(names[(names.indexOf(topic) + step + names.length) % names.length]);
      byId("topic-" + topic).focus();
    });

    function emptyMessage() {
      if (!loaded) return box("empty", tr("Cargando actividad..."));
      if (entries.length === 0) return box("empty", tr("Todavía no hay actividad."));
      const filtered = onlyProblems || wanted;
      const note = box("empty", filtered ? tr("Ninguna línea coincide con el filtro.") : tr("Nada nuevo por aquí. Las revisiones de rutina están en «Detalle»."));
      if (filtered) {
        const all = document.createElement("button");
        all.type = "button";
        all.id = "clearFilters";
        all.className = "button";
        all.textContent = tr("Quitar filtros");
        all.addEventListener("click", () => {
          onlyProblems = false;
          wanted = "";
          byId("search").value = "";
          choose("all");
        });
        note.append(all);
      }
      return note;
    }

    // Draws every line that passes again: after a filter changes or the log is emptied.
    function render() {
      shown = [];
      lastDay = "";
      byId("problems").setAttribute("aria-pressed", String(onlyProblems));
      byId("details").setAttribute("aria-pressed", String(details));
      log.classList.toggle("one-topic", topic !== "all");
      const lines = document.createDocumentFragment();
      for (const entry of entries) if (passes(entry)) addRow(lines, entry);
      log.replaceChildren(shown.length > 0 ? lines : emptyMessage());
      renderCount();
      toEnd();
    }

    function add(entry) {
      entries.push(entry);
      if (entries.length > most) {
        const gone = entries.shift();
        if (gone === shown[0]) {
          shown.shift();
          log.querySelector(".row").remove();
        }
      }
      if (passes(entry)) {
        const follow = atEnd();
        if (shown.length === 0) log.replaceChildren();
        addRow(log, entry);
        if (follow) toEnd();
        else {
          unseen += 1;
          renderLatest();
        }
      } else if (shown.length === 0) log.replaceChildren(emptyMessage());
      renderCount();
    }

    log.addEventListener("scroll", () => {
      if (unseen > 0 && atEnd()) {
        unseen = 0;
        renderLatest();
      }
    });
    // Another size moves the end: who was reading it stays there.
    let following = true;
    log.addEventListener("scroll", () => { following = atEnd(); });
    new ResizeObserver(() => { if (following) log.scrollTop = log.scrollHeight; }).observe(log);

    byId("latest").addEventListener("click", toEnd);
    byId("problems").addEventListener("click", () => { onlyProblems = !onlyProblems; render(); });
    byId("details").addEventListener("click", () => { details = !details; render(); });
    byId("search").addEventListener("input", (event) => {
      wanted = plain(event.target.value.trim());
      render();
    });
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        byId("search").select();
      }
    });

    byId("copyShown").addEventListener("click", async () => {
      if (shown.length === 0) return notice(tr("No hay líneas que copiar."));
      const lines = shown.map((entry) => {
        const date = new Date(entry.timestamp);
        const mark = entry.level === "error" ? tr("ERROR") + " " : entry.level === "warn" ? tr("AVISO") + " " : "";
        return date.toLocaleDateString("sv") + " " + clock(date) + "  " + mark + entry.message;
      });
      try {
        await navigator.clipboard.writeText(["VideoCAT Companion v${version}", ...lines].join("\\n"));
        notice(shown.length === 1 ? tr("1 línea copiada.") : tr("{count} líneas copiadas.", { count: shown.length.toLocaleString(locale) }));
      } catch {
        notice(tr("No se pudo copiar."));
      }
    });
    byId("copyTimes").addEventListener("click", async () => {
      try {
        const lines = await api.times();
        if (lines.length === 0) {
          notice(tr("Todavía no hay tiempos: aparecen al terminar un escaneo con videos nuevos o un traslado."));
          return;
        }
        await navigator.clipboard.writeText(["VideoCAT Companion v${version}", ...lines].join("\\n"));
        notice(tr("Tiempos copiados: {count} línea(s), sin nombres ni rutas.", { count: lines.length }));
      } catch (error) {
        notice(error?.message || tr("No se pudieron copiar los tiempos."));
      }
    });
    byId("clear").addEventListener("click", () => api.clear());

    renderTopics();
    render();
    api.onEntry(add);
    api.onCleared(() => {
      entries = [];
      render();
    });
    api.load().then((kept) => {
      entries = kept.slice(-most);
      loaded = true;
      render();
    }).catch((error) => log.replaceChildren(box("empty", error?.message || tr("No se pudo cargar la actividad."))));
  }
  </script>
</body>
</html>`;
}
