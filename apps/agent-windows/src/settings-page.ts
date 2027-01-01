import { trayLocalizerScript, type TrayLanguage } from "./tray-i18n.js";

// The Companion's settings window: one row per setting, its control on the right, in four tabs.
// Each change is saved by itself (PATCH config) and the agent says when it takes effect
// (settings-apply.ts); there is no Save button. Everything shown goes through tr() and is set as
// text, never as markup. The page talks to the agent through window.videocatConfig (ui-bridge.ts).
//
// The script sits inside a template literal: it uses no template literals of its own.
export function settingsHtml(logoUrl: string, version: string, language: TrayLanguage): string {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>VideoCAT Companion v${version}</title>
  <style>
    :root {
      color-scheme: light dark;
      --win: light-dark(#ffffff, #1b1c20); --line: light-dark(#e3e4e7, #2e3036); --edge: light-dark(#a9acb2, #50535b);
      --field: light-dark(#eff0f2, #2b2d32); --hover: light-dark(#e4e6e9, #36383f);
      --ink: light-dark(#17181b, #f1f2f4); --soft: light-dark(#5c6067, #a3a7af);
      --on: light-dark(#24262b, #e4e6eb); --on-ink: light-dark(#ffffff, #17181b);
      --cat: #fc6121; --go: #c2410c; --ok: light-dark(#15803d, #5ad08a); --warn: light-dark(#8f5300, #f2b84b); --bad: light-dark(#b91c1c, #ff8c8c);
    }
    * { box-sizing: border-box; min-width: 0; }
    /* Buttons and rows set their own display; hidden must still hide them. */
    [hidden] { display: none !important; }
    html, body { height: 100%; }
    body { margin: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--win); color: var(--ink); font: 14px/1.4 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; cursor: default; user-select: none; }
    button, input, select { font: inherit; color: inherit; }
    button { cursor: pointer; }
    :focus-visible { outline: 2px solid var(--cat); outline-offset: 2px; }
    svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }

    /* The window has no title bar of its own: the header moves it, and Windows draws its buttons at the right. */
    header { display: flex; align-items: center; gap: 10px; height: 50px; flex: none; padding: 0 18px; padding-right: calc(100vw - env(titlebar-area-width, 100vw) + 18px); -webkit-app-region: drag; }
    header button { -webkit-app-region: no-drag; }
    .cat { width: 32px; height: 32px; flex: none; margin: 0 -2px 0 -4px; background: var(--cat); -webkit-mask: url("${logoUrl}") center / contain no-repeat; mask: url("${logoUrl}") center / contain no-repeat; }
    h1 { margin: 0; font-size: 15px; font-weight: 600; }
    header .version { color: var(--soft); }
    .state { display: flex; align-items: center; gap: 7px; margin-left: auto; color: var(--soft); font-size: 13px; }
    .state span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--warn); }
    .dot.ok { background: var(--ok); }
    #updateButton { margin-left: auto; }

    nav { display: flex; gap: 3px; flex: none; margin: 2px 18px 0; padding: 3px; border-radius: 10px; background: var(--field); }
    nav button { flex: 1; height: 32px; display: flex; align-items: center; justify-content: center; gap: 7px; border: 0; border-radius: 8px; background: none; color: var(--soft); font-weight: 600; }
    nav button:not([aria-selected="true"]):hover { color: var(--ink); }
    nav button[aria-selected="true"] { background: var(--on); color: var(--on-ink); }
    nav small { font-size: 12px; opacity: 0.7; }
    nav i { width: 7px; height: 7px; border-radius: 50%; background: var(--cat); }

    main { position: relative; flex: 1; overflow-y: auto; scrollbar-gutter: stable; padding: 8px 8px 14px 18px; scrollbar-width: thin; scrollbar-color: var(--edge) transparent; }
    .row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 16px; align-items: center; min-height: 46px; padding: 5px 0; }
    .row.wide { grid-template-columns: minmax(140px, 220px) minmax(0, 1fr); }
    .end { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
    .sub { display: block; color: var(--soft); font-size: 12.5px; line-height: 1.35; overflow-wrap: anywhere; }
    .sub.is-warn { color: var(--warn); }
    .sub.is-bad { color: var(--bad); }
    .gap { height: 9px; margin-bottom: 9px; border-bottom: 1px solid var(--line); }
    input, select { width: 100%; height: 34px; border: 1px solid transparent; border-radius: 8px; background: var(--field); padding: 0 11px; user-select: text; }
    select { padding-right: 6px; }
    option { background: var(--win); color: var(--ink); }
    input:hover, select:hover { background: var(--hover); }
    input::placeholder { color: var(--soft); opacity: 1; }
    input[aria-invalid="true"] { border-color: var(--bad); }
    input.time { width: 104px; text-align: right; }
    input.code { font-family: Consolas, ui-monospace, monospace; letter-spacing: 2px; text-transform: uppercase; }
    .button { height: 34px; flex: none; border: 0; border-radius: 8px; background: var(--field); padding: 0 13px; font-weight: 600; white-space: nowrap; }
    .button:hover:not(:disabled) { background: var(--hover); }
    .button.go { background: var(--go); color: #ffffff; }
    .button.go:hover:not(:disabled) { background: #a63709; }
    .button.quiet { background: none; color: var(--soft); padding: 0 8px; }
    .button.quiet:hover:not(:disabled) { background: var(--field); color: var(--ink); }
    .button.icon { width: 34px; padding: 0; display: grid; place-items: center; background: none; }
    button:disabled { opacity: 0.5; cursor: default; }
    .segments { display: flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--field); }
    .segments button { height: 30px; border: 0; border-radius: 7px; background: none; padding: 0 13px; color: var(--soft); font-weight: 600; white-space: nowrap; }
    .segments button:not([aria-checked="true"]):hover { color: var(--ink); }
    .segments button[aria-checked="true"] { background: var(--on); color: var(--on-ink); }
    .switch { width: 42px; height: 24px; flex: none; border: 0; border-radius: 99px; background: var(--edge); padding: 3px; }
    .switch::before { content: ""; display: block; width: 18px; height: 18px; border-radius: 50%; background: #ffffff; transition: transform 0.15s; }
    .switch[aria-checked="true"] { background: var(--on); }
    .switch[aria-checked="true"]::before { background: var(--on-ink); transform: translateX(18px); }

    .drive { display: grid; grid-template-columns: 38px minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; min-height: 54px; padding: 6px 0; }
    .letter { width: 38px; height: 38px; display: grid; place-items: center; border-radius: 9px; background: var(--field); font-weight: 600; }
    .drive b { display: block; overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
    .drive.is-off b { color: var(--soft); }
    .where { display: flex; align-items: center; gap: 8px; }
    .where span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .use { width: 64px; height: 5px; flex: none; overflow: hidden; border-radius: 9px; background: var(--field); }
    .use i { display: block; height: 100%; background: var(--soft); }
    .panel { grid-column: 1 / -1; display: grid; gap: 10px; margin: 2px 0 6px; border-radius: 10px; background: var(--field); padding: 12px; }
    .panel p { margin: 0; font-size: 13px; }
    .panel p.is-ok { color: var(--ok); }
    .panel p.is-warn { color: var(--warn); }
    .panel input, .panel select, .panel .button:not(.go):not(.quiet) { background: var(--win); }
    .line { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
    .line > input, .line > select { flex: 1 1 200px; width: auto; }
    .token { font-family: Consolas, ui-monospace, monospace; user-select: text; cursor: text; }
    .fold { width: 100%; min-height: 46px; display: flex; align-items: center; gap: 8px; border: 0; background: none; padding: 0; text-align: left; }
    .fold span { margin-left: auto; color: var(--soft); }
    .fold svg { transition: transform 0.15s; }
    .fold[aria-expanded="true"] svg { transform: rotate(90deg); }
    .times { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 28px; padding-left: 24px; }
    .times .row { min-height: 42px; padding: 3px 0; }
    .times input.time { width: 84px; }

    footer { display: flex; align-items: center; gap: 8px; flex: none; min-height: 50px; border-top: 1px solid var(--line); padding: 8px 18px; }
    footer span { flex: 1; color: var(--ok); }
    footer.is-info span { color: var(--ink); }
    footer.is-error span { color: var(--bad); }

    @media (max-width: 600px) {
      .row.wide, .times { grid-template-columns: minmax(0, 1fr); }
      .times { padding-left: 0; }
      .use { display: none; }
      .drive.has-actions { grid-template-columns: 38px minmax(0, 1fr); }
      .drive.has-actions > .end { grid-column: 2; }
    }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  </style>
${trayLocalizerScript(language)}
</head>
<body>
  <header>
    <span class="cat" aria-hidden="true"></span>
    <h1 data-no-i18n>Companion</h1>
    <span class="version">${version}</span>
    <div class="state" id="state"><i class="dot" id="stateDot"></i><span id="stateText"></span></div>
    <button type="button" class="button go" id="updateButton" hidden></button>
  </header>
  <nav role="tablist" id="tabs"></nav>
  <main id="page" role="tabpanel"></main>
  <footer id="notice" role="status" hidden><span id="noticeText"></span><button type="button" class="button quiet" id="noticeAction" hidden></button></footer>
  <script>
  {
    const tr = window.vcTr || ((text) => text);
    const locale = window.vcLanguage || "es";
    const api = window.videocatConfig;
    const byId = (id) => document.getElementById(id);
    const page = byId("page");

    // ---- What the page knows ----
    let config = null;
    let drives = [];
    let drivesKnown = false;
    let pairing = null;
    let health = null;
    let update = null;
    let updateNote = "";
    let pendingRestart = false;
    // The open panel: { kind: "add", root, name }, { kind: "pin", targetId, root, result, name } or { kind: "pair", code }.
    let panel = null;
    let working = false;
    let showToken = false;
    let showTimes = false;
    let showRaw = false;
    // What was typed and not saved yet, and what the agent said about it, by setting.
    const typed = {};
    const errors = {};

    const defaults = {
      COMPANION_LANGUAGE: "auto", TRAY_CLICK_ACTION: "open", COMPANION_OPEN_AT_LOGIN: "false",
      COMPANION_AUTO_DELETE_MARKED: "true", COMPANION_REMOTE_REMUX_ENABLED: "false", FFMPEG_PATH: "", FFPROBE_PATH: "",
      COMPANION_FILE_TIMEOUT_SECONDS: "180", COMPANION_DISK_POLL_MS: "5000", COMPANION_SCAN_POLL_MS: "900000",
      COMPANION_HEARTBEAT_MS: "15000", COMPANION_DELETE_POLL_MS: "60000", COMPANION_DOWNLOAD_POLL_MS: "60000",
      COMPANION_TRANSFER_POLL_MS: "60000", COMPANION_DOWNLOAD_STALL_MS: "30000", TRAY_DISK_POLL_MS: "10000"
    };
    const defaultPort = "29429";
    // Periods: the setting, its name, and the shortest one in seconds (what the agent accepts).
    const periods = [
      ["COMPANION_DISK_POLL_MS", tr("Buscar discos"), 2],
      ["COMPANION_SCAN_POLL_MS", tr("Volver a escanear"), 60],
      ["COMPANION_HEARTBEAT_MS", tr("Avisar al servidor"), 5],
      ["COMPANION_DELETE_POLL_MS", tr("Revisar borrados"), 10],
      ["COMPANION_DOWNLOAD_POLL_MS", tr("Revisar descargas"), 10],
      ["COMPANION_TRANSFER_POLL_MS", tr("Revisar traslados"), 15],
      ["COMPANION_DOWNLOAD_STALL_MS", tr("Dar una copia por trabada"), 5],
      ["TRAY_DISK_POLL_MS", tr("Actualizar el menú"), 2]
    ];
    const names = {
      SERVER_URL: tr("Servidor"), WEB_URL: tr("Página web"), COMPANION_PORT: tr("Puerto local"),
      COMPANION_FILE_TIMEOUT_SECONDS: tr("Tiempo máximo por archivo"), AGENT_TOKEN: tr("Token compartido")
    };
    for (const [key, name] of periods) names[key] = name;
    // The agent names settings by their key; here they go by what the row says.
    const readable = (message) => Object.entries(names).reduce((text, [key, name]) => text.split(key).join(name), String(message || ""));

    // ---- Building blocks ----
    function el(tag, attributes, ...children) {
      const node = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes || {})) {
        if (value == null || value === false) continue;
        if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
        else if (name === "value") node.value = value;
        else node.setAttribute(name, value === true ? "" : String(value));
      }
      node.append(...children.flat().filter((child) => child != null && child !== false));
      return node;
    }
    const icons = {
      folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
      cross: "M6 6l12 12M18 6L6 18",
      next: "M9 6l6 6-6 6"
    };
    function icon(name) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
      shape.setAttribute("d", icons[name]);
      svg.append(shape);
      return svg;
    }
    const button = (id, label, onclick, kind, more) => el("button", { type: "button", id, class: "button" + (kind ? " " + kind : ""), onclick, ...more }, label);
    const gap = () => el("div", { class: "gap" });
    const sub = (text, kind) => text ? el("span", { class: "sub" + (kind ? " " + kind : "") }, text) : null;
    function row(label, controls, options) {
      const { key, note, wide } = options || {};
      return el("div", { class: "row" + (wide ? " wide" : ""), title: key },
        el("div", {}, label, sub(note), sub(key ? errors[key] : "", "is-bad")),
        el("div", { class: "end" }, controls));
    }
    function toggle(id, label, on, onclick, more) {
      return el("button", { type: "button", id, class: "switch", role: "switch", "aria-checked": String(Boolean(on)), "aria-label": label, onclick, ...more });
    }
    function choice(key, label, options, note) {
      const pick = (value) => { if (config[key] !== value) void save({ [key]: value }); };
      const buttons = options.map(([value, text, own]) => el("button", {
        type: "button", id: key + "-" + value, role: "radio", "aria-checked": String(config[key] === value), tabindex: config[key] === value ? "0" : "-1",
        "data-no-i18n": own, onclick: () => pick(value)
      }, text));
      const group = el("div", {
        class: "segments", role: "radiogroup", "aria-label": label,
        onkeydown: (event) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
          if (!step) return;
          event.preventDefault();
          const next = (options.findIndex(([value]) => value === config[key]) + step + options.length) % options.length;
          byId(key + "-" + options[next][0]).focus();
          pick(options[next][0]);
        }
      }, buttons);
      return row(label, group, { key, note });
    }

    // A typed setting is saved when the field is left or with Enter. parse: text to setting, or
    // null when it cannot be read; show: setting to text.
    function field(key, label, placeholder, options) {
      const { show = (value) => value, parse = (text) => text.trim(), wrong, note, type = "text", time } = options || {};
      const commit = (input) => {
        const text = input.value;
        if (text === show(config[key])) {
          delete typed[key];
          if (errors[key]) { delete errors[key]; render(); }
          return;
        }
        const value = parse(text);
        if (value === null) {
          typed[key] = text;
          errors[key] = wrong;
          render();
          return;
        }
        delete errors[key];
        if (value === config[key]) { delete typed[key]; render(); return; }
        typed[key] = text;
        void save({ [key]: value });
      };
      const input = el("input", {
        id: key, type, class: time ? "time" : null, value: key in typed ? typed[key] : show(config[key]), placeholder, "aria-label": label,
        "aria-invalid": errors[key] ? "true" : null, autocomplete: "off", spellcheck: "false",
        oninput: (event) => { typed[key] = event.target.value; },
        onchange: (event) => commit(event.target),
        onkeydown: (event) => {
          if (event.key === "Escape" && key in typed) {
            delete typed[key];
            delete errors[key];
            render();
          }
        }
      });
      input.pending = () => {
        const value = key in typed ? parse(typed[key]) : null;
        return value === null || value === config[key] ? null : { [key]: value };
      };
      return row(label, input, { key, note, wide: !time });
    }

    // Times are written "5 s", "15 min" or "1 h"; empty is the factory value.
    function timeText(seconds) {
      if (seconds % 3600 === 0) return seconds / 3600 + " h";
      if (seconds % 60 === 0) return seconds / 60 + " min";
      return seconds.toLocaleString(locale, { useGrouping: false, maximumFractionDigits: 3 }) + " s";
    }
    function timeSeconds(text) {
      const match = /^(\\d+(?:[.,]\\d+)?)\\s*(s|sec|seg|m|min|h)?\\.?$/i.exec(text.trim());
      if (!match) return null;
      const unit = (match[2] || "s").toLowerCase();
      return Number(match[1].replace(",", ".")) * (unit === "h" ? 3600 : unit.startsWith("m") ? 60 : 1);
    }
    function timeField(key, label, least, most, note) {
      const scale = key.endsWith("_MS") ? 1000 : 1;
      const factory = defaults[key];
      return field(key, label, timeText(Number(factory) / scale), {
        time: true, note,
        show: (value) => !value || value === factory ? "" : timeText(Number(value) / scale),
        parse: (text) => {
          if (!text.trim()) return factory;
          const seconds = timeSeconds(text);
          return seconds === null || seconds < least || seconds > most ? null : String(Math.round(seconds * scale));
        },
        wrong: tr("Escribe un tiempo de {least} a {most}, por ejemplo 30 s o 15 min.", { least: timeText(least), most: timeText(most) })
      });
    }

    // ---- Saving ----
    // One change after another; what is waiting its turn stays on screen over what the agent answers.
    const waiting = [];
    let turn = Promise.resolve();
    function save(changes, options) {
      const before = Object.fromEntries(Object.keys(changes).map((key) => [key, config[key]]));
      const entry = { changes };
      waiting.push(entry);
      config = { ...config, ...changes };
      render();
      turn = turn.then(async () => {
        const result = await api.save(changes);
        waiting.splice(waiting.indexOf(entry), 1);
        if (!result.ok) {
          const key = result.key && result.key in changes ? result.key : Object.keys(changes)[0];
          for (const name of Object.keys(changes)) {
            if (config[name] === changes[name]) config[name] = before[name];
          }
          // Another server needs a code of its own: the pairing opens, with the address as typed.
          if (key === "SERVER_URL" && pairing?.paired) panel = { kind: "pair", code: "" };
          if (byId(key) instanceof HTMLInputElement) {
            errors[key] = readable(result.message);
            render();
          } else {
            render();
            say(readable(result.message) || tr("No se pudo guardar la configuración."), "error");
          }
          return false;
        }
        for (const key of Object.keys(changes)) {
          delete typed[key];
          delete errors[key];
        }
        config = Object.assign({}, result.config, ...waiting.map((item) => item.changes));
        render();
        const message = options?.done || tr("Guardado.");
        const undo = options?.undo ? [tr("Deshacer"), () => void save(before)] : null;
        if (result.effect === "later") watchRestart();
        else say(result.effect === "restart" ? message + " " + tr("El Companion se reinicia un momento.") : message, "ok", undo);
        if (result.effect === "restart") void refreshPairing();
        return true;
      });
      return turn;
    }

    let noticeTimer = null;
    function say(text, kind, action) {
      clearTimeout(noticeTimer);
      const notice = byId("notice");
      notice.hidden = !text;
      notice.className = kind === "error" ? "is-error" : kind === "info" ? "is-info" : "";
      byId("noticeText").textContent = text || "";
      const act = byId("noticeAction");
      act.hidden = !action;
      act.textContent = action ? action[0] : "";
      act.onclick = action ? () => { say(""); action[1](); } : null;
      // What is running and what failed stay; the rest leaves by itself.
      if (text && kind === "ok") noticeTimer = setTimeout(() => (pendingRestart ? sayPending() : say("")), action ? 9000 : 3000);
    }
    const sayPending = () => say(tr("Guardado. Se aplica cuando el Companion termine lo que está haciendo."), "info", [tr("Aplicar ahora"), () => {
      pendingRestart = false;
      say(tr("El Companion se reinicia un momento."), "ok");
      void api.restartNow().catch((error) => say(error.message, "error"));
    }]);
    async function watchRestart() {
      sayPending();
      if (pendingRestart) return;
      pendingRestart = true;
      while (pendingRestart) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        if (pendingRestart && !(await api.restartPending().catch(() => true))) {
          pendingRestart = false;
          say(tr("Guardado."), "ok");
          void refreshPairing();
        }
      }
    }

    // ---- Drives and folders ----
    const trimRoot = (value) => String(value).replace(/[\\\\/]+$/, "").toLowerCase();
    const sameRoot = (a, b) => trimRoot(a) === trimRoot(b);
    const isDriveRoot = (value) => /^[A-Za-z]:[\\\\/]?$/.test(String(value).trim());
    const ignoredIds = () => String(config.COMPANION_DISABLED_DISK_IDS || "").split(",").map((item) => item.trim()).filter(Boolean);
    function targets() {
      try {
        const parsed = JSON.parse(config.COMPANION_MONITORED_TARGETS || "[]");
        return (Array.isArray(parsed) ? parsed : []).filter((target) => target && target.id && target.name && target.path)
          .map((target) => ({ id: String(target.id), name: String(target.name), path: String(target.path), enabled: target.enabled !== false }));
      } catch {
        return [];
      }
    }
    const saveTargets = (next, options) => save({ COMPANION_MONITORED_TARGETS: JSON.stringify(next) }, options);
    // A route saved by older builds for a whole drive, still scanning whatever drive has that letter.
    const letterTargetAt = (root) => targets().find((target) => target.enabled && isDriveRoot(target.path) && sameRoot(target.path, root));
    const rawDrives = () => drives.filter((drive) => !drive.diskId && !letterTargetAt(drive.root));

    // Base 1024, like the Windows Explorer, so the size reads the same as there.
    function bytesText(bytes) {
      const units = ["B", "KB", "MB", "GB", "TB"];
      let value = Number(bytes) || 0;
      let unit = 0;
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
      }
      return value.toLocaleString(locale, { maximumFractionDigits: value < 10 ? 1 : 0 }) + " " + units[unit];
    }
    const spaceText = (drive) => tr("{free} libres de {total}", { free: bytesText(drive.freeBytes), total: bytesText(drive.totalBytes) });
    function space(drive) {
      if (!drive?.totalBytes) return [];
      const used = Math.max(0, Math.min(100, 100 - (drive.freeBytes / drive.totalBytes) * 100));
      const bar = el("i", {});
      bar.style.width = used + "%";
      return [el("span", { class: "use", "aria-hidden": "true" }, bar), el("span", {}, spaceText(drive))];
    }

    function driveRow({ id, letter, name, where, off, warning, title, controls, open }) {
      return el("div", { class: "drive" + (off ? " is-off" : "") + (controls.length > 1 ? " has-actions" : ""), "data-drive": id },
        el("span", { class: "letter", "data-no-i18n": true }, letter || icon("folder")),
        el("div", {}, el("b", { "data-no-i18n": true, title: name }, name), el("span", { class: "sub where" }, where), warning ? el("span", { class: "sub is-warn", title }, warning) : null),
        el("div", { class: "end" }, controls), open);
    }

    function driveRows() {
      const ignored = new Set(ignoredIds());
      const rows = [];
      for (const drive of drives.filter((item) => item.diskId)) {
        const off = ignored.has(drive.diskId);
        rows.push(driveRow({
          id: drive.diskId, letter: drive.root.slice(0, 2), name: drive.diskName || drive.root, off,
          where: [...space(drive), off ? el("span", {}, tr("en pausa")) : null],
          controls: [toggle("follow-" + drive.diskId, tr("Revisar {name}", { name: drive.diskName || drive.root }), !off, () => {
            const next = off ? ignoredIds().filter((item) => item !== drive.diskId) : [...ignoredIds(), drive.diskId];
            void save({ COMPANION_DISABLED_DISK_IDS: next.join(",") }, { done: off ? tr("«{name}» se revisa otra vez.", { name: drive.diskName || drive.root }) : tr("«{name}» en pausa.", { name: drive.diskName || drive.root }) });
          })]
        }));
      }
      const byHand = targets();
      for (const target of [...byHand.filter((item) => isDriveRoot(item.path)), ...byHand.filter((item) => !isDriveRoot(item.path))]) {
        const whole = isDriveRoot(target.path);
        const connected = whole ? drives.find((drive) => sameRoot(drive.root, target.path)) : null;
        const pinning = panel?.kind === "pin" && panel.targetId === target.id;
        rows.push(driveRow({
          id: target.id, letter: whole ? target.path.slice(0, 2).toUpperCase() : null, name: target.name, off: !target.enabled,
          where: [
            ...(whole ? (target.enabled && connected ? space(connected) : [el("span", {}, target.enabled ? tr("sin conectar") : "")]) : [el("span", { "data-no-i18n": true, title: target.path }, target.path)]),
            target.enabled ? null : el("span", {}, tr("en pausa"))
          ],
          warning: whole ? tr("Sigue la letra, no el disco") : null,
          title: target.enabled
            ? tr("Windows puede darle esta letra a otro disco y el Companion lo tomaría por este. Fija su identidad.")
            : tr("La unidad que hoy tiene esa letra ya tiene su marcador. Fija la identidad cuando conectes el disco original."),
          controls: [
            whole ? button("pin-" + target.id, tr("Fijar identidad…"), () => openPin(target), "", { disabled: pinning || working }) : null,
            button("remove-" + target.id, icon("cross"), () => {
              if (panel?.targetId === target.id) panel = null;
              void saveTargets(targets().filter((item) => item.id !== target.id), { done: tr("«{name}» ya no se revisa. Sus archivos y su catálogo no cambian.", { name: target.name }), undo: true });
            }, "icon", { "aria-label": tr("Quitar {name}", { name: target.name }), title: tr("Quitar de la lista"), disabled: working }),
            toggle("follow-" + target.id, tr("Revisar {name}", { name: target.name }), target.enabled, () => {
              void saveTargets(targets().map((item) => item.id === target.id ? { ...item, enabled: !item.enabled } : item), {
                done: target.enabled ? tr("«{name}» en pausa.", { name: target.name }) : tr("«{name}» se revisa otra vez.", { name: target.name })
              });
            })
          ].filter(Boolean),
          open: pinning ? pinPanel(target) : null
        }));
      }
      // Drives without a marker: in the list while they are few, folded when they are many.
      const raw = rawDrives();
      const folded = raw.length > 2 && !showRaw && panel?.kind !== "add";
      if (raw.length > 2) {
        rows.push(el("button", { type: "button", id: "rawDrives", class: "fold", "aria-expanded": String(!folded), onclick: () => { showRaw = folded; if (!folded) panel = null; render(); } },
          icon("next"), tr("{count} unidades conectadas sin añadir", { count: raw.length })));
      }
      for (const drive of folded ? [] : raw) {
        const open = panel?.kind === "add" && sameRoot(panel.root, drive.root);
        rows.push(driveRow({
          id: drive.root, letter: drive.root.slice(0, 2), name: tr("Unidad {root}", { root: drive.root.slice(0, 2) }), off: true,
          where: [...space(drive), el("span", {}, tr("sin añadir"))],
          controls: [button("add-" + drive.root.slice(0, 1), tr("Añadir…"), () => openAdd(drive.root), "", { disabled: open || working })],
          open: open ? addPanel(drive) : null
        }));
      }
      return rows;
    }

    function openAdd(root) {
      panel = { kind: "add", root, name: "" };
      say("");
      render();
      byId("driveName")?.focus();
    }
    function openPin(target) {
      const candidates = drives.filter((drive) => !drive.diskId);
      const preferred = candidates.find((drive) => sameRoot(drive.root, target.path)) || candidates[0];
      panel = { kind: "pin", targetId: target.id, root: preferred ? preferred.root : "", result: null, name: target.name };
      say("");
      render();
    }
    const closePanel = () => { panel = null; say(""); render(); };
    const cancel = () => button("cancelPanel", tr("Cancelar"), closePanel, "quiet", { disabled: working });
    const nameInput = (onenter) => el("input", {
      id: "driveName", type: "text", maxlength: "80", value: panel.name, placeholder: tr("Ej.: WD 6TB Video 01"), "aria-label": tr("Nombre del disco"), disabled: working,
      oninput: (event) => { panel.name = event.target.value; },
      onkeydown: (event) => { if (event.key === "Enter") onenter(); }
    });

    async function work(running, action) {
      working = true;
      say(running, "info");
      render();
      try {
        const result = await turn.then(action);
        if (!result.ok) say(readable(result.message), "error");
        return result;
      } catch (error) {
        say(error?.message || tr("No se pudo completar la acción."), "error");
        return { ok: false };
      } finally {
        working = false;
        render();
      }
    }
    // A drive got its marker: the list and the settings may have changed with it.
    async function markerDone(result) {
      if (!result.ok) return;
      panel = null;
      const message = tr("{root} ahora es el disco VideoCAT «{name}». Se reconoce aunque cambie la letra.", { root: result.root, name: result.diskName });
      say(result.pausedTargetIds.length > 0 ? message + " " + tr("La ruta por letra que apuntaba ahí quedó en pausa.") : message, "info");
      config = await api.load();
      await refreshDrives();
      render();
    }
    function addDrive(root) {
      const name = panel.name.trim();
      if (!name) {
        say(tr("Escribe un nombre para el disco."), "error");
        byId("driveName")?.focus();
        return;
      }
      void work(tr("Creando el marcador en {root}...", { root }), () => api.convertDrive({ root, name })).then(markerDone);
    }
    function addPanel(drive) {
      const add = () => addDrive(drive.root);
      return el("div", { class: "panel" },
        el("p", {}, tr("Se crea el archivo .videocat-disk.json en {root} para reconocer este disco aunque Windows le cambie la letra.", { root: drive.root })),
        el("div", { class: "line" }, nameInput(add), cancel(), button("addDrive", tr("Añadir disco"), add, "go", { disabled: working })));
    }

    function verdictText(target, result) {
      const check = result.check;
      const values = { matched: check.matched, checked: check.checked, total: check.totalFiles.toLocaleString(locale), root: result.root, name: target.name };
      if (check.verdict === "empty") return tr("El catálogo todavía no tiene archivos de este disco. Puedes fijar su identidad sin riesgo.");
      if (check.verdict === "match") return tr("{matched} de {checked} archivos de una muestra del catálogo ({total} en total) están en {root}, con el mismo tamaño. Es el mismo disco.", values);
      if (check.verdict === "mixed") {
        return tr("Solo {matched} de {checked} archivos de una muestra del catálogo están en {root}. El catálogo mezcla archivos de otra unidad que tuvo la misma letra. Si esta es la unidad original, fija su identidad; si no, créale un disco nuevo.", values);
      }
      return tr("Solo {matched} de {checked} archivos de una muestra del catálogo están en {root}: esta unidad no es el disco de ese catálogo. Créale un disco nuevo; el catálogo de «{name}» espera a su unidad original.", values);
    }
    function pinPanel(target) {
      const candidates = drives.filter((drive) => !drive.diskId);
      if (candidates.length === 0) {
        return el("div", { class: "panel" },
          el("p", {}, tr("No hay unidades sin marcador conectadas. Conecta el disco de «{name}» y aparecerá aquí.", { name: target.name })),
          el("div", { class: "line" }, cancel()));
      }
      if (!candidates.some((drive) => sameRoot(drive.root, panel.root))) {
        panel.root = candidates[0].root;
        panel.result = null;
      }
      const result = panel.result;
      const select = el("select", { id: "driveChoice", "aria-label": tr("Unidad"), disabled: working, onchange: (event) => { panel.root = event.target.value; panel.result = null; render(); } },
        candidates.map((drive) => el("option", { value: drive.root, selected: sameRoot(drive.root, panel.root) }, drive.root + (drive.totalBytes ? " · " + spaceText(drive) : ""))));
      const check = () => void work(tr("Comparando {root} con el catálogo de «{name}»...", { root: panel.root, name: target.name }), () => api.checkIdentity(target.id, panel.root)).then((answer) => {
        if (!answer.ok || panel?.kind !== "pin") return;
        say("");
        panel.result = answer;
        panel.name = answer.check.verdict === "mismatch" ? "" : answer.diskName || target.name;
        render();
      });
      const lines = [
        el("p", {}, tr("¿En qué unidad está hoy el disco «{name}»? La letra pudo cambiar. Se compara una muestra de su catálogo con los archivos de la unidad.", { name: target.name })),
        el("div", { class: "line" }, select, result ? null : cancel(), button("checkDrive", tr("Comprobar"), check, result ? "" : "go", { disabled: working }))
      ];
      if (result) {
        const verdict = result.check.verdict;
        const same = verdict === "match" || verdict === "empty";
        const pin = (acceptMixed) => {
          const name = panel.name.trim();
          if (!name) return say(tr("Escribe un nombre para el disco."), "error");
          void work(tr("Fijando la identidad de {root}...", { root: panel.root }), () => api.pinIdentity({ targetId: target.id, root: panel.root, name, acceptMixed })).then(markerDone);
        };
        const create = () => addDrive(result.root);
        lines.push(
          el("p", { id: "verdict", class: same ? "is-ok" : "is-warn" }, verdictText(target, result)),
          nameInput(() => (same ? pin(false) : create())),
          el("div", { class: "line" }, cancel(), same
            ? button("pinDrive", tr("Fijar identidad"), () => pin(false), "go", { disabled: working })
            : [
                verdict === "mixed" ? button("pinMixed", tr("Es la original: fijar identidad"), () => pin(true), "", { disabled: working }) : null,
                button("createDrive", tr("Crear disco nuevo"), create, verdict === "mixed" ? "" : "go", { disabled: working })
              ]));
      }
      return el("div", { class: "panel" }, lines);
    }

    async function pickFolder(title) {
      try {
        return await api.chooseFolder(title);
      } catch (error) {
        say(error?.message || tr("No se pudo abrir el selector de carpetas."), "error");
        return null;
      }
    }
    async function addFolder() {
      const folder = await pickFolder(tr("Elige la carpeta que quieres añadir"));
      if (!folder) return;
      if (isDriveRoot(folder)) {
        await refreshDrives();
        const raw = rawDrives().find((drive) => sameRoot(drive.root, folder));
        if (raw) openAdd(raw.root);
        else say(tr("Esa unidad ya está en la lista."), "info");
        return;
      }
      if (targets().some((target) => sameRoot(target.path, folder))) {
        say(tr("Esa carpeta ya está en la lista."), "info");
        return;
      }
      const name = folder.split(/[\\\\/]/).filter(Boolean).pop() || folder;
      void saveTargets([...targets(), { id: newId(), name, path: folder, enabled: true }], { done: tr("Carpeta «{name}» añadida.", { name }) });
    }
    // Outside a secure context crypto.randomUUID is missing; getRandomValues is always available
    // and gives a proper v4 UUID for the folder's identity.
    function newId() {
      if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
    }

    function healthRow() {
      const label = tr("Salud de los discos");
      if (!health) return row(label, [], { note: tr("Consultando…") });
      // A disabled control says why.
      const blocked = !health.supported || (!health.installed && !health.administrator);
      const note = !health.supported
        ? tr("Solo disponible en Windows.")
        : health.installed
          ? health.lastCheckedAt
            ? tr("Última revisión: {date}. Se repite cada 6 horas.", { date: new Date(health.lastCheckedAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) })
            : tr("Activa. Todavía sin revisiones.")
          : blocked
            ? tr("Tu usuario de Windows no es administrador: hace falta una cuenta que pueda serlo.")
            : tr("Avisa de sectores dañados, errores y temperatura. Windows te pedirá permiso.");
      const switchHealth = () => void work(health.installed ? tr("Desactivando: acepta el permiso de Windows…") : tr("Activando: acepta el permiso de Windows…"),
        () => (health.installed ? api.disableHealth() : api.enableHealth())).then(healthDone);
      return row(label, [
        health.installed ? button("healthCheck", tr("Revisar ahora"), () => void work(tr("Consultando…"), () => api.checkHealth()).then(healthDone), "", { disabled: working }) : null,
        toggle("healthToggle", label, health.installed, switchHealth, { disabled: blocked || working })
      ], { note });
    }
    async function healthDone(result) {
      if (result.ok) say(result.message, "ok");
      await refreshHealth();
    }

    // ---- The tabs ----
    const host = (url) => { try { return new URL(url).host; } catch { return url; } };
    const folderRow = (key, label, title, empty, extra) => row(label, [
      config[key] ? button("clear-" + key, extra.clear, () => void save({ [key]: "" }, { done: extra.cleared, undo: true }), "quiet") : null,
      button("pick-" + key, config[key] ? tr("Cambiar…") : tr("Elegir…"), () => void pickFolder(title).then((folder) => { if (folder) void save({ [key]: folder }); }))
    ], { key, note: config[key] ? config[key] + (extra.note || "") : empty });

    const views = {
      disks: () => [
        ...driveRows(),
        row(el("span", { class: "sub" }, drivesKnown && drives.length === 0 && targets().length === 0 ? tr("Conecta un disco y aparecerá aquí.") : tr("Los discos conectados aparecen solos en esta lista.")),
          button("addFolder", tr("Añadir carpeta…"), () => void addFolder(), "", { disabled: working })),
        gap(),
        healthRow()
      ],
      connection: () => [
        field("SERVER_URL", tr("Servidor"), "http://192.168.1.x:8081"),
        field("WEB_URL", tr("Página web"), tr("La misma del servidor")),
        field("COMPANION_NAME", tr("Nombre de este equipo"), tr("Opcional")),
        gap(),
        pairingRow(),
        row(tr("Token del navegador"), [
          button("newToken", tr("Generar otro"), () => void save({ COMPANION_TOKEN: "" }, { done: tr("Token nuevo. Pégalo otra vez en cada navegador.") }), "quiet"),
          button("showToken", showToken ? tr("Ocultar") : tr("Mostrar"), () => { showToken = !showToken; render(); }),
          button("copyToken", tr("Copiar"), () => void turn.then(() => api.copyToken()).then(
            (copied) => (copied ? say(tr("Token copiado. Pégalo en VideoCAT › Perfil › Companion local."), "ok") : say(tr("No se pudo copiar el token."), "error")),
            (error) => say(error.message, "error")))
        ], { key: "COMPANION_TOKEN", note: showToken ? el("span", { class: "token", id: "token", "data-no-i18n": true }, config.COMPANION_TOKEN) : tr("Pégalo en VideoCAT › Perfil › Companion local, en cada navegador de esta PC.") })
      ],
      general: () => [
        choice("COMPANION_LANGUAGE", tr("Idioma"), [["auto", tr("Automático")], ["es", "Español", true], ["en", "English", true]]),
        choice("TRAY_CLICK_ACTION", tr("Clic en el ícono"), [["open", "VideoCAT", true], ["activity", tr("Actividad")], ["settings", tr("Ajustes")]]),
        choice("COMPANION_OPEN_AT_LOGIN", tr("Iniciar con Windows"), [["true", tr("Sí")], ["false", tr("No")]], tr("Al iniciar sesión queda listo junto al reloj, sin abrir ventanas.")),
        gap(),
        folderRow("COMPANION_DOWNLOAD_DIR", tr("Carpeta de descargas"), tr("Elige la carpeta de descargas"), tr("Sin carpeta: las descargas esperan hasta que elijas una."), { clear: tr("Quitar"), cleared: tr("Sin carpeta de descargas: esperan hasta que elijas otra.") }),
        folderRow("COMPANION_STAGING_DIR", tr("Carpeta temporal de traslados"), tr("Elige la carpeta temporal de traslados"), tr("Traslados desactivados. Elige dónde esperan los archivos hasta conectar el otro disco."), { clear: tr("Desactivar"), cleared: tr("Traslados desactivados."), note: " · " + tr("deja libre el 5 %") }),
        choice("COMPANION_AUTO_DELETE_MARKED", tr("Borrar los marcados"), [["true", tr("Automático")], ["false", tr("Solo a pedido")]]),
        choice("COMPANION_REMOTE_REMUX_ENABLED", tr("Remux MP4 temporal"), [["true", tr("Sí")], ["false", tr("No")]], tr("Para reproducir a distancia. Solo H.264/AAC.")),
        gap(),
        row(tr("Versión {version}", { version: ${JSON.stringify(version)} }), update?.installed ? button("checkUpdates", tr("Buscar ahora"), () => void checkUpdates(), "", { disabled: working }) : [], { note: updateText() })
      ],
      advanced: () => [
        field("COMPANION_PORT", tr("Puerto local"), defaultPort, { show: (value) => (value === defaultPort ? "" : value), parse: (text) => text.trim() || defaultPort }),
        field("COMPANION_ALLOWED_ORIGINS", tr("Orígenes permitidos"), "https://cat.example.com, …"),
        field("AGENT_TOKEN", tr("Token compartido"), tr("Solo para clientes antiguos"), { type: "password" }),
        gap(),
        field("FFMPEG_PATH", "FFmpeg", tr("El que trae el Companion")),
        field("FFPROBE_PATH", "FFprobe", tr("El que trae el Companion")),
        field("AGENT_STATE_DIR", tr("Carpeta de estado"), tr("Automática")),
        gap(),
        timeField("COMPANION_FILE_TIMEOUT_SECONDS", tr("Tiempo máximo por archivo"), 30, 3600, tr("Si un disco dañado no responde, sigue con el próximo.")),
        el("button", { type: "button", id: "times", class: "fold", "aria-expanded": String(showTimes), onclick: () => { showTimes = !showTimes; render(); } }, icon("next"), tr("Cada cuánto revisa"), el("span", {}, timesText())),
        showTimes ? el("div", { class: "times" }, periods.map(([key, label, least]) => timeField(key, label, least, 86400))) : null,
        gap(),
        resetRow()
      ]
    };

    function timesText() {
      const count = periods.filter(([key]) => config[key] !== defaults[key]).length;
      return count === 0 ? tr("Valores de fábrica") : count === 1 ? tr("1 cambiado") : tr("{count} cambiados", { count });
    }
    function resetRow() {
      const changed = Object.keys(defaults).filter((key) => config[key] !== defaults[key]);
      const reset = () => {
        for (const key of Object.keys(defaults)) {
          delete typed[key];
          delete errors[key];
        }
        void save(Object.fromEntries(changed.map((key) => [key, defaults[key]])), { done: tr("Valores de fábrica restablecidos."), undo: true });
      };
      return row(tr("Restablecer"), button("reset", tr("Valores de fábrica"), reset, "", { disabled: changed.length === 0 }), {
        note: changed.length === 0 ? tr("General y Avanzado ya tienen sus valores de fábrica.") : tr("General y Avanzado. No toca la conexión, las carpetas ni los discos.")
      });
    }

    function pairingRow() {
      if (pairing?.paired && panel?.kind !== "pair") {
        return row(tr("Emparejamiento"), button("pairAgain", tr("Usar otro código…"), () => { panel = { kind: "pair", code: "" }; render(); byId("pairCode")?.focus(); }), { note: tr("Emparejado con {server}", { server: host(pairing.serverUrl) }) });
      }
      const pair = () => {
        const code = (panel?.code || "").trim();
        if (!code) {
          say(tr("Ingresa el código generado desde Administración."), "error");
          byId("pairCode")?.focus();
          return;
        }
        const server = ("SERVER_URL" in typed ? typed.SERVER_URL : config.SERVER_URL || "").trim();
        void work(tr("Emparejando con el servidor..."), () => api.pair(code, { SERVER_URL: server })).then(async (result) => {
          if (!result.ok) return;
          panel = null;
          delete typed.SERVER_URL;
          delete errors.SERVER_URL;
          say(tr("Equipo emparejado."), "ok");
          config = await api.load();
          await refreshPairing();
        });
      };
      const typeCode = (event) => { panel = { kind: "pair", code: event.target.value }; };
      return el("div", { class: "row" },
        el("div", {}, tr("Emparejamiento"), sub(pairing && !pairing.encryptionAvailable
          ? tr("El cifrado seguro de Windows no está disponible en esta sesión.")
          : tr("Genera un código en VideoCAT › Administración › Companions. Solo se usa una vez."))),
        el("div", { class: "panel" }, el("div", { class: "line" },
          el("input", { id: "pairCode", type: "text", class: "code", maxlength: "11", placeholder: "ABCDE-23456", autocomplete: "one-time-code", "aria-label": tr("Código de emparejamiento"), value: panel?.kind === "pair" ? panel.code : "", disabled: working, oninput: typeCode, onkeydown: (event) => { if (event.key === "Enter") pair(); } }),
          pairing?.paired ? cancel() : null,
          button("pair", tr("Emparejar"), pair, "go", { disabled: working }))));
    }

    function updateText() {
      if (updateNote) return updateNote;
      if (!update) return tr("Consultando…");
      if (update.readyVersion) return tr("La versión v{version} está lista. Se instala al reiniciar el Companion.", { version: update.readyVersion });
      return update.installed ? tr("Busca versiones nuevas sola y avisa cuando hay una.") : tr("Esta copia no se actualiza sola. Instala el Companion con Setup.exe desde GitHub para recibir actualizaciones automáticas.");
    }
    function setUpdate(status) {
      if (!status) return;
      update = status;
      updateNote = status.message || "";
      render();
    }
    async function checkUpdates() {
      working = true;
      updateNote = tr("Buscando actualizaciones…");
      render();
      try {
        setUpdate(await api.checkForUpdates());
      } catch (error) {
        updateNote = error.message;
      } finally {
        working = false;
        render();
      }
    }

    // ---- Drawing ----
    const tabs = [["disks", tr("Discos")], ["connection", tr("Conexión")], ["general", tr("General")], ["advanced", tr("Avanzado")]];
    const tabKey = "videocat-companion-settings-page";
    let tab = "disks";
    try { tab = localStorage.getItem(tabKey) || tab; } catch {}
    if (!(tab in views)) tab = "disks";
    for (const [name, label] of tabs) {
      byId("tabs").append(el("button", {
        type: "button", role: "tab", id: "tab-" + name, "aria-controls": "page", onclick: () => showTab(name),
        onkeydown: (event) => {
          const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
          if (!step) return;
          event.preventDefault();
          const next = tabs[(tabs.findIndex(([item]) => item === name) + step + tabs.length) % tabs.length][0];
          showTab(next);
          byId("tab-" + next).focus();
        }
      }, label, el("small", { id: "count-" + name, hidden: true }), el("i", { id: "flag-" + name, hidden: true })));
    }
    function showTab(name) {
      tab = name;
      panel = null;
      try { localStorage.setItem(tabKey, name); } catch {}
      render();
      page.scrollTop = 0;
      if (name === "disks") void refreshDrives();
    }

    let drawing = false;
    function render() {
      if (!config || drawing) return;
      const focused = document.activeElement?.id;
      const caret = document.activeElement instanceof HTMLInputElement ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
      const scroll = page.scrollTop;
      // Taking a focused field out of the page makes it report its change: not in the middle of a draw.
      drawing = true;
      try {
        page.replaceChildren(...views[tab]().filter(Boolean));
      } finally {
        drawing = false;
      }
      page.scrollTop = scroll;
      page.setAttribute("aria-labelledby", "tab-" + tab);
      if (focused && byId(focused) && document.activeElement?.id !== focused) {
        byId(focused).focus({ preventScroll: true });
        if (caret && byId(focused) instanceof HTMLInputElement) byId(focused).setSelectionRange(caret[0], caret[1]);
      }
      for (const [name] of tabs) {
        byId("tab-" + name).setAttribute("aria-selected", String(name === tab));
        byId("tab-" + name).tabIndex = name === tab ? 0 : -1;
      }
      const ignored = new Set(ignoredIds());
      const followed = targets().filter((target) => target.enabled).length + drives.filter((drive) => drive.diskId && !ignored.has(drive.diskId)).length;
      byId("count-disks").hidden = followed === 0;
      byId("count-disks").textContent = String(followed);
      const incomplete = !config.SERVER_URL || (pairing && !pairing.paired && !config.AGENT_TOKEN);
      byId("flag-connection").hidden = !incomplete;
      byId("flag-connection").title = tr("Falta completar la conexión");
      byId("stateDot").className = "dot" + (pairing?.paired ? " ok" : "");
      byId("stateText").textContent = !pairing ? "" : pairing.paired ? tr("Emparejado con {server}", { server: host(pairing.serverUrl) }) : config.AGENT_TOKEN ? tr("Con token compartido") : tr("Sin emparejar");
      byId("updateButton").hidden = !update?.readyVersion;
      byId("state").hidden = Boolean(update?.readyVersion) || !pairing;
      byId("updateButton").textContent = update?.readyVersion ? tr("Actualizar a v{version}", { version: update.readyVersion }) : "";
    }

    async function refreshPairing() {
      pairing = await api.pairingStatus().catch(() => pairing);
      render();
    }
    async function refreshHealth() {
      health = await api.healthStatus().catch(() => null) || { supported: false, installed: false, administrator: false, lastCheckedAt: null };
      render();
    }
    let drivesSeen = "";
    async function refreshDrives() {
      const found = await api.listDrives().catch(() => null);
      if (!found) return;
      const seen = JSON.stringify(found);
      if (drivesKnown && seen === drivesSeen) return;
      drives = found;
      drivesSeen = seen;
      drivesKnown = true;
      render();
    }

    async function start() {
      if (!api) {
        say(tr("No se pudo cargar la configuración. Cierra y abre de nuevo el Companion."), "error");
        return;
      }
      try {
        config = await api.load();
      } catch (error) {
        say(error?.message || tr("No se pudo cargar la configuración."), "error");
        return;
      }
      if (!config.SERVER_URL) tab = "connection";
      render();
      void refreshPairing();
      void refreshHealth();
      void refreshDrives();
      api.updateStatus().then(setUpdate).catch(() => undefined);
      api.onUpdateReady(setUpdate);
      // Drives show up and leave by themselves while the list is on screen.
      setInterval(() => {
        if (tab === "disks" && !document.hidden && !working) void refreshDrives();
      }, 5000);
    }
    byId("updateButton").addEventListener("click", () => api.installUpdate());
    // Closing the window with a field still being typed saves it too.
    addEventListener("pagehide", () => {
      const last = Object.assign({}, ...[...page.querySelectorAll("input")].map((input) => input.pending?.() || {}));
      if (Object.keys(last).length > 0) api.saveLast?.(last);
    });
    void start();
  }
  </script>
</body>
</html>`;
}
