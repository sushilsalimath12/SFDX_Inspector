import { execFile, execFileSync } from "child_process";
import { promisify } from "util";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

const execFileAsync = promisify(execFile);

interface SfInvoker {
  /** Executable to spawn (node.exe or sf). */
  bin: string;
  /** Args prefix before user args (e.g. run.js flags). */
  prefix: string[];
}

function findWindowsSfInvoker(): SfInvoker | null {
  const localClient = path.join(process.env.LOCALAPPDATA || "", "sf", "client");
  if (fs.existsSync(localClient)) {
    const versions = fs
      .readdirSync(localClient, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d/.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const ver of versions) {
      const nodeExe = path.join(localClient, ver, "bin", "node.exe");
      const runJs = path.join(localClient, ver, "bin", "run.js");
      if (fs.existsSync(nodeExe) && fs.existsSync(runJs)) {
        return { bin: nodeExe, prefix: ["--no-deprecation", runJs] };
      }
    }
  }

  const programFiles = path.join(
    process.env["ProgramFiles"] || "C:\\Program Files",
    "sf",
    "client",
    "bin"
  );
  const pfNode = path.join(programFiles, "node.exe");
  const pfRun = path.join(programFiles, "run");
  const pfRunJs = path.join(programFiles, "run.js");
  if (fs.existsSync(pfNode) && fs.existsSync(pfRunJs)) {
    return { bin: pfNode, prefix: ["--no-deprecation", pfRunJs] };
  }
  if (fs.existsSync(pfNode) && fs.existsSync(pfRun)) {
    return { bin: pfNode, prefix: ["--no-deprecation", pfRun] };
  }

  return null;
}

function resolveSfInvoker(): SfInvoker {
  if (process.platform === "win32") {
    const win = findWindowsSfInvoker();
    if (win) {
      return win;
    }
    try {
      const out = execFileSync("where.exe", ["sf.cmd"], { encoding: "utf8" });
      const first = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (first) {
        return { bin: first, prefix: [] };
      }
    } catch {
      // fall through
    }
    return { bin: "sf.cmd", prefix: [] };
  }

  const unixCandidates = ["/usr/local/bin/sf", "/opt/homebrew/bin/sf"];
  for (const c of unixCandidates) {
    if (fs.existsSync(c)) {
      return { bin: c, prefix: [] };
    }
  }
  try {
    const out = execFileSync("which", ["sf"], { encoding: "utf8" }).trim();
    if (out) {
      return { bin: out, prefix: [] };
    }
  } catch {
    // fall through
  }
  return { bin: "sf", prefix: [] };
}

const SF_INVOKER = resolveSfInvoker();

export interface OrgConnection {
  accessToken: string;
  instanceUrl: string;
  username: string;
  orgId: string;
  alias?: string;
  apiVersion: string;
  isSandbox?: boolean;
}

interface SfOrgDisplayResult {
  status: number;
  result?: {
    accessToken: string;
    instanceUrl: string;
    username: string;
    id: string;
    alias?: string;
    apiVersion?: string;
    isSandbox?: boolean;
  };
  message?: string;
}

let cached: OrgConnection | null = null;
let cacheAt = 0;
const CACHE_MS = 4 * 60 * 1000;

function getConfiguredAlias(): string {
  return (
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<string>("targetOrg")
      ?.trim() || ""
  );
}

function getApiVersion(): string {
  return (
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<string>("apiVersion") || "62.0"
  );
}

async function runSf(args: string[]): Promise<string> {
  const { stdout, stderr } = await execFileAsync(
    SF_INVOKER.bin,
    [...SF_INVOKER.prefix, ...args],
    {
      maxBuffer: 50 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, SF_LOG_LEVEL: "error" },
    }
  );
  if (stderr && !stdout) {
    throw new Error(stderr);
  }
  return stdout;
}

export function clearConnectionCache(): void {
  cached = null;
  cacheAt = 0;
}

export async function getConnection(
  forceRefresh = false
): Promise<OrgConnection> {
  if (!forceRefresh && cached && Date.now() - cacheAt < CACHE_MS) {
    return cached;
  }

  const alias = getConfiguredAlias();
  const args = ["org", "display", "--json"];
  if (alias) {
    args.push("--target-org", alias);
  }

  let raw: string;
  try {
    raw = await runSf(args);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to run Salesforce CLI (sf)";
    throw new Error(
      `${message}\n\nEnsure Salesforce CLI is installed and an org is authenticated (sf org login web).`
    );
  }

  let parsed: SfOrgDisplayResult;
  try {
    parsed = JSON.parse(raw) as SfOrgDisplayResult;
  } catch {
    throw new Error("Could not parse sf org display output.");
  }

  if (parsed.status !== 0 || !parsed.result?.accessToken) {
    throw new Error(
      parsed.message ||
        "No authenticated org found. Run: sf org login web"
    );
  }

  const r = parsed.result;
  cached = {
    accessToken: r.accessToken,
    instanceUrl: r.instanceUrl.replace(/\/$/, ""),
    username: r.username,
    orgId: r.id,
    alias: r.alias || alias || undefined,
    apiVersion: r.apiVersion || getApiVersion(),
    isSandbox: r.isSandbox,
  };
  cacheAt = Date.now();
  return cached;
}

export async function listOrgs(): Promise<
  Array<{ alias: string; username: string; isDefault: boolean; isSandbox: boolean }>
> {
  try {
    const raw = await runSf(["org", "list", "--json"]);
    const parsed = JSON.parse(raw) as {
      result?: {
        nonScratchOrgs?: Array<{
          alias?: string;
          username: string;
          isDefaultUsername?: boolean;
          isSandbox?: boolean;
        }>;
        sandboxes?: Array<{
          alias?: string;
          username: string;
          isDefaultUsername?: boolean;
          isSandbox?: boolean;
        }>;
      };
    };
    const orgs = [
      ...(parsed.result?.nonScratchOrgs || []),
      ...(parsed.result?.sandboxes || []),
    ];
    const seen = new Set<string>();
    const out: Array<{
      alias: string;
      username: string;
      isDefault: boolean;
      isSandbox: boolean;
    }> = [];
    for (const o of orgs) {
      const key = o.username;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      out.push({
        alias: o.alias || o.username,
        username: o.username,
        isDefault: !!o.isDefaultUsername,
        isSandbox: !!o.isSandbox,
      });
    }
    return out;
  } catch {
    return [];
  }
}
