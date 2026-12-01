# FF7 Remake — Midgar Live Map

Real-time LAN & Cloudflare hybrid interactive map and collectible tracker for **FINAL FANTASY VII REMAKE** (Steam).

## Direct Game → Cloudflare Mode (No Local Server Required)

- **`LiveMapRelay.asi`** (`End\Binaries\Win64\LiveMapRelay.asi` + `LiveMapRelay.ini`) connects directly from inside `ff7remake_.exe` to `wss://ff7-notes.dunhas.com/ws?role=host` over WinHTTP TLS.
- Defaults to room **`MAIN`** (`https://ff7-notes.dunhas.com`). If `MAIN` is already occupied by another live host (`409 Conflict`), the DLL automatically generates a 4-character room code (for example `/?room=M7K4`).
- While on the **Main Menu**, a click-through corner badge displays the active room name and cloud status. Press **`F9`** in the Main Menu to toggle it.

## Optional Local Server Mode

If you prefer LAN-only offline mode (`http://localhost:7777`), run `start-livemap.bat` (`npm start`).

## Cloudflare Setup

```powershell
npx wrangler login
npx wrangler r2 bucket create ff7-notes-maps
npm run upload:maps
npx wrangler secret put HOST_PUSH_SECRET
npm run deploy:worker
```
