import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { clearConnectionCache, getConnection, listOrgs } from "./connection";
import * as api from "./salesforceApi";
import { confirmProductionWrite } from "./prodSafety";

export type InspectorTab =
  | "export"
  | "import"
  | "showAll"
  | "objects"
  | "users"
  | "rest"
  | "org"
  | "heatmap"
  | "jobs";

function getThemeSetting(): "dark" | "light" | "auto" {
  return (
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<"dark" | "light" | "auto">("theme") || "dark"
  );
}

function resolveTheme(webviewTheme?: string): "dark" | "light" {
  const setting = getThemeSetting();
  if (setting === "dark" || setting === "light") {
    return setting;
  }
  if (webviewTheme === "light" || webviewTheme === "dark") {
    return webviewTheme;
  }
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Light ? "light" : "dark";
}

export function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  initialTab: InspectorTab = "export",
  frameOrigin?: string
): string {
  const mediaRoot = path.join(extensionUri.fsPath, "media");
  const cssPath = path.join(mediaRoot, "inspector.css");
  const jsPath = path.join(mediaRoot, "inspector.js");
  const cssUri = webview.asWebviewUri(vscode.Uri.file(cssPath));
  const jsUri = webview.asWebviewUri(vscode.Uri.file(jsPath));
  const theme = resolveTheme();
  const nonce = getNonce();
  // Prefer exact origin (IDE CSP often rejects port wildcards).
  const frameSrc = frameOrigin
    ? `${frameOrigin} ${frameOrigin.replace("127.0.0.1", "localhost")}`
    : "http://127.0.0.1:* http://localhost:*";
  const heatAttr = frameOrigin
    ? ` data-heat-api="${frameOrigin.replace(/"/g, "")}"`
    : "";

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:; frame-src ${frameSrc}; child-src ${frameSrc};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${cssUri}" />
  <title>SFDX Inspector</title>
</head>
<body>
  <div id="app" data-initial-tab="${initialTab}" data-theme="${theme}"${heatAttr}></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
}

function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/** Set by panel/sidebar so Heat Map host can resolve media/server paths. */
let extensionRootPath = "";
export function setExtensionRootPath(fsPath: string): void {
  extensionRootPath = fsPath;
}

