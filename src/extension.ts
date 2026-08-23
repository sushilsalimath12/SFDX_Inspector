import * as vscode from "vscode";
import {
  InspectorPanel,
  InspectorSidebarProvider,
  InspectorTab,
  setExtensionRootPath,
} from "./inspectorPanel";
import { clearConnectionCache } from "./connection";
import { stopMonitorHost } from "./monitorHost";

export function activate(context: vscode.ExtensionContext): void {
  setExtensionRootPath(context.extensionUri.fsPath);
  const sidebar = new InspectorSidebarProvider(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      InspectorSidebarProvider.viewType,
      sidebar
    )
  );

  const open = (tab: InspectorTab = "export") => {
    InspectorPanel.show(context.extensionUri, tab);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("sushilSfInspector.open", () => open("export")),
    vscode.commands.registerCommand("sushilSfInspector.dataExport", () =>
      open("export")
    ),
    vscode.commands.registerCommand("sushilSfInspector.showAllData", () =>
      open("showAll")
    ),
    vscode.commands.registerCommand("sushilSfInspector.dataImport", () =>
      open("import")
    ),
    vscode.commands.registerCommand("sushilSfInspector.restExplorer", () =>
      open("rest")
    ),
    vscode.commands.registerCommand("sushilSfInspector.openHeatMap", () =>
      open("heatmap")
    ),
    vscode.commands.registerCommand("sushilSfInspector.jobTracking", () =>
      open("jobs")
    ),
    vscode.commands.registerCommand("sushilSfInspector.refreshOrg", () => {
      clearConnectionCache();
      vscode.window.showInformationMessage(
        "SFDX Inspector: org connection cache cleared."
      );
    })
  );
}

export function deactivate(): void {
  stopMonitorHost();
}
