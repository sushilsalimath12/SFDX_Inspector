import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

type ServerMods = {
  handleStream: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    mode: string,
    org: string
  ) => void | Promise<void>;
  refreshMonitorLane: (
    category: string,
    orgAlias?: string
  ) => Promise<{ ok: boolean; error?: string; results?: unknown }>;
  handleMessage: (
    type: string,
    payload: unknown
  ) => Promise<{ data?: unknown; error?: string }>;
  setTargetOrg?: (alias: string) => void;
  setSfCwd?: (dir: string) => void;
};

let server: http.Server | null = null;
let listenPort = 0;
let extensionRoot = "";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

function loadMods(root: string): ServerMods {
  // Packaged next to out/ → ../server ; also works from repo root.
  const serverDir = path.join(root, "server");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const monitor = require(path.join(serverDir, "monitor.js")) as ServerMods;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const localApi = require(path.join(serverDir, "local-api.js")) as ServerMods;
  return {
    handleStream: monitor.handleStream,
    refreshMonitorLane: monitor.refreshMonitorLane,
    handleMessage: localApi.handleMessage,
    setTargetOrg: localApi.setTargetOrg,
    setSfCwd: localApi.setSfCwd,
  };
}

function send(
  res: http.ServerResponse,
  status: number,
  body: string | Buffer,
  type = "text/plain; charset=utf-8"
): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  });
  res.end(body);
}

function serveFile(res: http.ServerResponse, filePath: string): void {
  if (!fs.existsSync(filePath)) {
    send(res, 404, "Not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  send(res, 200, fs.readFileSync(filePath), MIME[ext] || "application/octet-stream");
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw;
}

/**
 * Ensure a localhost heat-map server is running for the webview EventSource.
 * Returns the base URL (http://127.0.0.1:PORT).
 */
export async function ensureMonitorHost(
  extensionPath: string
): Promise<{ baseUrl: string; port: number }> {
  extensionRoot = extensionPath;
  if (server && listenPort) {
    return { baseUrl: `http://127.0.0.1:${listenPort}`, port: listenPort };
  }

  const mods = loadMods(extensionPath);
  const media = path.join(extensionPath, "media");

  // Prefer configured org for live polls.
  const alias =
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<string>("targetOrg") || "";
  if (mods.setTargetOrg) mods.setTargetOrg(alias);
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (folder && mods.setSfCwd) mods.setSfCwd(folder);

  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://127.0.0.1`);
      if (req.method === "OPTIONS") {
        send(res, 204, "");
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/message") {
        const raw = await readBody(req);
        let reqId: string | undefined;
        try {
          const msg = JSON.parse(raw || "{}") as {
            type: string;
            payload?: unknown;
            requestId?: string;
          };
          reqId = msg.requestId;
          const result = await mods.handleMessage(msg.type, msg.payload);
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
              error: e instanceof Error ? e.message : String(e),
            }),
            "application/json; charset=utf-8"
          );
        }
        return;
      }

      if (url.pathname === "/api/monitor/stream") {
        const mode = url.searchParams.get("mode") === "live" ? "live" : "sim";
        const org = url.searchParams.get("org") || "";
        void mods.handleStream(req, res, mode, org);
        return;
      }

      if (url.pathname === "/api/monitor/refresh") {
        let category = url.searchParams.get("category") || "";
        let org = url.searchParams.get("org") || "";
        if (req.method === "POST") {
          try {
            const body = JSON.parse((await readBody(req)) || "{}") as {
              category?: string;
              org?: string;
            };
            if (body.category) category = body.category;
            if (body.org != null) org = body.org;
          } catch {
            /* ignore */
          }
        }
        const result = await mods.refreshMonitorLane(category, org);
        send(res, 200, JSON.stringify(result), "application/json; charset=utf-8");
        return;
      }

      if (url.pathname === "/monitor" || url.pathname === "/monitor.html") {
        serveFile(res, path.join(media, "monitor.html"));
        return;
      }

      if (url.pathname.startsWith("/media/")) {
        serveFile(res, path.join(media, url.pathname.slice("/media/".length)));
        return;
      }

      const base = path.basename(url.pathname);
      const mediaFile = path.join(media, base);
      if (base && fs.existsSync(mediaFile)) {
        serveFile(res, mediaFile);
        return;
      }

      send(res, 404, "Not found");
    } catch (e) {
      send(res, 500, e instanceof Error ? e.message : String(e));
    }
  });

  listenPort = await new Promise<number>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => {
      const addr = server!.address();
      if (addr && typeof addr === "object") resolve(addr.port);
      else reject(new Error("Failed to bind heat map host"));
    });
  });

  return { baseUrl: `http://127.0.0.1:${listenPort}`, port: listenPort };
}

export function stopMonitorHost(): void {
  if (server) {
    try {
      server.close();
    } catch {
      /* ignore */
    }
    server = null;
    listenPort = 0;
  }
}

export function getMonitorHostBase(): string | null {
  return listenPort ? `http://127.0.0.1:${listenPort}` : null;
}

export function getExtensionRoot(): string {
  return extensionRoot;
}

/** Keep the heat-map host CLI target in sync with the extension setting. */
export function syncMonitorTargetOrg(alias: string): void {
  if (!extensionRoot) return;
  try {
    const mods = loadMods(extensionRoot);
    if (mods.setTargetOrg) mods.setTargetOrg(alias || "");
  } catch {
    /* host not ready */
  }
}
