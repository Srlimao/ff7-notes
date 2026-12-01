export class PlayerMotionSmoother {
  constructor() {
    this.target = {
      area: '010-MAKO1',
      layer: 0,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      hasPos: false,
    };
    this.display = {
      x: 0,
      y: 0,
      yaw: 0,
      initialized: false,
    };
  }

  setTarget(next) {
    const prevArea = this.target.area;
    this.target = { ...next };

    if (!next.hasPos) {
      this.display.initialized = false;
      return false;
    }

    const dist = Math.hypot(next.x - this.display.x, next.y - this.display.y);
    if (!this.display.initialized || next.area !== prevArea || dist > 1500) {
      this.display.x = next.x;
      this.display.y = next.y;
      this.display.yaw = next.yaw || 0;
      this.display.initialized = true;
      return false;
    }
    return true;
  }

  step(dtSec) {
    if (!this.target.hasPos || !this.display.initialized) return false;

    const clampedDt = Math.max(0.001, Math.min(0.1, dtSec));
    const alpha = 1 - Math.exp(-12 * clampedDt);

    const dx = this.target.x - this.display.x;
    const dy = this.target.y - this.display.y;
    const dYaw = ((((this.target.yaw || 0) - this.display.yaw + 540) % 360) - 180);

    if (Math.hypot(dx, dy) <= 0.25 && Math.abs(dYaw) <= 0.15) {
      this.display.x = this.target.x;
      this.display.y = this.target.y;
      this.display.yaw = this.target.yaw || 0;
      return false;
    }

    this.display.x += dx * alpha;
    this.display.y += dy * alpha;
    this.display.yaw += dYaw * alpha;
    return true;
  }

  getDisplayPlayer() {
    return {
      ...this.target,
      x: this.display.x,
      y: this.display.y,
      yaw: this.display.yaw,
    };
  }
}
