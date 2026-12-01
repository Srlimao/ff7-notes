import { getLayerSplitRects, worldToLayerPoint } from './map_coordinate_math.js';

export const KIND_STYLES = {
  chest:   { color: '#f59e0b', ring: '#fbbf24', label: 'Chest',   short: 'C' },
  materia: { color: '#c084fc', ring: '#d8b4fe', label: 'Materia', short: 'M' },
  weapon:  { color: '#fb7185', ring: '#fda4af', label: 'Weapon',  short: 'W' },
  disc:    { color: '#22d3ee', ring: '#67e8f9', label: 'Music',   short: '♪' },
  bench:   { color: '#34d399', ring: '#6ee7b7', label: 'Rest',    short: '+' },
  shop:    { color: '#60a5fa', ring: '#93c5fd', label: 'Shop',    short: '$' },
};

export class MapCanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.imgCache = new Map();
    this.screenPins = [];
    this.onImageLoad = null;
  }

  getImage(url) {
    let entry = this.imgCache.get(url);
    if (!entry) {
      const img = new Image();
      entry = { img, loaded: false };
      img.onload = () => {
        entry.loaded = true;
        if (this.onImageLoad) this.onImageLoad();
      };
      img.src = url;
      this.imgCache.set(url, entry);
    }
    return entry.loaded ? entry.img : null;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return { width: rect.width, height: rect.height, dpr };
  }

  render({ areaInfo, layer, camera, pins, collectedSet, selectedId, player }) {
    const { width, height, dpr } = this.resize();
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Blueprint dark background
    ctx.fillStyle = '#020b17';
    ctx.fillRect(0, 0, width, height);

    if (!areaInfo || !layer) {
      ctx.restore();
      return;
    }

    const toScreen = (lx, ly) => ({
      sx: (lx - camera.x) * camera.zoom + width * 0.5,
      sy: (ly - camera.y) * camera.zoom + height * 0.5,
    });

    // Draw floor split textures
    const rects = getLayerSplitRects(layer, areaInfo.axisConfig);
    ctx.imageSmoothingEnabled = camera.zoom < 1.8;
    for (const r of rects) {
      const img = this.getImage(r.split.url);
      const topLeft = toScreen(r.x, r.y);
      const sw = r.width * camera.zoom;
      const sh = r.height * camera.zoom;
      if (img) {
        ctx.drawImage(img, topLeft.sx, topLeft.sy, sw, sh);
      } else {
        ctx.fillStyle = '#071426';
        ctx.fillRect(topLeft.sx, topLeft.sy, sw, sh);
      }
    }

    // Draw collectible markers
    this.screenPins = [];
    for (const item of pins) {
      if (item.layer !== layer.layer) continue;
      const pt = worldToLayerPoint(item.x, item.y, layer, areaInfo.axisConfig);
      if (!pt) continue;
      const { sx, sy } = toScreen(pt.x, pt.y);
      if (sx < -40 || sx > width + 40 || sy < -40 || sy > height + 40) continue;

      const isCollected = collectedSet.has(item.id);
      const isSelected = item.id === selectedId;
      this.drawPin(ctx, item, sx, sy, isCollected, isSelected);
      this.screenPins.push({ item, sx, sy });
    }

    // Draw live player marker
    if (player && player.hasPos && player.area === areaInfo.id) {
      const pt = worldToLayerPoint(player.x, player.y, layer, areaInfo.axisConfig);
      if (pt) {
        const { sx, sy } = toScreen(pt.x, pt.y);
        const onSameFloor = player.layer === layer.layer;
        this.drawPlayer(ctx, sx, sy, player.yaw || 0, onSameFloor);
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

    // Outer mako halo
    const grad = ctx.createRadialGradient(0, 0, 3, 0, 0, 26);
    grad.addColorStop(0, 'rgba(34, 211, 238, 0.55)');
    grad.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 26, 0, Math.PI * 2);
    ctx.fill();

    // Rotate arrow: UE4 yaw 0 = +X, 90 = +Y (canvas screen down)
    ctx.rotate((yawDeg * Math.PI) / 180);

    // Directional cone
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 30, -0.42, 0.42);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.fill();

    // Player chevron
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
