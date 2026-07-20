import * as vscode from "vscode";
import { getConnection } from "./connection";

/** Production = CLI reports not a sandbox (and not a clearly named scratch). */
export function isProductionOrg(org: {
  isSandbox?: boolean;
  alias?: string;
  instanceUrl?: string;
}): boolean {
  if (org.isSandbox) return false;
  const alias = (org.alias || "").toLowerCase();
  if (alias.includes("scratch") || alias.startsWith("test-")) return false;
  return true;
}

export function writesAllowedOnProduction(): boolean {
  return (
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<boolean>("allowWritesOnProduction") === true
  );
}

/**
 * Guard Data Import (and similar DML) against accidental production writes.
 * Returns true if the operation may proceed.
 */
export async function confirmProductionWrite(
  action: string,
  sobject: string
): Promise<boolean> {
  let org;
  try {
    org = await getConnection();
  } catch (e) {
    void vscode.window.showErrorMessage(
      e instanceof Error ? e.message : String(e)
    );
    return false;
  }

  if (!isProductionOrg(org)) {
    return true;
  }

  if (!writesAllowedOnProduction()) {
    const pick = await vscode.window.showWarningMessage(
      `Production write blocked: "${action}" on ${sobject || "records"} targets a production org (${org.alias || org.username}). Enable "Allow writes on production" in Settings, or switch to a sandbox.`,
      "Open Settings",
      "Cancel"
    );
    if (pick === "Open Settings") {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "sushilSfInspector.allowWritesOnProduction"
      );
    }
    return false;
  }

  const label = org.alias || org.username || "PRODUCTION";
  const typed = await vscode.window.showInputBox({
    title: "Confirm production write",
    prompt: `You are about to ${action} ${sobject || "records"} in PRODUCTION org "${label}". Type the org alias exactly to continue.`,
    placeHolder: label,
    ignoreFocusOut: true,
  });
  if (!typed || typed.trim() !== label) {
    void vscode.window.showInformationMessage("Production write cancelled.");
    return false;
  }
  return true;
}
