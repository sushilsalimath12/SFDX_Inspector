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

function tryNodeRunJs(nodeExe: string, runJs: string): SfInvoker | null {
  if (fs.existsSync(nodeExe) && fs.existsSync(runJs)) {
    return { bin: nodeExe, prefix: ["--no-deprecation", runJs] };
  }
  return null;
}

/** Prefer npm-global / PATH sf over stale Program Files installs. */
function findWindowsSfInvoker(): SfInvoker | null {
  const npmSfRun = path.join(
    process.env.APPDATA || "",
    "npm",
    "node_modules",
    "@salesforce",
    "cli",
    "bin",
    "run.js"
  );
  const npmNode =
    process.env.NODE_EXE ||
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe");
  const fromNpm = tryNodeRunJs(npmNode, npmSfRun);
  if (fromNpm) {
    return fromNpm;
  }

  try {
    const out = execFileSync("where.exe", ["sf.cmd"], { encoding: "utf8" });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && !/WindowsApps/i.test(s));
    if (first) {
      return { bin: first, prefix: [] };
    }
  } catch {
    // fall through
  }

  const localClient = path.join(process.env.LOCALAPPDATA || "", "sf", "client");
  if (fs.existsSync(localClient)) {
    const versions = fs
      .readdirSync(localClient, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d/.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const ver of versions) {
      const hit = tryNodeRunJs(
        path.join(localClient, ver, "bin", "node.exe"),
        path.join(localClient, ver, "bin", "run.js")
      );
      if (hit) {
        return hit;
      }
    }
  }

  const programFiles = path.join(
    process.env["ProgramFiles"] || "C:\\Program Files",
    "sf",
    "client",
    "bin"
  );
  return (
    tryNodeRunJs(
      path.join(programFiles, "node.exe"),
      path.join(programFiles, "run.js")
    ) ||
    tryNodeRunJs(
      path.join(programFiles, "node.exe"),
      path.join(programFiles, "run")
    )
  );
}

function resolveSfInvoker(): SfInvoker {
  if (process.platform === "win32") {
    return findWindowsSfInvoker() || { bin: "sf.cmd", prefix: [] };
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

function sfEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    SF_LOG_LEVEL: "error",
    // Newer CLI redacts tokens from `org display` unless this is set.
    SF_TEMP_SHOW_SECRETS: "true",
    SF_DISABLE_AUTOUPDATE: "true",
  };
}

function extractJsonPayload(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return text.slice(start, end + 1);
  }
  return text.trim();
}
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

/** Prefer the open workspace so local `.sf/config.json` target-org is found. */
function resolveSfCwd(): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (folder && fs.existsSync(folder)) {
    return folder;
  }
  return undefined;
}

async function runSf(args: string[]): Promise<string> {
  const opts = {
    maxBuffer: 50 * 1024 * 1024,
    windowsHide: true,
    cwd: resolveSfCwd(),
    env: sfEnv(),
  };
  try {
    const { stdout, stderr } = await execFileAsync(
      SF_INVOKER.bin,
      [...SF_INVOKER.prefix, ...args],
      opts
    );
    if (stdout?.trim()) {
      return extractJsonPayload(stdout);
    }
    if (stderr?.trim()) {
      throw new Error(stderr.trim());
    }
    return "";
  } catch (err: unknown) {
    // SF CLI often prints JSON on stdout but exits non-zero when an update
    // warning (or similar) is written to stderr — recover the JSON.
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdout = typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") || "";
    if (stdout.trim()) {
      return extractJsonPayload(stdout);
    }
    const stderr = typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") || "";
    throw new Error(stderr.trim() || e.message || "Failed to run Salesforce CLI (sf)");
  }
}

export function clearConnectionCache(): void {
  cached = null;
  cacheAt = 0;
}

async function displayOrgJson(alias?: string): Promise<string> {
  const args = ["org", "display", "--json"];
  if (alias) {
    args.push("--target-org", alias);
  }
  return runSf(args);
}

export async function getConnection(
  forceRefresh = false
): Promise<OrgConnection> {
  if (!forceRefresh && cached && Date.now() - cacheAt < CACHE_MS) {
    return cached;
  }

  const alias = getConfiguredAlias();
  let raw: string | undefined;
  let lastError: unknown;

  try {
    raw = await displayOrgJson(alias || undefined);
  } catch (err: unknown) {
    lastError = err;
  }

  let parsed: SfOrgDisplayResult | undefined;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as SfOrgDisplayResult;
    } catch {
      lastError = new Error("Could not parse sf org display output.");
      parsed = undefined;
    }
  }

  let token = parsed?.result?.accessToken?.trim() || "";
  let tokenUsable =
    token.length > 0 && !/^\[?REDACTED\]?/i.test(token) && !/show-access-token/i.test(token);

  // No usable token (missing default target-org, redacted CLI output, bad alias)
  // → fall back to any authenticated org from `sf org list`.
  if (!parsed || parsed.status !== 0 || !tokenUsable) {
    try {
      const orgs = await listOrgs();
      const pick =
        (alias && orgs.find((o) => o.alias === alias || o.username === alias)) ||
        orgs.find((o) => o.isDefault) ||
        orgs[0];
      if (pick) {
        raw = await displayOrgJson(pick.alias);
        parsed = JSON.parse(raw) as SfOrgDisplayResult;
        token = parsed.result?.accessToken?.trim() || "";
        tokenUsable =
          token.length > 0 &&
          !/^\[?REDACTED\]?/i.test(token) &&
          !/show-access-token/i.test(token);
      } else if (!lastError) {
        lastError = new Error(
          "No authenticated org found. Run: sf org login web"
        );
      }
    } catch (err: unknown) {
      lastError = err;
    }
  }

  if (!parsed || parsed.status !== 0 || !tokenUsable) {
    const message =
      parsed?.message ||
      (parsed?.result && !tokenUsable
        ? "Salesforce CLI hid the access token (update Inspector or set SF_TEMP_SHOW_SECRETS). Or run: sf org login web"
        : undefined) ||
      (lastError instanceof Error ? lastError.message : undefined) ||
      "No authenticated org found. Run: sf org login web";
    throw new Error(
      `${message}\n\nEnsure Salesforce CLI is installed and an org is authenticated (sf org login web).`
    );
  }

  const r = parsed.result!;
  cached = {
    accessToken: token,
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
        other?: Array<{
          alias?: string;
          username: string;
          isDefaultUsername?: boolean;
          isSandbox?: boolean;
        }>;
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
        scratchOrgs?: Array<{
          alias?: string;
          username: string;
          isDefaultUsername?: boolean;
          isSandbox?: boolean;
        }>;
      };
    };
    const orgs = [
      ...(parsed.result?.other || []),
      ...(parsed.result?.nonScratchOrgs || []),
      ...(parsed.result?.sandboxes || []),
      ...(parsed.result?.scratchOrgs || []),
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
