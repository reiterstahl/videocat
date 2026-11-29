import { useEffect, useState } from "react";
import { Fingerprint, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { androidDeviceLogin } from "../lib/android-app";
import { dateLabel } from "../lib/app-helpers";

type AppDevice = {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  protectedFolders: boolean;
};

type AppDevicesResponse = {
  devices: AppDevice[];
  current: string | null;
  days: number;
};

function dayLabel(value: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(value));
}

// Phones whose Android app signs in with the fingerprint, without the password, for a while
// (app-devices.ts in the server). Any of them can be signed out from here.
export function AppDevicesPanel({ locale }: { locale: string }) {
  const [data, setData] = useState<AppDevicesResponse | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Inside the app that signs in with the fingerprint: the panel explains it even before the first phone.
  const insideApp = androidDeviceLogin() !== null;

  useEffect(() => {
    let cancelled = false;
    api<AppDevicesResponse>("/api/auth/devices")
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch(() => {
        if (!cancelled) setData({ devices: [], current: null, days: 60 });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function revoke(id: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/auth/devices/${id}`, { method: "DELETE" });
      setData((current) => current && { ...current, devices: current.devices.filter((device) => device.id !== id) });
      setPending(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo cerrar el acceso.");
    } finally {
      setBusy(false);
    }
  }

  if (!data || (data.devices.length === 0 && !insideApp)) return null;

  return (
    <section className="vc-panel" aria-labelledby="profile-devices-title">
      <div className="vc-panel-head">
        <div>
          <h2 id="profile-devices-title"><Fingerprint size={16} aria-hidden="true" /> Acceso con huella</h2>
          <p>{`Teléfonos donde la app de Android entra con la huella, sin contraseña, durante ${data.days} días. Las carpetas protegidas se suman después de escribir su PIN una vez en ese teléfono.`}</p>
        </div>
      </div>
      <div className="vc-panel-body">
        {error ? <div className="form-error">{error}</div> : null}
        <div className="vc-companion-list">
          {data.devices.map((device) => (
            <article className="vc-companion-row vc-device-row" key={device.id}>
              <Fingerprint className="vc-device-icon" size={18} aria-hidden="true" />
              <div className="vc-companion-identity">
                <strong>{device.name}</strong>
                <span>{`Pide la contraseña de nuevo el ${dayLabel(device.expiresAt, locale)}${device.lastUsedAt ? ` · usado ${dateLabel(device.lastUsedAt, locale)}` : ""}`}</span>
              </div>
              <div className="vc-companion-badges">
                {device.id === data.current ? <span className="vc-badge is-success">Este teléfono</span> : null}
                <span className={`vc-badge ${device.protectedFolders ? "is-success" : ""}`}>{device.protectedFolders ? "Con carpetas protegidas" : "Sin carpetas protegidas"}</span>
              </div>
              {pending === device.id ? (
                <div className="vc-inline-confirm">
                  <span>¿Cerrar el acceso?</span>
                  <button className="vc-button is-small is-danger" disabled={busy} onClick={() => void revoke(device.id)} type="button">Cerrar</button>
                  <button className="vc-button is-small" onClick={() => setPending(null)} type="button">Cancelar</button>
                </div>
              ) : (
                <button
                  className="vc-icon-button is-ghost"
                  disabled={busy}
                  onClick={() => setPending(device.id)}
                  aria-label={`Cerrar el acceso con huella de ${device.name}`}
                  title="Cerrar el acceso con huella"
                  type="button"
                >
                  <Trash2 size={16} />
                </button>
              )}
            </article>
          ))}
          {data.devices.length === 0 ? (
            <div className="empty">Activa «Pedir mi huella para abrir VideoCAT» en Ajustes de la app: después de escribir la contraseña, la huella te deja entrar sin ella.</div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
