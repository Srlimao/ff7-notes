const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { getAccessUrls, buildQrPayload } = require('./lan_network_info');
const { TelemetryStore } = require('./telemetry_store');
const { loadEnvFile, CloudRelayClient } = require('./cloud_relay_client');

const ROOT_DIR = path.resolve(__dirname, '..');
loadEnvFile(path.join(ROOT_DIR, '.env'));

const HTTP_PORT = Number(process.env.PORT || 7777);
const UDP_PORT = Number(process.env.UDP_PORT || 7778);
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const store = new TelemetryStore(DATA_DIR);
const cloudRelay = new CloudRelayClient({
  relayUrl: process.env.CLOUD_RELAY_URL,
  hostSecret: process.env.HOST_PUSH_SECRET,
  getState: () => store.getPublicState(),
});
cloudRelay.start();

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.png' ? 'public, max-age=86400' : 'no-cache',
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if (pathname === '/api/areas') {
    return sendJson(res, 200, store.areas);
  }
  if (pathname === '/api/collectibles') {
    return sendJson(res, 200, store.collectibles);
  }
  if (pathname === '/api/status') {
    return sendJson(res, 200, {
      ...store.getPublicState(),
      urls: getAccessUrls(HTTP_PORT),
    });
  }
  if (pathname === '/api/qr') {
    try {
      const qr = await buildQrPayload(HTTP_PORT, process.env.PUBLIC_APP_URL);
      return sendJson(res, 200, qr);
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  serveStatic(pathname, res);
});

const wss = new WebSocketServer({ server });

function broadcast(payload) {
  const raw = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(raw);
    }
  }
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'state', state: store.getPublicState() }));
});

const udp = dgram.createSocket('udp4');
udp.on('message', (msg) => {
  const prevArea = store.state.area;
  const result = store.handleUdpMessage(msg.toString('utf8'));
  if (!result) return;
  broadcast({ type: 'state', state: result.state });
  const immediate = Boolean(result.changed || result.state.area !== prevArea);
  cloudRelay.pushState(result.state, immediate);
});

udp.on('error', (err) => {
  console.error('[UDP] Error:', err.message);
});

setInterval(() => {
  if (store.refreshConnectionStatus()) {
    const next = store.getPublicState();
    broadcast({ type: 'state', state: next });
    cloudRelay.pushState(next, true);
  }
}, 1000);

udp.bind(UDP_PORT, '127.0.0.1', () => {
  console.log(`[LiveMap] UDP telemetry listening on 127.0.0.1:${UDP_PORT}`);
});

server.listen(HTTP_PORT, '0.0.0.0', () => {
  const urls = getAccessUrls(HTTP_PORT);
  console.log(`[LiveMap] PC Browser:  ${urls.localUrl}`);
  if (urls.primaryLanUrl) {
    console.log(`[LiveMap] Tablet LAN:  ${urls.primaryLanUrl}`);
  } else {
    console.log('[LiveMap] Tablet LAN:  No active LAN IPv4 adapter detected');
  }
});
