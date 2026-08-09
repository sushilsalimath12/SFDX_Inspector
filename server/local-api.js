/**
 * Local Salesforce API helpers (no VS Code dependency).
 */
const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");

const execFileAsync = promisify(execFile);

let cached = null;
let cacheAt = 0;
let targetOrg = process.env.SF_TARGET_ORG || "";
const API_VERSION = process.env.SF_API_VERSION || "62.0";
const QUERY_LIMIT = Number(process.env.SF_QUERY_LIMIT || 2000);

function tryNodeRunJs(nodeExe, runJs) {
  if (fs.existsSync(nodeExe) && fs.existsSync(runJs)) {
    return { bin: nodeExe, prefix: ["--no-deprecation", runJs] };
  }
  return null;
}

/** Prefer npm-global / PATH sf over stale Program Files installs (parity with Inspector). */
function findWindowsSfInvoker() {
  const { execFileSync } = require("child_process");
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
  if (fromNpm) return fromNpm;

  try {
    const out = execFileSync("where.exe", ["sf.cmd"], { encoding: "utf8" });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && !/WindowsApps/i.test(s));
    if (first) return { bin: first, prefix: [] };
  } catch {
    /* fall through */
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
      if (hit) return hit;
    }
  }

  const programFiles = path.join(
    process.env["ProgramFiles"] || "C:\\Program Files",
    "sf",
    "client",
    "bin"
  );
  return (
    tryNodeRunJs(path.join(programFiles, "node.exe"), path.join(programFiles, "run.js")) ||
    tryNodeRunJs(path.join(programFiles, "node.exe"), path.join(programFiles, "run"))
  );
}

function resolveSfInvoker() {
  if (process.platform === "win32") {
    return findWindowsSfInvoker() || { bin: "sf.cmd", prefix: [] };
  }
  for (const c of ["/usr/local/bin/sf", "/opt/homebrew/bin/sf"]) {
    if (fs.existsSync(c)) return { bin: c, prefix: [] };
  }
  try {
    const { execFileSync } = require("child_process");
    const out = execFileSync("which", ["sf"], { encoding: "utf8" }).trim();
    if (out) return { bin: out, prefix: [] };
  } catch {
    /* fall through */
  }
  return { bin: "sf", prefix: [] };
}

const SF = resolveSfInvoker();

function sfEnv() {
  return {
    ...process.env,
    SF_LOG_LEVEL: "error",
    // Newer CLI redacts tokens from `org display` unless this is set.
    SF_TEMP_SHOW_SECRETS: "true",
    SF_DISABLE_AUTOUPDATE: "true",
  };
}

function extractJsonPayload(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) return text.slice(start, end + 1);
  return String(text || "").trim();
}

function tokenUsable(token) {
  const t = String(token || "").trim();
  return t.length > 0 && !/^\[?REDACTED\]?/i.test(t) && !/show-access-token/i.test(t);
}

/** Workspace folder so local `.sf/config.json` target-org is found (set by IDE host). */
let sfCwd = process.env.SF_WORKDIR || undefined;
function setSfCwd(dir) {
  if (dir && fs.existsSync(dir)) sfCwd = dir;
}

// Serialize all CLI invocations. Parallel `sf` calls race on the auth token
// file and commonly hang or fail on first Live open inside the IDE host.
let sfQueue = Promise.resolve();

