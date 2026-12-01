import { getLayerSplitRects, worldToLayerPoint } from './map_coordinate_math.js';

export const KIND_STYLES = {
  chest:   { color: '#f59e0b', ring: '#fbbf24', label: 'Chest',   short: 'C' },
  materia: { color: '#c084fc', ring: '#d8b4fe', label: 'Materia', short: 'M' },
  weapon:  { color: '#fb7185', ring: '#fda4af', label: 'Weapon',  short: 'W' },
  disc:    { color: '#22d3ee', ring: '#67e8f9', label: 'Music',   short: '♪' },
  bench:   { color: '#34d399', ring: '#6ee7b7', label: 'Rest',    short: '+' },
  shop:    { color: '#60a5fa', ring: '#93c5fd', label: 'Shop',    short: '$' },
};

const MAX_CACHED_TEXTURES = 8;

function buildMipCanvas(source, scale) {
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, 0, 0, w, h);
  return c;
}

export class MapCanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.imgCache = new Map();
    this.screenPins = [];
    this.onImageLoad = null;
    this.lowQuality = false;
    this.cssWidth = Math.max(1, canvas.clientWidth || 800);
    this.cssHeight = Math.max(1, canvas.clientHeight || 600);
    this.dpr = this.computeDpr();
    this.applyCanvasResolution();

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          this.cssWidth = Math.max(1, entry.contentRect.width);
          this.cssHeight = Math.max(1, entry.contentRect.height);
        }
        this.applyCanvasResolution();
        if (this.onImageLoad) this.onImageLoad();
      });
      this.ro.observe(canvas);
    }
  }

  computeDpr() {
    if (this.lowQuality) return 1;
    return Math.min(window.devicePixelRatio || 1, 1.5);
  }

  setLowQuality(enabled) {
    this.lowQuality = Boolean(enabled);
    this.dpr = this.computeDpr();
    this.applyCanvasResolution();
    if (this.onImageLoad) this.onImageLoad();
  }

  applyCanvasResolution() {
    this.dpr = this.computeDpr();
    const w = Math.max(1, Math.floor(this.cssWidth * this.dpr));
    const h = Math.max(1, Math.floor(this.cssHeight * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  getViewportSize() {
    return { width: this.cssWidth, height: this.cssHeight, dpr: this.dpr };
  }

  getTextureEntry(url) {
    let entry = this.imgCache.get(url);
    if (entry) {
      // Refresh LRU position
      this.imgCache.delete(url);
      this.imgCache.set(url, entry);
      return entry;
    }

    while (this.imgCache.size >= MAX_CACHED_TEXTURES) {
      const oldestKey = this.imgCache.keys().next().value;
      this.imgCache.delete(oldestKey);
    }

    const img = new Image();
    img.decoding = 'async';
    entry = { img, loaded: false, mipHalf: null, mipQuarter: null };
    img.onload = () => {
      entry.loaded = true;
      if (img.width >= 2048 || img.height >= 2048) {
        entry.mipHalf = buildMipCanvas(img, 0.5);
      }
      if (img.width >= 4096 || img.height >= 4096) {
        entry.mipQuarter = buildMipCanvas(entry.mipHalf || img, entry.mipHalf ? 0.5 : 0.25);
      }
      if (this.onImageLoad) this.onImageLoad();
    };
    img.src = url;
    this.imgCache.set(url, entry);
    return entry;
  }

  pickMipSource(entry, zoom) {
    if (!entry.loaded) return null;
    const scale = zoom * this.dpr;
    if (this.lowQuality) {
      if (scale <= 0.45 && entry.mipQuarter) return { src: entry.mipQuarter, ratio: 0.25 };
      if (entry.mipHalf) return { src: entry.mipHalf, ratio: 0.5 };
      return { src: entry.img, ratio: 1 };
    }
    if (scale <= 0.35 && entry.mipQuarter) return { src: entry.mipQuarter, ratio: 0.25 };
    if (scale <= 0.72 && entry.mipHalf) return { src: entry.mipHalf, ratio: 0.5 };
    return { src: entry.img, ratio: 1 };
  }

  render({ areaInfo, layer, camera, pins, collectedSet, selectedId, player }) {
    const width = this.cssWidth;
    const height = this.cssHeight;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    ctx.fillStyle = '#020b17';
    ctx.fillRect(0, 0, width, height);

    if (!areaInfo || !layer) {
      ctx.restore();
      return;
    }

    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const toScreenX = (lx) => (lx - camera.x) * camera.zoom + halfW;
    const toScreenY = (ly) => (ly - camera.y) * camera.zoom + halfH;

    const rects = getLayerSplitRects(layer, areaInfo.axisConfig);
    ctx.imageSmoothingEnabled = camera.zoom < 1.8;
    for (const r of rects) {
      const dstLeft = toScreenX(r.x);
      const dstTop = toScreenY(r.y);
      const dstW = r.width * camera.zoom;
      const dstH = r.height * camera.zoom;
      if (dstLeft + dstW <= 0 || dstLeft >= width || dstTop + dstH <= 0 || dstTop >= height) {
        continue;
      }

      const entry = this.getTextureEntry(r.split.url);
      const mip = this.pickMipSource(entry, camera.zoom);
      if (!mip) {
        ctx.fillStyle = '#071426';
        ctx.fillRect(dstLeft, dstTop, dstW, dstH);
        continue;
      }

      // Clip drawImage to the visible viewport rectangle to avoid overdrawing off-screen pixels
      const clipX0 = Math.max(0, dstLeft);
      const clipY0 = Math.max(0, dstTop);
      const clipX1 = Math.min(width, dstLeft + dstW);
      const clipY1 = Math.min(height, dstTop + dstH);
      const visW = clipX1 - clipX0;
      const visH = clipY1 - clipY0;
      if (visW <= 0 || visH <= 0) continue;

      const scaleToSrc = mip.ratio / camera.zoom;
      const srcX = (clipX0 - dstLeft) * scaleToSrc;
      const srcY = (clipY0 - dstTop) * scaleToSrc;
      const srcW = visW * scaleToSrc;
      const srcH = visH * scaleToSrc;
      ctx.drawImage(mip.src, srcX, srcY, srcW, srcH, clipX0, clipY0, visW, visH);
    }

    this.screenPins = [];
    for (const item of pins) {
      if (item.layer !== layer.layer) continue;
      const pt = worldToLayerPoint(item.x, item.y, layer, areaInfo.axisConfig);
      if (!pt) continue;
      const sx = toScreenX(pt.x);
      const sy = toScreenY(pt.y);
      if (sx < -40 || sx > width + 40 || sy < -40 || sy > height + 40) continue;

      const isCollected = collectedSet.has(item.id);
      const isSelected = item.id === selectedId;
      this.drawPin(ctx, item, sx, sy, isCollected, isSelected);
      this.screenPins.push({ item, sx, sy });
    }

    if (player && player.hasPos && player.area === areaInfo.id) {
      const pt = worldToLayerPoint(player.x, player.y, layer, areaInfo.axisConfig);
      if (pt) {
        this.drawPlayer(ctx, toScreenX(pt.x), toScreenY(pt.y), player.yaw || 0, player.layer === layer.layer);
      }
    }

    ctx.restore();
  }

  drawPin(ctx, item, sx, sy, isCollected, isSelected) {
    const st = KIND_STYLES[item.kind] || KIND_STYLES.chest;
    const radius = isSelected ? 12 : 9.5;

    ctx.save();
    ctx.globalAlpha = isCollected ? 0.35 : 0.96;

    if (isSelected) {
      ctx.beginPath();
      ctx.arc(sx, sy, radius + 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(34, 211, 238, 0.25)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#22d3ee';
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fillStyle = isCollected ? '#171717' : '#090d16';
    ctx.fill();
    ctx.lineWidth = isSelected ? 2.5 : 2;
    ctx.strokeStyle = isCollected ? '#52525b' : st.color;
    ctx.stroke();

    ctx.fillStyle = isCollected ? '#71717a' : st.ring;
    ctx.font = '700 10px "DM Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isCollected ? '✓' : st.short, sx, sy + 0.5);
    ctx.restore();
  }

  drawPlayer(ctx, sx, sy, yawDeg, onSameFloor) {
    ctx.save();
    ctx.translate(sx, sy);
    ctx.globalAlpha = onSameFloor ? 1 : 0.45;

    const grad = ctx.createRadialGradient(0, 0, 3, 0, 0, 26);
    grad.addColorStop(0, 'rgba(34, 211, 238, 0.55)');
    grad.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 26, 0, Math.PI * 2);
    ctx.fill();

    ctx.rotate((yawDeg * Math.PI) / 180);

    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 30, -0.42, 0.42);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(-9, -8);
    ctx.lineTo(-4.5, 0);
    ctx.lineTo(-9, 8);
    ctx.closePath();
    ctx.fillStyle = '#22d3ee';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  pickPinAt(sx, sy, maxDist = 22) {
    let best = null;
    let bestD2 = maxDist * maxDist;
    for (let i = this.screenPins.length - 1; i >= 0; i--) {
      const p = this.screenPins[i];
      const dx = p.sx - sx;
      const dy = p.sy - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        best = p.item;
      }
    }
    return best;
  }
}
