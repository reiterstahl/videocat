import { useEffect, useRef } from "react";
import { api } from "../lib/api";
import { Fingerprint, KeyRound, Lock } from "lucide-react";
import { FolderBrowser, type FolderEntry } from "../components/FolderBrowser";
import { androidProtectedUnlock } from "../lib/android-app";

// «Videos privados»: every protected folder in one place, behind the fingerprint (inside the app)
// or the PIN. Choosing one opens its videos in the catalog's Folders view.
export function PrivateView({ unlocked, onUnlock, onStatus, diskQuery, refreshKey, locale, onOpenFolder }: {
  unlocked: boolean;
  onUnlock: () => void;
  // What the server says on the way in: already open (a PIN or fingerprint earlier) or not.
  onStatus: (unlocked: boolean) => void;
  diskQuery: string;
  refreshKey: number;
  locale: string;
  onOpenFolder: (folder: FolderEntry) => void;
}) {
  const withFingerprint = androidProtectedUnlock() !== null;
  // On the way in: the server says whether they are open already; if not, it asks once (then the
  // button asks again).
  const handlers = useRef({ onUnlock, onStatus });
  handlers.current = { onUnlock, onStatus };
  useEffect(() => {
    let cancelled = false;
    api<{ unlocked: boolean }>("/api/protected-folder/status")
      .then((status) => {
        if (cancelled) return;
        handlers.current.onStatus(status.unlocked);
        if (!status.unlocked) handlers.current.onUnlock();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!unlocked) {
    return (
      <section className="vc-view vc-private" aria-label="Videos privados">
        <div className="vc-panel vc-private-locked">
          <Lock size={26} aria-hidden="true" />
          <h2>Videos privados</h2>
          <p>{withFingerprint ? "Las carpetas protegidas se abren con tu huella (o con su PIN)." : "Las carpetas protegidas se abren con su PIN."}</p>
          <button className="vc-button is-primary" onClick={onUnlock} type="button">
            {withFingerprint ? <Fingerprint size={16} aria-hidden="true" /> : <KeyRound size={16} aria-hidden="true" />}
            {withFingerprint ? "Usar mi huella" : "Escribir el PIN"}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="vc-view vc-private" aria-label="Videos privados">
      <p className="vc-help vc-private-intro"><Lock size={14} aria-hidden="true" /> Todas las carpetas protegidas de los discos elegidos. Al abrir una, sus videos se ven en el catálogo.</p>
      <FolderBrowser diskQuery={diskQuery} refreshKey={refreshKey} locale={locale} onOpen={(folder) => onOpenFolder(folder)} protectedOnly />
    </section>
  );
}
