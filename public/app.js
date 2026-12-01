import { TelemetryClient } from './features/telemetry/telemetry_client.js';
import { getLayerBounds, pickBestLayerForPosition, worldToLayerPoint } from './features/map-canvas/map_coordinate_math.js';
import { MapCanvasRenderer } from './features/map-canvas/map_canvas_renderer.js';
import { MapTouchController } from './features/map-canvas/map_touch_controller.js';
import { PlayerMotionSmoother } from './features/map-canvas/player_motion_smoother.js';
import { CollectiblesPanel } from './features/collectibles/collectibles_panel.js';
import { AreaLayerControls } from './features/navigation/area_layer_controls.js';

const state = {
  areas: {},
  collectibles: {},
  viewAreaId: '010-MAKO1',
  viewLayer: 0,
  centerLocked: true,
  autoFloor: true,
  selectedPin: null,
  wsConnected: false,
  lowQuality: localStorage.getItem('ff7r_low_quality') === '1',
  telemetry: {
    connected: false,
    source: 'waiting',
    area: '010-MAKO1',
    chapter: 1,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    hasPos: false,
    layer: 0,
    collectedIds: [],
  },
  collectedSet: new Set(),
};

const camera = { x: 1024, y: 1024, zoom: 0.6 };
const canvas = document.getElementById('map-canvas');
const renderer = new MapCanvasRenderer(canvas);
renderer.setLowQuality(state.lowQuality);
const smoother = new PlayerMotionSmoother();

let needsRender = true;
const requestRender = () => { needsRender = true; };
renderer.onImageLoad = requestRender;

const controls = new AreaLayerControls({
  onSelectArea: (areaId) => {
    state.centerLocked = false;
    state.autoFloor = true;
    controls.setFollowActive(false);
    setViewArea(areaId, true);
  },
  onSelectLayer: (layerNum) => {
    state.centerLocked = false;
    state.autoFloor = false;
    controls.setFollowActive(false);
    setViewLayer(layerNum, true);
  },
  onToggleFollow: () => {
    state.centerLocked = !state.centerLocked;
    if (state.centerLocked) state.autoFloor = true;
    controls.setFollowActive(state.centerLocked);
    if (state.centerLocked) centerCameraOnPlayer(false);
    requestRender();
  },
  onToggleQuality: () => {
    state.lowQuality = !state.lowQuality;
    localStorage.setItem('ff7r_low_quality', state.lowQuality ? '1' : '0');
    renderer.setLowQuality(state.lowQuality);
    controls.setQualityLow(state.lowQuality);
    requestRender();
  },
  onClosePin: () => {
    state.selectedPin = null;
    controls.updatePinCard(null, state.collectedSet);
    renderLists();
    requestRender();
  },
});
controls.setQualityLow(state.lowQuality);

const panel = new CollectiblesPanel({
  onSelectItem: (item) => {
    state.centerLocked = false;
    state.autoFloor = false;
    controls.setFollowActive(false);
    if (item.layer !== state.viewLayer) {
      setViewLayer(item.layer, false);
    }
    state.selectedPin = item;
    const lay = getCurrentLayer();
    const areaInfo = state.areas[state.viewAreaId];
    const pt = worldToLayerPoint(item.x, item.y, lay, areaInfo?.axisConfig);
    if (pt) {
      camera.x = pt.x;
      camera.y = pt.y;
      camera.zoom = Math.max(camera.zoom, 1.15);
    }
    controls.updatePinCard(item, state.collectedSet);
    renderLists();
    requestRender();
  },
});

const touch = new MapTouchController(canvas, camera, {
  onCameraChange: requestRender,
  isCenterLocked: () => state.centerLocked,
  onUserPan: () => {
    if (state.centerLocked) {
      state.centerLocked = false;
      controls.setFollowActive(false);
    }
  },
  onTap: (sx, sy) => {
    const hit = renderer.pickPinAt(sx, sy);
    state.selectedPin = hit;
    controls.updatePinCard(hit, state.collectedSet);
    renderLists();
    requestRender();
  },
});

document.getElementById('zoom-in-btn').addEventListener('click', () => touch.zoomBy(1.3));
document.getElementById('zoom-out-btn').addEventListener('click', () => touch.zoomBy(1 / 1.3));
document.getElementById('fit-btn').addEventListener('click', () => fitCurrentLayer());

function getCurrentLayer() {
  const areaInfo = state.areas[state.viewAreaId];
  if (!areaInfo || !areaInfo.layers.length) return null;
  return areaInfo.layers.find((l) => l.layer === state.viewLayer) || areaInfo.layers[0];
}

function fitCurrentLayer() {
  const areaInfo = state.areas[state.viewAreaId];
  const lay = getCurrentLayer();
  if (!areaInfo || !lay) return;
  const b = getLayerBounds(lay, areaInfo.axisConfig);
  const { width, height } = renderer.getViewportSize();
  const bw = Math.max(256, b.maxX - b.minX);
  const bh = Math.max(256, b.maxY - b.minY);
  camera.x = (b.minX + b.maxX) * 0.5;
  camera.y = (b.minY + b.maxY) * 0.5;
  camera.zoom = Math.max(0.15, Math.min(2.5, Math.min(width / bw, height / bh) * 0.92));
  requestRender();
}