export async function handleInspectorMessage(
  message: { type: string; payload?: unknown; requestId?: string },
  post: (msg: unknown) => void
): Promise<void> {
  const { type, payload, requestId } = message;
  const reply = (data: unknown, error?: string) => {
    post({ type: `${type}:result`, requestId, data, error });
  };

  try {
    switch (type) {
      case "ensureHeatMapHost": {
        if (!extensionRootPath) {
          throw new Error("Extension root not ready. Reload the Inspector window.");
        }
        const { ensureMonitorHost, syncMonitorTargetOrg } = await import(
          "./monitorHost"
        );
        const { baseUrl } = await ensureMonitorHost(extensionRootPath);
        const alias =
          (payload as { org?: string } | undefined)?.org ||
          vscode.workspace
            .getConfiguration("sushilSfInspector")
            .get<string>("targetOrg") ||
          "";
        syncMonitorTargetOrg(alias);
        reply({ apiBase: baseUrl, org: alias });
        break;
      }
      case "ready": {
        const theme = resolveTheme();
        const orgs = await listOrgs();
        let org: Record<string, unknown> | null = null;
        try {
          const c = await getConnection();
          org = {
            username: c.username,
            orgId: c.orgId,
            instanceUrl: c.instanceUrl,
            alias: c.alias,
            apiVersion: c.apiVersion,
            isSandbox: c.isSandbox,
          };
          reply({ theme, org, orgs });
        } catch (e) {
          // Still return authenticated orgs so the dropdown can be used.
          reply(
            { theme, org: null, orgs },
            orgs.length ? undefined : (e as Error).message
          );
        }
        break;
      }
      case "setTheme": {
        const theme = (payload as { theme: "dark" | "light" | "auto" }).theme;
        await vscode.workspace
          .getConfiguration("sushilSfInspector")
          .update("theme", theme, vscode.ConfigurationTarget.Global);
        reply({ theme: resolveTheme() });
        break;
      }
      case "setOrg": {
        const alias = (payload as { alias: string }).alias;
        const target = vscode.workspace.workspaceFolders?.length
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
        await vscode.workspace
          .getConfiguration("sushilSfInspector")
          .update("targetOrg", alias, target);
        clearConnectionCache();
        const c = await getConnection(true);
        reply({
          username: c.username,
          orgId: c.orgId,
          instanceUrl: c.instanceUrl,
          alias: c.alias,
          apiVersion: c.apiVersion,
          isSandbox: c.isSandbox,
        });
        break;
      }
      case "refreshOrg": {
        clearConnectionCache();
        const c = await getConnection(true);
        reply({
          username: c.username,
          orgId: c.orgId,
          instanceUrl: c.instanceUrl,
          alias: c.alias,
          apiVersion: c.apiVersion,
          isSandbox: c.isSandbox,
        });
        break;
      }
      case "runSoql": {
        const { soql } = payload as { soql: string };
        const result = await api.runSoql(soql);
        reply(result);
        break;
      }
      case "explainSoql": {
        const { soql } = payload as { soql: string };
        reply(await api.explainSoql(soql));
        break;
      }
      case "listObjects": {
        reply(await api.listSObjects());
        break;
      }
      case "describeObject": {
        const { name } = payload as { name: string };
        reply(await api.describeSObject(name));
        break;
      }
      case "showAllData": {
        const { recordId } = payload as { recordId: string };
        reply(await api.showAllData(recordId));
        break;
      }
      case "restRequest": {
        const p = payload as {
          method: string;
          path: string;
          body?: string;
          headers?: Record<string, string>;
        };
        reply(await api.restRequest(p.method, p.path, p.body, p.headers));
        break;
      }
      case "importData": {
        const p = payload as {
          action: "insert" | "update" | "upsert" | "delete";
          sobject: string;
          csv: string;
          externalIdField?: string;
        };
        const ok = await confirmProductionWrite(p.action, p.sobject);
        if (!ok) {
          reply(null, "Production write blocked or cancelled.");
          break;
        }
        const parsed = api.parseCsv(p.csv);
        reply(
          await api.compositeImport(
            p.action,
            p.sobject,
            parsed.records,
            p.externalIdField
          )
        );
        break;
      }
      case "parseCsv": {
        reply(api.parseCsv((payload as { csv: string }).csv));
        break;
      }
      case "exportCsv": {
        const p = payload as {
          columns: string[];
          records: Record<string, unknown>[];
          filename?: string;
        };
        const csv = api.recordsToCsv(p.columns, p.records);
        const uri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(p.filename || "export.csv"),
          filters: { CSV: ["csv"] },
        });
        if (uri) {
          await vscode.workspace.fs.writeFile(uri, Buffer.from(csv, "utf8"));
          reply({ saved: uri.fsPath });
        } else {
          reply({ saved: null });
        }
        break;
      }
      case "getOrgInfo": {
        reply(await api.getOrgInfo());
        break;
      }
      case "searchUsers": {
        const { term } = payload as { term: string };
        reply(await api.searchUsers(term || ""));
        break;
      }
      case "trackJob": {
        const { jobId } = payload as { jobId: string };
        const { trackJob } = await import("./jobTracking");
        reply(await trackJob(jobId || ""));
        break;
      }
      case "downloadJobArtifacts": {
        const p = payload as {
          jobId: string;
          kind: import("./jobTracking").JobKind;
          which: "request" | "response" | "all";
          raw?: unknown;
        };
        const { downloadJobArtifacts } = await import("./jobTracking");
        reply(
          await downloadJobArtifacts(p.jobId, p.kind, p.which, p.raw)
        );
        break;
      }
      case "loadBulkV1Records": {
        const p = payload as { jobId: string; raw?: unknown };
        const { fetchBulkV1RecordTables } = await import("./jobTracking");
        reply(await fetchBulkV1RecordTables(p.jobId || "", p.raw));
        break;
      }
      case "openExternal": {
        const { url } = payload as { url: string };
        await vscode.env.openExternal(vscode.Uri.parse(url));
        reply({ ok: true });
        break;
      }
      case "copyText": {
        const { text } = payload as { text: string };
        await vscode.env.clipboard.writeText(text);
        reply({ ok: true });
        break;
      }
      default:
        reply(null, `Unknown message type: ${type}`);
    }
  } catch (err) {
    reply(null, err instanceof Error ? err.message : String(err));
  }
}

