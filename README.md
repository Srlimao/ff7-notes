# FF7 Remake — Midgar Live Map

Real-time LAN & Cloudflare hybrid interactive map and collectible tracker for **FINAL FANTASY VII REMAKE** (Steam).

## Architecture

- **Cloudflare Worker (`ff7-notes.dunhas.com`)**: Serves the UI and `public/data/*.json` 24/7 via Workers Static Assets, streams the 242 NaviMap floor textures from Cloudflare R2 (`ff7-notes-maps`), and broadcasts live game telemetry through a SQLite-backed Hibernating WebSocket Durable Object (`LiveMapRoomDurableObject`).
- **PC Bridge (`server/index.js`)**: Listens for UDP telemetry from `End\Binaries\Win64\LiveMapRelay.asi` on `127.0.0.1:7778`, serves `http://localhost:7777` + LAN `http://<PC-IP>:7777`, and relays live updates outbound to `wss://ff7-notes.dunhas.com/ws?role=host`.

## Local Setup

1. Copy `.env.example` to `.env` and set `HOST_PUSH_SECRET`.
2. Install dependencies: `npm install`.
3. Double-click `start-livemap.bat` (or run `npm start`).
4. Open `https://ff7-notes.dunhas.com` or `http://localhost:7777` on your tablet or PC.

## Cloudflare Deployment

```powershell
npx wrangler login
npx wrangler r2 bucket create ff7-notes-maps
npm run upload:maps
npx wrangler secret put HOST_PUSH_SECRET
npm run deploy:worker
```
