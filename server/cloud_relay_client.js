const fs = require('fs');
const WebSocket = require('ws');

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

class CloudRelayClient {
  constructor({ relayUrl, hostSecret, getState }) {
    this.relayUrl = (relayUrl || '').trim();
    this.hostSecret = (hostSecret || '').trim();
    this.getState = getState;
    this.enabled = Boolean(this.relayUrl && this.hostSecret);

    this.ws = null;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.flushTimer = null;
    this.backoffMs = 1500;
    this.lastSentAt = 0;
    this.pendingState = null;
  }

  start() {
    if (!this.enabled) return;
    this.connect();
  }

  connect() {
    if (!this.enabled || this.ws) return;
    const ws = new WebSocket(this.relayUrl, {
      headers: {
        Authorization: `Bearer ${this.hostSecret}`,
      },
    });
    this.ws = ws;

    ws.on('open', () => {
      this.backoffMs = 1500;
      console.log(`[CloudRelay] Connected to ${this.relayUrl}`);
      this.sendNow(this.getState());
      this.startPing();
    });

    ws.on('close', (code) => {
      this.cleanupSocket();
      console.log(`[CloudRelay] Disconnected (${code}); reconnecting in ${this.backoffMs}ms`);
      this.scheduleReconnect();
    });

    ws.on('error', (err) => {
      console.warn(`[CloudRelay] Socket error: ${err.message}`);
    });
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 20000);
  }

  stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  cleanupSocket() {
    this.stopPing();
    this.ws = null;
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    const wait = this.backoffMs;
    this.backoffMs = Math.min(10000, Math.round(this.backoffMs * 1.6));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, wait);
  }

  pushState(state, immediate = false) {
    if (!this.enabled) return;
    const now = Date.now();
    if (immediate || now - this.lastSentAt >= 100) {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      this.pendingState = null;
      this.sendNow(state);
      return;
    }

    this.pendingState = state;
    if (!this.flushTimer) {
      const delay = Math.max(10, 100 - (now - this.lastSentAt));
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        if (this.pendingState) {
          const s = this.pendingState;
          this.pendingState = null;
          this.sendNow(s);
        }
      }, delay);
    }
  }

  sendNow(state) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !state) return;
    this.lastSentAt = Date.now();
    this.ws.send(JSON.stringify({ type: 'state', state }));
  }
}

module.exports = { loadEnvFile, CloudRelayClient };
