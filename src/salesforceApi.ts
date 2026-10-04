import * as vscode from "vscode";
import { getConnection, OrgConnection } from "./connection";
import {
  normalizeQueryPlans,
  normalizeSoqlForExplain,
  summarizeQueryCost,
  QueryPlan,
} from "./queryCost";

export interface QueryResult {
  totalSize: number;
  done: boolean;
  nextRecordsUrl?: string;
  records: Record<string, unknown>[];
  columns: string[];
  elapsedMs: number;
}

export interface SObjectInfo {
  name: string;
  label: string;
  keyPrefix?: string;
  custom: boolean;
  queryable: boolean;
  createable: boolean;
  updateable: boolean;
  deletable: boolean;
}

export interface FieldInfo {
  name: string;
  label: string;
  type: string;
  length?: number;
  nillable: boolean;
  custom: boolean;
  createable: boolean;
  updateable: boolean;
  externalId: boolean;
  unique: boolean;
  calculated: boolean;
  referenceTo?: string[];
  picklistValues?: Array<{ label: string; value: string; active: boolean }>;
}

export interface RestCallResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: unknown;
  elapsedMs: number;
}

async function conn(): Promise<OrgConnection> {
  return getConnection();
}

function apiBase(c: OrgConnection): string {
  const version =
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<string>("apiVersion") || c.apiVersion || "62.0";
  return `${c.instanceUrl}/services/data/v${version}`;
}

async function sfFetch(
  pathOrUrl: string,
  init: RequestInit = {}
): Promise<Response> {
  const c = await conn();
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : pathOrUrl.startsWith("/")
      ? `${c.instanceUrl}${pathOrUrl}`
      : `${apiBase(c)}/${pathOrUrl}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${c.accessToken}`,
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    const { clearConnectionCache, getConnection } = await import("./connection");
    clearConnectionCache();
    const refreshed = await getConnection(true);
    headers.Authorization = `Bearer ${refreshed.accessToken}`;
    return fetch(url.replace(c.instanceUrl, refreshed.instanceUrl), {
      ...init,
      headers,
    });
  }
  return res;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function flattenRecord(
  record: Record<string, unknown>,
  prefix = ""
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === "attributes") {
      continue;
    }
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const nested = v as Record<string, unknown>;
      if ("records" in nested && Array.isArray(nested.records)) {
        out[key] = JSON.stringify(nested.records);
      } else {
        Object.assign(out, flattenRecord(nested, key));
      }
    } else {
      out[key] = v;
    }
  }
  return out;
}

function collectColumns(records: Record<string, unknown>[]): string[] {
  const cols = new Set<string>();
  for (const r of records) {
    Object.keys(r).forEach((k) => cols.add(k));
  }
  return Array.from(cols);
}

export async function runSoql(
  soql: string,
  followNext = true
): Promise<QueryResult> {
  const started = Date.now();
  let query = soql.trim().replace(/;+\s*$/, "");
  const limitCfg =
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<number>("queryLimit") ?? 2000;
  if (
    limitCfg > 0 &&
    !/\blimit\s+\d+/i.test(query) &&
    /^\s*select\b/i.test(query)
  ) {
    query = `${query} LIMIT ${limitCfg}`;
  }

  const first = await sfFetch(`query?q=${encodeURIComponent(query)}`);
  const body = (await readJson(first)) as {
    totalSize?: number;
    done?: boolean;
    nextRecordsUrl?: string;
    records?: Record<string, unknown>[];
    message?: string;
    errorCode?: string;
    [key: string]: unknown;
  };

  if (!first.ok) {
    const msg =
      Array.isArray(body) && body[0]?.message
        ? body[0].message
        : body.message || body.errorCode || first.statusText;
    throw new Error(String(msg));
  }

  let records = (body.records || []).map((r) =>
    flattenRecord(r as Record<string, unknown>)
  );
  let done = !!body.done;
  let next = body.nextRecordsUrl;
  let totalSize = body.totalSize ?? records.length;

  while (followNext && !done && next) {
    const page = await sfFetch(next);
    const pageBody = (await readJson(page)) as {
      done?: boolean;
      nextRecordsUrl?: string;
      records?: Record<string, unknown>[];
    };
    if (!page.ok) {
      break;
    }
    records = records.concat(
      (pageBody.records || []).map((r) =>
        flattenRecord(r as Record<string, unknown>)
      )
    );
    done = !!pageBody.done;
    next = pageBody.nextRecordsUrl;
  }

  return {
    totalSize,
    done,
    nextRecordsUrl: next,
    records,
    columns: collectColumns(records),
    elapsedMs: Date.now() - started,
  };
}

export interface QueryCostResult {
  soql: string;
  plans: QueryPlan[];
  bestRelativeCost: number | null;
  selective: boolean | null;
  planCount: number;
  elapsedMs: number;
}

