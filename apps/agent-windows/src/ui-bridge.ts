import { translateTray, type TrayLanguage } from "./tray-i18n.js";
import type { CompanionPage } from "./shell-link.js";

// What the windows' pages use as window.videocatConfig and window.videocatLog: calls to the agent
// that serves them (ui-server.ts). Some settings restart the agent, so every call first
// waits for one that answers, and after a save for a new one; the page stays open meanwhile.
export function uiBridgeScript(page: CompanionPage, language: TrayLanguage): string {
  const unreachable = translateTray("El Companion no responde: reinícialo desde el menú de la bandeja.", language);
  return `<script>
(() => {
  const unreachable = ${JSON.stringify(unreachable)};
  const page = ${JSON.stringify(page)};
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let instance = null;
  let restartingFrom = null;

  async function ready() {
    const deadline = Date.now() + 25000;
    for (;;) {
      try {
        const response = await fetch("/ui/api/ping", { cache: "no-store" });
        const current = response.ok ? (await response.json()).value : null;
        if (current && current !== restartingFrom) {
          instance = current;
          restartingFrom = null;
          return;
        }
      } catch {}
      if (Date.now() > deadline) throw new Error(unreachable);
      await pause(300);
    }
  }

  async function send(method, route, body) {
    let response;
    try {
      response = await fetch("/ui/api/" + route, {
        method,
        cache: "no-store",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      throw new Error(unreachable);
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.message || unreachable);
    if (result.restarting) restartingFrom = instance;
    return result.value;
  }

  const call = async (method, route, body) => {
    await ready();
    return send(method, route, body);
  };
  // Actions answer { ok, message }: a failure is shown like any other answer.
  const action = (method, route, body) => call(method, route, body).catch((error) => ({ ok: false, message: error.message }));

  // The agent's events: opened again by hand when it restarts, from the last entry shown.
  function listen(query, handlers) {
    const source = new EventSource("/ui/api/events" + query());
    for (const [name, handler] of Object.entries(handlers)) source.addEventListener(name, (event) => handler(JSON.parse(event.data)));
    source.onerror = () => {
      source.close();
      setTimeout(() => listen(query, handlers), 1000);
    };
  }

  const close = () => void send("POST", "window/close", { page }).catch(() => window.close());

  if (page === "settings") {
    window.videocatConfig = {
      load: () => call("GET", "config"),
      // Only what changed; the answer carries every setting and when it takes effect.
      save: (values) => action("PATCH", "config", { values }),
      // While the window closes: the request outlives the page.
      saveLast: (values) => void fetch("/ui/api/config", { method: "PATCH", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }) }).catch(() => undefined),
      restartPending: () => call("GET", "config/pending"),
      restartNow: () => call("POST", "config/restart"),
      pair: (code, values) => action("POST", "pair", { code, values }),
      pairingStatus: () => call("GET", "pairing"),
      chooseFolder: (title) => call("POST", "choose-folder", { title }),
      copyToken: () => call("POST", "copy-token"),
      listDrives: () => call("GET", "drives"),
      convertDrive: (input) => action("POST", "drives/convert", input),
      checkIdentity: (targetId, root) => action("POST", "drives/check-identity", { targetId, root }),
      pinIdentity: (input) => action("POST", "drives/pin-identity", input),
      healthStatus: () => call("GET", "health"),
      enableHealth: () => action("POST", "health/enable"),
      disableHealth: () => action("POST", "health/disable"),
      checkHealth: () => action("POST", "health/check"),
      updateStatus: () => call("GET", "update"),
      checkForUpdates: () => call("POST", "update/check"),
      installUpdate: () => void call("POST", "update/install").catch(() => undefined),
      onUpdateReady: (handler) => listen(() => "", { update: handler }),
      close
    };
  } else {
    let lastId = 0;
    const handlers = { entry: () => undefined, cleared: () => undefined };
    const show = (entries) => {
      for (const entry of entries) {
        if (entry.id <= lastId) continue;
        lastId = entry.id;
        handlers.entry(entry);
      }
    };
    window.videocatLog = {
      load: async () => {
        const entries = await call("GET", "activity");
        lastId = entries.length > 0 ? entries[entries.length - 1].id : 0;
        listen(() => "?after=" + lastId, { entries: show, cleared: () => handlers.cleared() });
        return entries;
      },
      times: () => call("GET", "times"),
      onEntry: (handler) => { handlers.entry = handler; },
      onCleared: (handler) => { handlers.cleared = handler; },
      clear: () => void call("POST", "activity/clear").catch(() => undefined),
      close
    };
  }
})();
</script>`;
}
