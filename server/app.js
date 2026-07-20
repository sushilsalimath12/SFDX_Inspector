/**
 * Localhost host for SFDX Inspector.
 * Run: npm start   →  http://127.0.0.1:3847
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { handleMessage } = require("./local-api");
const { handleStream, refreshMonitorLane } = require("./monitor");

const PORT = Number(process.env.PORT || 3847);
const ROOT = path.resolve(__dirname, "..");
const MEDIA = path.join(ROOT, "media");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  });
  res.end(body);
}

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath)) {
    send(res, 404, "Not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  send(res, 200, fs.readFileSync(filePath), MIME[ext] || "application/octet-stream");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === "OPTIONS") {
    send(res, 204, "");
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/message") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let reqId;
    try {
      const msg = JSON.parse(raw || "{}");
      reqId = msg.requestId;
      const result = await handleMessage(msg.type, msg.payload);
      send(
        res,
        200,
        JSON.stringify({
          type: `${msg.type}:result`,
          requestId: msg.requestId,
          data: result.data,
          error: result.error,
        }),
        "application/json; charset=utf-8"
      );
    } catch (e) {
      send(
        res,
        200,
        JSON.stringify({
          type: "error",
          requestId: reqId,
          error: e.message || String(e),
        }),
        "application/json; charset=utf-8"
      );
    }
    return;
  }

  // Real-time monitor SSE stream (Org Live Heat Map).
  if (url.pathname === "/api/monitor/stream") {
    const mode = url.searchParams.get("mode") === "live" ? "live" : "sim";
    const org = url.searchParams.get("org") || "";
    handleStream(req, res, mode, org);
    return;
  }

  // Per-lane force refresh (re-query only that block's Salesforce source).
  if (url.pathname === "/api/monitor/refresh") {
    if (req.method !== "POST" && req.method !== "GET") {
      send(res, 405, "Method not allowed");
      return;
    }
    let category = url.searchParams.get("category") || "";
    let org = url.searchParams.get("org") || "";
    if (req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      try {
        const body = JSON.parse(raw || "{}");
        if (body.category) category = body.category;
        if (body.org != null) org = body.org;
      } catch { /* ignore bad JSON — fall back to query */ }
    }
    try {
      const result = await refreshMonitorLane(category, org);
      send(res, 200, JSON.stringify(result), "application/json; charset=utf-8");
    } catch (e) {
      send(
        res,
        200,
        JSON.stringify({ ok: false, error: e.message || String(e) }),
        "application/json; charset=utf-8"
      );
    }
    return;
  }

  // Live Heat Map dashboard.
  if (url.pathname === "/monitor" || url.pathname === "/monitor.html") {
    serveFile(res, path.join(MEDIA, "monitor.html"));
    return;
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    serveFile(res, path.join(MEDIA, "index.html"));
    return;
  }

  if (url.pathname.startsWith("/media/")) {
    serveFile(res, path.join(MEDIA, url.pathname.slice("/media/".length)));
    return;
  }

  // convenience: /inspector.js → media
  const base = path.basename(url.pathname);
  const mediaFile = path.join(MEDIA, base);
  if (fs.existsSync(mediaFile)) {
    serveFile(res, mediaFile);
    return;
  }

  send(res, 404, "Not found");
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("");
  console.log("  SFDX Inspector (local)");
  console.log(`  → http://127.0.0.1:${PORT}`);
  console.log(`  → http://127.0.0.1:${PORT}/monitor   (Org Live Heat Map)`);
  console.log("  Dark theme · uses your Salesforce CLI default org");
  console.log("  Press Ctrl+C to stop");
  console.log("");
});
