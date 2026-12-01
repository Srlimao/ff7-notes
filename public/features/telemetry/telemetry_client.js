function resolveRoomId() {
  const raw = (new URLSearchParams(window.location.search).get('room') || 'MAIN').trim().toUpperCase();
  return /^[A-Z0-9_-]{2,24}$/.test(raw) ? raw : 'MAIN';
}

export class TelemetryClient {
  constructor({ onState, onConnectionChange }) {
    this.onState = onState;
    this.onConnectionChange = onConnectionChange;
    this.room = resolveRoomId();
    this.ws = null;
    this.reconnectTimer = null;
  }

  async fetchBootstrap() {
    const q = `room=${encodeURIComponent(this.room)}`;
    const [areas, collectibles, status, qr] = await Promise.all([
      fetch('/api/areas').then((r) => r.json()),
      fetch('/api/collectibles').then((r) => r.json()),
      fetch(`/api/status?${q}`).then((r) => r.json()),
      fetch(`/api/qr?${q}`).then((r) => r.json()),
    ]);
    return { areas, collectibles, status, qr, room: this.room };
  }

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws?room=${encodeURIComponent(this.room)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.onConnectionChange) this.onConnectionChange(true);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        const nextState = msg.state || msg.data;
        if (msg.type === 'state' && nextState && this.onState) {
          this.onState(nextState);
        }
      } catch {
        // Ignore malformed packets
      }
    };

    ws.onclose = () => {
      if (this.onConnectionChange) this.onConnectionChange(false);
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    };
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 1500);
  }
}