async function runSf(args, timeoutMs = 45000) {
  const run = async () => {
    const opts = {
      maxBuffer: 50 * 1024 * 1024,
      windowsHide: true,
      timeout: timeoutMs,
      env: sfEnv(),
      cwd: sfCwd && fs.existsSync(sfCwd) ? sfCwd : undefined,
    };
    try {
      const { stdout, stderr } = await execFileAsync(SF.bin, [...SF.prefix, ...args], opts);
      if (stdout && String(stdout).trim()) return extractJsonPayload(stdout);
      if (stderr && !stdout) throw new Error(String(stderr).trim());
      return "";
    } catch (err) {
      // `sf --json` often exits non-zero (update warnings) but still writes JSON.
      if (err && typeof err.stdout === "string" && err.stdout.trim()) {
        return extractJsonPayload(err.stdout);
      }
      if (err && (err.killed || err.signal === "SIGTERM")) {
        throw new Error(
          `Salesforce CLI timed out after ${Math.round(timeoutMs / 1000)}s. Is \`sf\` installed and responsive?`
        );
      }
      const stderr = err && typeof err.stderr === "string" ? err.stderr.trim() : "";
      throw new Error(stderr || err.message || "Failed to run Salesforce CLI (sf)");
    }
  };
  const next = sfQueue.then(run, run);
  sfQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function setTargetOrg(alias) {
  const next = alias || "";
  if (next === targetOrg) return; // same org → keep cached connection (fast reconnect)
  targetOrg = next;
  cached = null;
  cacheAt = 0;
}

let connPromise = null;
async function getConnection(force = false) {
  if (!force && cached && Date.now() - cacheAt < 4 * 60 * 1000) return cached;
  // Coalesce concurrent callers into a single `sf org display` invocation.
  // Running several at once races on the CLI's auth token file (each refresh
  // rewrites it) and can corrupt/truncate it — so we must never parallelize.
  if (connPromise) return connPromise;
  connPromise = (async () => {
    const args = ["org", "display", "--json"];
    if (targetOrg) args.push("--target-org", targetOrg);
    // Live Heat Map first paint depends on this — allow slow first CLI cold-start.
    let parsed = JSON.parse(await runSf(args, 60000));
    let token = parsed.result?.accessToken?.trim() || "";
    if (parsed.status !== 0 || !tokenUsable(token)) {
      // No usable token for this cwd/alias — try default/first org from list.
      if (!targetOrg) {
        const orgs = await listOrgs(true);
        const pick = orgs.find((o) => o.isDefault) || orgs[0];
        if (pick) {
          const retryArgs = ["org", "display", "--json", "--target-org", pick.alias];
          parsed = JSON.parse(await runSf(retryArgs, 60000));
          token = parsed.result?.accessToken?.trim() || "";
        }
      }
    }
    if (parsed.status !== 0 || !tokenUsable(token)) {
      throw new Error(
        parsed.message ||
          "No authenticated org (or token redacted). Run: sf org login web"
      );
    }
    const r = parsed.result;
    cached = {
      accessToken: token,
      instanceUrl: r.instanceUrl.replace(/\/$/, ""),
      username: r.username,
      orgId: r.id,
      alias: r.alias || targetOrg || undefined,
      apiVersion: r.apiVersion || API_VERSION,
      isSandbox: r.isSandbox,
    };
    cacheAt = Date.now();
    return cached;
  })();
  try {
    return await connPromise;
  } finally {
    connPromise = null;
  }
}

let orgsCache = null;
let orgsCacheAt = 0;
async function listOrgs(force = false) {
  if (!force && orgsCache && Date.now() - orgsCacheAt < 60 * 1000) return orgsCache;
  try {
    const parsed = JSON.parse(await runSf(["org", "list", "--json"], 35000));
    const orgs = [
      ...(parsed.result?.other || []),
      ...(parsed.result?.nonScratchOrgs || []),
      ...(parsed.result?.sandboxes || []),
      ...(parsed.result?.scratchOrgs || []),
    ];
    const seen = new Set();
    const out = [];
    for (const o of orgs) {
      if (seen.has(o.username)) continue;
      seen.add(o.username);
      out.push({
        alias: o.alias || o.username,
        username: o.username,
        isDefault: !!o.isDefaultUsername,
        isSandbox: !!o.isSandbox,
      });
    }
    orgsCache = out;
    orgsCacheAt = Date.now();
    return out;
  } catch {
    return orgsCache || [];
  }
}

function apiBase(c) {
  return `${c.instanceUrl}/services/data/v${API_VERSION || c.apiVersion}`;
}

async function sfFetch(pathOrUrl, init = {}) {
  const c = await getConnection();
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : pathOrUrl.startsWith("/")
      ? `${c.instanceUrl}${pathOrUrl}`
      : `${apiBase(c)}/${pathOrUrl}`;
  const headers = {
    Authorization: `Bearer ${c.accessToken}`,
    Accept: "application/json",
    ...(init.headers || {}),
  };
  let res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    const refreshed = await getConnection(true);
    headers.Authorization = `Bearer ${refreshed.accessToken}`;
    res = await fetch(url.replace(c.instanceUrl, refreshed.instanceUrl), {
      ...init,
      headers,
    });
  }
  return res;
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function flattenRecord(record, prefix = "") {
  const out = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === "attributes") continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const nested = v;
      if ("records" in nested && Array.isArray(nested.records)) {
        out[key] = JSON.stringify(nested.records);
      } else Object.assign(out, flattenRecord(nested, key));
    } else out[key] = v;
  }
  return out;
}

