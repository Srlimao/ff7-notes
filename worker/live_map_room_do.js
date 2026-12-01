import { DurableObject } from "cloudflare:workers";

const ROOM_KEY = "MAIN";
const PERSIST_INTERVAL_MS = 5000;

function defaultState() {
  return {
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

/** Hibernating WebSocket + SQLite Durable Object for the FF7R Live Map MAIN room. */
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
  }

  getState() {
    if (this.state) return this.state;
    const rows = this.sql.exec("SELECT state_json FROM room_state WHERE id = ?", ROOM_KEY).toArray();
    if (rows.length > 0) {
      try {
        this.state = { ...defaultState(), ...JSON.parse(rows[0].state_json), connected: false };
        return this.state;
      } catch {
        // Fall through to default state on corrupt JSON
      }
    }
    this.state = defaultState();
    return this.state;
  }

  saveState(state) {
    const now = Date.now();
    this.sql.exec(
      "INSERT OR REPLACE INTO room_state (id, state_json, updated_at) VALUES (?, ?, ?)",
      ROOM_KEY,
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
        // Ignore broken viewer sockets
      }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.searchParams.has("secret") || url.searchParams.has("token")) {
      return Response.json({ error: "Auth secrets are forbidden in URL query strings." }, { status: 400 });
    }

    if (url.pathname === "/status" && request.method === "GET") {
      return Response.json(this.getState());
    }

    if (url.pathname === "/ws" && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return Response.json({ error: "Expected WebSocket upgrade." }, { status: 426 });
      }

      const role = url.searchParams.get("role") === "host" ? "host" : "viewer";
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      if (role === "host") {
        const expected = this.env?.HOST_PUSH_SECRET || "";
        const auth = request.headers.get("Authorization") || "";
        const provided = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if (!expected || provided !== expected) {
          server.accept();
          server.close(4003, "Invalid host secret");
          return new Response(null, { status: 101, webSocket: client });
        }
        this.ctx.acceptWebSocket(server, ["role:host"]);
        server.serializeAttachment({ role: "host", connectedAt: Date.now() });
        return new Response(null, { status: 101, webSocket: client });
      }

      this.ctx.acceptWebSocket(server, ["role:viewer"]);
      server.serializeAttachment({ role: "viewer", connectedAt: Date.now() });
      try {
        server.send(JSON.stringify({ type: "state", state: this.getState() }));
      } catch {
        // Ignore initial send error
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  async webSocketMessage(ws, message) {
    const attachment = ws.deserializeAttachment();
    if (!attachment || attachment.role !== "host") return;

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
        // Ignore ping reply failure
      }
      return;
    }

    if (msg.type === "state" && msg.state && typeof msg.state === "object") {
      const next = {
        ...defaultState(),
        ...msg.state,
        updatedAt: Date.now(),
      };
      this.state = next;
      this.broadcastViewers({ type: "state", state: next });

      const sig = this.computePersistSig(next);
      const now = Date.now();
      if (sig !== this.lastPersistSig || now - this.lastPersistAt >= PERSIST_INTERVAL_MS) {
        this.saveState(next);
      }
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