function setViewArea(areaId, shouldFit) {
  if (!state.areas[areaId]) return;
  state.viewAreaId = areaId;
  state.viewLayer = state.areas[areaId].layers[0]?.layer ?? 0;
  state.selectedPin = null;
  controls.updatePinCard(null, state.collectedSet);
  controls.populateAreas(state.areas, areaId);
  controls.renderFloors(state.areas[areaId], state.viewLayer, state.telemetry.layer);
  if (shouldFit) fitCurrentLayer();
  renderLists();
  requestRender();
}

function setViewLayer(layerNum, shouldFit) {
  state.viewLayer = layerNum;
  controls.renderFloors(state.areas[state.viewAreaId], state.viewLayer, state.telemetry.layer);
  if (shouldFit) fitCurrentLayer();
  requestRender();
}

function syncTelemetryArea(areaId) {
  if (!areaId || !state.areas[areaId] || areaId === state.viewAreaId) return;
  state.viewAreaId = areaId;
  controls.populateAreas(state.areas, areaId);
  renderLists();
}

function centerCameraOnPlayer(keepCurrentFloorCheck = true) {
  const t = state.telemetry;
  if (!t.area || !state.areas[t.area]) return;
  syncTelemetryArea(t.area);
  const areaInfo = state.areas[state.viewAreaId];
  const playerLayer = t.hasPos ? pickBestLayerForPosition(t.x, t.y, t.z, areaInfo) : (areaInfo.layers[0]?.layer ?? 0);
  t.layer = playerLayer;
  if (!keepCurrentFloorCheck || playerLayer !== state.viewLayer) state.viewLayer = playerLayer;
  controls.renderFloors(areaInfo, state.viewLayer, playerLayer);

  if (t.hasPos) {
    const disp = smoother.getDisplayPlayer();
    const pt = worldToLayerPoint(disp.x, disp.y, getCurrentLayer(), areaInfo.axisConfig);
    if (pt) { camera.x = pt.x; camera.y = pt.y; }
  }
  requestRender();
}

function applyTelemetryState(next) {
  const prevSig = state.telemetry.collectedIds?.join(',') || '';
  const prevPlayerLayer = state.telemetry.layer;
  const areaInfo = state.areas[next.area];
  next.layer = (next.hasPos && areaInfo) ? pickBestLayerForPosition(next.x, next.y, next.z, areaInfo) : 0;

  state.telemetry = next;
  state.collectedSet = new Set(next.collectedIds || []);
  smoother.setTarget(next);
  controls.updateHud(next, state.wsConnected);

  if (state.centerLocked && next.area && state.areas[next.area]) {
    syncTelemetryArea(next.area);
    if (next.layer !== state.viewLayer) state.viewLayer = next.layer;
    controls.renderFloors(state.areas[state.viewAreaId], state.viewLayer, next.layer);
  } else {
    if (state.autoFloor && next.hasPos && next.area === state.viewAreaId && next.layer !== prevPlayerLayer) {
      state.viewLayer = next.layer;
    }
    controls.renderFloors(state.areas[state.viewAreaId], state.viewLayer, next.area === state.viewAreaId ? next.layer : null);
  }

  if ((next.collectedIds?.join(',') || '') !== prevSig) {
    controls.updatePinCard(state.selectedPin, state.collectedSet);
    renderLists();
  }
  requestRender();
}

function renderLists() {
  const items = state.collectibles[state.viewAreaId] || [];
  panel.render(items, state.collectedSet, state.selectedPin?.id || null, renderLists);
}

let lastFrameMs = performance.now();
function renderLoop(now) {
  const dt = Math.max(0.001, (now - lastFrameMs) * 0.001);
  lastFrameMs = now;

  const isAnimating = smoother.step(dt);
  if (isAnimating) {
    needsRender = true;
  }

  if (needsRender) {
    needsRender = false;
    const areaInfo = state.areas[state.viewAreaId];
    const lay = getCurrentLayer();
    const displayPlayer = smoother.getDisplayPlayer();

    if (state.centerLocked && displayPlayer.hasPos && displayPlayer.area === state.viewAreaId && lay) {
      const pt = worldToLayerPoint(displayPlayer.x, displayPlayer.y, lay, areaInfo?.axisConfig);
      if (pt) {
        camera.x = pt.x;
        camera.y = pt.y;
      }
    }

    const items = state.collectibles[state.viewAreaId] || [];
    const filtered = panel.getFilteredItems(items, state.collectedSet);
    renderer.render({
      areaInfo,
      layer: lay,
      camera,
      pins: filtered,
      collectedSet: state.collectedSet,
      selectedId: state.selectedPin?.id || null,
      player: displayPlayer,
    });
  }
  requestAnimationFrame(renderLoop);
}

async function init() {
  const client = new TelemetryClient({
    onState: applyTelemetryState,
    onConnectionChange: (connected) => {
      state.wsConnected = connected;
      controls.updateHud(state.telemetry, connected);
    },
  });

  const { areas, collectibles, status, qr, room } = await client.fetchBootstrap();
  state.areas = areas;
  state.collectibles = collectibles;
  controls.setQrData(qr, room);

  const initialArea = (status?.area && areas[status.area]) ? status.area : Object.keys(areas)[0];
  setViewArea(initialArea, true);
  if (status) {
    applyTelemetryState(status);
    if (status.hasPos && state.centerLocked) {
      centerCameraOnPlayer(false);
    }
  }

  client.connect();
  requestAnimationFrame(renderLoop);
}

init();