function collectColumns(records) {
  const cols = new Set();
  for (const r of records) Object.keys(r).forEach((k) => cols.add(k));
  return Array.from(cols);
}

async function runSoql(soql) {
  const started = Date.now();
  let query = soql.trim().replace(/;+\s*$/, "");
  if (QUERY_LIMIT > 0 && !/\blimit\s+\d+/i.test(query) && /^\s*select\b/i.test(query)) {
    query = `${query} LIMIT ${QUERY_LIMIT}`;
  }
  const first = await sfFetch(`query?q=${encodeURIComponent(query)}`);
  const body = await readJson(first);
  if (!first.ok) {
    const msg = Array.isArray(body) && body[0]?.message ? body[0].message : body?.message || first.statusText;
    throw new Error(String(msg));
  }
  let records = (body.records || []).map((r) => flattenRecord(r));
  let done = !!body.done;
  let next = body.nextRecordsUrl;
  while (!done && next) {
    const page = await sfFetch(next);
    const pageBody = await readJson(page);
    if (!page.ok) break;
    records = records.concat((pageBody.records || []).map((r) => flattenRecord(r)));
    done = !!pageBody.done;
    next = pageBody.nextRecordsUrl;
  }
  return {
    totalSize: body.totalSize ?? records.length,
    done,
    records,
    columns: collectColumns(records),
    elapsedMs: Date.now() - started,
  };
}

