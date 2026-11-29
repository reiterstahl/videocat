import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ExternalLink, Sparkles, X } from "lucide-react";
import { changelog, changelogProducts, type ChangelogProduct } from "../changelog";
import type { Language } from "../i18n";
import { webVersion } from "../lib/app-config";

export const seenVersionKey = "videocat-seen-version";

export function markChangelogSeen(): void {
  try {
    localStorage.setItem(seenVersionKey, webVersion);
  } catch {
    // Private mode: the notice may show again next time.
  }
}

// The version of the Android app this page runs in, from its user agent (VideoCATAndroid/1.1.0).
function installedAppVersion(): string | null {
  if (typeof navigator === "undefined") return null;
  return navigator.userAgent.match(/VideoCATAndroid\/(\d+\.\d+\.\d+)/)?.[1] ?? null;
}

// **bold** and `code`, the only marks the changelog uses.
function richText(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part, index) => {
    if (part.startsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

type Filter = ChangelogProduct | "all";

const filters: Filter[] = ["all", "stack", "android", "companion"];
// Short, so the four fit a phone's width.
const filterLabels: Record<Filter, string> = { all: "Todo", stack: "Servidor y web", android: "Android", companion: "Companion" };

// «Novedades»: what each release of the server and web, the Android app and the Companion
// brought, newest first (changelog.ts, also CHANGELOG.md on GitHub).
export function ChangelogView({ language, locale }: { language: Language; locale: string }) {
  const [filter, setFilter] = useState<Filter>("all");
  const appVersion = useMemo(installedAppVersion, []);
  const entries = changelog.filter((entry) => filter === "all" || entry.product === filter);
  const githubUrl = `https://github.com/reiterstahl/videocat/blob/main/${language === "en" ? "CHANGELOG.md" : "CHANGELOG.es.md"}`;

  useEffect(() => markChangelogSeen(), []);

  return (
    <section className="vc-view vc-changelog" aria-label="Novedades">
      <div className="vc-changelog-head">
        <p className="vc-help">{`Lo nuevo de cada versión, de la más reciente a la más antigua. Estás usando la web ${webVersion}${appVersion ? ` y la app ${appVersion}` : ""}.`}</p>
        <a className="vc-link-button" href={githubUrl} target="_blank" rel="noreferrer">
          <ExternalLink size={14} aria-hidden="true" />
          Ver en GitHub
        </a>
      </div>
      <div className="vc-segmented vc-changelog-filters" role="group" aria-label="Mostrar">
        {filters.map((item) => (
          <button key={item} type="button" aria-pressed={filter === item} onClick={() => setFilter(item)}>
            {filterLabels[item]}
          </button>
        ))}
      </div>
      <div className="vc-changelog-list">
        {entries.map((entry) => {
          const current = (entry.product === "stack" && entry.version === webVersion) || (entry.product === "android" && entry.version === appVersion);
          return (
            <article key={`${entry.product}-${entry.version}`} className={`vc-panel vc-changelog-entry ${current ? "is-current vc-accent-bar" : ""}`}>
              <header className="vc-changelog-entry-head">
                <span className={`vc-changelog-product is-${entry.product}`}>{changelogProducts[entry.product][language]}</span>
                <strong className="vc-changelog-version">{entry.version}</strong>
                {entry.prerelease ? <span className="vc-badge is-warning">Prueba</span> : null}
                {current ? <span className="vc-badge is-success"><Sparkles size={12} aria-hidden="true" /> Tu versión</span> : null}
                <time dateTime={entry.date}>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${entry.date}T12:00:00Z`))}</time>
              </header>
              <ul>
                {entry.items.map((item, index) => <li key={index}>{richText(item[language])}</li>)}
              </ul>
            </article>
          );
        })}
      </div>
      <p className="vc-help vc-changelog-older">Las versiones anteriores a la 0.2.40 del stack están en OPERATIONS.md, en GitHub.</p>
    </section>
  );
}

// Once after each update of the web: what came with it, one tap away.
export function WhatsNewNotice({ onOpen }: { onOpen: () => void }) {
  const [visible, setVisible] = useState(() => {
    if (!changelog.some((entry) => entry.product === "stack" && entry.version === webVersion)) return false;
    try {
      return localStorage.getItem(seenVersionKey) !== webVersion;
    } catch {
      return false;
    }
  });
  if (!visible) return null;
  const close = () => {
    markChangelogSeen();
    setVisible(false);
  };
  return (
    <div className="vc-pwa-toast vc-whats-new" role="status">
      <Sparkles size={16} aria-hidden="true" />
      <span>{`VideoCAT ${webVersion}: mira lo nuevo.`}</span>
      <button className="vc-button is-primary is-small" onClick={() => { close(); onOpen(); }} type="button">Novedades</button>
      <button className="vc-icon-button is-ghost is-small" onClick={close} type="button" aria-label="Cerrar" title="Cerrar">
        <X size={15} />
      </button>
    </div>
  );
}
