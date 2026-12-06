// Data that is still on its way shows as grey shapes in place of what is coming (cards, rows,
// numbers), as native apps do, never as a "Cargando..." text.

export function Skeleton({ className = "" }: { className?: string }) {
  return <span className={`vc-skel ${className}`} aria-hidden="true" />;
}

// The general case: a few lines where a list or a panel is about to appear.
export function LoadingState({ label = "Cargando...", rows = 4 }: { label?: string; rows?: number }) {
  return (
    <div className="vc-skel-rows" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="vc-skel vc-skel-row" aria-hidden="true" />
      ))}
    </div>
  );
}

// The catalog's first page: cards shaped like the ones on their way.
export function CatalogSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="vc-grid" role="status" aria-label="Cargando...">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="vc-card vc-card-skeleton" aria-hidden="true">
          <span className="vc-card-thumb vc-skel" />
          <span className="vc-card-body">
            <span className="vc-skel vc-skel-line" />
            <span className="vc-skel vc-skel-line is-short" />
          </span>
        </div>
      ))}
    </div>
  );
}

// The folder map while a level is on its way: blocks shaped like the map's tiles.
export function CanvasSkeleton({ label }: { label: string }) {
  return (
    <div className="vc-folders-canvas-loading vc-canvas-skeleton" role="status" aria-label={label}>
      {Array.from({ length: 4 }, (_, index) => <span key={index} className="vc-skel" aria-hidden="true" />)}
    </div>
  );
}

// Duplicados while its groups are on their way: groups with two copies each, as they will look.
export function DuplicatesSkeleton({ groups = 2 }: { groups?: number }) {
  return (
    <div className="vc-dup-skeleton" role="status" aria-label="Cargando duplicados...">
      {Array.from({ length: groups }, (_, group) => (
        <div key={group} className="vc-dup-group" aria-hidden="true">
          <span className="vc-dup-group-header"><span className="vc-skel vc-skel-title" /><span className="vc-skel vc-skel-count" /></span>
          <span className="vc-dup-files">
            {[0, 1].map((copy) => (
              <span key={copy} className="vc-dup-file vc-card-skeleton">
                <span className="vc-card-thumb vc-skel" />
                <span className="vc-dup-file-body">
                  <span className="vc-skel vc-skel-line" />
                  <span className="vc-skel vc-skel-line is-short" />
                </span>
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
}
