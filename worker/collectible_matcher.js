export function hexToBytes(hexStr) {
  if (!hexStr || typeof hexStr !== "string") return null;
  const len = Math.floor(hexStr.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const b = parseInt(hexStr.slice(i * 2, i * 2 + 2), 16);
    out[i] = Number.isNaN(b) ? 0 : b;
  }
  return out;
}

export function isBitSet(buf, bitIndex) {
  if (!buf || bitIndex === null || bitIndex === undefined || bitIndex < 0) return false;
  const byteIdx = bitIndex >> 3;
  if (byteIdx >= buf.length) return false;
  return (buf[byteIdx] & (1 << (bitIndex & 7))) !== 0;
}

export function computeCollectedIds(collectibles, storyFlags, openedUidsByArea, resFlagBytes, locFlagBytes) {
  if (!collectibles || typeof collectibles !== "object") return [];
  const collected = [];
  for (const [area, items] of Object.entries(collectibles)) {
    if (!Array.isArray(items)) continue;
    const areaUids = openedUidsByArea.get(area);
    for (const item of items) {
      let isDone = false;
      if (areaUids && typeof item.uniqueIndex === "number" && areaUids.has(item.uniqueIndex)) {
        isDone = true;
      }
      if (!isDone && item.storyFlag && storyFlags && storyFlags[item.storyFlag]) {
        const sf = storyFlags[item.storyFlag];
        isDone = isBitSet(sf.isLocal ? locFlagBytes : resFlagBytes, sf.index);
      }
      if (isDone) collected.push(item.id);
    }
  }
  return collected;
}
