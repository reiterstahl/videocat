import { useEffect, useState } from "react";
import { AlertTriangle, Cloud, HardDrive, Images, Info } from "lucide-react";
import { formatBytes } from "@videocat/shared";
import { api } from "../lib/api";
import { formatCount } from "../lib/app-helpers";
import { disksFollowingGeneral, estimateWidthChange, widthNames, type ThumbnailDiskUsage, type ThumbnailSizeResponse } from "../lib/thumbnail-estimate";
import { LoadingState } from "./Skeleton";

// A change waiting for «Guardar»: the general width, or one disk's own width (null: the general one).
type Pending = { scope: "general"; width: number } | { scope: "disk"; diskId: string; override: number | null };

// Some of the disk's videos still have frames at another width: its next scan makes them again.
function diskPending(disk: ThumbnailDiskUsage): boolean {
  return disk.videos > 0 && disk.videosAtWidth < disk.videos;
}

function companionLabel(version: number): string {
  return `0.2.${version}`;
}

// Administración → Capturas: the width the server keeps the 15 frames of each video at, in general
// and per disk, with what they take now and what a new width would take before saving it.
export function ThumbnailSizePanel({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<ThumbnailSizeResponse | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [acceptExceeds, setAcceptExceeds] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api<ThumbnailSizeResponse>("/api/admin/thumbnail-size")
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "No se pudo cargar el tamaño de las capturas.");
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey, reload]);

  // While older frames are still being measured, or a disk's frames are being made again at its
  // width, the figures refresh by themselves (not while the tab is hidden).
  const measuring = data?.disks.some((disk) => disk.measuredFrames < disk.frames) ?? false;
  const redoing = data?.disks.some(diskPending) ?? false;
  const refreshDelay = measuring ? 5000 : redoing ? 15000 : null;
  useEffect(() => {
    if (refreshDelay === null) return;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (document.hidden) schedule();
        else setReload((value) => value + 1);
      }, refreshDelay);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [refreshDelay, data]);

  function choose(next: Pending | null) {
    setPending(next);
    setAcceptExceeds(false);
    setMessage("");
    setError("");
  }

  async function save() {
    if (!pending || !data) return;
    setBusy(true);
    setError("");
    try {
      if (pending.scope === "general") {
        await api("/api/admin/thumbnail-size", { method: "PUT", body: JSON.stringify({ width: pending.width }) });
        setMessage(`Tamaño general: ${pending.width} px. Las capturas se rehacen al conectar cada disco.`);
      } else {
        await api(`/api/admin/disks/${pending.diskId}/thumbnail-width`, { method: "PUT", body: JSON.stringify({ width: pending.override }) });
        const name = data.disks.find((disk) => disk.id === pending.diskId)?.name ?? "el disco";
        setMessage(`${name}: ${pending.override === null ? "vuelve al tamaño general" : `${pending.override} px`}. Sus capturas se rehacen cuando se conecte.`);
      }
      setPending(null);
      setAcceptExceeds(false);
      setReload((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo guardar el tamaño.");
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return (
      <section className="vc-panel" aria-labelledby="admin-thumbnails-title">
        <div className="vc-panel-head">
          <div>
            <h2 id="admin-thumbnails-title"><Images size={16} aria-hidden="true" /> Capturas</h2>
          </div>
        </div>
        <div className="vc-panel-body">{error ? <div className="form-error">{error}</div> : <LoadingState rows={2} />}</div>
      </section>
    );
  }

  const totalBytes = data.disks.reduce((sum, disk) => sum + disk.bytes, 0);
  const totalFrames = data.disks.reduce((sum, disk) => sum + disk.frames, 0);
  const measuredFrames = data.disks.reduce((sum, disk) => sum + disk.measuredFrames, 0);
  const freeBytes = data.volume?.freeBytes ?? null;
  const shownGeneral = pending?.scope === "general" ? pending.width : data.general;
  const anyCustomWidth = data.general !== 640 || data.disks.some((disk) => disk.width !== 640) || pending !== null;

  // What the pending change would take, over the disks it touches.
  const pendingDisks: ThumbnailDiskUsage[] = !pending
    ? []
    : pending.scope === "general"
      ? disksFollowingGeneral(data.disks)
      : data.disks.filter((disk) => disk.id === pending.diskId);
  const pendingWidth = !pending ? 0 : pending.scope === "general" ? pending.width : pending.override ?? data.general;
  const estimate = pending ? estimateWidthChange(pendingDisks, pendingWidth, freeBytes) : null;
  const blocked = estimate?.level === "exceeds" && !acceptExceeds;

  const estimateBox = estimate ? (
    <div className="vc-thumb-estimate">
      <EstimateBanner estimate={estimate} freeBytes={freeBytes} />
      {estimate.level === "exceeds" ? (
        <label className="vc-toggle-row">
          <input type="checkbox" checked={acceptExceeds} onChange={(event) => setAcceptExceeds(event.target.checked)} />
          <span>
            <strong>Guardar igual</strong>
            <small>Entiendo que el servidor se puede quedar sin espacio mientras se rehacen.</small>
          </span>
        </label>
      ) : null}
      <div className="vc-thumb-estimate-actions">
        <button
          className="vc-button is-primary"
          disabled={busy || blocked}
          onClick={() => void save()}
          title={blocked ? "Marca la casilla de arriba para guardar aunque no alcance el espacio" : undefined}
          type="button"
        >
          {busy ? "Guardando..." : "Guardar"}
        </button>
        <button className="vc-button" disabled={busy} onClick={() => choose(null)} type="button">Cancelar</button>
      </div>
    </div>
  ) : null;

  return (
    <section className="vc-panel vc-thumb-size" aria-labelledby="admin-thumbnails-title">
      <div className="vc-panel-head">
        <div>
          <h2 id="admin-thumbnails-title"><Images size={16} aria-hidden="true" /> Capturas</h2>
          <p>Ancho al que el servidor guarda las 15 capturas de cada video. Un cambio se aplica al conectar cada disco (en un bucket, en su siguiente escaneo); hasta entonces quedan las capturas actuales. Nunca se agranda un video más angosto que el tamaño elegido.</p>
        </div>
      </div>
      <div className="vc-panel-body">
        {message ? <div className="vc-notice" role="status">{message}</div> : null}
        {error ? <div className="form-error">{error}</div> : null}

        <p className="vc-thumb-summary">
          {`Ocupan ${formatBytes(totalBytes)} en el servidor${freeBytes === null ? "" : ` · ${formatBytes(freeBytes)} libres`}`}
          {measuredFrames < totalFrames ? (
            <span>{`Midiendo las capturas guardadas antes: ${Math.floor((measuredFrames / Math.max(1, totalFrames)) * 100)} %`}</span>
          ) : null}
        </p>

        {anyCustomWidth && data.outdatedCompanions.length > 0 ? (
          <div className="vc-status-banner is-warning">
            <AlertTriangle size={18} aria-hidden="true" />
            <div>
              <strong>{`Actualiza el Companion a ${companionLabel(data.companionVersion)}`}</strong>
              <span>
                {data.outdatedCompanions
                  .map((companion) => `${companion.name ?? "Companion"} (${companionLabel(companion.version)})`)
                  .join(", ")}
                {data.outdatedCompanions.length === 1 ? " guarda las capturas siempre a 640 px: con él, los discos no cambian de tamaño." : " guardan las capturas siempre a 640 px: con ellos, los discos no cambian de tamaño."}
              </span>
            </div>
          </div>
        ) : null}

        <div className="vc-thumb-general">
          <span className="vc-overline">Tamaño general</span>
          <div className="vc-thumb-widths" role="group" aria-label="Tamaño general">
            {data.widths.map((width) => (
              <button
                key={width}
                type="button"
                aria-pressed={shownGeneral === width}
                onClick={() => choose(width === data.general ? null : { scope: "general", width })}
              >
                <strong>{`${width} px`}</strong>
                <span>{width === 640 ? "Predeterminado" : widthNames[width] ?? " "}</span>
              </button>
            ))}
          </div>
          {pending?.scope === "general" ? estimateBox : null}
        </div>

        <div className="vc-thumb-disks">
          <span className="vc-overline">Por disco</span>
          {data.disks.length === 0 ? <div className="empty">Todavía no hay discos.</div> : null}
          {data.disks.map((disk) => {
            const isPending = pending?.scope === "disk" && pending.diskId === disk.id;
            const shownOverride = isPending ? pending.override : disk.override;
            const done = disk.videos === 0 ? 1 : disk.videosAtWidth / disk.videos;
            return (
              <article className="vc-thumb-disk" key={disk.id}>
                <div className="vc-thumb-disk-row">
                  {disk.kind === "s3" ? <Cloud className="vc-thumb-disk-icon" size={18} aria-hidden="true" /> : <HardDrive className="vc-thumb-disk-icon" size={18} aria-hidden="true" />}
                  <div className="vc-thumb-disk-main">
                    <strong>{disk.name}</strong>
                    <span>{`${formatCount(disk.videosAtWidth)} de ${formatCount(disk.videos)} videos en ${disk.width} px · ${formatBytes(disk.bytes)}`}</span>
                    <span className="vc-thumb-progress" aria-hidden="true"><span style={{ width: `${Math.round(done * 100)}%` }} /></span>
                    {diskPending(disk) ? (
                      <span className="vc-thumb-disk-hint">
                        {disk.kind === "s3"
                          ? "Se rehacen en el próximo escaneo del bucket."
                          : "Se rehacen en la próxima revisión del Companion: al conectar el disco, al reiniciar el Companion o cada 15 minutos."}
                      </span>
                    ) : null}
                  </div>
                  <select
                    value={shownOverride === null ? "general" : String(shownOverride)}
                    aria-label={`Tamaño de las capturas de ${disk.name}`}
                    onChange={(event) => {
                      const value = event.target.value === "general" ? null : Number(event.target.value);
                      choose(value === disk.override ? null : { scope: "disk", diskId: disk.id, override: value });
                    }}
                  >
                    <option value="general">{`General (${data.general} px)`}</option>
                    {data.widths.map((width) => (
                      <option key={width} value={String(width)}>{`${width} px${widthNames[width] ? ` · ${widthNames[width]}` : ""}`}</option>
                    ))}
                  </select>
                </div>
                {isPending ? estimateBox : null}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function EstimateBanner({ estimate, freeBytes }: { estimate: NonNullable<ReturnType<typeof estimateWidthChange>>; freeBytes: number | null }) {
  const redo = `Se rehacen las capturas de ${formatCount(estimate.videosToRedo)} videos al conectar cada disco: es como volver a leer cada video, en un disco grande lleva horas.`;
  const partial = estimate.partial ? " Estimación con parte de las capturas medidas." : "";
  const from = `De ${formatBytes(estimate.currentBytes)} a unos ${formatBytes(estimate.nextBytes)}${freeBytes === null ? "" : `, con ${formatBytes(freeBytes)} libres en el servidor`}.`;

  if (estimate.level === "same") {
    return (
      <div className="vc-status-banner">
        <Info size={18} aria-hidden="true" />
        <div><strong>Ningún video cambia</strong><span>Sus capturas ya están en ese tamaño.</span></div>
      </div>
    );
  }
  if (estimate.level === "unknown") {
    return (
      <div className="vc-status-banner">
        <Info size={18} aria-hidden="true" />
        <div><strong>Todavía no se puede estimar el espacio</strong><span>{`Faltan capturas medidas para calcularlo. ${redo}`}</span></div>
      </div>
    );
  }
  if (estimate.level === "even") {
    return (
      <div className="vc-status-banner">
        <Info size={18} aria-hidden="true" />
        <div><strong>El espacio casi no cambia</strong><span>{`${from} ${redo}${partial}`}</span></div>
      </div>
    );
  }
  if (estimate.level === "saves") {
    return (
      <div className="vc-status-banner">
        <Info size={18} aria-hidden="true" />
        <div><strong>{`Liberaría unos ${formatBytes(-estimate.deltaBytes)}`}</strong><span>{`${from} ${redo}${partial}`}</span></div>
      </div>
    );
  }
  if (estimate.level === "exceeds") {
    return (
      <div className="vc-status-banner is-danger">
        <AlertTriangle size={18} aria-hidden="true" />
        <div>
          <strong>No alcanza el espacio del servidor</strong>
          <span>{`Harían falta unos ${formatBytes(estimate.deltaBytes)} más. ${from} Libera espacio o elige un tamaño menor. ${redo}${partial}`}</span>
        </div>
      </div>
    );
  }
  return (
    <div className={`vc-status-banner ${estimate.level === "large" ? "is-warning" : ""}`}>
      {estimate.level === "large" ? <AlertTriangle size={18} aria-hidden="true" /> : <Info size={18} aria-hidden="true" />}
      <div>
        <strong>{estimate.level === "large" ? `Ocuparía unos ${formatBytes(estimate.deltaBytes)} más: más de la mitad del espacio libre` : `Ocuparía unos ${formatBytes(estimate.deltaBytes)} más`}</strong>
        <span>{`${from} ${redo}${partial}`}</span>
      </div>
    </div>
  );
}
