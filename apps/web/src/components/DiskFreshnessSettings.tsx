import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { diskFreshnessMaxDays, isValidDiskFreshness, type DiskFreshnessLimits } from "@videocat/shared";
import { api } from "../lib/api";

// Administración › Discos: after how many days a drive stops being up to date (green chip) and
// when VideoCAT recommends connecting it again (red chip).
export function DiskFreshnessSettings({ limits, onSaved }: { limits: DiskFreshnessLimits; onSaved: (limits: DiskFreshnessLimits) => void }) {
  const [recent, setRecent] = useState(String(limits.recentDays));
  const [stale, setStale] = useState(String(limits.staleDays));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setRecent(String(limits.recentDays));
    setStale(String(limits.staleDays));
  }, [limits.recentDays, limits.staleDays]);

  const next = { recentDays: Number(recent), staleDays: Number(stale) };
  const valid = isValidDiskFreshness(next);
  const changed = next.recentDays !== limits.recentDays || next.staleDays !== limits.staleDays;
  const problem = !valid
    ? (Number.isInteger(next.recentDays) && Number.isInteger(next.staleDays) && next.recentDays >= 1 && next.staleDays >= 1 && next.staleDays < next.recentDays
      ? "Los días para reconectar no pueden ser menos que los de «al día»."
      : `Días enteros, de 1 a ${diskFreshnessMaxDays}.`)
    : "";

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const response = await api<DiskFreshnessLimits>("/api/admin/disk-freshness", { method: "PUT", body: JSON.stringify(next) });
      onSaved(response);
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudieron guardar los días.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="vc-admin-freshness"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && changed && !saving) void save();
      }}
    >
      <label>
        <span className="vc-admin-fresh is-recent">Al día</span>
        <span>si se conectó o escaneó en los últimos</span>
        <input type="number" min={1} max={diskFreshnessMaxDays} step={1} value={recent} onChange={(event) => { setRecent(event.target.value); setSaved(false); }} aria-label="Días para estar al día" />
        <span>días</span>
      </label>
      <label>
        <span className="vc-admin-fresh is-stale">Reconectar</span>
        <span>después de</span>
        <input type="number" min={1} max={diskFreshnessMaxDays} step={1} value={stale} onChange={(event) => { setStale(event.target.value); setSaved(false); }} aria-label="Días para recomendar reconectar" />
        <span>días sin conectarse</span>
      </label>
      <button
        className="vc-button is-small"
        disabled={!valid || !changed || saving}
        title={problem || (!changed ? "Sin cambios por guardar" : undefined)}
        type="submit"
      >
        {saved && !changed ? <><Check size={14} /> Guardado</> : saving ? "Guardando…" : "Guardar"}
      </button>
      {problem ? <span className="vc-admin-freshness-note is-error" role="alert">{problem}</span> : null}
      {error ? <span className="vc-admin-freshness-note is-error" role="alert">{error}</span> : null}
    </form>
  );
}
