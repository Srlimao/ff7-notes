import { KIND_STYLES } from '../map-canvas/map_canvas_renderer.js';

export class AreaLayerControls {
  constructor({ onSelectArea, onSelectLayer, onToggleFollow, onClosePin }) {
    this.onSelectArea = onSelectArea;
    this.onSelectLayer = onSelectLayer;
    this.onToggleFollow = onToggleFollow;
    this.onClosePin = onClosePin;

    this.areaSelectEl = document.getElementById('area-select');
    this.floorStripEl = document.getElementById('floor-strip');
    this.followBtnEl = document.getElementById('follow-btn');
    this.connDotEl = document.getElementById('conn-dot');
    this.connLabelEl = document.getElementById('conn-label');
    this.hudChapterEl = document.getElementById('hud-chapter');
    this.hudCoordsEl = document.getElementById('hud-coords');

    this.pinCardEl = document.getElementById('pin-card');
    this.pinBadgeEl = document.getElementById('pin-kind-badge');
    this.pinTitleEl = document.getElementById('pin-title');
    this.pinSubtitleEl = document.getElementById('pin-subtitle');
    this.pinStatusEl = document.getElementById('pin-status');
    this.pinFloorEl = document.getElementById('pin-floor');

    this.qrModalEl = document.getElementById('qr-modal');
    this.qrWrapEl = document.getElementById('qr-wrap');
    this.qrUrlEl = document.getElementById('qr-url');
    this.roomBadgeEl = document.getElementById('room-badge');
    this.roomInputEl = document.getElementById('room-input');
    this.roomFormEl = document.getElementById('room-switch-form');

    this.bindEvents();
  }

  bindEvents() {
    this.areaSelectEl.addEventListener('change', () => {
      this.onSelectArea(this.areaSelectEl.value);
    });
    this.followBtnEl.addEventListener('click', () => this.onToggleFollow());
    document.getElementById('pin-close-btn').addEventListener('click', () => this.onClosePin());

    document.getElementById('qr-btn').addEventListener('click', () => {
      this.qrModalEl.classList.remove('hidden');
    });
    document.getElementById('qr-close-btn').addEventListener('click', () => {
      this.qrModalEl.classList.add('hidden');
    });
    this.qrModalEl.addEventListener('click', (e) => {
      if (e.target === this.qrModalEl) this.qrModalEl.classList.add('hidden');
    });
    this.roomFormEl?.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = (this.roomInputEl.value || 'MAIN').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      const target = raw && raw !== 'MAIN' ? `/?room=${encodeURIComponent(raw)}` : '/';
      window.location.assign(target);
    });
  }

  populateAreas(areas, selectedAreaId) {
    this.areaSelectEl.innerHTML = '';
    for (const [id, info] of Object.entries(areas)) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = info.name || id;
      if (id === selectedAreaId) opt.selected = true;
      this.areaSelectEl.appendChild(opt);
    }
  }

  renderFloors(areaInfo, activeLayer, playerLayer) {
    this.floorStripEl.innerHTML = '';
    if (!areaInfo || !areaInfo.layers) return;

    for (const lay of areaInfo.layers) {
      const isActive = lay.layer === activeLayer;
      const isPlayerHere = playerLayer === lay.layer;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = [
        'h-7 px-3 rounded-lg text-xs font-medium border shrink-0 transition flex items-center gap-1.5',
        isActive
          ? 'bg-cyan-500/20 border-cyan-500/60 text-cyan-200'
          : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200',
      ].join(' ');

      const dot = isPlayerHere ? '<span class="w-1.5 h-1.5 rounded-full bg-cyan-400"></span>' : '';
      btn.innerHTML = `${dot}<span>${lay.label}</span>`;
      btn.addEventListener('click', () => this.onSelectLayer(lay.layer));
      this.floorStripEl.appendChild(btn);
    }
  }

  setFollowActive(active) {
    if (active) {
      this.followBtnEl.className = 'h-9 px-3 rounded-lg border text-xs sm:text-sm font-medium transition flex items-center gap-1.5 bg-cyan-500/15 border-cyan-500/50 text-cyan-300';
    } else {
      this.followBtnEl.className = 'h-9 px-3 rounded-lg border text-xs sm:text-sm font-medium transition flex items-center gap-1.5 bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200';
    }
  }

  updateHud(state, wsConnected) {
    if (!wsConnected) {
      this.connDotEl.className = 'w-1.5 h-1.5 rounded-full bg-red-500';
      this.connLabelEl.textContent = 'Offline';
    } else if (state.connected) {
      this.connDotEl.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]';
      this.connLabelEl.textContent = 'Live';
    } else if (state.source === 'save') {
      this.connDotEl.className = 'w-1.5 h-1.5 rounded-full bg-sky-400';
      this.connLabelEl.textContent = 'Save Preview';
    } else {
      this.connDotEl.className = 'w-1.5 h-1.5 rounded-full bg-amber-400';
      this.connLabelEl.textContent = 'Waiting';
    }

    const modeTag = state.hard ? ' · Hard' : '';
    this.hudChapterEl.textContent = `Ch. ${state.chapter || 1}${modeTag}`;
    const x = Math.round(state.x || 0);
    const y = Math.round(state.y || 0);
    const z = Math.round(state.z || 0);
    this.hudCoordsEl.textContent = `X ${x} · Y ${y} · Z ${z}`;
  }

  updatePinCard(item, collectedSet) {
    if (!item) {
      this.pinCardEl.classList.add('hidden');
      return;
    }
    const st = KIND_STYLES[item.kind] || KIND_STYLES.chest;
    const done = collectedSet.has(item.id);
    this.pinCardEl.classList.remove('hidden');
    this.pinBadgeEl.textContent = st.label;
    this.pinBadgeEl.style.backgroundColor = 'rgba(34, 211, 238, 0.12)';
    this.pinBadgeEl.style.color = st.ring;
    this.pinTitleEl.textContent = item.name;
    this.pinSubtitleEl.textContent = item.detail;
    this.pinStatusEl.textContent = item.collectible === false ? 'Point of Interest' : (done ? 'Collected' : 'Not collected');
    this.pinStatusEl.className = done ? 'font-medium text-emerald-400' : 'font-medium text-amber-300';
    this.pinFloorEl.textContent = `Floor ${item.layer}`;
  }

  setQrData(qr, room = 'MAIN') {
    if (this.roomInputEl) this.roomInputEl.value = room;
    if (this.roomBadgeEl) {
      if (room && room !== 'MAIN') {
        this.roomBadgeEl.textContent = `Room: ${room}`;
        this.roomBadgeEl.classList.remove('hidden');
      } else {
        this.roomBadgeEl.classList.add('hidden');
      }
    }
    if (!qr) return;
    const url = qr.targetUrl || qr.primaryLanUrl || qr.localUrl;
    if (url) this.qrUrlEl.textContent = url;
    if (qr.svg) {
      this.qrWrapEl.innerHTML = qr.svg;
    } else if (qr.qrDataUrl) {
      const img = document.createElement('img');
      img.src = qr.qrDataUrl;
      img.alt = 'LAN QR Code';
      img.className = 'w-full h-full object-contain';
      this.qrWrapEl.replaceChildren(img);
    }
  }
}
