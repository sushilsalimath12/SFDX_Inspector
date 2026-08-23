import * as vscode from "vscode";
import { getConnection } from "./connection";
import { restRequest, runSoql } from "./salesforceApi";
import {
  batchIdsFromJobRaw,
  formatBulkRowLabel,
  listBulkV1BatchIds,
  orderBulkTableColumns,
  parseBulkV1Payload,
  parseBulkV1Xml,
  parseXmlRequestRows,
  parseXmlResultRows,
  resolveBulkV1ApiVersion as resolveBulkV1ApiVersionPure,
  responseSuccessFromRow,
} from "./bulkV1Parse";

function resolveBulkV1ApiVersion(
  rawHint?: unknown,
  job?: Record<string, unknown>
): string {
  return resolveBulkV1ApiVersionPure(rawHint, job, apiVersion());
}

export type JobKind =
  | "batch"
  | "future"
  | "queueable"
  | "scheduled"
  | "asyncOther"
  | "bulkV1"
  | "bulkV1Batch"
  | "bulkV2Ingest"
  | "bulkV2Query"
  | "unknown";

export interface JobArtifactFile {
  name: string;
  contentType: string;
  content: string;
}

export interface JobTrackResult {
  jobId: string;
  kind: JobKind;
  kindLabel: string;
  detectedBy: string;
  summary: string;
  detailText: string;
  raw: unknown;
  /** Pass / fail / in-progress for UI coloring. */
  outcome: "success" | "failure" | "running" | "unknown";
  outcomeLabel: string;
  downloads: {
    request: boolean;
    response: boolean;
  };
}

const SF_ID_RE = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

function apiVersion(): string {
  return (
    vscode.workspace
      .getConfiguration("sushilSfInspector")
      .get<string>("apiVersion") || "62.0"
  );
}

