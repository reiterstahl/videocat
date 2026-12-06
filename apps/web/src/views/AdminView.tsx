import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, Cloud, Copy, Database, HardDrive, HardDriveDownload, History, Pencil, RefreshCw, RotateCcw, Shield, ShieldAlert, Trash2 } from "lucide-react";
import { defaultDiskFreshness, diskFreshness, formatBytes, type DiskFreshnessLimits } from "@videocat/shared";
import { api } from "../lib/api";
import { dateLabel, formatCount } from "../lib/app-helpers";
import type { AdminDiskOverview, AdminPurgeResponse, DiskHealthSummary, AdminRemoveDiskResponse, CompanionAdminItem, CompanionPairingCode } from "../lib/app-types";
import type { Disk } from "../types";
import { StorageBucketsSection } from "../components/StorageBucketsSection";
import { ThumbnailSizePanel } from "../components/ThumbnailSizePanel";
import { DiskFreshnessSettings } from "../components/DiskFreshnessSettings";
import { copyText } from "../lib/clipboard";
import { LoadingState } from "../components/Skeleton";

type MaintenanceResponse = {
  retentionDays: { agentErrors: number; auditActions: number; scans: number };
  totals: { agentErrors: number; auditActions: number; scans: number };
  eligible: { agentErrors: number; auditActions: number; scans: number };
};

type PruneResponse = {
  ok: boolean;
  removed: { agentErrors: number; auditActions: number; scans: number };
};

type AdminViewProps = {
  onDiskRenamed: (disk: Disk) => void;
  locale: string;
  refreshKey: number;
  mountedDiskIds: string[];
  onDiskPurged: (disk: Disk) => void;
  onDiskRemoved: (disk: Disk) => void;
  onShowReadProblems: (diskId: string) => void;
};

const onlineWindowMs = 45_000;

const healthLabels: Record<DiskHealthSummary["status"], { label: string; badge: string }> = {
  good: { label: "Salud: bien", badge: "is-success" },
  attention: { label: "Salud: atención", badge: "is-warning" },
  failing: { label: "Falla probable", badge: "is-danger" },
  unavailable: { label: "Sin datos SMART", badge: "" }
};

// Server refusals when removing a drive, in Spanish (the page translator turns them into English).
const removeDiskMessages: Record<string, string> = {
  "This drive is connected to the Companion; disconnect it before removing it": "Esta unidad está conectada al Companion: desconéctala antes de eliminarla, o el próximo escaneo la vuelve a agregar.",
  "Files from or to this drive are in the Companion staging folder": "Hay archivos de esta unidad (o hacia ella) en la carpeta temporal del Companion. Espera a que terminen esos traslados antes de eliminarla."
};

