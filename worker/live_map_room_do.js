import { DurableObject } from "cloudflare:workers";
import { computeCollectedIds, hexToBytes } from "./collectible_matcher.js";

const PERSIST_INTERVAL_MS = 5000;
const HOST_STALE_MS = 30000;

function defaultState(room = "MAIN") {
  return {
    room,
    connected: false,
    source: "cloud",
    area: "010-MAKO1",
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
}

/** Hibernating WebSocket + SQLite Durable Object managing one FF7R Live Map room. */
export class LiveMapRoomDurableObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS room_state (id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    );
    this.state = null;
    this.lastPersistAt = 0;
    this.lastPersistSig = "";
    this.openedUidsByArea = new Map();
    this.resFlagBytes = null;
    this.locFlagBytes = null;
    this.staticCatalogPromise = null;
  }

  getState(room = "MAIN") {
    if (this.state) return this.state;
    const rows = this.sql.exec("SELECT state_json FROM room_state WHERE id = ?", "STATE").toArray();
    if (rows.length > 0) {
      try {
        this.state = { ...defaultState(room), ...JSON.parse(rows[0].state_json), connected: false };
        return this.state;
      } catch {
        // Fall through on malformed SQLite payload
      }
    }
    this.state = defaultState(room);
    return this.state;
  }

  saveState(state) {
    const now = Date.now();
    this.sql.exec(
      "INSERT OR REPLACE INTO room_state (id, state_json, updated_at) VALUES (?, ?, ?)",
      "STATE",
      JSON.stringify(state),
      now,
    );
    this.lastPersistAt = now;
    this.lastPersistSig = this.computePersistSig(state);
  }

  computePersistSig(state) {
    const ids = Array.isArray(state.collectedIds) ? state.collectedIds.join(",") : "";
    return `${state.area}|${state.chapter}|${state.hard}|${ids}`;
  }

  broadcastViewers(payload) {
    const raw = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets("role:viewer")) {
      try {
        ws.send(raw);
      } catch {
        // Ignore closed viewer sockets
      }
    }
  }

  async ensureCatalogLoaded() {
    if (this.staticCatalogPromise) return this.staticCatalogPromise;
    this.staticCatalogPromise = (async () => {
      if (!this.env?.ASSETS) return { collectibles: {}, storyFlags: {} };
      const [cRes, sRes] = await Promise.all([
        this.env.ASSETS.fetch(new Request("https://assets.local/data/collectibles.json")),
        this.env.ASSETS.fetch(new Request("https://assets.local/data/storyflags.json")),
      ]);
      const collectibles = cRes.ok ? await cRes.json() : {};
      const storyFlags = sRes.ok ? await sRes.json() : {};
      return { collectibles, storyFlags };
    })();
    return this.staticCatalogPromise;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.searchParams.has("secret") || url.searchParams.has("token")) {
      return Response.json({ error: "Auth secrets are forbidden in URL query strings." }, { status: 400 });
    }

    const room = url.searchParams.get("room") || "MAIN";
    if (url.pathname === "/status" && request.method === "GET") {
      return Response.json(this.getState(room));
    }

    if (url.pathname === "/ws" && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return Response.json({ error: "Expected WebSocket upgrade." }, { status: 426 });
      }

      const role = url.searchParams.get("role") === "host" ? "host" : "viewer";
      if (role === "host") {
        const expected = this.env?.HOST_PUSH_SECRET || "";
        const auth = request.headers.get("Authorization") || "";
        const provided = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if (!expected || provided !== expected) {
          return Response.json({ error: "Invalid host secret." }, { status: 403 });
        }

        const hostId = (request.headers.get("X-Host-Id") || "").slice(0, 48);
        const now = Date.now();
        for (const existing of this.ctx.getWebSockets("role:host")) {
          const att = existing.deserializeAttachment() || {};
          const lastSeen = att.lastSeenAt || att.connectedAt || 0;
          const isActiveOther = att.hostId !== hostId && now - lastSeen < HOST_STALE_MS;
          if (isActiveOther) {
            return Response.json({ error: "Room is already occupied by another live host." }, { status: 409 });
          }
          try {
            existing.close(4000, "Replaced by host reconnect");
          } catch {
            // Ignore close failures on stale host sockets
          }
        }

        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1], ["role:host"]);
        pair[1].serializeAttachment({ role: "host", hostId, connectedAt: now, lastSeenAt: now });
        return new Response(null, { status: 101, webSocket: pair[0] });
      }

      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], ["role:viewer"]);
      pair[1].serializeAttachment({ role: "viewer", connectedAt: Date.now() });
      try {
        pair[1].send(JSON.stringify({ type: "state", state: this.getState(room) }));
      } catch {
        // Ignore initial send error
      }
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  async webSocketMessage(ws, message) {
    const attachment = ws.deserializeAttachment();
    if (!attachment || attachment.role !== "host") return;

    const now = Date.now();
    if (now - (attachment.lastSeenAt || 0) >= 5000) {
      ws.serializeAttachment({ ...attachment, lastSeenAt: now });
    }

    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (msg.type === "ping") {
      try {
        ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        // Ignore ping failure
      }
      return;
    }

    const cur = this.getState();
    let next = null;

    if (msg.type === "state" && msg.state && typeof msg.state === "object") {
      next = { ...cur, ...msg.state, room: cur.room, updatedAt: now };
    } else if (msg.type === "pos") {
      next = {
        ...cur,
        connected: true,
        source: "live",
        area: typeof msg.area === "string" && msg.area ? msg.area : cur.area,
        chapter: typeof msg.chapter === "number" ? msg.chapter : cur.chapter,
        char: typeof msg.char === "number" ? msg.char : cur.char,
        hard: typeof msg.hard === "number" ? msg.hard : cur.hard,
        hasPos: Boolean(msg.ok),
        x: msg.ok && typeof msg.x === "number" ? msg.x : cur.x,
        y: msg.ok && typeof msg.y === "number" ? msg.y : cur.y,
        z: msg.ok && typeof msg.z === "number" ? msg.z : cur.z,
        yaw: msg.ok && typeof msg.yaw === "number" ? msg.yaw : cur.yaw,
        updatedAt: now,
      };
    } else if (msg.type === "flags") {
      const area = typeof msg.area === "string" && msg.area ? msg.area : cur.area;
      if (Array.isArray(msg.openedUids) && area) {
        this.openedUidsByArea.set(area, new Set(msg.openedUids.map(Number)));
      }
      if (typeof msg.rsf === "string") this.resFlagBytes = hexToBytes(msg.rsf);
      if (typeof msg.lsf === "string") this.locFlagBytes = hexToBytes(msg.lsf);

      const { collectibles, storyFlags } = await this.ensureCatalogLoaded();
      const collectedIds = computeCollectedIds(
        collectibles,
        storyFlags,
        this.openedUidsByArea,
        this.resFlagBytes,
        this.locFlagBytes,
      );
      next = {
        ...cur,
        connected: true,
        source: "live",
        area,
        collectedIds,
        updatedAt: now,
      };
    }

    if (!next) return;
    this.state = next;
    this.broadcastViewers({ type: "state", state: next });

    const sig = this.computePersistSig(next);
    if (sig !== this.lastPersistSig || now - this.lastPersistAt >= PERSIST_INTERVAL_MS) {
      this.saveState(next);
    }
  }

  async webSocketClose(ws) {
    this.handleHostDisconnect(ws);
  }

  async webSocketError(ws) {
    this.handleHostDisconnect(ws);
  }

  handleHostDisconnect(closedWs) {
    const attachment = closedWs.deserializeAttachment();
    if (!attachment || attachment.role !== "host") return;

    const remainingHosts = this.ctx.getWebSockets("role:host").filter((s) => s !== closedWs);
    if (remainingHosts.length > 0) return;

    const prev = this.getState();
    const next = {
      ...prev,
      connected: false,
      source: "cloud",
      updatedAt: Date.now(),
    };
    this.state = next;
    this.saveState(next);
    this.broadcastViewers({ type: "state", state: next });
  }
}
