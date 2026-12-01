import QRCode from "qrcode";
import { LiveMapRoomDurableObject } from "./live_map_room_do.js";

export { LiveMapRoomDurableObject };

const ROOM_REGEX = /^[A-Z0-9_-]{2,24}$/;

function parseRoomId(url) {
  const raw = (url.searchParams.get("room") || "MAIN").trim().toUpperCase();
  return ROOM_REGEX.test(raw) ? raw : "MAIN";
}

function renderQrSvg(url) {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const pad = 1;
  const total = size + pad * 2;
  const rects = [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (qr.modules.get(r, c)) {
        rects.push(`<rect x="${c + pad}" y="${r + pad}" width="1" height="1" fill="#f5f5f5"/>`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="220" height="220" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#0a0a0a"/>${rects.join("")}</svg>`;
}

async function serveAssetJson(env, assetPath, origin) {
  const res = await env.ASSETS.fetch(new Request(`${origin}${assetPath}`));
  if (!res.ok) {
    return Response.json({ error: `Missing asset ${assetPath}` }, { status: 404 });
  }
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=300");
  return new Response(res.body, { status: 200, headers });
}

async function serveMapFromR2(request, env, url) {
  const rawKey = decodeURIComponent(url.pathname.slice("/maps/".length));
  if (!rawKey || rawKey.includes("..")) {
    return new Response("Invalid map path", { status: 400 });
  }
  if (!env.MAPS_BUCKET) {
    return new Response("R2 maps bucket not bound", { status: 503 });
  }

  const object = await env.MAPS_BUCKET.get(rawKey);
  if (!object) {
    return new Response("Map texture not found", { status: 404 });
  }

  const etag = object.httpEtag;
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch && etag && ifNoneMatch === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) headers.set("Content-Type", "image/png");
  if (etag) headers.set("ETag", etag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(object.body, { status: 200, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, service: "ff7-notes" });
    }

    if (url.pathname === "/api/areas") {
      return serveAssetJson(env, "/data/areas.json", url.origin);
    }

    if (url.pathname === "/api/collectibles") {
      return serveAssetJson(env, "/data/collectibles.json", url.origin);
    }

    if (url.pathname === "/api/qr") {
      const room = parseRoomId(url);
      const targetUrl = room === "MAIN" ? url.origin : `${url.origin}/?room=${room}`;
      return Response.json({
        room,
        localUrl: targetUrl,
        primaryLanUrl: targetUrl,
        lanUrls: [],
        targetUrl,
        svg: renderQrSvg(targetUrl),
      });
    }

    if (url.pathname === "/api/status") {
      const room = parseRoomId(url);
      const stub = env.LIVE_ROOMS.get(env.LIVE_ROOMS.idFromName(room));
      return stub.fetch(new Request(`https://room/status?room=${room}`, { method: "GET" }));
    }

    if (url.pathname === "/ws") {
      const room = parseRoomId(url);
      const stub = env.LIVE_ROOMS.get(env.LIVE_ROOMS.idFromName(room));
      const params = new URLSearchParams(url.search);
      params.set("room", room);
      return stub.fetch(new Request(`https://room/ws?${params.toString()}`, request));
    }

    if (url.pathname.startsWith("/maps/")) {
      return serveMapFromR2(request, env, url);
    }

    return env.ASSETS.fetch(request);
  },
};
