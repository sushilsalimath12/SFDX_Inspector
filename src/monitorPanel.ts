import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { ensureMonitorHost, syncMonitorTargetOrg } from "./monitorHost";

function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

function preferredOrgAlias(): string {
  return (
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<string>("targetOrg") || ""
  );
}

function buildMonitorHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  apiBase: string,
  orgAlias: string
): string {
  const media = path.join(extensionUri.fsPath, "media");
  const htmlPath = path.join(media, "monitor.html");
  let html = fs.readFileSync(htmlPath, "utf8");
  const cssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "monitor.css")
  );
  const jsUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "monitor.js")
  );
  const nonce = getNonce();
  const boot = {
    apiBase,
    preferredOrg: orgAlias || "",
    inIde: true,
  };

  html = html.replace(
    /<link rel="stylesheet" href="\/monitor\.css"\s*\/>/,
    `<link rel="stylesheet" href="${cssUri}" />`
  );
  html = html.replace(
    /<script src="\/monitor\.js"><\/script>/,
    `<script nonce="${nonce}">window.__MONITOR_BOOT__=${JSON.stringify(
      boot
    )};window.__MONITOR_API_BASE__=${JSON.stringify(apiBase)};</script>\n  <script nonce="${nonce}" src="${jsUri}"></script>`
  );

  // Pin exact loopback origin — `127.0.0.1:*` is rejected by many IDE webview CSP parsers,
  // which blocks EventSource and leaves Live stuck on "Connecting…".
  let connectHost = "http://127.0.0.1:* http://localhost:*";
  try {
    const u = new URL(apiBase);
    connectHost = `${u.origin} http://127.0.0.1:${u.port} http://localhost:${u.port}`;
  } catch {
    /* keep wildcard fallback */
  }

  const csp = `<meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
      style-src ${webview.cspSource} 'unsafe-inline';
      script-src 'nonce-${nonce}';
      img-src ${webview.cspSource} data: blob:;
      font-src ${webview.cspSource};
      connect-src ${webview.cspSource} ${connectHost};" />`;

  if (html.includes("<head>")) {
    html = html.replace("<head>", `<head>\n  ${csp}`);
  }
  return html;
}

async function closeInspectorIfOpen(): Promise<void> {
  try {
    const mod = await import("./inspectorPanel");
    mod.InspectorPanel.closeIfOpen();
  } catch {
    /* ignore */
  }
}

export class MonitorPanel {
  public static current: MonitorPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    apiBase: string,
    orgAlias: string
  ) {
    this.panel = panel;
    this.panel.webview.html = buildMonitorHtml(
      this.panel.webview,
      extensionUri,
      apiBase,
      orgAlias
    );
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      async (msg) => {
        if (msg?.type === "openExternal" && msg.url) {
          await vscode.env.openExternal(vscode.Uri.parse(String(msg.url)));
          return;
        }
        if (msg?.type === "openInspector") {
          const tab = (msg.tab as string) || "export";
          this.panel.dispose();
          const { InspectorPanel } = await import("./inspectorPanel");
          InspectorPanel.show(this.extensionUri, tab as never);
        }
      },
      null,
      this.disposables
    );
  }

  public static async show(extensionUri: vscode.Uri): Promise<void> {
    await closeInspectorIfOpen();

    const orgAlias = preferredOrgAlias();
    const { baseUrl } = await ensureMonitorHost(extensionUri.fsPath);
    syncMonitorTargetOrg(orgAlias);

    if (MonitorPanel.current) {
      MonitorPanel.current.panel.reveal(vscode.ViewColumn.Active);
      MonitorPanel.current.panel.webview.html = buildMonitorHtml(
        MonitorPanel.current.panel.webview,
        extensionUri,
        baseUrl,
        orgAlias
      );
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "sushilSfInspector.heatMap",
      "Org Live Heat Map",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media")],
      }
    );

    MonitorPanel.current = new MonitorPanel(
      panel,
      extensionUri,
      baseUrl,
      orgAlias
    );
  }

  /** Close the heat-map panel if open (used when switching to Inspector). */
  public static closeIfOpen(): void {
    if (MonitorPanel.current) {
      MonitorPanel.current.panel.dispose();
    }
  }

  public dispose(): void {
    if (MonitorPanel.current === this) {
      MonitorPanel.current = undefined;
    }
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
