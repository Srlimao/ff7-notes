# AGENTS.md

Engineering guardrails and repository context for AI coding agents working in `D:\Apps\FF7R-LiveMap` (`https://github.com/Srlimao/ff7-notes.git`, deployed at `https://ff7-notes.dunhas.com`).

---

## 1. Architecture Overview

| Directory / File | Runtime / Role | Notes |
| --- | --- | --- |
| `asi-source/` | Native C++20 x64 ASI plugin (`LiveMapRelay.asi`) | Loaded inside `ff7remake_.exe` via `dsound.dll`; streams live telemetry directly over WinHTTP TLS WSS (`WINHTTP.dll`) + localhost UDP `127.0.0.1:7778` |
| `worker/` | Cloudflare Worker + Hibernating SQLite Durable Object (`LiveMapRoomDurableObject`) | Deployed via `wrangler.jsonc` (`ff7-notes`); serves `/api/*`, `/ws`, and R2 `/maps/*` (`ff7-notes-maps`), plus Static Assets (`./public`) |
| `public/` | Zero-build ES Module + Tailwind CDN Web UI | Dark blueprint theme (`DM Sans` + `JetBrains Mono`), responsive for tablets & PC; organized into `public/features/<domain>/` |
| `data/` & `public/data/` | Calibrated game data (`areas.json`, `collectibles.json`, `storyflags.json`) | 15 areas, 369 map pins; `public/data/` is served by Cloudflare Workers Static Assets |
| `server/` | Optional local Node.js HTTP/WS + UDP bridge (`port 7777` / `7778`) | Not required when using direct DLL streaming; useful for offline LAN play or local telemetry relay |
| `extractor/` | C# `.NET` (`CUE4Parse`) + Python/Pillow pipeline | Extracts NaviMap textures, `EndDataObject` tables, `EndLayoutObjectPack` points, and 3D `EndNaviMapVolume` floor bounds from game paks |
| `scripts/` | Operational Node ESM scripts | `upload_maps_to_r2.mjs` syncs `public/maps/Map/*.png` (242 PNGs, 47 MB) to Cloudflare R2 |

---

## 2. Hard Structural Rules

1. **Strict `< 300`-Line File Ceiling:**
   - Every authored `.js`, `.mjs`, `.html`, `.css`, `.cpp`, `.h`, `.cs`, `.py`, and `.jsonc` file MUST stay **under 300 lines**.
   - Keep modules focused (~70–240 lines ideal) and split a domain helper before crossing ~270 lines.
   - **Current hotspot files near the ceiling** (split before adding features):
     - `public/app.js` (291 lines)
     - `public/features/map-canvas/map_canvas_renderer.js` (289 lines)
     - `asi-source/cloud_ws_client.h` (280 lines)
     - `worker/live_map_room_do.js` (271 lines)
     - `asi-source/LiveMapRelay.cpp` (264 lines)
2. **Vertical Slicing & Naming:**
   - Keep UI, state, math, and transport logic separated under `public/features/<domain>/`, `worker/`, `server/`, and `asi-source/`.
   - Do **not** create catch-all files (`utils.js`, `helpers.js`, `common.h`); name every file after its specific responsibility.

---

## 3. Core Game & Rendering Invariants

- **World-to-Map Coordinate Formula:**
  - Confirmed empirically across all 15 areas (`254/254` chests in bounds): `px = (wx - originX) * pixelPerCm`, `py = (wy - originY) * pixelPerCm` (`swapXY: false`, `signX: 1`, `signY: 1`, `originMode: "topleft"`).
- **3D Volume Floor Detection (CRITICAL):**
  - `pickBestLayerForPosition` in `public/features/map-canvas/map_coordinate_math.js` (and `build_collectibles_helper.py`) MUST prioritize exact 3D `EndNaviMapVolume` bounding boxes (`areas.json` `volumes[]`), choosing the tightest enclosing volume first and weighted AABB distance second.
  - Never revert to ranking purely by `LayerToTexOriginZ`, which marks texture slice bottoms rather than playable room elevations (e.g., Floor 8 `originZ = -5750.5` would hijack Floor 9 at `z = -6267`).
  - `NaviMapVolumeExtractor.cs` parses layer numbers primarily from `VolumePolys[0].TextureName` (`*_LayerN_*`), falling back to umap filename and `LayerNumber` because UE4 omits default `Layer_00` (`0`) and `Mappings.usmap` contains stale enum names for layers `>= 10`.
- **Memory Offsets & Opened-Chest Resolution (`LiveMapRelay.cpp` / `collectible_matcher.js`):**
  - `SaveMgr = *gSaveDataManager`: `RESD` at `+0x880` (`playableChar +0x437F4`, `chapter +0x437F5`, `isHard +0x437F9`, `resFlags[2048] +0x42FF0`); `LOSD` at `+0x50880` (`treasureBits[32] +0x50970` / `LOSD+0x00F0`, `treasureUids[256] uint32 +0x55A70` / `LOSD+0x51F0`, `locFlags[1024] +0x56110` / `LOSD+0x5890`).
  - Areas outside `010-MAKO1` use hashed 32-bit `ObjectTreasure.UniqueIndex` values, so bit index `i` in `LOSD+0x00F0` MUST be resolved through `treasureUids[i]` (`LOSD+0x51F0`) rather than indexing bits directly by `UniqueIndex`.