export class InspectorPanel {
  public static current: InspectorPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private heatFrameOrigin: string | null = null;

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    initialTab: InspectorTab
  ) {
    setExtensionRootPath(extensionUri.fsPath);
    this.panel = panel;
    this.panel.webview.html = getWebviewHtml(
      this.panel.webview,
      extensionUri,
      initialTab
    );
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      async (msg) => {
        if (msg?.type === "ensureHeatMapHost") {
          try {
            setExtensionRootPath(this.extensionUri.fsPath);
            const { ensureMonitorHost, syncMonitorTargetOrg } = await import(
              "./monitorHost"
            );
            const { baseUrl } = await ensureMonitorHost(
              this.extensionUri.fsPath
            );
            const alias =
              (msg.payload as { org?: string } | undefined)?.org ||
              vscode.workspace
                .getConfiguration("sushilSfInspector")
                .get<string>("targetOrg") ||
              "";
            syncMonitorTargetOrg(alias);
            const needsCspPin = this.heatFrameOrigin !== baseUrl;
            if (needsCspPin) {
              this.heatFrameOrigin = baseUrl;
              // Remount with exact frame-src + data-heat-api so the board can show
              // immediately after reload (avoids orphaned pending requests).
              this.panel.webview.html = getWebviewHtml(
                this.panel.webview,
                this.extensionUri,
                "heatmap",
                baseUrl
              );
              return;
            }
            this.panel.webview.postMessage({
              type: "ensureHeatMapHost:result",
              requestId: msg.requestId,
              data: { apiBase: baseUrl, org: alias },
            });
          } catch (e) {
            this.panel.webview.postMessage({
              type: "ensureHeatMapHost:result",
              requestId: msg.requestId,
              error: e instanceof Error ? e.message : String(e),
            });
          }
          return;
        }
        // Legacy: openHeatMap now stays inside Inspector (heatmap tab).
        if (msg?.type === "openHeatMap") {
          this.panel.webview.postMessage({ type: "navigate", tab: "heatmap" });
          return;
        }
        await handleInspectorMessage(msg, (m) =>
          this.panel.webview.postMessage(m)
        );
      },
      null,
      this.disposables
    );
  }

  public static show(
    extensionUri: vscode.Uri,
    initialTab: InspectorTab = "export"
  ): void {
    // Prefer a single Inspector surface (Heat Map embeds in the left-nav shell).
    void import("./monitorPanel").then((m) => m.MonitorPanel.closeIfOpen());

    const column =
      vscode.window.activeTextEditor?.viewColumn || vscode.ViewColumn.Active;

    if (InspectorPanel.current) {
      InspectorPanel.current.panel.reveal(column);
      InspectorPanel.current.panel.webview.postMessage({
        type: "navigate",
        tab: initialTab,
      });
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "sushilSfInspector",
      "SFDX Inspector",
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media")],
      }
    );

    InspectorPanel.current = new InspectorPanel(
      panel,
      extensionUri,
      initialTab
    );
  }

  /** Close Inspector if open (used when switching to Heat Map). */
  public static closeIfOpen(): void {
    if (InspectorPanel.current) {
      InspectorPanel.current.panel.dispose();
    }
  }

  public dispose(): void {
    if (InspectorPanel.current === this) {
      InspectorPanel.current = undefined;
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

export class InspectorSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "sushilSfInspector.sidebar";

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView
  ): void {
    setExtensionRootPath(this.extensionUri.fsPath);
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")],
    };
    webviewView.webview.html = getSidebarHtml(
      webviewView.webview,
      this.extensionUri
    );
    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === "openTab") {
        InspectorPanel.show(this.extensionUri, msg.tab as InspectorTab);
        return;
      }
      if (msg.type === "openHeatMap") {
        InspectorPanel.show(this.extensionUri, "heatmap");
        return;
      }
      await handleInspectorMessage(msg, (m) =>
        webviewView.webview.postMessage(m)
      );
    });
  }
}

function getSidebarHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri
): string {
  const cssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "inspector.css")
  );
  const theme = resolveTheme();
  const nonce = getNonce();
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <link rel="stylesheet" href="${cssUri}" />
</head>
<body class="sidebar-body">
  <div class="sidebar">
    <div class="sidebar-brand">
      <div class="logo-mark">SF</div>
      <div>
        <div class="brand-title">SFDX Inspector</div>
        <div class="brand-sub" id="orgLabel">Connecting…</div>
      </div>
    </div>
    <div class="sidebar-actions">
      <button data-tab="export">Data Export</button>
      <button data-tab="import">Data Import</button>
      <button data-tab="showAll">Show All Data</button>
      <button data-tab="objects">Objects</button>
      <button data-tab="users">Users</button>
      <button data-tab="rest">REST Explorer</button>
      <button data-tab="org">Org &amp; Limits</button>
      <button id="openHeatMap" class="primary">Org Live Heat Map</button>
      <button data-tab="jobs">Job Tracking</button>
      <button data-tab="export" class="ghost">Open Full Inspector</button>
    </div>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ type: 'openTab', tab: btn.getAttribute('data-tab') });
      });
    });
    document.getElementById('openHeatMap')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'openHeatMap' });
    });
    const reqId = 'sidebar-ready';
    window.addEventListener('message', (e) => {
      const msg = e.data;
      if (msg.requestId === reqId && msg.data?.org) {
        const o = msg.data.org;
        document.getElementById('orgLabel').textContent = o.alias || o.username || 'Connected';
      } else if (msg.requestId === reqId && msg.error) {
        document.getElementById('orgLabel').textContent = 'Not connected';
      }
    });
    vscode.postMessage({ type: 'ready', requestId: reqId });
  </script>
</body>
</html>`;
}

/** Ensure media files exist (used in tests). */
export function mediaExists(extensionPath: string): boolean {
  return (
    fs.existsSync(path.join(extensionPath, "media", "inspector.js")) &&
    fs.existsSync(path.join(extensionPath, "media", "inspector.css"))
  );
}