async function listSObjects() {
  const res = await sfFetch("sobjects");
  const body = await readJson(res);
  if (!res.ok) throw new Error("Failed to list sObjects");
  return (body.sobjects || [])
    .filter((s) => s.queryable)
    .map((s) => ({
      name: s.name,
      label: s.label,
      keyPrefix: s.keyPrefix,
      custom: s.custom,
      queryable: s.queryable,
      createable: s.createable,
      updateable: s.updateable,
      deletable: s.deletable,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function describeSObject(name) {
  const res = await sfFetch(`sobjects/${encodeURIComponent(name)}/describe`);
  const body = await readJson(res);
  if (!res.ok) throw new Error(body.message || `Describe failed for ${name}`);
  return {
    name: body.name,
    label: body.label,
    keyPrefix: body.keyPrefix,
    fields: (body.fields || []).map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type,
      length: f.length,
      nillable: f.nillable,
      custom: f.custom,
      createable: f.createable,
      updateable: f.updateable,
      externalId: f.externalId,
      unique: f.unique,
      calculated: f.calculated,
      referenceTo: f.referenceTo,
      picklistValues: f.picklistValues,
    })),
    recordTypeInfos: body.recordTypeInfos,
  };
}

async function resolveObjectById(recordId) {
  const id = recordId.trim();
  if (id.length < 15) return null;
  const objects = await listSObjects();
  return objects.find((o) => o.keyPrefix === id.substring(0, 3))?.name || null;
}

async function showAllData(recordId) {
  const objectName = await resolveObjectById(recordId);
  if (!objectName) throw new Error(`Could not resolve object for Id ${recordId}`);
  const describe = await describeSObject(objectName);
  const fieldNames = describe.fields.map((f) => f.name);
  let merged = { Id: recordId };
  for (let i = 0; i < fieldNames.length; i += 100) {
    const chunk = fieldNames.slice(i, i + 100);
    const soql = `SELECT ${chunk.join(",")} FROM ${objectName} WHERE Id = '${recordId.replace(/'/g, "\\'")}'`;
    const result = await runSoql(soql);
    if (result.records[0]) merged = { ...merged, ...result.records[0] };
    else if (i === 0) throw new Error(`No ${objectName} record found for Id ${recordId}`);
  }
  return { objectName, record: merged, fields: describe.fields };
}

async function restRequest(method, path, body) {
  const started = Date.now();
  const c = await getConnection();
  let url = (path || "").trim();
  if (!url.startsWith("http")) {
    if (!url.startsWith("/")) url = `/${url}`;
    url = url.startsWith("/services/") ? `${c.instanceUrl}${url}` : `${apiBase(c)}${url}`;
  }
  const init = {
    method: (method || "GET").toUpperCase(),
    headers: { "Content-Type": "application/json" },
  };
  if (body && !["GET", "HEAD"].includes(init.method)) init.body = body;
  const res = await sfFetch(url, init);
  const responseBody = await readJson(res);
  const responseHeaders = {};
  res.headers.forEach((v, k) => {
    responseHeaders[k] = v;
  });
  return {
    status: res.status,
    statusText: res.statusText,
    headers: responseHeaders,
    body: responseBody,
    elapsedMs: Date.now() - started,
  };
}

function parseCsv(text) {
  const rows = [];
  let current = [];
  let field = "";
  let inQuotes = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      current.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      current.push(field);
      field = "";
      if (current.some((c) => c.length > 0)) rows.push(current);
      current = [];
    } else field += ch;
  }
  if (field.length || current.length) {
    current.push(field);
    rows.push(current);
  }
  if (!rows.length) return { columns: [], records: [] };
  const columns = rows[0].map((c) => c.trim());
  const records = rows.slice(1).map((row) => {
    const rec = {};
    columns.forEach((col, idx) => {
      rec[col] = row[idx] ?? "";
    });
    return rec;
  });
  return { columns, records };
}

