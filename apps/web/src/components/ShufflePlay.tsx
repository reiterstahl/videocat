import { Dices } from "lucide-react";

// «Reproducción aleatoria» in the More sheet and the sidebar: a random queue of what can play now.
export function ShufflePlayButton({ collapsed = false, onStart }: { collapsed?: boolean; onStart: () => void }) {
  return (
    <button className="vc-nav-item" onClick={onStart} type="button" title={collapsed ? "Reproducción aleatoria" : undefined}>
      <Dices size={18} />
      <span className="vc-nav-label">Reproducción aleatoria</span>
    </button>
  );
}
