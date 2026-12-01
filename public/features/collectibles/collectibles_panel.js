import { KIND_STYLES } from '../map-canvas/map_canvas_renderer.js';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'chest', label: 'Chests' },
  { key: 'materia', label: 'Materia' },
  { key: 'weapon', label: 'Weapons' },
  { key: 'disc', label: 'Discs' },
  { key: 'bench', label: 'Rest' },
  { key: 'shop', label: 'Shops' },
];

export class CollectiblesPanel {
  constructor({ onSelectItem }) {
    this.onSelectItem = onSelectItem;
    this.activeFilter = 'all';
    this.hideCollected = false;
    this.query = '';

    this.drawer = document.getElementById('collectibles-drawer');
    this.chipsEl = document.getElementById('filter-chips');
    this.listEl = document.getElementById('collectibles-list');
    this.searchEl = document.getElementById('search-input');
    this.hideChk = document.getElementById('hide-collected-chk');
    this.progressTextEl = document.getElementById('area-progress-text');
    this.progressBarEl = document.getElementById('area-progress-bar');
    this.headerProgressEl = document.getElementById('header-progress');

    this.isOpen = window.innerWidth >= 640;
    this.syncDrawerVisibility();
    this.bindEvents();
  }

  bindEvents() {
    document.getElementById('drawer-toggle-btn').addEventListener('click', () => {
      this.isOpen = !this.isOpen;
      this.syncDrawerVisibility();
    });

    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value.trim().toLowerCase();
      this.lastRenderTrigger?.();
    });

    this.hideChk.addEventListener('change', () => {
      this.hideCollected = this.hideChk.checked;
      this.lastRenderTrigger?.();
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth >= 640) this.syncDrawerVisibility();
    });
  }

  syncDrawerVisibility() {
    if (this.isOpen) {
      this.drawer.classList.remove('translate-y-full', 'hidden');
    } else {
      this.drawer.classList.add('hidden');
    }
  }

  getFilteredItems(items, collectedSet) {
    return items.filter((it) => {
      if (this.activeFilter !== 'all' && it.kind !== this.activeFilter) return false;
      if (this.hideCollected && collectedSet.has(it.id)) return false;
      if (this.query && !it.name.toLowerCase().includes(this.query) && !it.detail.toLowerCase().includes(this.query)) {
        return false;
      }
      return true;
    });
  }

  render(items, collectedSet, selectedId, onRerender) {
    this.lastRenderTrigger = onRerender;

    const trackable = items.filter((it) => it.collectible !== false);
    const doneCount = trackable.filter((it) => collectedSet.has(it.id)).length;
    const totalCount = trackable.length;
    const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

    this.progressTextEl.textContent = `${doneCount} / ${totalCount}`;
    this.progressBarEl.style.width = `${pct}%`;
    this.headerProgressEl.textContent = `${doneCount}/${totalCount}`;

    this.renderChips(items, onRerender);
    const visible = this.getFilteredItems(items, collectedSet);

    if (visible.length === 0) {
      this.listEl.innerHTML = `<div class="py-10 text-center text-xs text-neutral-500">No matching items on this map.</div>`;
      return;
    }

    this.listEl.innerHTML = '';
    for (const item of visible) {
      const done = collectedSet.has(item.id);
      const selected = item.id === selectedId;
      const st = KIND_STYLES[item.kind] || KIND_STYLES.chest;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = [
        'w-full text-left px-3 py-2.5 rounded-xl border transition flex items-center justify-between gap-2.5',
        selected
          ? 'bg-cyan-500/10 border-cyan-500/50'
          : 'bg-neutral-900/60 border-neutral-800/80 hover:border-neutral-700',
        done ? 'opacity-55' : '',
      ].join(' ');

      btn.innerHTML = `
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-6 h-6 rounded-lg shrink-0 flex items-center justify-center text-[11px] font-bold border"
            style="border-color: ${st.color}; color: ${st.ring}; background: rgba(9,13,22,0.9)">
            ${done ? '✓' : st.short}
          </span>
          <div class="min-w-0">
            <div class="text-xs sm:text-sm font-medium text-neutral-100 truncate ${done ? 'line-through text-neutral-400' : ''}"></div>
            <div class="text-[11px] text-neutral-400 truncate"></div>
          </div>
        </div>
        <span class="text-[11px] font-mono tabular-nums text-neutral-500 shrink-0">F${item.layer}</span>
      `;
      btn.querySelector('.truncate').textContent = item.name;
      btn.querySelectorAll('.truncate')[1].textContent = item.detail;

      btn.addEventListener('click', () => {
        if (window.innerWidth < 640) {
          this.isOpen = false;
          this.syncDrawerVisibility();
        }
        this.onSelectItem(item);
      });
      this.listEl.appendChild(btn);
    }
  }

  renderChips(items, onRerender) {
    this.chipsEl.innerHTML = '';
    for (const f of FILTERS) {
      const count = f.key === 'all' ? items.length : items.filter((i) => i.kind === f.key).length;
      if (f.key !== 'all' && count === 0) continue;

      const active = this.activeFilter === f.key;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = [
        'px-2.5 py-1 rounded-lg text-xs font-medium border transition',
        active
          ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
          : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200',
      ].join(' ');
      btn.textContent = `${f.label} (${count})`;
      btn.addEventListener('click', () => {
        this.activeFilter = f.key;
        onRerender();
      });
      this.chipsEl.appendChild(btn);
    }
  }
}