async function compositeImport(action, sobject, records, externalIdField) {
  const results = [];
  let success = 0;
  let failure = 0;
  const batchSize = 200;
  for (let i = 0; i < records.length; i += batchSize) {
    const batch = records.slice(i, i + batchSize);
    if (action === "delete") {
      const ids = batch.map((r) => String(r.Id || r.id || "")).filter(Boolean).join(",");
      const res = await sfFetch(
        `composite/sobjects?ids=${encodeURIComponent(ids)}&allOrNone=false`,
        { method: "DELETE" }
      );
      const body = await readJson(res);
      for (const r of Array.isArray(body) ? body : [body]) {
        results.push(r);
        if (r.success) success++;
        else failure++;
      }
      continue;
    }
    let path = `composite/sobjects`;
    if (action === "upsert" && externalIdField) {
      path = `composite/sobjects/${encodeURIComponent(sobject)}/${encodeURIComponent(externalIdField)}`;
    }
    const payload = {
      allOrNone: false,
      records: batch.map((r) => ({ attributes: { type: sobject }, ...r })),
    };
    const res = await sfFetch(path, {
      method: action === "insert" ? "POST" : "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await readJson(res);
    if (!res.ok && !Array.isArray(body)) {
      throw new Error(body.message || `Import ${action} failed`);
    }
    for (const r of Array.isArray(body) ? body : []) {
      results.push(r);
      if (r.success) success++;
      else failure++;
    }
  }
  return { success, failure, results };
}

async function getOrgLimits() {
  const res = await sfFetch("limits");
  const body = await readJson(res);
  if (!res.ok) throw new Error("Failed to load org limits");
  return body;
}

async function getOrgInfo() {
  const c = await getConnection();
  const limits = await getOrgLimits().catch(() => ({}));
  return {
    username: c.username,
    orgId: c.orgId,
    instanceUrl: c.instanceUrl,
    alias: c.alias,
    apiVersion: c.apiVersion,
    isSandbox: c.isSandbox,
    limits,
  };
}

async function searchUsers(term) {
  const t = String(term || "").replace(/'/g, "\\'");
  const soql = t
    ? `SELECT Id, Name, Username, Email, IsActive, Profile.Name, UserRole.Name FROM User WHERE Name LIKE '%${t}%' OR Username LIKE '%${t}%' OR Email LIKE '%${t}%' ORDER BY Name LIMIT 100`
    : `SELECT Id, Name, Username, Email, IsActive, Profile.Name, UserRole.Name FROM User WHERE IsActive = true ORDER BY LastLoginDate DESC NULLS LAST LIMIT 50`;
  const result = await runSoql(soql);
  return result.records || [];
}

function recordsToCsv(columns, records) {
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  return [columns.join(",")]
    .concat(records.map((r) => columns.map((c) => esc(r[c])).join(",")))
    .join("\n");
}

async function handleMessage(type, payload) {
  switch (type) {
    case "listOrgs": {
      // Lightweight: org dropdown only — avoids racing Live `sf org display`.
      return { data: { orgs: await listOrgs(!!payload?.force) } };
    }
    case "ready": {
      let org = null;
      let error;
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
      } catch (e) {
        error = e.message;
      }
      return { data: { theme: "dark", org, orgs: await listOrgs() }, error };
    }
    case "setTheme":
      return { data: { theme: payload?.theme || "dark" } };
    case "setOrg":
      setTargetOrg(payload?.alias);
      {
        const c = await getConnection(true);
        return {
          data: {
            username: c.username,
            orgId: c.orgId,
            instanceUrl: c.instanceUrl,
            alias: c.alias,
            apiVersion: c.apiVersion,
            isSandbox: c.isSandbox,
          },
        };
      }
    case "refreshOrg": {
      const c = await getConnection(true);
      return {
        data: {
          username: c.username,
          orgId: c.orgId,
          instanceUrl: c.instanceUrl,
          alias: c.alias,
          apiVersion: c.apiVersion,
          isSandbox: c.isSandbox,
        },
      };
    }
    case "runSoql":
      return { data: await runSoql(payload.soql) };
    case "listObjects":
      return { data: await listSObjects() };
    case "describeObject":
      return { data: await describeSObject(payload.name) };
    case "showAllData":
      return { data: await showAllData(payload.recordId) };
    case "restRequest":
      return {
        data: await restRequest(payload.method, payload.path, payload.body),
      };
    case "importData": {
      const c = await getConnection();
      if (!c.isSandbox) {
        return {
          error:
            "Production write blocked in local host. Use a sandbox, or run the Data Import tool inside the VS Code extension (with explicit production confirmation).",
        };
      }
      const parsed = parseCsv(payload.csv);
      return {
        data: await compositeImport(
          payload.action,
          payload.sobject,
          parsed.records,
          payload.externalIdField
        ),
      };
    }
    case "parseCsv":
      return { data: parseCsv(payload.csv) };
    case "exportCsv": {
      const csv = recordsToCsv(payload.columns, payload.records);
      return { data: { csv, saved: null } };
    }
    case "getOrgInfo":
      return { data: await getOrgInfo() };
    case "searchUsers":
      return { data: await searchUsers(payload?.term || "") };
    case "openExternal":
      return { data: { ok: true, url: payload.url } };
    case "copyText":
      return { data: { ok: true } };
    default:
      return { error: `Unknown message type: ${type}` };
  }
}

module.exports = {
  handleMessage,
  setTargetOrg,
  setSfCwd,
  getConnection,
  runSoql,
  sfFetch,
  getOrgLimits,
  listOrgs,
};
