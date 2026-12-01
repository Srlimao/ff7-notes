export function worldToSplitPixel(wx, wy, split, pixelPerCm, axisConfig) {
  const cfg = axisConfig || { swapXY: false, signX: 1, signY: 1, originMode: 'topleft' };
  const dx = cfg.swapXY ? (wy - split.originY) : (wx - split.originX);
  const dy = cfg.swapXY ? (wx - split.originX) : (wy - split.originY);
  let px = cfg.signX * dx * pixelPerCm;
  let py = cfg.signY * dy * pixelPerCm;
  if (cfg.originMode === 'center') {
    px += split.width * 0.5;
    py += split.height * 0.5;
  }
  return { x: px, y: py };
}

/**
 * Computes each split texture's position in layer-local virtual pixel space.
 * Split 0 sits at (0, 0); additional splits offset relative to Split 0's origin.
 */
export function getLayerSplitRects(layer, axisConfig) {
  if (!layer || !layer.splits || layer.splits.length === 0) return [];
  const base = layer.splits[0];
  const ppc = layer.pixelPerCm;
  const cfg = axisConfig || { swapXY: false, signX: 1, signY: 1 };

  return layer.splits.map((split) => {
    const dx = cfg.swapXY ? (split.originY - base.originY) : (split.originX - base.originX);
    const dy = cfg.swapXY ? (split.originX - base.originX) : (split.originY - base.originY);
    return {
      split,
      x: cfg.signX * dx * ppc,
      y: cfg.signY * dy * ppc,
      width: split.width,
      height: split.height,
    };
  });
}

export function worldToLayerPoint(wx, wy, layer, axisConfig) {
  if (!layer || !layer.splits || layer.splits.length === 0) return null;
  const base = layer.splits[0];
  return worldToSplitPixel(wx, wy, base, layer.pixelPerCm, axisConfig);
}

export function getLayerBounds(layer, axisConfig) {
  const rects = getLayerSplitRects(layer, axisConfig);
  if (rects.length === 0) return { minX: 0, minY: 0, maxX: 1024, maxY: 1024 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  return { minX, minY, maxX, maxY };
}

export function pickBestLayerForPosition(wx, wy, wz, areaInfo) {
  if (!areaInfo || !areaInfo.layers || areaInfo.layers.length === 0) return 0;

  if (areaInfo.volumes && areaInfo.volumes.length > 0) {
    let containedLayer = null;
    let smallestVol = Infinity;
    let nearestLayer = areaInfo.volumes[0].layer;
    let nearestDist2 = Infinity;

    for (const v of areaInfo.volumes) {
      const zPad = 15;
      if (wx >= v.minX && wx <= v.maxX && wy >= v.minY && wy <= v.maxY && wz >= v.minZ - zPad && wz <= v.maxZ + zPad) {
        const vol = Math.max(1, v.maxX - v.minX) * Math.max(1, v.maxY - v.minY) * Math.max(1, v.maxZ - v.minZ);
        if (vol < smallestVol) {
          smallestVol = vol;
          containedLayer = v.layer;
        }
      }
      const dx = wx < v.minX ? v.minX - wx : (wx > v.maxX ? wx - v.maxX : 0);
      const dy = wy < v.minY ? v.minY - wy : (wy > v.maxY ? wy - v.maxY : 0);
      const dz = wz < v.minZ ? v.minZ - wz : (wz > v.maxZ ? wz - v.maxZ : 0);
      const dist2 = dx * dx + dy * dy + (dz * 2.5) * (dz * 2.5);
      if (dist2 < nearestDist2) {
        nearestDist2 = dist2;
        nearestLayer = v.layer;
      }
    }
    return containedLayer !== null ? containedLayer : nearestLayer;
  }

  let best = areaInfo.layers[0].layer;
  let bestScore = Infinity;

  for (const lay of areaInfo.layers) {
    let inBounds = false;
    for (const s of lay.splits) {
      const pt = worldToSplitPixel(wx, wy, s, lay.pixelPerCm, areaInfo.axisConfig);
      if (pt.x >= 0 && pt.x < s.width && pt.y >= 0 && pt.y < s.height) {
        inBounds = true;
        break;
      }
    }
    const penalty = inBounds ? 0 : 100000;
    const score = penalty + Math.abs(wz - (lay.originZ ?? wz));
    if (score < bestScore) {
      bestScore = score;
      best = lay.layer;
    }
  }
  return best;
}
