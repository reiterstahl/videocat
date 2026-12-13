import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Sun, X } from "lucide-react";
import { androidDisplayMode, displayModeMinLevel, type DisplayModeState } from "../lib/android-app";

const percent = (level: number) => Math.round(level * 100);

// "Modo visualización" in the More sheet and the sidebar, inside the Android app only: it shows
// whether the fixed brightness is on and opens its sheet.
export function DisplayModeButton({ collapsed = false, onOpen }: { collapsed?: boolean; onOpen: () => void }) {
  const control = androidDisplayMode();
  if (!control) return null;
  const state = control.read();
  return (
    <button className="vc-nav-item" onClick={onOpen} type="button" title={collapsed ? "Modo visualización" : undefined}>
      <Sun size={18} />
      <span className="vc-nav-label">Modo visualización</span>
      {!collapsed ? <span className={`vc-display-mode-state ${state.enabled ? "is-on" : ""}`}>{state.enabled ? `${percent(state.level)} %` : "Apagado"}</span> : null}
    </button>
  );
}

// The sheet: on or off, and the level, previewed on the screen while it moves. The app keeps both.
export function DisplayModeSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  // The same bridge for the whole page: read once.
  const [control] = useState(androidDisplayMode);
  const [state, setState] = useState<DisplayModeState>(() => control?.read() ?? { enabled: false, level: 0.8 });

  useEffect(() => {
    if (!open) return;
    if (control) setState(control.read());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [control, open, onClose]);

  if (!open || !control) return null;

  function change(next: DisplayModeState) {
    setState(next);
    control!.set(next);
  }

  // On the body: the sidebar that opens it on a tablet is sticky, so inside it the sheet's z-index
  // only counted within the sidebar and the catalog's thumbnails were painted over the sheet.
  return createPortal(
    <>
      <button className="vc-sheet-scrim" type="button" aria-label="Cerrar modo visualización" onClick={onClose} />
      <div className="vc-sheet vc-display-sheet" role="dialog" aria-modal="true" aria-label="Modo visualización">
        <span className="vc-sheet-handle" aria-hidden="true" />
        <div className="vc-display-sheet-head">
          <Sun size={18} aria-hidden="true" />
          <strong>Modo visualización</strong>
          <button className="vc-icon-button is-ghost is-small vc-sheet-close" onClick={onClose} type="button" aria-label="Cerrar" title="Cerrar">
            <X size={17} />
          </button>
        </div>
        <p className="vc-help">Deja la pantalla con el brillo que elijas mientras VideoCAT está abierta, por ejemplo alto para ver videos. Al salir de la app, el teléfono vuelve a su brillo.</p>
        <label className="vc-toggle-row">
          <input checked={state.enabled} onChange={(event) => change({ ...state, enabled: event.target.checked })} type="checkbox" />
          <span>
            <strong>Usar este brillo</strong>
            <small>{state.enabled ? "Activo: la app usa el brillo de abajo." : "Apagado: la app usa el brillo del teléfono."}</small>
          </span>
        </label>
        <label className="vc-field vc-display-level">
          <span>
            Brillo
            <output>{`${percent(state.level)} %`}</output>
          </span>
          <input
            type="range"
            min={percent(displayModeMinLevel)}
            max={100}
            step={1}
            value={percent(state.level)}
            onChange={(event) => change({ enabled: true, level: Number(event.target.value) / 100 })}
            aria-label="Brillo"
          />
          <small>Moverlo activa el modo y prueba el brillo al instante. Se guarda en este teléfono.</small>
        </label>
        <div className="vc-sheet-footer">
          <button className="vc-button is-primary" onClick={onClose} type="button">Listo</button>
        </div>
      </div>
    </>,
    document.body
  );
}
