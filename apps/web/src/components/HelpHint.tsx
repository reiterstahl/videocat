import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CircleHelp } from "lucide-react";

type HelpHintProps = {
  label: string;
  children: ReactNode;
};

const width = 300;
const margin = 12;

// A small "?" that opens a short explanation. It works with a tap (phones have no hover), closes
// on Esc or a click outside, and is portaled to <body> so a sticky or clipped parent never hides it.
export function HelpHint({ label, children }: HelpHintProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const place = () => {
      const rect = buttonRef.current!.getBoundingClientRect();
      const panelWidth = Math.min(width, window.innerWidth - margin * 2);
      const left = Math.min(Math.max(rect.left + rect.width / 2 - panelWidth / 2, margin), window.innerWidth - panelWidth - margin);
      setPosition({ left, top: rect.bottom + 6, width: panelWidth });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // "click", not "mousedown": closing earlier can shift the layout under the pointer.
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        className="vc-help-hint"
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <CircleHelp size={14} aria-hidden="true" />
      </button>
      {open && position
        ? createPortal(
            <div ref={panelRef} id={id} className="vc-help-hint-panel" role="note" style={{ left: position.left, top: position.top, width: position.width }}>
              {children}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
