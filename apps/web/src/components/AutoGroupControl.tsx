import { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Wand2, X } from "lucide-react";
import { formatBytes } from "@videocat/shared";
import { api } from "../lib/api";
import { formatCount } from "../lib/app-helpers";
import { transferError } from "../lib/transfers";
import { HelpHint } from "./HelpHint";
import type { AutoGroupPreview, TransferDestination } from "../types";

type AutoGroupControlProps = {
  destination: TransferDestination;
  disabled: boolean;
  onChanged: () => Promise<void> | void;
};

function folderName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

// «Agrupar automáticamente» on a starred folder: a switch, what it has done, and a confirmation
// that shows what turning it on moves right away.
export function AutoGroupControl({ destination, disabled, onChanged }: AutoGroupControlProps) {
  const [preview, setPreview] = useState<AutoGroupPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const name = folderName(destination.path);

  async function askToTurnOn() {
    setLoading(true);
    setError("");
    setMessage("");
    try {
      setPreview(await api<AutoGroupPreview>(`/api/transfers/destinations/${destination.id}/auto-group/preview`));
    } catch (reason) {
      setError(transferError(reason, "No se pudo calcular qué se agruparía."));
    } finally {
      setLoading(false);
    }
  }

  async function save(enabled: boolean) {
    setSaving(true);
    setError("");
    try {
      const result = await api<{ added: number; withdrawn: number }>(`/api/transfers/destinations/${destination.id}/auto-group`, {
        method: "PUT",
        body: JSON.stringify({ enabled })
      });
      setPreview(null);
      setMessage(enabled
        ? result.added > 0
          ? `Agrupar automáticamente activado: ${plural(result.added, "video se sumó", "videos se sumaron")} a un traslado hacia ${name}.`
          : `Agrupar automáticamente activado en ${name}: lo que llegue con ese nombre se suma solo.`
        : result.withdrawn > 0
          ? `Agrupar automáticamente apagado: ${plural(result.withdrawn, "archivo que no había salido de su disco se queda donde está", "archivos que no habían salido de su disco se quedan donde están")}.`
          : "Agrupar automáticamente apagado.");
      await onChanged();
    } catch (reason) {
      setError(transferError(reason, "No se pudo cambiar Agrupar automáticamente."));
    } finally {
      setSaving(false);
    }
  }

  const busy = disabled || loading || saving;
  const skipped = preview?.skipped;
  const skippedFacts: Array<[string, number]> = skipped
    ? ([
        ["Coinciden también con otra carpeta automática (se deciden en Agrupar archivos)", skipped.conflicts],
        ["Ya están en otra carpeta con estrella", skipped.inStarred],
        ["En carpetas favoritas", skipped.favorites],
        ["Ignorados con J en Agrupar archivos", skipped.ignored],
        ["Con una copia igual en la carpeta (quedan para Duplicados)", skipped.duplicates],
        ["En otro traslado", skipped.inTransfer],
        ["En buckets S3", skipped.objectStorage]
      ] as Array<[string, number]>).filter(([, count]) => count > 0)
    : [];

  return (
    <div className="vc-autogroup">
      <div className="vc-autogroup-row">
        <label className="vc-switch">
          <input
            type="checkbox"
            role="switch"
            checked={destination.autoGroup}
            disabled={busy}
            onChange={(event) => void (event.target.checked ? askToTurnOn() : save(false))}
          />
          {loading ? "Calculando…" : "Agrupar automáticamente"}
        </label>
        <HelpHint label="Qué hace Agrupar automáticamente">
          <strong>Agrupar automáticamente</strong>
          <p>Los videos cuyo nombre trae el nombre de esta carpeta o una de sus palabras clave, como palabras completas, se suman solos a un traslado hacia aquí: los que ya están en tus discos y los que lleguen después.</p>
          <p>Lo parecido (plurales, una letra de diferencia) sigue siendo a mano en Agrupar archivos. Nunca toca carpetas favoritas, videos que ya están en otra carpeta con estrella ni lo que ignoraste con J.</p>
        </HelpHint>
      </div>
      {destination.autoGroup ? (
        <p className="vc-autogroup-status">
          {[
            destination.auto.onTheirWay > 0 ? plural(destination.auto.onTheirWay, "en camino", "en camino") : "Nada en camino",
            destination.auto.moved > 0 ? plural(destination.auto.moved, "ya agrupado", "ya agrupados") : "",
            destination.auto.conflicts > 0 ? plural(destination.auto.conflicts, "coincide también con otra carpeta automática", "coinciden también con otra carpeta automática") : ""
          ].filter(Boolean).map((part, index) => (
            // One text node per part, so each one is translated on its own.
            <span key={part}>{index > 0 ? " · " : ""}<span>{part}</span></span>
          ))}
        </p>
      ) : null}
      {message ? <p className="vc-autogroup-message" role="status">{message}</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}

      {/* Portaled: a starred card can sit inside an animated or sticky block that would trap a fixed child. */}
      {preview ? createPortal(
        <div className="delete-confirm-backdrop" role="dialog" aria-modal="true" aria-labelledby={`autogroup-${destination.id}`} onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setPreview(null); }}>
          <section className="delete-confirm-panel">
            <header className="delete-confirm-header">
              <div className="delete-confirm-icon is-accent"><Wand2 size={22} /></div>
              <div>
                <span>Agrupar automáticamente</span>
                <h2 id={`autogroup-${destination.id}`}>{name}</h2>
              </div>
              <button className="icon-button" onClick={() => setPreview(null)} disabled={saving} type="button" title="Cerrar"><X size={18} /></button>
            </header>
            <div className="delete-confirm-body">
              <p>
                {preview.files > 0
                  ? `${preview.files === 1 ? "Ya hay 1 video" : `Ya hay ${formatCount(preview.files)} videos`} (${formatBytes(preview.bytes)}) en tus discos que ${preview.files === 1 ? "se suma" : "se suman"} ahora a un traslado hacia esta carpeta. Desde ahora, lo que llegue con ese nombre también.`
                  : "Ningún video de tus discos coincide todavía. Desde ahora, lo que llegue con ese nombre se suma solo a un traslado hacia esta carpeta."}
              </p>
              <p className="vc-autogroup-keys">{`Busca como palabras completas: ${preview.keywords.join(", ")}.`}</p>
              {skippedFacts.length > 0 ? (
                <>
                  <p className="vc-autogroup-keys">No se mueven solos:</p>
                  <dl className="vc-consolidate-facts">
                    {skippedFacts.map(([label, count]) => (
                      <div key={label}><dt>{label}</dt><dd>{formatCount(count)}</dd></div>
                    ))}
                  </dl>
                </>
              ) : null}
              {preview.spaceWarning ? (
                <div className="vc-status-banner is-warning" role="note">
                  <AlertTriangle size={18} />
                  <div>
                    <strong>{preview.spaceWarning.reason === "unknown_space" ? "Todavía no se conoce el espacio libre del destino." : `Hoy no cabe todo: faltan ${formatBytes(preview.spaceWarning.shortBytes)}.`}</strong>
                    <span>Los archivos salen de su disco y esperan en la carpeta temporal; llegan cuando haya espacio y conectes el disco.</span>
                  </div>
                </div>
              ) : null}
            </div>
            <footer className="delete-confirm-actions">
              <button className="secondary-button" onClick={() => setPreview(null)} disabled={saving} type="button">Volver</button>
              <button className="primary-button" onClick={() => void save(true)} disabled={saving} type="button"><Wand2 size={16} /> Activar</button>
            </footer>
          </section>
        </div>,
        document.body
      ) : null}
    </div>
  );
}