export function normalizeJobId(input: string): string {
  const trimmed = String(input || "")
    .trim()
    .replace(/^["']|["']$/g, "");
  // Allow pasted Setup URLs that contain the Id.
  const fromUrl = trimmed.match(/\/([a-zA-Z0-9]{15,18})(?:\/|$|\?)/);
  const candidate = fromUrl ? fromUrl[1] : trimmed;
  if (!SF_ID_RE.test(candidate)) {
    throw new Error(
      "Invalid job Id. Enter a valid 15- or 18-character Salesforce Id (for example 707… for Batch/Future/Queueable, or 750… / 751… for Bulk)."
    );
  }
  return candidate;
}

function outcomeFromAsyncApex(
  status: unknown,
  numberOfErrors: unknown
): { outcome: JobTrackResult["outcome"]; outcomeLabel: string } {
  const s = String(status || "").toLowerCase();
  const errors = Number(numberOfErrors || 0);
  if (s === "failed" || s === "aborted") {
    return { outcome: "failure", outcomeLabel: "FAILED" };
  }
  if (s === "completed") {
    if (errors > 0) {
      return { outcome: "failure", outcomeLabel: `FAILED (${errors} error${errors === 1 ? "" : "s"})` };
    }
    return { outcome: "success", outcomeLabel: "PASSED" };
  }
  if (
    s === "holding" ||
    s === "queued" ||
    s === "preparing" ||
    s === "processing"
  ) {
    return { outcome: "running", outcomeLabel: "IN PROGRESS" };
  }
  return { outcome: "unknown", outcomeLabel: String(status || "UNKNOWN") };
}

function outcomeFromBulkState(
  state: unknown,
  failedCount?: unknown
): { outcome: JobTrackResult["outcome"]; outcomeLabel: string } {
  const s = String(state || "").toLowerCase();
  const failed = Number(failedCount || 0);
  if (s === "failed" || s === "aborted") {
    return { outcome: "failure", outcomeLabel: "FAILED" };
  }
  if (s === "jobcomplete" || s === "closed" || s === "completed") {
    if (failed > 0) {
      return {
        outcome: "failure",
        outcomeLabel: `FAILED (${failed} record${failed === 1 ? "" : "s"})`,
      };
    }
    return { outcome: "success", outcomeLabel: "PASSED" };
  }
  if (
    s === "open" ||
    s === "uploadcomplete" ||
    s === "inprogress" ||
    s === "queued" ||
    s === "working"
  ) {
    return { outcome: "running", outcomeLabel: "IN PROGRESS" };
  }
  return { outcome: "unknown", outcomeLabel: String(state || "UNKNOWN") };
}

function prefixOf(id: string): string {
  return id.substring(0, 3);
}

function kindFromAsyncJobType(jobType: string | undefined): {
  kind: JobKind;
  kindLabel: string;
} {
  const t = (jobType || "").trim();
  switch (t) {
    case "BatchApex":
    case "BatchApexWorker":
      return { kind: "batch", kindLabel: "Batch Apex" };
    case "Future":
      return { kind: "future", kindLabel: "Future method" };
    case "Queueable":
      return { kind: "queueable", kindLabel: "Queueable" };
    case "ScheduledApex":
      return { kind: "scheduled", kindLabel: "Scheduled Apex" };
    default:
      return {
        kind: "asyncOther",
        kindLabel: t ? `Async Apex (${t})` : "Async Apex Job",
      };
  }
}

function formatDetail(title: string, payload: unknown): string {
  const body =
    typeof payload === "string"
      ? payload
      : JSON.stringify(payload, null, 2);
  return `${title}\n${"─".repeat(72)}\n${body}\n`;
}

async function fetchText(
  pathOrUrl: string,
  accept = "text/csv"
): Promise<{ ok: boolean; status: number; text: string }> {
  const c = await getConnection();
  const version = apiVersion();
  let url = pathOrUrl;
  if (!url.startsWith("http")) {
    if (url.startsWith("/services/")) {
      url = `${c.instanceUrl}${url}`;
    } else if (url.startsWith("/")) {
      url = `${c.instanceUrl}/services/data/v${version}${url}`;
    } else {
      url = `${c.instanceUrl}/services/data/v${version}/${url}`;
    }
  }
  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${c.accessToken}`,
      Accept: accept,
    },
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

async function tryAsyncApexJob(jobId: string): Promise<JobTrackResult | null> {
  const soql =
    "SELECT Id, JobType, Status, ApexClassId, ApexClass.Name, MethodName, " +
    "CreatedDate, CreatedById, CreatedBy.Name, CompletedDate, ExtendedStatus, " +
    "NumberOfErrors, JobItemsProcessed, TotalJobItems, ParentJobId, " +
    "LastProcessed, LastProcessedOffset, CronTriggerId " +
    `FROM AsyncApexJob WHERE Id = '${jobId.replace(/'/g, "\\'")}'`;
  const result = await runSoql(soql, false);
  const record = result.records?.[0];
  if (!record) {
    return null;
  }
  const { kind, kindLabel } = kindFromAsyncJobType(String(record.JobType || ""));
  let workers: Record<string, unknown>[] = [];
  if (record.JobType === "BatchApex") {
    try {
      const child = await runSoql(
        "SELECT Id, Status, JobItemsProcessed, TotalJobItems, NumberOfErrors, " +
          "ExtendedStatus, CreatedDate, CompletedDate, ApexClass.Name " +
          `FROM AsyncApexJob WHERE ParentJobId = '${jobId.replace(/'/g, "\\'")}' ` +
          "ORDER BY CreatedDate ASC LIMIT 200",
        false
      );
      workers = child.records || [];
    } catch {
      workers = [];
    }
  }
  const payload = {
    source: "AsyncApexJob",
    job: record,
    batchWorkers: workers.length ? workers : undefined,
  };
  const flat = record as Record<string, unknown>;
  const nestedClass = flat.ApexClass as { Name?: string } | undefined;
  const className = String(
    flat["ApexClass.Name"] || nestedClass?.Name || ""
  );
  const method = String(record.MethodName || "");
  const nameBits = [className, method].filter(Boolean).join(".");
  const summary = [
    kindLabel,
    `Status=${record.Status}`,
    nameBits || undefined,
    record.NumberOfErrors != null
      ? `Errors=${record.NumberOfErrors}`
      : undefined,
    record.JobItemsProcessed != null && record.TotalJobItems != null
      ? `Progress=${record.JobItemsProcessed}/${record.TotalJobItems}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const { outcome, outcomeLabel } = outcomeFromAsyncApex(
    record.Status,
    record.NumberOfErrors
  );

  return {
    jobId,
    kind,
    kindLabel,
    detectedBy: "AsyncApexJob SOQL (Id prefix 707 or probe)",
    summary,
    detailText: formatDetail(
      `Salesforce job detail · ${kindLabel} · ${jobId}`,
      payload
    ),
    raw: payload,
    outcome,
    outcomeLabel,
    downloads: { request: false, response: false },
  };
}

async function tryBulkV2Ingest(jobId: string): Promise<JobTrackResult | null> {
  const res = await restRequest("GET", `/jobs/ingest/${jobId}`);
  if (res.status === 404) {
    return null;
  }
  if (res.status >= 400) {
    return null;
  }
  const body = res.body as Record<string, unknown>;
  const summary = [
    "Bulk API 2.0 Ingest",
    `State=${body.state}`,
    body.object ? `Object=${body.object}` : undefined,
    body.operation ? `Op=${body.operation}` : undefined,
    body.numberRecordsProcessed != null
      ? `Processed=${body.numberRecordsProcessed}`
      : undefined,
    body.numberRecordsFailed != null
      ? `Failed=${body.numberRecordsFailed}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const { outcome, outcomeLabel } = outcomeFromBulkState(
    body.state,
    body.numberRecordsFailed
  );
  return {
    jobId,
    kind: "bulkV2Ingest",
    kindLabel: "Bulk API 2.0 Ingest",
    detectedBy: "GET /jobs/ingest/{id}",
    summary,
    detailText: formatDetail(
      `Salesforce job detail · Bulk API 2.0 Ingest · ${jobId}`,
      body
    ),
    raw: body,
    outcome,
    outcomeLabel,
    downloads: { request: true, response: true },
  };
}

async function tryBulkV2Query(jobId: string): Promise<JobTrackResult | null> {
  const res = await restRequest("GET", `/jobs/query/${jobId}`);
  if (res.status === 404 || res.status >= 400) {
    return null;
  }
  const body = res.body as Record<string, unknown>;
  const summary = [
    "Bulk API 2.0 Query",
    `State=${body.state}`,
    body.operation ? `Op=${body.operation}` : undefined,
    body.numberRecordsProcessed != null
      ? `Records=${body.numberRecordsProcessed}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const { outcome, outcomeLabel } = outcomeFromBulkState(body.state);
  return {
    jobId,
    kind: "bulkV2Query",
    kindLabel: "Bulk API 2.0 Query",
    detectedBy: "GET /jobs/query/{id}",
    summary,
    detailText: formatDetail(
      `Salesforce job detail · Bulk API 2.0 Query · ${jobId}`,
      body
    ),
    raw: body,
    outcome,
    outcomeLabel,
    downloads: { request: true, response: true },
  };
}

async function readBulkV1Body(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return parseBulkV1Payload(text);
  } catch (err) {
    throw new Error(
      `Could not parse Bulk API 1.0 response (${res.status}). ` +
        (err instanceof Error ? err.message : String(err))
    );
  }
}

function bulkV1Headers(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "X-SFDC-Session": accessToken,
    Accept: "application/json",
    "Content-Type": "application/json; charset=UTF-8",
  };
}

async function tryBulkV1Job(jobId: string): Promise<JobTrackResult | null> {
  try {
    const version = apiVersion();
    const c = await getConnection();
    const url = `${c.instanceUrl}/services/async/${version}/job/${jobId}`;
    const fetchRes = await fetch(url, {
      headers: bulkV1Headers(c.accessToken),
    });
    if (!fetchRes.ok) {
      return null;
    }
    const body = await readBulkV1Body(fetchRes);
    // Empty / non-job payload means this Id is not a Bulk 1.0 job.
    if (!body.id && !body.state && !body.operation) {
      return null;
    }
    // Prefer the job's own API version (Classic jobs are often older, e.g. 49.0).
    const jobVersion = resolveBulkV1ApiVersion(undefined, body);
    return buildBulkV1Result(jobId, body, jobVersion);
  } catch {
    return null;
  }
}

async function fetchBulkV1BatchList(
  instanceUrl: string,
  accessToken: string,
  jobId: string,
  version: string
): Promise<unknown | undefined> {
  const headers = bulkV1Headers(accessToken);
  const batchUrl = `${instanceUrl}/services/async/${version}/job/${jobId}/batch`;
  const batchRes = await fetch(batchUrl, { headers });
  if (batchRes.ok) {
    const parsed = await readBulkV1Body(batchRes);
    if (listBulkV1BatchIds(parsed, jobId).length) {
      return parsed;
    }
    // Some orgs return XML even with JSON Accept — re-read as text walk.
    const asText = JSON.stringify(parsed);
    if (listBulkV1BatchIds(asText, jobId).length) {
      return parsed;
    }
  }
  const xmlRes = await fetch(batchUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-SFDC-Session": accessToken,
      Accept: "application/xml",
      "Content-Type": "application/xml; charset=UTF-8",
    },
  });
  if (xmlRes.ok) {
    const xmlText = await xmlRes.text();
    const parsed = parseBulkV1Xml(xmlText);
    if (
      listBulkV1BatchIds(parsed, jobId).length ||
      listBulkV1BatchIds(xmlText, jobId).length
    ) {
      return parsed;
    }
    return parsed;
  }
  return undefined;
}

async function buildBulkV1Result(
  jobId: string,
  body: unknown,
  version: string
): Promise<JobTrackResult> {
  const job = body as Record<string, unknown>;
  const versionsToTry = Array.from(
    new Set(
      [version, resolveBulkV1ApiVersion(undefined, job), apiVersion()].filter(
        Boolean
      )
    )
  );
  let batches: unknown = undefined;
  try {
    const c = await getConnection();
    for (const ver of versionsToTry) {
      batches = await fetchBulkV1BatchList(
        c.instanceUrl,
        c.accessToken,
        jobId,
        ver
      );
      if (batches && listBulkV1BatchIds(batches, jobId).length) {
        version = ver;
        break;
      }
    }
  } catch {
    batches = undefined;
  }
  const payload = { source: "Bulk API 1.0", job, batches };
  const summary = [
    "Bulk API 1.0 Job",
    job.state ? `State=${job.state}` : undefined,
    job.operation ? `Op=${job.operation}` : undefined,
    job.object ? `Object=${job.object}` : undefined,
    job.numberRecordsProcessed != null
      ? `Processed=${job.numberRecordsProcessed}`
      : undefined,
    job.numberRecordsFailed != null
      ? `Failed=${job.numberRecordsFailed}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const { outcome, outcomeLabel } = outcomeFromBulkState(
    job.state,
    job.numberRecordsFailed
  );
  return {
    jobId,
    kind: "bulkV1",
    kindLabel: "Bulk API 1.0 Job",
    detectedBy: `GET /services/async/${version}/job/{id}`,
    summary,
    detailText: formatDetail(
      `Salesforce job detail · Bulk API 1.0 · ${jobId}`,
      payload
    ),
    raw: payload,
    outcome,
    outcomeLabel,
    downloads: { request: true, response: true },
  };
}

async function tryBulkV1Batch(batchId: string): Promise<JobTrackResult | null> {
  try {
    const version = apiVersion();
    const c = await getConnection();
    const url = `${c.instanceUrl}/services/async/${version}/batch/${batchId}`;
    const res = await fetch(url, {
      headers: bulkV1Headers(c.accessToken),
    });
    if (!res.ok) {
      return null;
    }
    const body = await readBulkV1Body(res);
    const jobId = String(body.jobId || "");
    let job: unknown;
    if (jobId) {
      try {
        const jobRes = await fetch(
          `${c.instanceUrl}/services/async/${version}/job/${jobId}`,
          { headers: bulkV1Headers(c.accessToken) }
        );
        if (jobRes.ok) {
          job = await readBulkV1Body(jobRes);
        }
      } catch {
        job = undefined;
      }
    }
    const payload = { source: "Bulk API 1.0 Batch", batch: body, job };
    const summary = [
      "Bulk API 1.0 Batch",
      body.state ? `State=${body.state}` : undefined,
      jobId ? `Job=${jobId}` : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
    const { outcome, outcomeLabel } = outcomeFromBulkState(body.state);
    return {
      jobId: batchId,
      kind: "bulkV1Batch",
      kindLabel: "Bulk API 1.0 Batch",
      detectedBy: `GET /services/async/${version}/batch/{id}`,
      summary,
      detailText: formatDetail(
        `Salesforce job detail · Bulk API 1.0 Batch · ${batchId}`,
        payload
      ),
      raw: payload,
      outcome,
      outcomeLabel,
      downloads: { request: true, response: true },
    };
  } catch {
    return null;
  }
}

/**
 * Auto-detect job kind from Id, then return Salesforce-native detail for the output terminal.
 */
export async function trackJob(rawId: string): Promise<JobTrackResult> {
  const jobId = normalizeJobId(rawId);
  const prefix = prefixOf(jobId);

  if (prefix === "707") {
    const hit = await tryAsyncApexJob(jobId);
    if (hit) {
      return hit;
    }
    throw new Error(
      `Job Id ${jobId} was not found in this org as an Async Apex job (Batch / Future / Queueable / Scheduled). Check the Id and target org, then try again.`
    );
  }

  if (prefix === "751") {
    const hit = await tryBulkV1Batch(jobId);
    if (hit) {
      return hit;
    }
    throw new Error(
      `Bulk batch Id ${jobId} was not found in this org. Confirm it is a Bulk API 1.0 batch Id (751…) for the selected org.`
    );
  }

  if (prefix === "750") {
    const v1 = await tryBulkV1Job(jobId);
    if (v1) {
      return v1;
    }
    throw new Error(
      `Bulk job Id ${jobId} was not found in this org as a Bulk API 1.0 job. Verify the Id and that you are connected to the correct org.`
    );
  }

  // Unknown prefix — probe common stores (Bulk API 2.0 planned for a later release).
  const probes: Array<() => Promise<JobTrackResult | null>> = [
    () => tryAsyncApexJob(jobId),
    () => tryBulkV1Job(jobId),
    () => tryBulkV1Batch(jobId),
  ];
  for (const probe of probes) {
    try {
      const hit = await probe();
      if (hit) {
        return hit;
      }
    } catch {
      // continue
    }
  }
  throw new Error(
    `Job Id ${jobId} is not valid for this org (or is an unsupported type). Use an Async Apex Id (707…), Bulk job Id (750…), or Bulk batch Id (751…).`
  );
}

async function bulkV1Artifacts(
  jobId: string,
  which: "request" | "response" | "all",
  batchIdHint?: string
): Promise<JobArtifactFile[]> {
  const version = apiVersion();
  const c = await getConnection();
  const headers = bulkV1Headers(c.accessToken);
  const files: JobArtifactFile[] = [];

  let batchIds: string[] = batchIdHint ? [batchIdHint] : [];
  if (!batchIdHint) {
    const batchListUrl = `${c.instanceUrl}/services/async/${version}/job/${jobId}/batch`;
    const listRes = await fetch(batchListUrl, { headers });
    if (listRes.ok) {
      batchIds = listBulkV1BatchIds(await readBulkV1Body(listRes), jobId);
    }
    // If caller passed a batch id as jobId (751)
    if (!batchIds.length && prefixOf(jobId) === "751") {
      batchIds = [jobId];
    }
  }

  files.push({
    name: `${jobId}-job-info.json`,
    contentType: "application/json",
    content: JSON.stringify(
      { jobId, batchIds, note: "Bulk API 1.0 artifact package" },
      null,
      2
    ),
  });

  for (const batchId of batchIds) {
    const parentJob =
      prefixOf(jobId) === "751" ? undefined : jobId;
    const base = parentJob
      ? `${c.instanceUrl}/services/async/${version}/job/${parentJob}/batch/${batchId}`
      : `${c.instanceUrl}/services/async/${version}/batch/${batchId}`;

    if (which === "request" || which === "all") {
      const reqRes = await fetch(`${base}/request`, {
        headers: { ...headers, Accept: "*/*" },
      });
      files.push({
        name: `${batchId}-request.txt`,
        contentType: "text/plain",
        content: reqRes.ok
          ? await reqRes.text()
          : `HTTP ${reqRes.status}: could not fetch batch request`,
      });
    }
    if (which === "response" || which === "all") {
      const resultRes = await fetch(`${base}/result`, {
        headers: { ...headers, Accept: "*/*" },
      });
      let resultBody = resultRes.ok
        ? await resultRes.text()
        : `HTTP ${resultRes.status}: could not fetch batch result`;
      // Query jobs return result Id list — fetch each result file.
      if (resultRes.ok) {
        try {
          const parsed = JSON.parse(resultBody) as {
            result?: string[] | string;
          };
          const resultIds = Array.isArray(parsed.result)
            ? parsed.result
            : parsed.result
              ? [parsed.result]
              : [];
          if (resultIds.length) {
            const parts: string[] = [];
            for (const rid of resultIds) {
              const one = await fetch(`${base}/result/${rid}`, {
                headers: { ...headers, Accept: "*/*" },
              });
              parts.push(
                one.ok
                  ? await one.text()
                  : `HTTP ${one.status} for result ${rid}`
              );
            }
            resultBody = parts.join("\n");
          }
        } catch {
          // keep raw text
        }
      }
      files.push({
        name: `${batchId}-result.txt`,
        contentType: "text/plain",
        content: resultBody,
      });
    }
  }
  return files;
}

async function bulkV2Artifacts(
  jobId: string,
  kind: "bulkV2Ingest" | "bulkV2Query",
  which: "request" | "response" | "all"
): Promise<JobArtifactFile[]> {
  const files: JobArtifactFile[] = [];
  if (kind === "bulkV2Ingest") {
    const info = await restRequest("GET", `/jobs/ingest/${jobId}`);
    if (which === "request" || which === "all") {
      files.push({
        name: `${jobId}-ingest-job.json`,
        contentType: "application/json",
        content: JSON.stringify(info.body, null, 2),
      });
      // Original uploaded CSV is not re-downloadable after close; document that.
      files.push({
        name: `${jobId}-request-note.txt`,
        contentType: "text/plain",
        content:
          "Bulk API 2.0 does not expose the original uploaded request CSV after the job is created.\n" +
          "This package includes the job definition (request metadata) plus result CSVs when available.\n",
      });
    }
    if (which === "response" || which === "all") {
      for (const [label, path] of [
        ["successfulResults", `/jobs/ingest/${jobId}/successfulResults/`],
        ["failedResults", `/jobs/ingest/${jobId}/failedResults/`],
        ["unprocessedrecords", `/jobs/ingest/${jobId}/unprocessedrecords/`],
      ] as const) {
        const got = await fetchText(path, "text/csv");
        files.push({
          name: `${jobId}-${label}.csv`,
          contentType: "text/csv",
          content: got.ok
            ? got.text
            : `HTTP ${got.status}: ${label} not available (job may still be in progress).\n${got.text}`,
        });
      }
    }
  } else {
    const info = await restRequest("GET", `/jobs/query/${jobId}`);
    if (which === "request" || which === "all") {
      files.push({
        name: `${jobId}-query-job.json`,
        contentType: "application/json",
        content: JSON.stringify(info.body, null, 2),
      });
    }
    if (which === "response" || which === "all") {
      const got = await fetchText(`/jobs/query/${jobId}/results`, "text/csv");
      files.push({
        name: `${jobId}-query-results.csv`,
        contentType: "text/csv",
        content: got.ok
          ? got.text
          : `HTTP ${got.status}: results not available yet.\n${got.text}`,
      });
    }
  }
  return files;
}

export async function downloadJobArtifacts(
  jobIdRaw: string,
  kind: JobKind,
  which: "request" | "response" | "all",
  rawHint?: unknown
): Promise<{ files: JobArtifactFile[]; saved?: string[] }> {
  const jobId = normalizeJobId(jobIdRaw);
  let files: JobArtifactFile[] = [];

  if (kind === "bulkV1" || kind === "bulkV1Batch") {
    const batchHint =
      kind === "bulkV1Batch"
        ? jobId
        : undefined;
    const parentJobId =
      kind === "bulkV1Batch"
        ? String(
            (rawHint as { batch?: { jobId?: string } })?.batch?.jobId || ""
          ) || jobId
        : jobId;
    files = await bulkV1Artifacts(
      kind === "bulkV1Batch" ? parentJobId : jobId,
      which,
      batchHint
    );
  } else if (kind === "bulkV2Ingest" || kind === "bulkV2Query") {
    files = await bulkV2Artifacts(jobId, kind, which);
  } else {
    throw new Error("Request/response download is only available for Bulk API 1.0 jobs.");
  }

  const saved: string[] = [];
  if (files.length === 1) {
    const f = files[0];
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(f.name),
      filters: { Files: ["*"] },
    });
    if (uri) {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(f.content, "utf8"));
      saved.push(uri.fsPath);
    }
  } else if (files.length > 1) {
    const folder = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: "Save job artifacts here",
    });
    if (folder?.[0]) {
      for (const f of files) {
        const uri = vscode.Uri.joinPath(folder[0], f.name);
        await vscode.workspace.fs.writeFile(uri, Buffer.from(f.content, "utf8"));
        saved.push(uri.fsPath);
      }
    }
  }

  return { files, saved };
}

