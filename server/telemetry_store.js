const fs = require('fs');
const path = require('path');

function isBitSet(buf, bitIndex) {
  if (!buf || bitIndex === null || bitIndex === undefined || bitIndex < 0) return false;
  const byteIdx = bitIndex >> 3;
  if (byteIdx >= buf.length) return false;
  return (buf[byteIdx] & (1 << (bitIndex & 7))) !== 0;
}

const CHAPTER_TO_DEFAULT_AREA = {
  1: '010-MAKO1',
  2: '020-TOWN8',
  3: '030-SLUM7',
  4: '040-TOWN7',
  5: '050-TNNL4',
  6: '060-PLAT4',
  7: '070-MAKO5',
  8: '080-SLU5B',
  9: '080-SLU5B',
  10: '090-UNDG6',
  11: '100-GRAV7',
  12: '030-SLUM7',
  13: '120-UNDG7',
  14: '080-SLU5B',
  15: '130-PLAT7',
  16: '140-SBIL0',
  17: '140-SBIL0',
  18: '210-PSLM7',
};

class TelemetryStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.areas = this.loadJson('areas.json', {});
    this.collectibles = this.loadJson('collectibles.json', {});
    this.storyFlags = this.loadJson('storyflags.json', {});

    this.state = {
      connected: false,
      source: 'waiting',
      area: '010-MAKO1',
      chapter: 1,
      char: 0,
      hard: 0,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      hasPos: false,
      updatedAt: 0,
      collectedIds: [],
    };

    this.openedUidsByArea = new Map();
    this.resFlagBuf = null;
    this.locFlagBuf = null;
    this.lastFlagsSig = '';
    this.loadLatestSavePreview();
  }

  loadJson(filename, fallback) {
    const filePath = path.join(this.dataDir, filename);
    if (!fs.existsSync(filePath)) return fallback;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return fallback;
    }
  }

  loadLatestSavePreview() {
    try {
      const userProfile = process.env.USERPROFILE || '';
      const candidates = [
        path.join(userProfile, 'OneDrive', 'Documents', 'My Games', 'FINAL FANTASY VII REMAKE', 'Steam'),
        path.join(userProfile, 'Documents', 'My Games', 'FINAL FANTASY VII REMAKE', 'Steam'),
      ];
      let newestPath = null;
      let newestMtime = 0;

      for (const root of candidates) {
        if (!fs.existsSync(root)) continue;
        for (const sub of fs.readdirSync(root)) {
          const dir = path.join(root, sub);
          if (!fs.statSync(dir).isDirectory()) continue;
          for (const f of fs.readdirSync(dir)) {
            if (!/^ff7remake\d{3}\.sav$/i.test(f)) continue;
            const fp = path.join(dir, f);
            const st = fs.statSync(fp);
            if (st.mtimeMs > newestMtime) {
              newestMtime = st.mtimeMs;
              newestPath = fp;
            }
          }
        }
      }

      if (!newestPath) return;
      const fd = fs.openSync(newestPath, 'r');
      const header = Buffer.alloc(16);
      fs.readSync(fd, header, 0, 16, 0x10);
      if (header.toString('ascii', 0, 8) !== 'RESDRESD') {
        fs.closeSync(fd);
        return;
      }

      const resFlags = Buffer.alloc(2048);
      const chapBuf = Buffer.alloc(6);
      fs.readSync(fd, resFlags, 0, 2048, 0x42780);
      fs.readSync(fd, chapBuf, 0, 6, 0x42F84);

      const losdHdr = Buffer.alloc(8);
      fs.readSync(fd, losdHdr, 0, 8, 0x50020);
      if (losdHdr.toString('ascii') === 'LOSDLOSD') {
        const treasureBits = Buffer.alloc(32);
        const treasureUids = Buffer.alloc(1024);
        const locFlags = Buffer.alloc(1024);
        fs.readSync(fd, treasureBits, 0, 32, 0x50110);
        fs.readSync(fd, treasureUids, 0, 1024, 0x55210);
        fs.readSync(fd, locFlags, 0, 1024, 0x558B0);

        this.resFlagBuf = resFlags;
        this.locFlagBuf = locFlags;
        this.state.char = chapBuf[0];
        this.state.chapter = chapBuf[1] || 1;
        this.state.hard = chapBuf[5] || 0;
        const area = CHAPTER_TO_DEFAULT_AREA[this.state.chapter] || '010-MAKO1';
        this.state.area = area;

        const uidSet = new Set();
        for (let i = 0; i < 256; i++) {
          if (isBitSet(treasureBits, i)) {
            const uid = treasureUids.readUInt32LE(i * 4);
            if (uid !== 0) uidSet.add(uid);
          }
        }
        this.openedUidsByArea.set(area, uidSet);
        this.state.source = 'save';
        this.recomputeCollectedIds();
      }
      fs.closeSync(fd);
    } catch {
      // Ignore optional save preview errors
    }
  }

  handleUdpMessage(rawMsg) {
    let msg;
    try {
      msg = JSON.parse(rawMsg);
    } catch {
      return null;
    }

    const now = Date.now();
    if (msg.type === 'pos') {
      this.state.connected = true;
      this.state.source = 'live';
      this.state.updatedAt = now;
      if (msg.area && typeof msg.area === 'string') {
        this.state.area = msg.area;
      }
      if (typeof msg.chapter === 'number') this.state.chapter = msg.chapter;
      if (typeof msg.char === 'number') this.state.char = msg.char;
      if (typeof msg.hard === 'number') this.state.hard = msg.hard;
      this.state.hasPos = Boolean(msg.ok);
      if (msg.ok) {
        this.state.x = msg.x;
        this.state.y = msg.y;
        this.state.z = msg.z;
        this.state.yaw = msg.yaw;
      }
      return { kind: 'pos', state: this.getPublicState() };
    }

    if (msg.type === 'flags') {
      this.state.connected = true;
      this.state.source = 'live';
      this.state.updatedAt = now;
      const area = (msg.area && typeof msg.area === 'string') ? msg.area : this.state.area;
      if (area) this.state.area = area;

      if (Array.isArray(msg.openedUids) && area) {
        this.openedUidsByArea.set(area, new Set(msg.openedUids.map(Number)));
      }
      if (typeof msg.rsf === 'string') this.resFlagBuf = Buffer.from(msg.rsf, 'hex');
      if (typeof msg.lsf === 'string') this.locFlagBuf = Buffer.from(msg.lsf, 'hex');

      const uidList = Array.isArray(msg.openedUids) ? msg.openedUids.join(',') : '';
      const sig = `${area}|${uidList}|${msg.rsf || ''}|${msg.lsf || ''}`;
      const changed = sig !== this.lastFlagsSig;
      this.lastFlagsSig = sig;
      this.recomputeCollectedIds();
      return { kind: 'flags', changed, state: this.getPublicState() };
    }

    return null;
  }

  recomputeCollectedIds() {
    const collected = [];
    for (const [area, items] of Object.entries(this.collectibles)) {
      if (!Array.isArray(items)) continue;
      const areaUids = this.openedUidsByArea.get(area);
      for (const item of items) {
        let isDone = false;
        if (areaUids && typeof item.uniqueIndex === 'number' && areaUids.has(item.uniqueIndex)) {
          isDone = true;
        }
        if (!isDone && item.storyFlag && this.storyFlags[item.storyFlag]) {
          const sf = this.storyFlags[item.storyFlag];
          isDone = isBitSet(sf.isLocal ? this.locFlagBuf : this.resFlagBuf, sf.index);
        }
        if (isDone) collected.push(item.id);
      }
    }
    this.state.collectedIds = collected;
  }

  refreshConnectionStatus() {
    if (this.state.connected && Date.now() - this.state.updatedAt > 3000) {
      this.state.connected = false;
      this.state.source = (this.openedUidsByArea.size > 0 || this.resFlagBuf) ? 'save' : 'waiting';
      return true;
    }
    return false;
  }

  getPublicState() {
    return {
      ...this.state,
    };
  }
}

module.exports = { TelemetryStore };