export function AdminView({ locale, refreshKey, mountedDiskIds, onDiskPurged, onDiskRemoved, onDiskRenamed, onShowReadProblems }: AdminViewProps) {
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [renameError, setRenameError] = useState("");
  const [riskBusyId, setRiskBusyId] = useState<string | null>(null);
  const [disks, setDisks] = useState<AdminDiskOverview[]>([]);
  const [freshness, setFreshness] = useState<DiskFreshnessLimits>(defaultDiskFreshness);
  const [companions, setCompanions] = useState<CompanionAdminItem[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pairingCode, setPairingCode] = useState<CompanionPairingCode | null>(null);
  const [companionBusy, setCompanionBusy] = useState(false);
  const [pendingRevocation, setPendingRevocation] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<string | null>(null);
  // "purge" empties the catalog and keeps the drive; "remove" forgets the drive entirely.
  const [purgeKind, setPurgeKind] = useState<"purge" | "remove">("purge");
  const [purgeConfirmation, setPurgeConfirmation] = useState("");
  const [purgingDiskId, setPurgingDiskId] = useState<string | null>(null);
  const [readRetryDiskId, setReadRetryDiskId] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [overview, companionList, maintenanceInfo] = await Promise.all([
        api<{ disks: AdminDiskOverview[]; freshness?: DiskFreshnessLimits }>("/api/admin/disks/overview"),
        api<{ companions: CompanionAdminItem[] }>("/api/companions"),
        api<MaintenanceResponse>("/api/admin/maintenance")
      ]);
      setDisks(overview.disks);
      if (overview.freshness) setFreshness(overview.freshness);
      setCompanions(companionList.companions);
      setMaintenance(maintenanceInfo);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo cargar la administración.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function createPairingCode() {
    setCompanionBusy(true);
    setError("");
    try {
      setPairingCode(await api<CompanionPairingCode>("/api/companions/pairing-code", { method: "POST", body: JSON.stringify({}) }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo generar el código de emparejamiento.");
    } finally {
      setCompanionBusy(false);
    }
  }

  async function revokeCompanion(id: string) {
    setCompanionBusy(true);
    setError("");
    try {
      await api(`/api/companions/${id}/revoke`, { method: "POST", body: JSON.stringify({}) });
      setPendingRevocation(null);
      setPairingCode(null);
      setMessage("Companion revocado. Tendrá que emparejarse de nuevo para conectarse.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo revocar el Companion.");
    } finally {
      setCompanionBusy(false);
    }
  }

  async function purgeDisk(disk: Disk) {
    setPurgingDiskId(disk.id);
    setMessage("");
    setError("");
    try {
      const response = await api<AdminPurgeResponse>(`/api/admin/disks/${disk.id}/catalog`, { method: "DELETE" });
      setPurgeTarget(null);
      setPurgeConfirmation("");
      setMessage(
        `Unidad "${response.disk.name}" limpia: ${response.deleted.files} videos, ${response.deleted.thumbnails} miniaturas, ` +
        `${response.deleted.errors} errores y ${response.deleted.scans} escaneos eliminados.` +
        (response.thumbnailFilesRemoved ? "" : ` Aviso: ${response.thumbnailFileWarning ?? "no se pudieron eliminar algunas miniaturas"}.`)
      );
      onDiskPurged(disk);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo limpiar la unidad.");
    } finally {
      setPurgingDiskId(null);
    }
  }

  async function removeDisk(disk: Disk) {
    setPurgingDiskId(disk.id);
    setMessage("");
    setError("");
    try {
      const response = await api<AdminRemoveDiskResponse>(`/api/admin/disks/${disk.id}`, { method: "DELETE" });
      setPurgeTarget(null);
      setPurgeConfirmation("");
      setDisks((current) => current.filter((item) => item.disk.id !== disk.id));
      setMessage(
        `Unidad "${disk.name}" eliminada: ${formatCount(response.deleted.files)} videos y ${formatCount(response.deleted.thumbnails)} miniaturas.` +
        (response.deleted.transfersCancelled > 0 ? ` ${formatCount(response.deleted.transfersCancelled)} traslados pendientes cancelados.` : "")
      );
      onDiskRemoved(disk);
    } catch (reason) {
      const text = reason instanceof Error ? reason.message : "";
      setError(removeDiskMessages[text] ?? (text || "No se pudo eliminar la unidad."));
    } finally {
      setPurgingDiskId(null);
    }
  }

  async function pruneHistory() {
    setPruning(true);
    setMessage("");
    setError("");
    try {
      const response = await api<PruneResponse>("/api/admin/maintenance/prune", { method: "POST", body: JSON.stringify({}) });
      setMessage(
        `Retención aplicada: ${response.removed.agentErrors} errores, ${response.removed.auditActions} acciones y ${response.removed.scans} escaneos eliminados.`
      );
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo aplicar la retención.");
    } finally {
      setPruning(false);
    }
  }


  // Every file of the drive with a read problem, read again on its next scan.
  async function retryReadProblems(disk: Disk) {
    setReadRetryDiskId(disk.id);
    setMessage("");
    try {
      const response = await api<{ requested: number }>("/api/files/read-retry", { method: "POST", body: JSON.stringify({ diskId: disk.id }) });
      setDisks((current) => current.map((item) => item.disk.id === disk.id
        ? { ...item, catalog: { ...item.catalog, readRetryFiles: response.requested } }
        : item));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo pedir que se vuelvan a leer.");
    } finally {
      setReadRetryDiskId(null);
    }
  }

  // A drive at risk: Duplicados proposes deleting its copies (and keeps the ones on other drives).
  async function setDiskAtRisk(disk: Disk, atRisk: boolean) {
    const mark = (value: boolean) =>
      setDisks((current) => current.map((item) => (item.disk.id === disk.id ? { ...item, disk: { ...item.disk, atRisk: value } } : item)));
    // The box changes at once; it goes back if the server could not save it.
    mark(atRisk);
    setRiskBusyId(disk.id);
    setError("");
    try {
      const response = await api<{ disk: Disk }>(`/api/disks/${disk.id}/at-risk`, { method: "PUT", body: JSON.stringify({ atRisk }) });
      setDisks((current) => current.map((item) => (item.disk.id === disk.id ? { ...item, disk: { ...item.disk, ...response.disk } } : item)));
      onDiskRenamed(response.disk);
    } catch (reason) {
      mark(!atRisk);
      setError(reason instanceof Error ? reason.message : "No se pudo guardar el disco en riesgo.");
    } finally {
      setRiskBusyId(null);
    }
  }

  async function renameDisk(disk: Disk, name: string | null) {
    setRenameError("");
    try {
      const response = await api<{ disk: Disk }>(`/api/disks/${disk.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
      setRenaming(null);
      setDisks((current) => current.map((item) => (item.disk.id === disk.id ? { ...item, disk: { ...item.disk, ...response.disk } } : item)));
      onDiskRenamed(response.disk);
    } catch (reason) {
      setRenameError(reason instanceof Error ? reason.message : "No se pudo cambiar el nombre.");
    }
  }
  return (
    <section className="vc-view vc-admin" aria-label="Administración">
      {message ? <div className="vc-notice" role="status">{message}</div> : null}
      {error ? <div className="form-error">{error}</div> : null}

      <section className="vc-panel" aria-labelledby="admin-companions-title">
        <div className="vc-panel-head">
          <div>
            <h2 id="admin-companions-title">Companions</h2>
            <p>Cada PC se empareja con un código de un solo uso y recibe una credencial propia, cifrada y revocable.</p>
          </div>
          <button className="vc-button is-primary" disabled={companionBusy} onClick={() => void createPairingCode()} type="button">
            <Shield size={16} />
            Generar código
          </button>
        </div>
        <div className="vc-panel-body">
          {pairingCode ? (
            <div className="vc-pairing-code">
              <div>
                <span>Código de un solo uso</span>
                <strong>{pairingCode.code}</strong>
                <small>{`Expira a las ${new Date(pairingCode.expiresAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}. Ingrésalo en la configuración del Companion.`}</small>
              </div>
              <button
                className="vc-icon-button"
                onClick={() => {
                  void copyText(pairingCode.code).then((copied) => setMessage(copied ? "Código de emparejamiento copiado." : "No se pudo copiar el código: cópialo a mano."));
                }}
                aria-label="Copiar código"
                title="Copiar código"
                type="button"
              >
                <Copy size={17} />
              </button>
            </div>
          ) : null}
          <div className="vc-companion-list">
            {companions.map((companion) => {
              const online = !companion.revokedAt && Date.now() - new Date(companion.lastSeenAt).getTime() <= onlineWindowMs;
              const tunnel = companion.tunnel?.connected === true;
              return (
                <article className="vc-companion-row" key={companion.installationId}>
                  <span className={`vc-disk-dot ${online ? "is-mounted" : ""}`} aria-hidden="true" />
                  <div className="vc-companion-identity">
                    <strong>{companion.name || "VideoCAT Companion"}</strong>
                    <span>{`v${companion.version} · visto ${dateLabel(companion.lastSeenAt, locale)}`}</span>
                  </div>
                  <div className="vc-companion-badges">
                    <span className={`vc-badge ${companion.revokedAt ? "is-danger" : companion.authMode === "paired" ? "is-success" : "is-warning"}`}>
                      {companion.revokedAt ? "Revocado" : companion.authMode === "paired" ? "Credencial individual" : "Token heredado"}
                    </span>
                    <span className={`vc-badge ${tunnel ? "is-success" : ""}`}>{tunnel ? "Túnel seguro activo" : "Sin túnel"}</span>
                    {companion.tunnel?.capabilities?.streamRead ? <span className="vc-badge">Reproducción remota</span> : null}
                  </div>
                  {pendingRevocation === companion.installationId ? (
                    <div className="vc-inline-confirm">
                      <span>¿Revocar acceso?</span>
                      <button className="vc-button is-small is-danger" disabled={companionBusy} onClick={() => void revokeCompanion(companion.installationId)} type="button">Revocar</button>
                      <button className="vc-button is-small" onClick={() => setPendingRevocation(null)} type="button">Cancelar</button>
                    </div>
                  ) : (
                    <button
                      className="vc-icon-button is-ghost"
                      disabled={Boolean(companion.revokedAt) || companionBusy}
                      onClick={() => setPendingRevocation(companion.installationId)}
                      aria-label="Revocar Companion"
                      title="Revocar Companion"
                      type="button"
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </article>
              );
            })}
            {!loading && companions.length === 0 ? <div className="empty">Todavía no hay Companions registrados.</div> : null}
          </div>
        </div>
      </section>

      <section className="vc-panel" aria-labelledby="admin-disks-title">
        <div className="vc-panel-head">
          <div>
            <h2 id="admin-disks-title">Discos</h2>
            <p>Uso físico reportado por el Companion y contenido catalogado. Vaciar el catálogo no borra archivos del disco.</p>
          </div>
          <button className="vc-icon-button" disabled={loading} onClick={() => void load()} aria-label="Actualizar" title="Actualizar" type="button">
            <RefreshCw size={16} />
          </button>
        </div>
        <DiskFreshnessSettings limits={freshness} onSaved={setFreshness} />
        <div className="vc-admin-disks">
          {loading && disks.length === 0 ? <LoadingState /> : null}
          {disks.map((item) => {
            const { disk } = item;
            const totalBytes = item.storage.totalBytes ?? disk.totalBytes ?? null;
            const freeBytes = item.storage.freeBytes ?? disk.freeBytes ?? null;
            const usedBytes = item.storage.usedBytes ?? (totalBytes != null && freeBytes != null ? totalBytes - freeBytes : null);
            const usedPercent = totalBytes && usedBytes != null ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)) : 0;
            const catalogPercent = totalBytes ? Math.min(100, (item.storage.catalogedBytes / totalBytes) * 100) : 0;
            const connected = mountedDiskIds.includes(disk.id);
            // An S3 bucket the server scans: never "connected" to a Companion.
            const objectStorage = disk.kind === "s3";
            const confirming = purgeTarget === disk.id;
            const confirmWord = purgeKind === "remove" ? "ELIMINAR" : "BORRAR";
            return (
              <article className="vc-admin-disk" key={disk.id}>
                <header>
                  {objectStorage ? <Cloud size={18} aria-hidden="true" /> : <HardDrive size={18} aria-hidden="true" />}
                  {renaming?.id === disk.id ? (
                    <form
                      className="vc-admin-rename"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void renameDisk(disk, renaming.name.trim());
                      }}
                    >
                      <input
                        value={renaming.name}
                        onChange={(event) => setRenaming({ id: disk.id, name: event.target.value })}
                        maxLength={80}
                        aria-label="Nombre del disco"
                        autoFocus
                      />
                      <button className="vc-button is-small is-primary" disabled={!renaming.name.trim()} type="submit"><Check size={14} /> Guardar</button>
                      {disk.nameLocked ? (
                        <button className="vc-button is-small" onClick={() => void renameDisk(disk, null)} type="button" title="Vuelve al nombre que detecta el Companion en el próximo escaneo">Usar el nombre detectado</button>
                      ) : null}
                      <button className="vc-button is-small is-ghost" onClick={() => setRenaming(null)} type="button">Cancelar</button>
                      {renameError ? <span className="form-error" role="alert">{renameError}</span> : null}
                    </form>
                  ) : (
                    <div>
                      <p className="vc-admin-disk-title">
                        <strong className="vc-admin-disk-name">
                          <span>{disk.name}</span>
                          <button className="icon-button vc-admin-rename-button" onClick={() => { setRenameError(""); setRenaming({ id: disk.id, name: disk.name }); }} type="button" title="Cambiar el nombre que se ve en VideoCAT" aria-label={`Cambiar el nombre de ${disk.name}`}>
                            <Pencil size={13} />
                          </button>
                        </strong>
                        {/* "Disco en riesgo" beside the pencil, icon only: what it does is in the tooltip. */}
                        <span className="vc-admin-risk-anchor">
                          <button
                            className={`icon-button vc-admin-risk-button${disk.atRisk ? " is-on" : ""}`}
                            onClick={() => void setDiskAtRisk(disk, !disk.atRisk)}
                            disabled={riskBusyId === disk.id}
                            type="button"
                            aria-label="Disco en riesgo"
                            aria-pressed={disk.atRisk === true}
                            aria-describedby={`risk-tip-${disk.id}`}
                          >
                            <ShieldAlert size={13} />
                          </button>
                          <span className="vc-admin-risk-tip" role="tooltip" id={`risk-tip-${disk.id}`}>
                            <b>Disco en riesgo</b>
                            <span>En Duplicados, sus copias se proponen para borrar y se conserva la de cualquier otro disco, aunque la suya sea mejor.</span>
                            <em>{disk.atRisk ? "Marcado. Clic para quitar la marca." : "Clic para marcarlo."}</em>
                          </span>
                        </span>
                      </p>
                      <span>
                        {[disk.driveLetter, disk.fileSystem].filter(Boolean).join(" · ") || "Sin datos del volumen"}{disk.nameLocked ? " · nombre elegido" : ""}
                        {disk.atRisk ? <>{" · "}<b className="vc-admin-risk-label">En riesgo</b></> : null}
                      </span>
                    </div>
                  )}
                  {objectStorage
                    ? <span className="vc-badge">Bucket S3</span>
                    : (
                      <span className="vc-admin-disk-badges">
                        <span className={`vc-badge ${connected ? "is-success" : ""}`}>{connected ? "Conectado" : "Desconectado"}</span>
                        <FreshnessChip disk={disk} connected={connected} limits={freshness} locale={locale} />
                      </span>
                    )}
                </header>

                <div className="vc-admin-storage">
                  <div className="vc-admin-storage-head">
                    <span>Uso físico</span>
                    <strong>{totalBytes ? `${Math.round(usedPercent)}%` : "Sin reporte"}</strong>
                  </div>
                  <div className="vc-admin-storage-bar" aria-hidden="true">
                    <span className="is-used" style={{ width: `${usedPercent}%` }} />
                    <span className="is-catalog" style={{ width: `${catalogPercent}%` }} />
                  </div>
                  <div className="vc-admin-legend">
                    <span><i className="is-used" />{`Usado ${usedBytes != null ? formatBytes(usedBytes) : "-"}`}</span>
                    <span><i className="is-catalog" />{`Catalogado ${formatBytes(item.storage.catalogedBytes)}`}</span>
                    <span>{`Libre ${freeBytes != null ? formatBytes(freeBytes) : "-"} de ${totalBytes != null ? formatBytes(totalBytes) : "-"}`}</span>
                  </div>
                </div>

                <dl className="vc-admin-stats">
                  <div><dt>Videos</dt><dd>{formatCount(item.catalog.presentFiles)}</dd></div>
                  <div><dt>No encontrados</dt><dd>{formatCount(item.catalog.missingFiles)}</dd></div>
                  <div><dt>Escaneos</dt><dd>{formatCount(item.catalog.scanCount)}</dd></div>
                  <div><dt>Errores</dt><dd>{formatCount(item.catalog.errorCount)}</dd></div>
                </dl>
                {item.health ? (
                  <div className={`vc-admin-health is-${item.health.status}`}>
                    <div className="vc-admin-health-head">
                      <span className={`vc-badge ${healthLabels[item.health.status].badge}`}>{healthLabels[item.health.status].label}</span>
                      <span>{[`Revisado ${dateLabel(item.health.checkedAt, locale)}`, item.health.model, item.health.temperature != null ? `${item.health.temperature} °C` : null, item.health.powerOnHours != null ? `${formatCount(item.health.powerOnHours)} h de uso` : null].filter(Boolean).join(" · ")}</span>
                    </div>
                    {item.health.status === "unavailable" ? (
                      <p>El adaptador USB de este disco no deja leer SMART. Los archivos con problema de lectura siguen avisando.</p>
                    ) : item.health.items.length > 0 ? (
                      <ul>
                        {item.health.items.map((entry) => (
                          <li className={`is-${entry.severity}`} key={entry.key}>
                            <span>{entry.label}</span>
                            <strong>{entry.value}</strong>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : objectStorage ? null : (
                  <p className="vc-admin-health-off">Salud sin revisar: actívala en el Companion, en Configuración › Salud de discos.</p>
                )}
                {item.catalog.readProblemFiles > 0 ? (
                  <div className="vc-status-banner is-danger vc-admin-read-problems" role="status">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <div>
                      <strong>{`${formatCount(item.catalog.readProblemFiles)} con problema de lectura`}</strong>
                      <span>
                        {item.catalog.readRetryFiles >= item.catalog.readProblemFiles
                          ? "Se vuelven a leer en el próximo escaneo de este disco."
                          : "El disco no respondió al leerlos: puede tener sectores dañados. Los escaneos los dejan de lado por 30 días."}
                      </span>
                      <div className="vc-admin-read-problem-actions">
                        <button className="vc-button is-small" onClick={() => onShowReadProblems(disk.id)} type="button">Ver archivos</button>
                        <button
                          className="vc-button is-small"
                          disabled={readRetryDiskId === disk.id || item.catalog.readRetryFiles >= item.catalog.readProblemFiles}
                          onClick={() => void retryReadProblems(disk)}
                          title={item.catalog.readRetryFiles >= item.catalog.readProblemFiles ? "Ya se pidió volver a leerlos en el próximo escaneo" : "Los quita de la lista de archivos en riesgo del Companion y los lee en el próximo escaneo"}
                          type="button"
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          {readRetryDiskId === disk.id ? "Pidiendo..." : "Volver a leerlos"}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
                <p className="vc-admin-indexed">{`Último indexado: ${dateLabel(disk.lastScannedAt, locale)}`}</p>

                <details className="vc-admin-activity">
                  <summary><History size={14} aria-hidden="true" /> Actividad reciente</summary>
                  {item.recentActions.length > 0 ? item.recentActions.map((action) => (
                    <div className="vc-admin-activity-row" key={`${action.type}:${action.id}`}>
                      {action.type === "deletion" ? <Trash2 size={13} aria-hidden="true" /> : <Database size={13} aria-hidden="true" />}
                      <span>
                        {action.type === "deletion"
                          ? `${action.status === "deleted" ? "Eliminado" : "Borrado"}: ${action.filename ?? "-"} · ${formatBytes(action.sizeBytes ?? 0)}`
                          : `Escaneo ${action.status} · ${action.fileCount ?? 0} archivos · ${action.errorCount ?? 0} errores`}
                      </span>
                      <time>{dateLabel(action.occurredAt, locale)}</time>
                    </div>
                  )) : <span className="vc-review-muted">Sin actividad registrada.</span>}
                </details>


                {confirming ? (
                  <form
                    className="vc-danger-confirm"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (purgeConfirmation !== confirmWord) return;
                      if (purgeKind === "remove") void removeDisk(disk);
                      else void purgeDisk(disk);
                    }}
                  >
                    <label htmlFor={`purge-${disk.id}`}>
                      {purgeKind === "remove"
                        ? `"${disk.name}" desaparecerá de VideoCAT con sus videos, miniaturas, escaneos, errores y carpetas con estrella o favoritas. Los traslados pendientes hacia o desde ella se cancelan. No toca ningún archivo. Escribe ELIMINAR para confirmar.`
                        : `Se eliminarán de VideoCAT los videos, miniaturas, escaneos y errores de "${disk.name}". Escribe BORRAR para confirmar.`}
                    </label>
                    <div>
                      <input
                        id={`purge-${disk.id}`}
                        value={purgeConfirmation}
                        onChange={(event) => setPurgeConfirmation(event.target.value)}
                        autoComplete="off"
                        placeholder={confirmWord}
                      />
                      <button className="vc-button is-danger" disabled={purgeConfirmation !== confirmWord || purgingDiskId === disk.id} type="submit">
                        {purgingDiskId === disk.id
                          ? (purgeKind === "remove" ? "Eliminando..." : "Limpiando...")
                          : (purgeKind === "remove" ? "Eliminar unidad" : "Vaciar catálogo")}
                      </button>
                      <button className="vc-button" onClick={() => { setPurgeTarget(null); setPurgeConfirmation(""); }} type="button">Cancelar</button>
                    </div>
                  </form>
                ) : (
                  <div className="vc-admin-disk-actions">
                    <button className="vc-button is-danger-ghost" onClick={() => { setPurgeKind("purge"); setPurgeTarget(disk.id); setPurgeConfirmation(""); }} type="button">
                      <Trash2 size={15} />
                      Vaciar catálogo
                    </button>
                    {connected ? null : (
                      <button
                        className="vc-button is-danger-ghost"
                        onClick={() => { setPurgeKind("remove"); setPurgeTarget(disk.id); setPurgeConfirmation(""); }}
                        type="button"
                        title={objectStorage
                          ? "Quita también el bucket en Almacenamiento S3: si no, el próximo escaneo vuelve a crear este disco"
                          : "Para unidades que ya no existen: la quita de VideoCAT"}
                      >
                        <HardDriveDownload size={15} />
                        Eliminar unidad
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <StorageBucketsSection locale={locale} refreshKey={refreshKey} />

      <ThumbnailSizePanel refreshKey={refreshKey} />

      <section className="vc-panel" aria-labelledby="admin-maintenance-title">
        <div className="vc-panel-head">
          <div>
            <h2 id="admin-maintenance-title">Mantenimiento</h2>
            <p>La retención elimina historial antiguo. Nunca borra videos catalogados ni miniaturas.</p>
          </div>
          <button className="vc-button" disabled={pruning || !maintenance} onClick={() => void pruneHistory()} type="button">
            {pruning ? "Aplicando..." : "Aplicar retención ahora"}
          </button>
        </div>
        {maintenance ? (
          <dl className="vc-admin-retention">
            {([
              ["Errores del agente", "agentErrors"],
              ["Registro de acciones", "auditActions"],
              ["Escaneos", "scans"]
            ] as const).map(([label, key]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>
                  <strong>{`${maintenance.retentionDays[key]} días`}</strong>
                  <span>{`${formatCount(maintenance.totals[key])} registros · ${formatCount(maintenance.eligible[key])} vencidos`}</span>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>
    </section>
  );
}

function daysAgoLabel(days: number): string {
  return days === 0 ? "hoy" : days === 1 ? "hace 1 día" : `hace ${days} días`;
}

// Green while the drive was connected or scanned within the recent days; red, recommending to
// connect it again, once it has been away for the stale days; nothing in between.
function FreshnessChip({ disk, connected, limits, locale }: { disk: Disk; connected: boolean; limits: DiskFreshnessLimits; locale: string }) {
  const { state, lastActivityAt, days } = diskFreshness(disk, { connected, limits });
  if (days === null || lastActivityAt === null || (state !== "recent" && state !== "stale")) return null;
  const when = connected ? "Conectado ahora." : `Conectado o escaneado por última vez ${daysAgoLabel(days)} (${dateLabel(lastActivityAt.toISOString(), locale)}).`;
  if (state === "recent") {
    return <span className="vc-admin-fresh is-recent" title={when}>Al día</span>;
  }
  return (
    <span className="vc-admin-fresh is-stale" title={`${when} Conviene conectarlo para comprobar que sigue sano y poner al día su catálogo.`}>
      {`Reconectar · ${days} días`}
    </span>
  );
}
