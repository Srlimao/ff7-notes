export class MapTouchController {
  constructor(canvas, camera, { onCameraChange, onUserPan, onTap, isCenterLocked }) {
    this.canvas = canvas;
    this.camera = camera;
    this.onCameraChange = onCameraChange;
    this.onUserPan = onUserPan;
    this.onTap = onTap;
    this.isCenterLocked = isCenterLocked || (() => false);

    this.pointers = new Map();
    this.movedDistance = 0;
    this.lastMid = null;
    this.lastPinchDist = null;
    this.bindEvents();
  }

  bindEvents() {
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
  }

  onPointerDown(e) {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.movedDistance = 0;
    this.resetGestureAnchor();
  }

  onPointerMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const prev = this.pointers.get(e.pointerId);
    this.movedDistance += Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pts = [...this.pointers.values()];
    if (pts.length === 1 && this.lastMid) {
      const dx = pts[0].x - this.lastMid.x;
      const dy = pts[0].y - this.lastMid.y;
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        if (this.movedDistance > 12 && this.onUserPan) this.onUserPan();
        if (!this.isCenterLocked()) {
          this.camera.x -= dx / this.camera.zoom;
          this.camera.y -= dy / this.camera.zoom;
          this.onCameraChange();
        }
      }
      this.lastMid = { ...pts[0] };
    } else if (pts.length >= 2) {
      const mid = { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);

      if (this.lastMid && this.lastPinchDist && this.lastPinchDist > 10) {
        if (!this.isCenterLocked()) {
          this.camera.x -= (mid.x - this.lastMid.x) / this.camera.zoom;
          this.camera.y -= (mid.y - this.lastMid.y) / this.camera.zoom;
        }
        const scale = dist / this.lastPinchDist;
        this.zoomAt(mid.x, mid.y, this.camera.zoom * scale);
      }
      this.lastMid = mid;
      this.lastPinchDist = dist;
    }
  }

  onPointerUp(e) {
    const wasSingleTap = this.pointers.size === 1 && this.movedDistance < 8;
    this.pointers.delete(e.pointerId);
    this.resetGestureAnchor();

    if (wasSingleTap && this.onTap) {
      const rect = this.canvas.getBoundingClientRect();
      this.onTap(e.clientX - rect.left, e.clientY - rect.top);
    }
  }

  onWheel(e) {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    this.zoomAt(e.clientX, e.clientY, this.camera.zoom * factor);
  }

  zoomBy(factor) {
    this.camera.zoom = Math.max(0.12, Math.min(4.5, this.camera.zoom * factor));
    this.onCameraChange();
  }

  zoomAt(clientX, clientY, nextZoom) {
    const clamped = Math.max(0.12, Math.min(4.5, nextZoom));
    if (this.isCenterLocked()) {
      this.camera.zoom = clamped;
      this.onCameraChange();
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left - rect.width * 0.5;
    const sy = clientY - rect.top - rect.height * 0.5;

    const wx = this.camera.x + sx / this.camera.zoom;
    const wy = this.camera.y + sy / this.camera.zoom;
    this.camera.zoom = clamped;
    this.camera.x = wx - sx / clamped;
    this.camera.y = wy - sy / clamped;
    this.onCameraChange();
  }

  resetGestureAnchor() {
    const pts = [...this.pointers.values()];
    if (pts.length === 1) {
      this.lastMid = { ...pts[0] };
      this.lastPinchDist = null;
    } else if (pts.length >= 2) {
      this.lastMid = { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };
      this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    } else {
      this.lastMid = null;
      this.lastPinchDist = null;
    }
  }
}
