import assert from "node:assert/strict";
import test from "node:test";
import { clampPan, fitted, maxZoom, wheelFactor, zoomAt } from "../../apps/web/src/lib/zoom.ts";

const size = { width: 400, height: 300 };

test("zooming keeps the point under the pointer still", () => {
  const point = { x: 100, y: -50 };
  const zoomed = zoomAt(fitted, 2, point, size);
  assert.equal(zoomed.scale, 2);
  // The image point that was under the pointer: (point - offset) / scale, before and after.
  assert.deepEqual({ x: (point.x - zoomed.x) / zoomed.scale, y: (point.y - zoomed.y) / zoomed.scale }, { x: 100, y: -50 });
  assert.deepEqual(zoomed, { scale: 2, x: -100, y: 50 });

  const again = zoomAt(zoomed, 1.5, point, size);
  assert.ok(Math.abs((point.x - again.x) / again.scale - 100) < 1e-9);
  assert.ok(Math.abs((point.y - again.y) / again.scale + 50) < 1e-9);
});

test("the zoom stays between the fitted size and the maximum", () => {
  assert.deepEqual(zoomAt(fitted, 0.5, { x: 50, y: 50 }, size), fitted);
  assert.equal(zoomAt({ scale: 6, x: 0, y: 0 }, 4, { x: 0, y: 0 }, size).scale, maxZoom);
  // Back to the fitted size, the image is centred again.
  assert.deepEqual(zoomAt({ scale: 2, x: 80, y: -40 }, 0.25, { x: 10, y: 10 }, size), fitted);
});

test("the image never moves so far that its edge comes inside the frame", () => {
  // At 2× a 400×300 image may move 200 px sideways and 150 px up or down.
  assert.deepEqual(clampPan({ scale: 2, x: 999, y: -999 }, size), { scale: 2, x: 200, y: -150 });
  assert.deepEqual(clampPan({ scale: 2, x: -50, y: 20 }, size), { scale: 2, x: -50, y: 20 });
  assert.deepEqual(clampPan({ scale: 1, x: 30, y: 30 }, size), fitted);
  // Zooming at a corner pins the opposite edges.
  assert.deepEqual(zoomAt(fitted, 3, { x: 200, y: 150 }, size), { scale: 3, x: -400, y: -300 });
});

test("a wheel notch zooms about 15 % and the two directions undo each other", () => {
  const closer = wheelFactor(-100, 0);
  const farther = wheelFactor(100, 0);
  assert.ok(closer > 1.1 && closer < 1.2, String(closer));
  assert.ok(Math.abs(closer * farther - 1) < 1e-12);
  // Lines (Firefox) and pages count as many pixels.
  assert.equal(wheelFactor(-3, 1), wheelFactor(-120, 0));
  assert.ok(wheelFactor(-1, 2) > wheelFactor(-3, 1));
});