export interface BulkV1TableRow {
  batchId: string;
  rowIndex: number;
  cells: Record<string, string>;
  /** Present on response rows only. */
  success?: boolean;
  error?: string;
}

export interface BulkV1RecordTables {
  jobId: string;
  contentType: string;
  requestColumns: string[];
  requestRows: BulkV1TableRow[];
  responseColumns: string[];
  responseRows: BulkV1TableRow[];
  batchCount: number;
  successCount: number;
  failureCount: number;
}

function parseDelimitedRows(text: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  try {
    // Dynamic import avoided — use salesforceApi.parseCsv synchronously via require.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const api = require("./salesforceApi") as {
      parseCsv: (t: string) => {
        columns: string[];
        records: Record<string, unknown>[];
      };
    };
    const parsed = api.parseCsv(text || "");
    return {
      columns: parsed.columns,
      rows: parsed.records.map((r) => {
        const out: Record<string, string> = {};
        for (const c of parsed.columns) {
          out[c] = r[c] == null ? "" : String(r[c]);
        }
        return out;
      }),
    };
  } catch {
    return { columns: [], rows: [] };
  }
}

/**
 * Load Bulk API 1.0 request + result records for all batches, as table rows.
 */
export async function fetchBulkV1RecordTables(
  jobIdRaw: string,
  rawHint?: unknown
): Promise<BulkV1RecordTables> {
  const jobId = normalizeJobId(jobIdRaw);
  const c = await getConnection();

  let jobMeta: Record<string, unknown> =
    ((rawHint as { job?: Record<string, unknown> })?.job as Record<
      string,
      unknown
    >) || {};
  let version = resolveBulkV1ApiVersion(rawHint, jobMeta);
  const headers = bulkV1Headers(c.accessToken);

  let parentJobId =
    prefixOf(jobId) === "751"
      ? String(
          (rawHint as { batch?: { jobId?: string } })?.batch?.jobId ||
            jobMeta.id ||
            ""
        ) || jobId
      : String(jobMeta.id || jobId);

  try {
    const jobRes = await fetch(
      `${c.instanceUrl}/services/async/${version}/job/${parentJobId}`,
      { headers }
    );
    if (jobRes.ok) {
      jobMeta = { ...jobMeta, ...(await readBulkV1Body(jobRes)) };
      version = resolveBulkV1ApiVersion(rawHint, jobMeta);
      if (jobMeta.id) {
        parentJobId = String(jobMeta.id);
      }
    }
  } catch {
    // keep hint / default
  }

  const contentType = String(jobMeta.contentType || "CSV");

  let batchIds: string[] = [];
  if (prefixOf(jobId) === "751") {
    batchIds = [jobId];
  } else {
    // 1) Batches already captured when the job was tracked
    batchIds = batchIdsFromJobRaw(rawHint);

    // 2) Live batch list — try job version first (often older than extension default)
    if (!batchIds.length) {
      const versionsToTry = Array.from(
        new Set([version, resolveBulkV1ApiVersion(rawHint, jobMeta), apiVersion()])
      );
      let lastError = "";
      for (const ver of versionsToTry) {
        try {
          const listed = await fetchBulkV1BatchList(
            c.instanceUrl,
            c.accessToken,
            parentJobId,
            ver
          );
          batchIds = listBulkV1BatchIds(listed, parentJobId);
          if (!batchIds.length && listed) {
            batchIds = listBulkV1BatchIds(JSON.stringify(listed), parentJobId);
          }
          if (batchIds.length) {
            version = ver;
            break;
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (!batchIds.length && lastError) {
        throw new Error(
          `Could not list Bulk API 1.0 batches for job ${parentJobId}. ${lastError}`
        );
      }
    }
  }

  if (!batchIds.length) {
    throw new Error(
      `No Bulk API 1.0 batches found for job ${parentJobId} (API ${version}). Salesforce shows batch(es) under this job — re-track the job, then click Load request / response tables again.`
    );
  }

  const requestColumns = new Set<string>(["Row", "BatchId"]);
  const responseColumns = new Set<string>([
    "Row",
    "BatchId",
    "Result",
    "Id",
    "Success",
    "Created",
    "Error",
  ]);
  const requestRows: BulkV1TableRow[] = [];
  const responseRows: BulkV1TableRow[] = [];
  let successCount = 0;
  let failureCount = 0;
  const isXml = contentType.toUpperCase().includes("XML");
  const fileHeaders = {
    Authorization: `Bearer ${c.accessToken}`,
    "X-SFDC-Session": c.accessToken,
    Accept: "*/*",
  };

  for (const batchId of batchIds) {
    const base = `${c.instanceUrl}/services/async/${version}/job/${parentJobId}/batch/${batchId}`;

    // Request
    try {
      const reqRes = await fetch(`${base}/request`, { headers: fileHeaders });
      if (reqRes.ok) {
        const text = await reqRes.text();
        const parsed =
          isXml || text.trim().startsWith("<")
            ? parseXmlRequestRows(text)
            : parseDelimitedRows(text);
        parsed.columns.forEach((col) => requestColumns.add(col));
        parsed.rows.forEach((cells, idx) => {
          const rowLabel = formatBulkRowLabel(idx + 1);
          requestRows.push({
            batchId,
            rowIndex: idx + 1,
            cells: { ...cells, BatchId: batchId, Row: rowLabel },
          });
        });
      }
    } catch {
      // skip batch request
    }

    // Result / response
    try {
      const resultRes = await fetch(`${base}/result`, { headers: fileHeaders });
      if (resultRes.ok) {
        let text = await resultRes.text();
        // Query jobs may return a list of result Ids.
        try {
          const parsedJson = JSON.parse(text) as {
            result?: string[] | string;
          };
          const resultIds = Array.isArray(parsedJson.result)
            ? parsedJson.result
            : parsedJson.result
              ? [parsedJson.result]
              : [];
          if (resultIds.length) {
            const parts: string[] = [];
            for (const rid of resultIds) {
              const one = await fetch(`${base}/result/${rid}`, {
                headers: fileHeaders,
              });
              if (one.ok) {
                parts.push(await one.text());
              }
            }
            text = parts.join("\n");
          }
        } catch {
          // not JSON — treat as CSV/XML body
        }

        const parsed =
          isXml || text.trim().startsWith("<")
            ? parseXmlResultRows(text)
            : parseDelimitedRows(text);
        parsed.columns.forEach((col) => responseColumns.add(col));
        parsed.rows.forEach((cells, idx) => {
          const judged = responseSuccessFromRow(cells);
          if (judged.success) {
            successCount++;
          } else {
            failureCount++;
          }
          const rowLabel = formatBulkRowLabel(idx + 1);
          responseRows.push({
            batchId,
            rowIndex: idx + 1,
            cells: {
              ...cells,
              BatchId: batchId,
              Row: rowLabel,
              Result: judged.success ? "SUCCESS" : "ERROR",
              Success:
                cells.Success ??
                cells.success ??
                (judged.success ? "true" : "false"),
              Error: judged.error || cells.Error || cells.error || "",
            },
            success: judged.success,
            error: judged.error,
          });
        });
      }
    } catch {
      // skip batch result
    }
  }

  if (!requestRows.length && !responseRows.length) {
    throw new Error(
      `Found batch(es) ${batchIds.join(", ")} but could not read request/result files (contentType=${contentType}, API ${version}).`
    );
  }

  return {
    jobId: parentJobId,
    contentType,
    requestColumns: orderBulkTableColumns(Array.from(requestColumns)),
    requestRows,
    responseColumns: orderBulkTableColumns(Array.from(responseColumns)),
    responseRows,
    batchCount: batchIds.length,
    successCount,
    failureCount,
  };
}