- **Direct Cloud Relay, Multi-Room Fallback & Main-Menu Overlay (`LiveMapRelay.asi`):**
  - `cloud_ws_client.h` reads `LiveMapRelay.ini` beside the `.asi` (`CloudHost`, `CloudPath`, `HostSecret`, `Room`) and streams over WinHTTP TLS to `wss://ff7-notes.dunhas.com/ws?role=host&room=<ROOM>`.
  - Default room is `MAIN`. If another active `X-Host-Id` holds the room (`lastSeenAt < 30s`), the Durable Object rejects the upgrade with HTTP `409` and the DLL automatically generates a 4-char `[A-Z2-9]` room code and reconnects immediately.
  - `menu_overlay.h` shows the click-through corner badge **only on the Main Menu** (`005-TITLB` or `!hasPos`) while `ff7remake_.exe` is foregrounded; **`F9` toggles visibility only while in the Main Menu**.
- **Canvas2D Smoothness & Center Lock:**
  - Preserve `PlayerMotionSmoother` (`player_motion_smoother.js`) exponential easing (`1 - Math.exp(-12 * dt)`) and shortest-arc yaw wrap (`> 1500 cm` or area change snaps immediately).
  - Keep `MapCanvasRenderer` (`map_canvas_renderer.js`) `ResizeObserver` sizing, `HD`/`Eco` toggle (`ff7r_low_quality` in `localStorage`), offscreen mipmaps (`0.5x` / `0.25x`), 8-texture LRU eviction, viewport crop blitting, and memoized DOM updates in `area_layer_controls.js`.
  - Keep `#lock-player-btn` (below `Fit`) and header `#follow-btn` (`Center`) **zoom-independent**: changing floors or pinch/wheel zooming while locked must preserve `camera.zoom`; single-finger drag (`> 12px`) unlocks panning.

---

## 4. Security, Assets & Git Boundaries

- **Never Commit Secrets, Raw Game Dumps, or Binaries:**
  - `.gitignore` excludes `.env`, `node_modules/`, `.wrangler/`, `public/maps/`, `extractor/raw_extract/`, `extractor/Mappings.usmap`, `extractor/bin|obj/`, `__pycache__/`, `*.asi`, `*.log`, `*.obj`, `*.lib`, `*.exp`, `*.pdb`.
  - `End\Binaries\Win64\LiveMapRelay.ini` stays outside the repo; only `asi-source/LiveMapRelay.ini.example` is tracked.
- **Worker Secret Auth & Edge Cache Policies:**
  - `HOST_PUSH_SECRET` must ONLY be sent in `Authorization: Bearer <secret>` headers; `worker/live_map_room_do.js` rejects `secret`/`token` URL query parameters with HTTP `400` and invalid host headers with HTTP `403`.
  - `public/.assetsignore` keeps `maps/` out of Workers Static Assets so the 47 MB PNGs are served solely from Cloudflare R2 (`MAPS_BUCKET`).
  - `public/_headers` sets `Cache-Control: no-cache, must-revalidate` on `/`, `/*.html`, `/*.js`, and `/features/*` so Cloudflare CDN does not serve stale HTML/JS across deploys.

---

## 5. Build, Deploy & Verification Commands

**Compile `LiveMapRelay.asi` (x64 MSVC — close `ff7remake_.exe` first so `.asi` is unlocked):**
```powershell
cmd /c 'call "C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat" >nul && cl /nologo /O2 /MT /LD /W4 /EHsc "D:\Apps\FF7R-LiveMap\asi-source\LiveMapRelay.cpp" /link /OUT:"d:\SteamLibrary\steamapps\common\FINAL FANTASY VII REMAKE\End\Binaries\Win64\LiveMapRelay.asi" ws2_32.lib winhttp.lib user32.lib gdi32.lib'
```

**Regenerate map data & deploy Cloudflare:**
```powershell
dotnet run --project "D:\Apps\FF7R-LiveMap\extractor\FF7RMapExtractor.csproj" -c Release -- --umaps-only
python D:\Apps\FF7R-LiveMap\extractor\build_map_data.py
npm run upload:maps        # Only needed if public/maps/ PNGs changed
npm run deploy:worker      # Deploys worker + ./public Static Assets (excl. maps/)
```

**Known Gotchas:**
- **Windows PowerShell 5.1:** `&&` is unsupported in this shell; chain commands on separate lines or check `$LASTEXITCODE`. When running inline `python -c "..."`, avoid literal `$tag` inside double-quoted strings (use PowerShell single-quoted here-strings `@' ... '@ | python -`).
- **Cloudflare Cache Purge after HTML changes:** If custom domain `https://ff7-notes.dunhas.com/` ever serves a cached root page after a deploy, purge `/`, `/index.html`, and `/app.js` on zone `efe24656254e8dc4ea6d34807a6da28c` (`dunhas.com`).
- **Git Remote Gate:** Never run `git push` without checking `git status -sb` / `git log` / `git remote -v` and obtaining explicit user confirmation.
