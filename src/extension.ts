import * as vscode from "vscode";
import {
  InspectorPanel,
  InspectorSidebarProvider,
  InspectorTab,
} from "./inspectorPanel";
import { MonitorPanel } from "./monitorPanel";
import { clearConnectionCache } from "./connection";
import { stopMonitorHost } from "./monitorHost";

export function activate(context: vscode.ExtensionContext): void {
  const sidebar = new InspectorSidebarProvider(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      InspectorSidebarProvider.viewType,
      sidebar
    )
  );

  const open = (tab: InspectorTab = "home") => {
    InspectorPanel.show(context.extensionUri, tab);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("sushilSfInspector.open", () => open("home")),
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
    vscode.commands.registerCommand("sushilSfInspector.openHeatMap", async () => {
      try {
        await MonitorPanel.show(context.extensionUri);
      } catch (e) {
        void vscode.window.showErrorMessage(
          `Org Live Heat Map failed to start: ${
            e instanceof Error ? e.message : String(e)
          }`
        );
      }
    }),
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
