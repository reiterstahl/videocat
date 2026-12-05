import { type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X, ZoomOut } from "lucide-react";
import { thumbnailSrc } from "../lib/api";
import { clampPan, fitted, wheelFactor, zoomAt, type ZoomState } from "../lib/zoom";
import type { Thumbnail } from "../types";

const swipeThreshold = 50;

type SwipeStart = { pointerId: number; x: number; y: number; horizontal: boolean | null };
// Moving a zoomed image (mouse or one finger) and pinching it (two fingers).
type PanStart = { pointerId: number; x: number; y: number; from: ZoomState };
type PinchStart = { distance: number; centre: { x: number; y: number }; from: ZoomState };

export function FullscreenGallery({
  thumbnail,
  index,
  total,
  canOpenPrevious,
  canOpenNext,
  onMove,
  onClose
}: {
  thumbnail: Thumbnail;
  index: number;
  total: number;
  canOpenPrevious: boolean;
  canOpenNext: boolean;
  onMove: (offset: -1 | 1) => void;
  onClose: () => void;
}) {
  const swipeRef = useRef<SwipeStart | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  const [enterFrom, setEnterFrom] = useState<"left" | "right" | null>(null);
  // The wheel, double click, +/- and a pinch zoom the image; dragging moves it while zoomed.
  const [zoom, setZoom] = useState<ZoomState>(fitted);
  const zoomRef = useRef<ZoomState>(fitted);
  zoomRef.current = zoom;
  const imageRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<PanStart | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<PinchStart | null>(null);
  const zoomed = zoom.scale > 1;
  // A finger or the mouse is moving or pinching the image: no easing, it follows the pointer.
  const [panning, setPanning] = useState(false);

  // The image's fitted size and centre on screen. Both come from the layout, never from the drawn
  // box: during the zoom's easing that box is halfway between two zooms.
  function geometry() {
    const image = imageRef.current;
    const stage = stageRef.current;
    if (!image || !stage) return null;
    const frame = stage.getBoundingClientRect();
    return {
      size: { width: image.offsetWidth, height: image.offsetHeight },
      centre: { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 }
    };
  }

  function zoomBy(factor: number, clientX?: number, clientY?: number) {
    const shape = geometry();
    if (!shape) return;
    const point = clientX === undefined || clientY === undefined
      ? { x: 0, y: 0 }
      : { x: clientX - shape.centre.x, y: clientY - shape.centre.y };
    setZoom((current) => zoomAt(current, factor, point, shape.size));
  }

  // Each capture starts fitted.
  useEffect(() => {
    setZoom(fitted);
    panRef.current = null;
    pinchRef.current = null;
    setPanning(false);
  }, [thumbnail.url]);

  // The wheel needs a listener that may cancel the page's own scrolling (React's is passive).
  useEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomBy(wheelFactor(event.deltaY, event.deltaMode), event.clientX, event.clientY);
    };
    backdrop.addEventListener("wheel", onWheel, { passive: false });
    return () => backdrop.removeEventListener("wheel", onWheel);
  }, []);

  function move(offset: -1 | 1) {
    setEnterFrom(offset === 1 ? "right" : "left");
    onMove(offset);
  }

  // Touch and pen swipes; the mouse keeps using the arrows and the keyboard. Zoomed, a finger or
  // the mouse moves the image instead, and two fingers pinch.
  function startSwipe(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      swipeRef.current = null;
      setDragOffset(0);
      panRef.current = null;
      setPanning(true);
      pinchRef.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, from: zoomRef.current };
      return;
    }
    // The buttons over the image keep their clicks: holding the pointer would steal them.
    const onButton = event.target instanceof Element && event.target.closest("button");
    if (zoomRef.current.scale > 1 && event.isPrimary && !onButton) {
      panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, from: zoomRef.current };
      setPanning(true);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    if (event.pointerType === "mouse" || !event.isPrimary) return;
    swipeRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, horizontal: null };
  }

  function trackSwipe(event: ReactPointerEvent<HTMLDivElement>) {
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pinch = pinchRef.current;
    if (pinch && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const shape = geometry();
      if (!shape || pinch.distance === 0) return;
      const factor = Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance;
      const point = { x: pinch.centre.x - shape.centre.x, y: pinch.centre.y - shape.centre.y };
      setZoom(zoomAt(pinch.from, factor, point, shape.size));
      return;
    }
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      const shape = geometry();
      if (!shape) return;
      setZoom(clampPan({ scale: pan.from.scale, x: pan.from.x + event.clientX - pan.x, y: pan.from.y + event.clientY - pan.y }, shape.size));
      return;
    }
    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (swipe.horizontal === null && Math.hypot(dx, dy) > 10) swipe.horizontal = Math.abs(dx) > Math.abs(dy);
    if (!swipe.horizontal) return;
    const blocked = (dx > 0 && !canOpenPrevious) || (dx < 0 && !canOpenNext);
    setDragOffset(blocked ? dx * 0.25 : dx);
  }

  function endSwipe(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (pinchRef.current) {
      if (pointers.current.size < 2) {
        pinchRef.current = null;
        setPanning(false);
      }
      return;
    }
    if (panRef.current?.pointerId === event.pointerId) {
      panRef.current = null;
      setPanning(false);
      return;
    }
    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== event.pointerId) return;
    swipeRef.current = null;
    const dx = event.clientX - swipe.x;
    setDragOffset(0);
    if (!swipe.horizontal || Math.abs(dx) < swipeThreshold) return;
    if (dx < 0 && canOpenNext) move(1);
    else if (dx > 0 && canOpenPrevious) move(-1);
  }

  function cancelSwipe(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    pinchRef.current = null;
    panRef.current = null;
    setPanning(false);
    swipeRef.current = null;
    setDragOffset(0);
  }

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomBy(1.4);
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        zoomBy(1 / 1.4);
      } else if (event.key === "0") {
        event.preventDefault();
        setZoom(fitted);
      } else if (event.key === "ArrowLeft" && canOpenPrevious) {
        event.preventDefault();
        event.stopImmediatePropagation();
        move(-1);
      } else if (event.key === "ArrowRight" && canOpenNext) {
        event.preventDefault();
        event.stopImmediatePropagation();
        move(1);
      }
    }

    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [canOpenNext, canOpenPrevious, onClose, onMove]);

  // On the gallery, not the image: while zoomed the press holds the pointer for dragging, so the
  // double click lands on the gallery itself.
  function toggleZoom(event: ReactMouseEvent<HTMLElement>) {
    if (event.target instanceof Element && event.target.closest("button")) return;
    if (zoomRef.current.scale > 1) setZoom(fitted);
    else if (event.target === imageRef.current) zoomBy(2.5, event.clientX, event.clientY);
  }

  function closeFromSurface(event: ReactMouseEvent<HTMLElement>) {
    // Zoomed, a press around the image starts moving it rather than closing.
    if (event.target !== event.currentTarget || zoomRef.current.scale > 1) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }

  return (
    <div
      ref={backdropRef}
      className={`gallery-backdrop ${zoomed ? "is-zoomed" : ""} ${panning ? "is-panning" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Galería de capturas"
      onMouseDown={closeFromSurface}
      onPointerDown={startSwipe}
      onPointerMove={trackSwipe}
      onPointerUp={endSwipe}
      onPointerCancel={cancelSwipe}
      onDoubleClick={toggleZoom}
    >
      <button className="icon-button gallery-close" onClick={onClose} type="button" title="Cerrar">
        <X size={22} />
      </button>
      <button
        className="gallery-nav gallery-nav-prev"
        onClick={() => move(-1)}
        disabled={!canOpenPrevious}
        type="button"
        title="Captura anterior"
      >
        <ChevronLeft size={30} />
      </button>
      <div className="gallery-stage" onMouseDown={closeFromSurface} ref={stageRef}>
        <img
          key={thumbnail.url}
          ref={imageRef}
          className={`${dragOffset || panning ? "is-dragging" : ""} ${enterFrom ? `is-entering-from-${enterFrom}` : ""}`}
          src={thumbnailSrc(thumbnail.url)}
          alt=""
          draggable={false}
          style={zoomed
            ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }
            : dragOffset ? { transform: `translateX(${dragOffset}px)` } : undefined}
          onAnimationEnd={() => setEnterFrom(null)}
        />
      </div>
      <button
        className="gallery-nav gallery-nav-next"
        onClick={() => move(1)}
        disabled={!canOpenNext}
        type="button"
        title="Captura siguiente"
      >
        <ChevronRight size={30} />
      </button>
      {zoomed ? (
        <button className="gallery-zoom" onClick={() => setZoom(fitted)} type="button" title="Volver al tamaño normal (tecla 0)">
          <ZoomOut size={15} aria-hidden="true" />
          {`${Math.round(zoom.scale * 100)} %`}
        </button>
      ) : null}
      <div className="gallery-count">
        {index + 1} / {total}
      </div>
    </div>
  );
}
