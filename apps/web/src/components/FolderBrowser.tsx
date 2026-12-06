import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Folder, HardDrive, Search, X } from "lucide-react";
import { formatBytes } from "@videocat/shared";
import { api } from "../lib/api";
import { matchFolders, type FolderEntry } from "../lib/folder-search";
import { LoadingState } from "./Skeleton";

export type { FolderEntry };

type FoldersResponse = {
  folders: FolderEntry[];
  disks: Array<{ id: string; name: string }>;
};

// Shown at once; the search narrows the rest down.
const shownAtOnce = 300;

export function DiskChips({ names }: { names: string[] }) {
  return (
    <span className="vc-disk-chips">
      {names.map((name) => (
        <span key={name} className="vc-disk-chiplet" title={`En ${name}`}>
          <HardDrive size={11} aria-hidden="true" />
          {name}
        </span>
      ))}
    </span>
  );
}

// The catalog's «Carpetas» view: every folder on the chosen disks, by name, with an instant search;
// choosing one shows its videos (the catalog's folder filter), each with the disk it is on.
export function FolderBrowser({ diskQuery, refreshKey, locale, onOpen, protectedOnly = false }: {
  diskQuery: string;
  refreshKey: number;
  locale: string;
  // «Videos privados»: only the protected folders.
  protectedOnly?: boolean;
  onOpen: (folder: FolderEntry, diskNames: string[]) => void;
}) {
  const [data, setData] = useState<FoldersResponse | null>(null);
  const [error, setError] = useState("");
  const searchKey = protectedOnly ? "videocat-private-folder-search" : "videocat-folder-search";
  const [query, setQuery] = useState(() => {
    try {
      return sessionStorage.getItem(searchKey) ?? "";
    } catch {
      return "";
    }
  });

  useEffect(() => {
    let cancelled = false;
    setError("");
    const params = new URLSearchParams();
    if (diskQuery) params.set("diskIds", diskQuery);
    if (protectedOnly) params.set("protected", "1");
    api<FoldersResponse>(`/api/folders?${params.toString()}`)
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "No se pudieron cargar las carpetas.");
      });
    return () => {
      cancelled = true;
    };
  }, [diskQuery, protectedOnly, refreshKey]);

  // The search stays while moving between the list and a folder's videos.
  useEffect(() => {
    try {
      sessionStorage.setItem(searchKey, query);
    } catch {
      // Private mode: the search simply starts empty next time.
    }
  }, [query, searchKey]);

  const diskNames = useMemo(() => new Map((data?.disks ?? []).map((disk) => [disk.id, disk.name])), [data]);
  const matches = useMemo(() => matchFolders(data?.folders ?? [], query), [data, query]);
  const shown = matches.slice(0, shownAtOnce);
  const namesOf = (folder: FolderEntry) => folder.diskIds.map((id) => diskNames.get(id) ?? "Disco").sort((a, b) => a.localeCompare(b, locale));

  return (
    <div className="vc-folder-browser">
      <div className="vc-folder-search">
        <Search size={16} aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar carpeta por nombre"
          aria-label="Buscar carpeta por nombre"
          autoComplete="off"
          spellCheck={false}
          type="search"
        />
        {query ? (
          <button className="vc-icon-button is-ghost is-small" onClick={() => setQuery("")} type="button" aria-label="Borrar la búsqueda" title="Borrar la búsqueda">
            <X size={15} />
          </button>
        ) : null}
      </div>
      {error ? <div className="form-error">{error}</div> : null}
      {data ? (
        <p className="vc-folder-count" role="status">
          {query
            ? `${matches.length.toLocaleString(locale)} de ${data.folders.length.toLocaleString(locale)} carpetas`
            : `${data.folders.length.toLocaleString(locale)} ${data.folders.length === 1 ? "carpeta" : "carpetas"}`}
        </p>
      ) : !error ? (
        <LoadingState rows={5} />
      ) : null}
      <div className="vc-folder-list">
        {shown.map((folder) => (
          <button key={folder.path} className="vc-folder-row" onClick={() => onOpen(folder, namesOf(folder))} type="button">
            <Folder className="vc-folder-row-icon" size={20} aria-hidden="true" />
            <span className="vc-folder-row-main">
              <strong>{folder.name}</strong>
              {folder.parent ? <span className="vc-folder-row-parent">{folder.parent}</span> : null}
              <DiskChips names={namesOf(folder)} />
            </span>
            <span className="vc-folder-row-meta">
              <span>{`${folder.count.toLocaleString(locale)} ${folder.count === 1 ? "video" : "videos"}`}</span>
              <span>{formatBytes(folder.bytes)}</span>
            </span>
          </button>
        ))}
        {data && matches.length === 0 ? (
          <div className="empty">{query ? "Ninguna carpeta coincide con la búsqueda." : protectedOnly ? "No hay carpetas protegidas en los discos elegidos." : "No hay carpetas en los discos elegidos."}</div>
        ) : null}
        {matches.length > shown.length ? (
          <p className="vc-folder-more">{`Se ven ${shown.length.toLocaleString(locale)} de ${matches.length.toLocaleString(locale)}: escribe para acotar.`}</p>
        ) : null}
      </div>
    </div>
  );
}

// Above a folder's videos: back to the list, which folder it is, and on which disks.
export function FolderHeader({ folder, diskNames, onBack, backLabel = "Carpetas" }: { folder: { path: string; name: string; parent: string }; diskNames: string[]; onBack: () => void; backLabel?: string }) {
  return (
    <div className="vc-folder-header">
      <button className="vc-button" onClick={onBack} type="button">
        <ArrowLeft size={16} aria-hidden="true" />
        {backLabel}
      </button>
      <span className="vc-folder-header-title">
        <strong title={folder.path}>{folder.name}</strong>
        {folder.parent ? <span>{folder.parent}</span> : null}
      </span>
      {diskNames.length > 0 ? <DiskChips names={diskNames} /> : null}
    </div>
  );
}
