// Zoom and pan of the fullscreen image (components/FullscreenGallery.tsx), as plain arithmetic.
// The image is drawn at its fitted size and then `translate(x, y) scale(scale)` around its centre.

export type ZoomState = { scale: number; x: number; y: number };

export const minZoom = 1;
export const maxZoom = 8;
export const fitted: ZoomState = { scale: 1, x: 0, y: 0 };

// How far the image may move: its zoomed edges never come inside the frame it was fitted in.
export function clampPan(state: ZoomState, size: { width: number; height: number }): ZoomState {
  if (state.scale <= minZoom) return fitted;
  const maxX = (size.width * state.scale - size.width) / 2;
  const maxY = (size.height * state.scale - size.height) / 2;
  return {
    scale: state.scale,
    x: Math.min(maxX, Math.max(-maxX, state.x)),
    y: Math.min(maxY, Math.max(-maxY, state.y))
  };
}

// Zooms by [factor] keeping the point under [point] (relative to the image's fitted centre) still.
export function zoomAt(
  state: ZoomState,
  factor: number,
  point: { x: number; y: number },
  size: { width: number; height: number }
): ZoomState {
  const scale = Math.min(maxZoom, Math.max(minZoom, state.scale * factor));
  const ratio = scale / state.scale;
  return clampPan({
    scale,
    x: point.x - (point.x - state.x) * ratio,
    y: point.y - (point.y - state.y) * ratio
  }, size);
}

// A wheel notch (or a trackpad's small steps) as a zoom factor: about 15 % per notch.
export function wheelFactor(deltaY: number, deltaMode: number): number {
  const pixels = deltaMode === 1 ? deltaY * 40 : deltaMode === 2 ? deltaY * 800 : deltaY;
  return Math.exp(-pixels * 0.0015);
}