/** Query Plan / relative cost via REST explain (does not execute the query). */
export async function explainSoql(soql: string): Promise<QueryCostResult> {
  const started = Date.now();
  const query = normalizeSoqlForExplain(soql);
  if (!query) {
    throw new Error("SOQL is empty");
  }
  if (!/^\s*select\b/i.test(query)) {
    throw new Error("Query Cost requires a SELECT statement");
  }

  const res = await sfFetch(`query?explain=${encodeURIComponent(query)}`);
  const body = await readJson(res);

  if (!res.ok) {
    const errBody = body as
      | Array<{ message?: string; errorCode?: string }>
      | { message?: string; errorCode?: string };
    const msg = Array.isArray(errBody)
      ? errBody[0]?.message || errBody[0]?.errorCode
      : errBody?.message || errBody?.errorCode || res.statusText;
    throw new Error(String(msg || "Failed to calculate query cost"));
  }

  const plans = normalizeQueryPlans(body);
  const summary = summarizeQueryCost(plans);
  return {
    soql: query,
    plans,
    bestRelativeCost: summary.bestRelativeCost,
    selective: summary.selective,
    planCount: summary.planCount,
    elapsedMs: Date.now() - started,
  };
}

export async function listSObjects(): Promise<SObjectInfo[]> {
  const res = await sfFetch("sobjects");
  const body = (await readJson(res)) as {
    sobjects?: Array<{
      name: string;
      label: string;
      keyPrefix?: string;
      custom: boolean;
      queryable: boolean;
      createable: boolean;
      updateable: boolean;
      deletable: boolean;
    }>;
  };
  if (!res.ok) {
    throw new Error("Failed to list sObjects");
  }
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

export async function describeSObject(name: string): Promise<{
  name: string;
  label: string;
  keyPrefix?: string;
  fields: FieldInfo[];
  recordTypeInfos?: Array<{ name: string; recordTypeId: string; available: boolean }>;
}> {
  const res = await sfFetch(`sobjects/${encodeURIComponent(name)}/describe`);
  const body = (await readJson(res)) as {
    name: string;
    label: string;
    keyPrefix?: string;
    fields: Array<{
      name: string;
      label: string;
      type: string;
      length?: number;
      nillable: boolean;
      custom: boolean;
      createable: boolean;
      updateable: boolean;
      externalId: boolean;
      unique: boolean;
      calculated: boolean;
      referenceTo?: string[];
      picklistValues?: Array<{ label: string; value: string; active: boolean }>;
    }>;
    recordTypeInfos?: Array<{
      name: string;
      recordTypeId: string;
      available: boolean;
    }>;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(body.message || `Describe failed for ${name}`);
  }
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

/** Resolve Salesforce 15/18-char Id to object type via key prefix. */
export async function resolveObjectById(
  recordId: string
): Promise<string | null> {
  const id = recordId.trim();
  if (id.length < 15) {
    return null;
  }
  const prefix = id.substring(0, 3);
  const objects = await listSObjects();
  const match = objects.find((o) => o.keyPrefix === prefix);
  return match?.name || null;
}

export async function showAllData(recordId: string): Promise<{
  objectName: string;
  record: Record<string, unknown>;
  fields: FieldInfo[];
}> {
  const objectName = await resolveObjectById(recordId);
  if (!objectName) {
    throw new Error(
      `Could not resolve object for Id ${recordId}. Check the Id prefix.`
    );
  }
  const describe = await describeSObject(objectName);
  const fieldNames = describe.fields.map((f) => f.name);
  // Chunk SELECT if needed (SOQL URL length / complexity)
  const chunkSize = 100;
  let merged: Record<string, unknown> = { Id: recordId };
  for (let i = 0; i < fieldNames.length; i += chunkSize) {
    const chunk = fieldNames.slice(i, i + chunkSize);
    const soql = `SELECT ${chunk.join(",")} FROM ${objectName} WHERE Id = '${recordId.replace(/'/g, "\\'")}'`;
    const result = await runSoql(soql, false);
    if (result.records[0]) {
      merged = { ...merged, ...result.records[0] };
    } else if (i === 0) {
      throw new Error(`No ${objectName} record found for Id ${recordId}`);
    }
  }
  return { objectName, record: merged, fields: describe.fields };
}

export async function restRequest(
  method: string,
  path: string,
  body?: string,
  extraHeaders?: Record<string, string>
): Promise<RestCallResult> {
  const started = Date.now();
  const c = await conn();
  let url = path.trim();
  if (!url.startsWith("http")) {
    if (!url.startsWith("/")) {
      url = `/${url}`;
    }
    if (url.startsWith("/services/")) {
      url = `${c.instanceUrl}${url}`;
    } else if (url.startsWith("/sobjects") || url.startsWith("/query") || url.startsWith("/tooling")) {
      url = `${apiBase(c)}${url}`;
    } else {
      url = `${apiBase(c)}${url}`;
    }
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(extraHeaders || {}),
  };
  const init: RequestInit = { method: method.toUpperCase(), headers };
  if (body && !["GET", "HEAD"].includes(method.toUpperCase())) {
    init.body = body;
  }

  const res = await sfFetch(url, init);
  const responseBody = await readJson(res);
  const responseHeaders: Record<string, string> = {};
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

export async function compositeImport(
  action: "insert" | "update" | "upsert" | "delete",
  sobject: string,
  records: Record<string, unknown>[],
  externalIdField?: string
): Promise<{
  success: number;
  failure: number;
  results: Array<{ success: boolean; id?: string; errors?: unknown }>;
}> {
  const results: Array<{ success: boolean; id?: string; errors?: unknown }> = [];
  let success = 0;
  let failure = 0;

  // Use composite sobject collections (max 200)
  const batchSize = 200;
  for (let i = 0; i < records.length; i += batchSize) {
    const batch = records.slice(i, i + batchSize);

    if (action === "delete") {
      const ids = batch
        .map((r) => String(r.Id || r.id || ""))
        .filter(Boolean)
        .join(",");
      const res = await sfFetch(
        `composite/sobjects?ids=${encodeURIComponent(ids)}&allOrNone=false`,
        { method: "DELETE" }
      );
      const body = (await readJson(res)) as Array<{
        success: boolean;
        id?: string;
        errors?: unknown;
      }>;
      const arr = Array.isArray(body) ? body : [body as never];
      for (const r of arr) {
        results.push(r);
        if (r.success) {
          success++;
        } else {
          failure++;
        }
      }
      continue;
    }

    const method =
      action === "insert" ? "POST" : action === "update" ? "PATCH" : "PATCH";
    let path = `composite/sobjects`;
    if (action === "upsert" && externalIdField) {
      path = `composite/sobjects/${encodeURIComponent(sobject)}/${encodeURIComponent(externalIdField)}`;
    }

    const payload =
      action === "upsert"
        ? {
            allOrNone: false,
            records: batch.map((r) => ({
              attributes: { type: sobject },
              ...r,
            })),
          }
        : {
            allOrNone: false,
            records: batch.map((r) => ({
              attributes: { type: sobject },
              ...r,
            })),
          };

    // For update, use composite/sobjects with PATCH
    const res = await sfFetch(path, {
      method: action === "insert" ? "POST" : method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await readJson(res)) as
      | Array<{ success: boolean; id?: string; errors?: unknown }>
      | { message?: string };

    if (!res.ok && !Array.isArray(body)) {
      throw new Error(
        (body as { message?: string }).message || `Import ${action} failed`
      );
    }
    const arr = Array.isArray(body) ? body : [];
    for (const r of arr) {
      results.push(r);
      if (r.success) {
        success++;
      } else {
        failure++;
      }
    }
  }

  return { success, failure, results };
}

export async function getOrgLimits(): Promise<Record<string, unknown>> {
  const res = await sfFetch("limits");
  const body = await readJson(res);
  if (!res.ok) {
    throw new Error("Failed to load org limits");
  }
  return body as Record<string, unknown>;
}

export async function searchUsers(term: string): Promise<
  Array<{
    Id: string;
    Name: string;
    Username: string;
    Email: string;
    IsActive: boolean;
    Profile?: { Name?: string };
    UserRole?: { Name?: string };
  }>
> {
  const t = term.replace(/'/g, "\\'");
  const soql = t
    ? `SELECT Id, Name, Username, Email, IsActive, Profile.Name, UserRole.Name FROM User WHERE Name LIKE '%${t}%' OR Username LIKE '%${t}%' OR Email LIKE '%${t}%' ORDER BY Name LIMIT 100`
    : `SELECT Id, Name, Username, Email, IsActive, Profile.Name, UserRole.Name FROM User WHERE IsActive = true ORDER BY LastLoginDate DESC NULLS LAST LIMIT 50`;
  const result = await runSoql(soql, false);
  return result.records as never;
}

export async function getOrgInfo(): Promise<Record<string, unknown>> {
  const c = await conn();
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

export function recordsToCsv(
  columns: string[],
  records: Record<string, unknown>[]
): string {
  const esc = (v: unknown): string => {
    if (v === null || v === undefined) {
      return "";
    }
    const s = String(v);
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines = [columns.join(",")];
  for (const r of records) {
    lines.push(columns.map((c) => esc(r[c])).join(","));
  }
  return lines.join("\n");
}

export function parseCsv(text: string): {
  columns: string[];
  records: Record<string, unknown>[];
} {
  const rows: string[][] = [];
  let current: string[] = [];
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
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      current.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") {
        i++;
      }
      current.push(field);
      field = "";
      if (current.some((c) => c.length > 0)) {
        rows.push(current);
      }
      current = [];
    } else {
      field += ch;
    }
  }
  if (field.length || current.length) {
    current.push(field);
    rows.push(current);
  }

  if (!rows.length) {
    return { columns: [], records: [] };
  }
  const columns = rows[0].map((c) => c.trim());
  const records = rows.slice(1).map((row) => {
    const rec: Record<string, unknown> = {};
    columns.forEach((col, idx) => {
      rec[col] = row[idx] ?? "";
    });
    return rec;
  });
  return { columns, records };
}
