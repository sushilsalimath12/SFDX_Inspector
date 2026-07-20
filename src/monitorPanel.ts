import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { ensureMonitorHost } from "./monitorHost";

function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

function buildMonitorHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  apiBase: string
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

  html = html.replace(
    /<link rel="stylesheet" href="\/monitor\.css"\s*\/>/,
    `<link rel="stylesheet" href="${cssUri}" />`
  );
  html = html.replace(
    /<script src="\/monitor\.js"><\/script>/,
    `<script nonce="${nonce}">window.__MONITOR_API_BASE__=${JSON.stringify(
      apiBase
    )};</script>\n  <script nonce="${nonce}" src="${jsUri}"></script>`
  );

  const csp = `<meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
      style-src ${webview.cspSource} 'unsafe-inline';
      script-src 'nonce-${nonce}';
      img-src ${webview.cspSource} data: blob:;
      font-src ${webview.cspSource};
      connect-src ${webview.cspSource} http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*;" />`;

  if (html.includes("<head>")) {
    html = html.replace("<head>", `<head>\n  ${csp}`);
  }
  return html;
}

export class MonitorPanel {
  public static current: MonitorPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    apiBase: string
  ) {
    this.panel = panel;
    this.panel.webview.html = buildMonitorHtml(
      this.panel.webview,
      extensionUri,
      apiBase
    );
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      async (msg) => {
        if (msg?.type === "openExternal" && msg.url) {
          await vscode.env.openExternal(vscode.Uri.parse(String(msg.url)));
        }
      },
      null,
      this.disposables
    );
  }

  public static async show(extensionUri: vscode.Uri): Promise<void> {
    const { baseUrl } = await ensureMonitorHost(extensionUri.fsPath);

    if (MonitorPanel.current) {
      MonitorPanel.current.panel.reveal(vscode.ViewColumn.Beside);
      MonitorPanel.current.panel.webview.html = buildMonitorHtml(
        MonitorPanel.current.panel.webview,
        extensionUri,
        baseUrl
      );
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "sushilSfInspector.heatMap",
      "Org Live Heat Map",
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media")],
      }
    );

    MonitorPanel.current = new MonitorPanel(panel, extensionUri, baseUrl);
  }

  public dispose(): void {
    MonitorPanel.current = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}
