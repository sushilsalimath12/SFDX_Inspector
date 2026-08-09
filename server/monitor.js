/**
 * Org Live Heat Map — real-time monitoring engine.
 *
 * Streams "activity events" to the browser over Server-Sent Events (SSE).
 * Two modes:
 *   - "sim"  : generates realistic synthetic org traffic (no org needed).
 *   - "live" : polls the connected Salesforce org (read-only SOQL + limits)
 *              and emits events by diffing job/log/flow state between polls.
 *
 * The browser aggregates these events into the heat map, KPIs and feed.
 */
const { runSoql, getOrgLimits, getConnection, setTargetOrg, listOrgs, sfFetch } = require("./local-api");

const CATEGORIES = [
  "future", "queueable", "batch",
  "apex", "trigger", "flow", "integration", "callout",
  "login", "report", "api",
];

/* ------------------------------------------------------------------ *
 * SSE plumbing
 * ------------------------------------------------------------------ */
function openSse(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "X-Accel-Buffering": "no",
  });
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  res.write(": connected\n\n");
  if (typeof res.flush === "function") res.flush();
}

function sseSend(res, obj) {
  try {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
    if (typeof res.flush === "function") res.flush();
  } catch {
    /* client gone */
  }
}

let SEQ = 0;
function mkEvent(category, name, status, extra = {}) {
  return {
    type: "event",
    id: `e${Date.now().toString(36)}${(SEQ++).toString(36)}`,
    ts: extra.ts ?? Date.now(),
    category,
    name,
    status, // running | success | failed | queued
    durationMs: extra.durationMs ?? null,
    detail: extra.detail ?? "",
    count: extra.count ?? 1,
    live: extra.live ?? true, // false = historical backfill (no alarm)
    startedAt: extra.startedAt ?? null,
    jobId: extra.jobId ?? null,
  };
}

/* ------------------------------------------------------------------ *
 * Simulation engine
 * ------------------------------------------------------------------ */
const SIM_CATALOG = {
  future: [
    "NotifyOwnerFuture", "SyncExternalIdFuture", "SendEmailFuture",
    "RecalcRollupsFuture", "PushPlatformEventFuture",
  ],
  queueable: [
    "ChainableSyncQueueable", "EnrichLeadQueueable", "PublishCdcQueueable",
    "RetryCalloutQueueable", "ShareRecalcQueueable", "ArchiveDocsQueueable",
  ],
  apex: [
    "AccountTriggerHandler", "OpportunityService", "LeadConversionCtrl",
    "QuoteCalculator", "PricingEngine", "OrderProcessor", "ContactMergeSvc",
    "CaseAssignmentRules", "InvoiceBuilder", "SharingRecalcSvc",
    "TerritoryAssignment", "ProductCatalogSvc", "EntitlementEngine",
  ],
  batch: [
    "NightlyDataSyncBatch", "DataCleanupBatch", "ReindexSearchBatch",
    "EmailDigestBatch", "ArchiveRecordsBatch", "RecalcSharingBatch",
    "CreditScoreBatch", "SubscriptionRenewalBatch",
  ],
  flow: [
    "Lead_Nurture_Flow", "Case_Escalation_Flow", "Opportunity_Approval",
    "Customer_Onboarding", "Renewal_Reminder", "Refund_Approval",
    "Account_Enrichment",
  ],
  callout: [
    "Stripe_Payments", "SAP_ERP_Sync", "MuleSoft_Bus", "Twilio_SMS",
    "DocuSign_eSign", "AWS_S3_Archive", "Marketo_Sync", "Salesforce_CDP",
  ],
  integration: [
    "OUT · api.stripe.com", "OUT · sap.corp.example", "OUT · mulesoft.cloudhub",
    "OUT · api.twilio.com", "OUT · s3.amazonaws.com",
    "IN · MuleSoft", "IN · Boomi", "IN · Marketing Cloud", "IN · Tableau", "IN · CTI Adapter",
  ],
  trigger: [
    "AccountTrigger", "ContactTrigger", "OpportunityTrigger",
    "CaseTrigger", "LeadTrigger", "OrderTrigger",
  ],
  login: [
    "Browser", "Salesforce Mobile", "Data Loader", "SFDX CLI",
    "OAuth App", "Integration User", "Partner Portal",
  ],
  report: [
    "sales.ops", "finance.bi", "exec.dashboard", "service.mgr",
    "marketing", "admin",
  ],
  api: [
    "MuleSoft", "Tableau", "Postman", "Boomi", "Marketing Cloud", "CTI Adapter",
  ],
};

// Base failure probability per category — callouts + batches fail more.
const FAIL_RATE = {
  future: 0.08, queueable: 0.1, batch: 0.14,
  apex: 0.04, trigger: 0.05, flow: 0.1, callout: 0.22, integration: 0.18,
  login: 0.15, report: 0.02, api: 0.08,
};
const DURATION = {
  future: [40, 900], queueable: [80, 2500], batch: [800, 9000],
  apex: [15, 400], trigger: [5, 120],
  flow: [40, 1200], callout: [120, 3500], integration: [80, 2800],
  login: [40, 300], report: [200, 4500], api: [80, 2200],
};

function rnd(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function rndInt(min, max) { return Math.floor(min + Math.random() * (max - min)); }

/** Active SSE monitor sessions — used for per-lane manual refresh. */
const activeSessions = new Set();

/**
 * Force-refresh one lane on matching live/sim streams.
 * @param {string} category
 * @param {string} [orgAlias]
 */
async function refreshMonitorLane(category, orgAlias = "") {
  const cat = String(category || "").toLowerCase();
  if (!CATEGORIES.includes(cat)) {
    return { ok: false, error: `Unknown lane: ${category}` };
  }
  const want = (orgAlias || "").trim().toLowerCase();
  let targets = [...activeSessions].filter((s) => typeof s.refresh === "function");
  if (want) {
    const matched = targets.filter((s) => {
      const o = String(s.org || "").trim().toLowerCase();
      return !o || o === want;
    });
    // Fall back to any live stream if org alias didn't match (dropdown vs CLI alias drift).
    if (matched.length) targets = matched;
  }
  if (!targets.length) {
    return {
      ok: false,
      error: "No active monitor stream. Open /monitor, connect Simulation or Live Org, then retry ↻.",
    };
  }
  const results = [];
  for (const s of targets) {
    try {
      const r = await s.refresh(cat);
      results.push(r || { ok: true });
    } catch (e) {
      results.push({ ok: false, error: e.message || String(e) });
    }
  }
  const failed = results.find((r) => r && r.ok === false);
  if (failed) return { ok: false, error: failed.error || "Refresh failed", results };
  return { ok: true, results };
}

function startSimulation(res) {
  const inflight = []; // { category, name, resolveAt, startedAt }
  let alive = true;

  const session = {
    mode: "sim",
    org: "",
    refresh: async (category) => {
      if (!alive) return { ok: false, error: "Stream closed" };
      const catalog = SIM_CATALOG[category] || ["Demo"];
      const name = rnd(catalog);
      sseSend(res, { type: "laneRefresh", category, phase: "start" });
      sseSend(res, mkEvent(category, name, "running", { detail: "manual refresh" }));
      setTimeout(() => {
        if (!alive) return;
        const failed = Math.random() < (FAIL_RATE[category] || 0.05);
        sseSend(
          res,
          mkEvent(category, name, failed ? "failed" : "success", {
            detail: failed ? rnd(FAIL_REASONS[category] || ["Unhandled exception"]) : "refresh ok",
          })
        );
        sseSend(res, { type: "laneRefresh", category, phase: "done", found: 1 });
      }, 600);
      return { ok: true, found: 1 };
    },
  };
  activeSessions.add(session);

  sseSend(res, {
    type: "hello",
    mode: "sim",
    org: { label: "DEMO ORG · Simulation", instanceUrl: null, isSandbox: true },
    categories: CATEGORIES,
    coverage: simCoverage(),
  });

  const tick = () => {
    if (!alive) return;
    const now = Date.now();

    // Resolve finished in-flight executions.
    for (let i = inflight.length - 1; i >= 0; i--) {
      if (now >= inflight[i].resolveAt) {
        const job = inflight.splice(i, 1)[0];
        const failed = Math.random() < FAIL_RATE[job.category];
        sseSend(
          res,
          mkEvent(job.category, job.name, failed ? "failed" : "success", {
            durationMs: now - job.startedAt,
            detail: failed ? rnd(FAIL_REASONS[job.category] || ["Unhandled exception"]) : "",
          })
        );
      }
    }

    // Spawn new executions this tick (bursty).
    const spawns = rndInt(1, 5);
    for (let s = 0; s < spawns; s++) {
      const category = weightedCategory();
      const name = rnd(SIM_CATALOG[category]);
      const [dmin, dmax] = DURATION[category];
      const dur = rndInt(dmin, dmax);
      inflight.push({ category, name, startedAt: now, resolveAt: now + dur });
      sseSend(res, mkEvent(category, name, "running", { detail: "executing" }));
    }

    // Occasionally emit queued async jobs to show backlog.
    if (Math.random() < 0.15) {
      const qCat = Math.random() < 0.5 ? "batch" : Math.random() < 0.5 ? "queueable" : "future";
      sseSend(res, mkEvent(qCat, rnd(SIM_CATALOG[qCat]), "queued", { detail: "in queue" }));
    }

    // Periodic KPI heartbeat (fake governor usage that breathes).
    if (Math.random() < 0.25) {
      const holding = inflight.filter((j) => j.category === "batch").length;
      sseSend(res, {
        type: "kpi",
        ts: now,
        flexQueue: { holding, processing: inflight.length },
        limits: {
          DailyApiRequests: { used: rndInt(40000, 90000), max: 100000 },
          DailyAsyncApexExecutions: { used: rndInt(8000, 40000), max: 250000 },
          DailyBulkApiBatches: { used: rndInt(20, 120), max: 15000 },
          ConcurrentAsyncGetReportInstances: { used: Math.min(holding, 200), max: 200 },
          DataStorageMB: { used: rndInt(1200, 4000), max: 10240 },
        },
      });
    }
  };

  const interval = setInterval(tick, 850);
  tick();

  return () => {
    alive = false;
    activeSessions.delete(session);
    clearInterval(interval);
  };
}

function simCoverage() {
  const lanes = {};
  for (const c of CATEGORIES) {
    lanes[c] = {
      tier: ["future", "queueable", "batch", "flow"].includes(c) ? "core" : "extended",
      status: "ready",
      note: "Simulation — synthetic traffic",
    };
  }
  return { mode: "sim", lanes, probedAt: Date.now() };
}

function laneCoverageMeta(category) {
  const CORE = new Set(["future", "queueable", "batch", "flow"]);
  const DEBUG = new Set(["apex", "trigger", "callout"]);
  const EM = new Set(["login", "report", "api"]);
  if (CORE.has(category)) {
    return { tier: "core", need: "none", note: "Always-on (AsyncApexJob / FlowInterview)" };
  }
  if (category === "integration") {
    return { tier: "extended", need: "mixed", note: "OUT needs debug · IN needs ApiEvent" };
  }
  if (DEBUG.has(category)) {
    return { tier: "extended", need: "debug", note: "Needs Apex debug logs" };
  }
  if (EM.has(category)) {
    return { tier: "extended", need: "eventmon", note: "Needs Event Monitoring storage" };
  }
  return { tier: "extended", need: "unknown", note: "" };
}

async function probeLiveCoverage() {
  const lanes = {};
  for (const c of CATEGORIES) {
    const meta = laneCoverageMeta(c);
    lanes[c] = {
      tier: meta.tier,
      status: meta.tier === "core" ? "ready" : "pending",
      note: meta.note,
      need: meta.need,
    };
  }

  // AsyncApexJob always available if we got this far — mark async core ready.
  lanes.future.status = "ready";
  lanes.queueable.status = "ready";
  lanes.batch.status = "ready";

  // FlowInterview
  try {
    await runSoql("SELECT Id FROM FlowInterview LIMIT 1");
    lanes.flow.status = "ready";
  } catch {
    lanes.flow.status = "unavailable";
    lanes.flow.note = "FlowInterview not queryable in this org";
  }

  // ApexLog presence ≈ debug logging happening
  try {
    const { records } = await runSoql("SELECT Id FROM ApexLog ORDER BY StartTime DESC LIMIT 1");
    const has = records && records.length > 0;
    for (const c of ["apex", "trigger", "callout"]) {
      lanes[c].status = has ? "ready" : "empty";
      lanes[c].note = has
        ? "ApexLog present — debug-dependent lane active"
        : "No recent ApexLog — turn on trace flags for this lane";
    }
    lanes.integration.status = has ? "partial" : "partial";
    lanes.integration.note = has
      ? "OUT via debug logs · IN still needs ApiEvent"
      : "OUT needs debug logs · IN needs ApiEvent";
  } catch {
    for (const c of ["apex", "trigger", "callout"]) {
      lanes[c].status = "unavailable";
      lanes[c].note = "ApexLog not queryable";
    }
  }

  // Event Monitoring objects
  const emProbes = [
    ["login", "LoginEvent"],
    ["report", "ReportEvent"],
    ["api", "ApiEvent"],
  ];
  for (const [cat, sobject] of emProbes) {
    try {
      const { records } = await runSoql(
        `SELECT EventIdentifier FROM ${sobject} WHERE EventDate = TODAY LIMIT 1`
      );
      const has = records && records.length > 0;
      lanes[cat].status = has ? "ready" : "empty";
      lanes[cat].note = has
        ? `${sobject} storage active`
        : `${sobject} queryable but no events today — enable storage in Event Manager if empty forever`;
      if (cat === "api") {
        // inbound half of integrations
        if (lanes.integration.status === "empty" || lanes.integration.status === "pending") {
          lanes.integration.status = has ? "partial" : lanes.integration.status;
        }
        if (has) {
          lanes.integration.note = "IN via ApiEvent · OUT still needs debug for callouts";
          if (lanes.integration.status !== "ready") lanes.integration.status = "partial";
        }
      }
    } catch {
      lanes[cat].status = "unavailable";
      lanes[cat].note = `${sobject} not available (license / storage off)`;
    }
  }

  return { mode: "live", lanes, probedAt: Date.now() };
}

const FAIL_REASONS = {
  future: ["System.AsyncException", "System.LimitException: Too many future calls: 51", "Future method failed: callout timeout"],
  queueable: ["System.AsyncException: Maximum stack depth", "UNABLE_TO_LOCK_ROW", "Queueable finalizer reported failure"],
  apex: ["System.NullPointerException", "System.LimitException: Too many SOQL queries: 101", "System.DmlException: FIELD_CUSTOM_VALIDATION_EXCEPTION"],
  trigger: ["System.LimitException: CPU time limit exceeded", "Trigger recursion detected"],
  batch: ["First error: UNABLE_TO_LOCK_ROW", "System.LimitException: Apex heap size too large", "Batch chunk failed: 143 of 5000 records"],
  flow: ["FLOW_ELEMENT_ERROR: Update Records", "Missing required field on create", "Fault: Apex action threw exception"],
  callout: ["System.CalloutException: Read timed out", "HTTP 503 Service Unavailable", "System.CalloutException: Unauthorized 401", "Connection reset by peer"],
  integration: ["OUT timeout", "OUT HTTP 502 Bad Gateway", "IN REQUEST_LIMIT_EXCEEDED", "IN INVALID_SESSION_ID", "Named credential auth failed"],
  login: ["Invalid password", "MFA challenge failed", "Login IP restricted", "Frozen user account"],
  report: ["Query timeout", "Insufficient access to report folder"],
  api: ["INVALID_SESSION_ID", "REQUEST_LIMIT_EXCEEDED", "API rate limit hit"],
};

function weightedCategory() {
  // Future/queueable/batch first in the board; sync apex/triggers still fire often.
  // Org-wide activity (logins/reports/api) sprinkled in for a holistic demo.
  const roll = Math.random();
  if (roll < 0.12) return "future";
  if (roll < 0.24) return "queueable";
  if (roll < 0.32) return "batch";
  if (roll < 0.48) return "apex";
  if (roll < 0.58) return "trigger";
  if (roll < 0.68) return "flow";
  if (roll < 0.76) return "integration";
  if (roll < 0.82) return "callout";
  if (roll < 0.88) return "login";
  if (roll < 0.95) return "report";
  return "api";
}

/* ------------------------------------------------------------------ *
 * Live org engine
 * ------------------------------------------------------------------ */
async function startLive(res, orgAlias) {
  let alive = true;
  const seenLogs = new Set();
  const jobState = new Map(); // jobId -> last status signature
  const forceCats = new Set(); // categories pending a manual force-refresh

  const session = {
    mode: "live",
    org: orgAlias || "",
    refresh: null, // filled after pollers are defined
  };
  activeSessions.add(session);

  // Immediate feedback so the board never looks "dead" during the (possibly
  // slow) first Salesforce CLI handshake.
  sseSend(res, {
    type: "status",
    message: `Connecting to ${orgAlias ? orgAlias : "default org"}…`,
  });
  // Yield so the status frame is flushed to the IDE webview before CLI work.
  await new Promise((r) => setImmediate(r));

  let org;
  try {
    if (orgAlias !== undefined) setTargetOrg(orgAlias || "");
    let c;
    try {
      c = await getConnection(); // uses cache when org unchanged (fast reconnect)
    } catch (e) {
      // No explicit org chosen and the CLI default is missing/invalid
      // (e.g. NoDefaultEnvError). Fall back to an authenticated org so the
      // "Live Org" button works without forcing a manual selection.
      if (!orgAlias) {
        const orgs = await listOrgs().catch(() => []);
        const pick = orgs.find((o) => o.isDefault) || orgs[0];
        if (!pick) throw e;
        const alias = pick.alias || pick.username;
        sseSend(res, { type: "status", message: `No CLI default org — using ${alias}…` });
        setTargetOrg(alias);
        c = await getConnection();
        session.org = alias;
      } else {
        throw e;
      }
    }
    org = {
      label: `${c.alias || c.username}${c.isSandbox ? " · Sandbox" : ""}`,
      instanceUrl: c.instanceUrl,
      isSandbox: c.isSandbox,
    };
    if (!session.org) session.org = c.alias || orgAlias || "";
  } catch (e) {
    activeSessions.delete(session);
    const msg = /No default environment/i.test(e.message || "")
      ? "No default org set. Pick an org from the top-right dropdown."
      : e.message || "No authenticated org. Run: sf org login web";
    sseSend(res, { type: "error", message: msg });
    sseSend(res, { type: "fatal" });
    return () => {};
  }
  sseSend(res, { type: "hello", mode: "live", org, categories: CATEGORIES });
  // Probe coverage asynchronously so the board paints immediately, then honesty banner updates.
  probeLiveCoverage()
    .then((coverage) => {
      if (!alive) return;
      sseSend(res, { type: "coverage", coverage });
    })
    .catch(() => {});

  const jobTypeCategory = (t) => {
    if (t === "Future") return "future";
    if (t === "Queueable") return "queueable";
    if (t === "BatchApex" || t === "BatchApexWorker" || t === "ScheduledApex") return "batch";
    return "apex";
  };

  let jobsBaselined = false;
  let flexHolding = 0;
  let flexProcessing = 0;
  const RECENT_MS = 10 * 60 * 1000; // treat completions in last 10 min as "recent"
  const pollJobs = async () => {
    const soql =
      "SELECT Id, Status, JobType, MethodName, NumberOfErrors, JobItemsProcessed, " +
      "TotalJobItems, ExtendedStatus, ApexClass.Name, CreatedDate, CompletedDate " +
      "FROM AsyncApexJob WHERE CreatedDate = TODAY ORDER BY CreatedDate DESC LIMIT 200";
    const { records } = await runSoql(soql);
    const now = Date.now();
    let holding = 0;
    let processing = 0;
    let emitted = 0;
    for (const r of records) {
      if (r.Status === "Holding") holding++;
      else if (r.Status === "Processing" || r.Status === "Preparing" || r.Status === "Queued") processing++;
      // AsyncApexJob exposes the real Apex class — no debug log required.
      const className = (r["ApexClass.Name"] || "").trim();
      const method = (r.MethodName || "").trim();
      let name = className || method || r.JobType || "AsyncJob";
      // Future methods often benefit from Class.method; Queueable/Batch are the class.
      if (className && method && r.JobType === "Future") {
        name = `${className}.${method}`;
      }
      const category = jobTypeCategory(r.JobType);
      const force = forceCats.has(category);
      // Manual refresh for a different lane must not re-emit this row.
      if (forceCats.size && !force) continue;
      const errors = Number(r.NumberOfErrors || 0);
      const sig = `${r.Status}|${errors}|${r.JobItemsProcessed}`;
      if (!force && jobState.get(r.Id) === sig) continue;
      const firstSeen = !jobState.has(r.Id);
      jobState.set(r.Id, sig);

      let status = "running";
      if (r.Status === "Completed") status = errors > 0 ? "failed" : "success";
      else if (r.Status === "Failed" || r.Status === "Aborted") status = "failed";
      else if (r.Status === "Queued" || r.Status === "Holding") status = "queued";
      else if (r.Status === "Processing" || r.Status === "Preparing") status = "running";

      const active = status === "running" || status === "queued";
      const completedAt = r.CompletedDate ? Date.parse(r.CompletedDate) : 0;
      const recent = completedAt && now - completedAt < RECENT_MS;

      // Normal polls: only surface active / recent / failed (avoid flooding the board).
      // Manual ↻ refresh: re-emit today's jobs for that lane so the block actually fills.
      if (!force) {
        if (!jobsBaselined && firstSeen) {
          if (!active && !recent && status !== "failed") continue;
        }
      }

      const createdAt = r.CreatedDate ? Date.parse(r.CreatedDate) : now;
      const historical = force ? !active : (!jobsBaselined && !active);
      const ts = historical && completedAt ? completedAt : now;
      const durationMs = Math.max(0, (completedAt || now) - createdAt);
      const detail =
        status === "failed"
          ? r.ExtendedStatus || `${errors} error(s)`
          : `${r.Status}${r.TotalJobItems ? ` ${r.JobItemsProcessed}/${r.TotalJobItems}` : ""}${
              active && durationMs > 60000 ? ` · ${Math.round(durationMs / 60000)}m` : ""
            }`;
      sseSend(
        res,
        mkEvent(category, name, status, {
          detail,
          count: r.TotalJobItems || 1,
          ts,
          live: !historical,
          durationMs,
          startedAt: createdAt,
          jobId: r.Id,
        })
      );
      emitted++;
    }
    flexHolding = holding;
    flexProcessing = processing;
    jobsBaselined = true;
    return emitted;
  };

  let logsBaselined = false;
  const parsedBodies = new Set(); // ApexLog Ids whose body we've scanned
  const pollApexLogs = async () => {
    const soql =
      "SELECT Id, Operation, Status, DurationMilliseconds, LogLength, Request, StartTime " +
      "FROM ApexLog ORDER BY StartTime DESC LIMIT 50";
    const { records } = await runSoql(soql);
    const fresh = [];
    for (const r of records.reverse()) {
      if (seenLogs.has(r.Id)) continue;
      seenLogs.add(r.Id);
      fresh.push(r);
      // Do NOT put ApexLog.Operation (API paths like /services/data/…) into the
      // Apex Classes lane — those are request labels, not class names. Real
      // class names come from log-body CODE_UNIT_STARTED (needs debug logs).
    }
    logsBaselined = true;
    if (seenLogs.size > 2000) seenLogs.clear();

    // Parse a few small, recent log bodies to surface triggers, callouts and
    // errors (data that plain SOQL can't give us). Capped hard for performance.
    const toParse = fresh
      .filter((r) => Number(r.LogLength || 0) > 0 && Number(r.LogLength || 0) < 600000)
      .filter((r) => !parsedBodies.has(r.Id))
      .slice(-2);
    for (const r of toParse) {
      parsedBodies.add(r.Id);
      await parseLogBody(r).catch(() => {});
      if (!alive) return;
    }
    if (parsedBodies.size > 500) parsedBodies.clear();
  };

  const parseLogBody = async (r) => {
    const resp = await sfFetch(`sobjects/ApexLog/${encodeURIComponent(r.Id)}/Body`);
    if (!resp.ok) return;
    const text = await resp.text();
    if (!text) return;
    const ts = r.StartTime ? Date.parse(r.StartTime) : Date.now();
    const ok = (r.Status || "").toLowerCase() === "success";
    const triggersSeen = new Set();
    const classesSeen = new Set();
    const calloutsSeen = new Set(); // host -> last status for pairing request/response
    for (const line of text.split("\n")) {
      if (line.includes("CODE_UNIT_STARTED") && /\bTrigger\b|trigger event/i.test(line)) {
        const m = line.match(/\|([A-Za-z0-9_]+) on \w+ trigger event ([A-Za-z]+)/);
        const name = (m ? m[1] : (line.split("|").pop() || "Trigger")).trim().slice(0, 40);
        const key = name + (m ? m[2] : "");
        if (!triggersSeen.has(key)) {
          triggersSeen.add(key);
          sseSend(res, mkEvent("trigger", name, ok ? "success" : "failed", { detail: m ? m[2] : "", ts, live: false }));
        }
      } else if (line.includes("CODE_UNIT_STARTED")) {
        // e.g. CODE_UNIT_STARTED|[EXTERNAL]|01p…|MyBatchClass|execute|…
        // or CODE_UNIT_STARTED|[EXTERNAL]|01p…|MyQueueable|execute|
        const parts = line.split("|");
        let className = "";
        for (let i = parts.length - 1; i >= 2; i--) {
          const p = (parts[i] || "").trim();
          if (/^[A-Za-z][A-Za-z0-9_]{2,}(\.[A-Za-z][A-Za-z0-9_]*)?$/.test(p) &&
              !/^(EXTERNAL|INTERNAL|execute|start|finish|invoke)$/i.test(p)) {
            className = p.split(".")[0];
            break;
          }
        }
        if (className && !classesSeen.has(className)) {
          classesSeen.add(className);
          sseSend(res, mkEvent("apex", className.slice(0, 40), ok ? "success" : "failed", { detail: "", ts, live: false }));
        }
      } else if (line.includes("CALLOUT_REQUEST")) {
        const m = line.match(/Endpoint=([^,\]]+)/);
        let host = "Callout";
        if (m) { try { host = new URL(m[1].trim()).host; } catch { host = m[1].trim().slice(0, 40); } }
        if (!calloutsSeen.has(host)) {
          calloutsSeen.add(host);
          const label = `OUT · ${host}`.slice(0, 40);
          // Integrations lane (in/out) + legacy Callouts lane
          sseSend(res, mkEvent("integration", label, "running", { detail: "outbound callout", ts, live: false }));
          sseSend(res, mkEvent("callout", host.slice(0, 40), "running", { detail: "callout", ts, live: false }));
        }
      } else if (line.includes("CALLOUT_RESPONSE")) {
        const codeM = line.match(/StatusCode=(\d+)/i);
        const statusM = line.match(/Status=([^,\]]+)/i);
        const code = codeM ? Number(codeM[1]) : 0;
        const failed = code >= 400 || /fail|error|exception/i.test(statusM ? statusM[1] : "");
        const host = [...calloutsSeen].pop() || "Callout";
        const label = `OUT · ${host}`.slice(0, 40);
        const detail = code ? `HTTP ${code}` : (statusM ? statusM[1] : "response");
        sseSend(res, mkEvent("integration", label, failed ? "failed" : "success", { detail, ts, live: false }));
        sseSend(res, mkEvent("callout", host.slice(0, 40), failed ? "failed" : "success", { detail, ts, live: false }));
      } else if (line.includes("FATAL_ERROR") || line.includes("EXCEPTION_THROWN")) {
        const detail = line.split("|").slice(2).join(" ").trim().slice(0, 120);
        const failName = [...classesSeen][0] || "ApexClass";
        sseSend(res, mkEvent("apex", failName, "failed", { detail: detail || "Exception", ts, live: false }));
      }
    }
  };

  let flowsBaselined = false;
  const pollFlows = async () => {
    const soql =
      "SELECT Id, InterviewLabel, InterviewStatus, CurrentElement, PauseLabel " +
      "FROM FlowInterview ORDER BY LastModifiedDate DESC LIMIT 50";
    const { records } = await runSoql(soql);
    const force = forceCats.has("flow");
    let emitted = 0;
    for (const r of records) {
      const name = (r.InterviewLabel || "Flow").slice(0, 40);
      const st = (r.InterviewStatus || "").toLowerCase();
      let status = "running";
      if (st === "finished" || st === "completed") status = "success";
      else if (st === "error" || st === "faulted") status = "failed";
      else if (st === "paused" || st === "waiting") status = "queued";
      const sig = `flow|${r.Id}|${r.InterviewStatus}|${r.CurrentElement}`;
      if (!force && jobState.get(r.Id) === sig) continue;
      jobState.set(r.Id, sig);
      const active = status === "running" || status === "queued";
      // Baseline: only in-flight / faulted. Manual ↻: show every interview returned.
      if (!force && !flowsBaselined && !active && status !== "failed") continue;
      const historical = force ? !active : (!flowsBaselined && !active);
      sseSend(
        res,
        mkEvent("flow", name, status, {
          detail: r.CurrentElement || r.InterviewStatus || "",
          live: !historical,
        })
      );
      emitted++;
    }
    flowsBaselined = true;
    return emitted;
  };

  const pollLimits = async () => {
    const limits = await getOrgLimits().catch(() => null);
    if (!limits) return;
    const pick = (k) => (limits[k] ? { used: limits[k].Max - limits[k].Remaining, max: limits[k].Max } : null);
    sseSend(res, {
      type: "kpi",
      ts: Date.now(),
      flexQueue: { holding: flexHolding, processing: flexProcessing },
      limits: {
        DailyApiRequests: pick("DailyApiRequests"),
        DailyAsyncApexExecutions: pick("DailyAsyncApexExecutions"),
        DailyBulkApiBatches: pick("DailyBulkApiBatches"),
        ConcurrentAsyncGetReportInstances: pick("ConcurrentAsyncGetReportInstances"),
        DataStorageMB: pick("DataStorageMB"),
        FileStorageMB: pick("FileStorageMB"),
        HourlyAsyncApexExecutions: pick("HourlyAsyncApexExecutions"),
      },
    });
  };

  /* --- Org-wide Real-Time Event Monitoring pollers (all users) --- */
  const seenEvents = new Set();
  const baselined = {}; // category -> bool
  // Generic poller for queryable RTEM event objects. Emits one event per new
  // record (deduped by EventIdentifier). Safe if the object is empty/absent.
  const makeEventPoller = (category, sobject, fields, mapFn) => async () => {
    const force = forceCats.has(category);
    if (force) {
      for (const k of [...seenEvents]) {
        if (k.startsWith(`${category}:`)) seenEvents.delete(k);
      }
      baselined[category] = false;
    }
    const soql =
      `SELECT EventIdentifier, EventDate, ${fields} FROM ${sobject} ` +
      `WHERE EventDate = TODAY ORDER BY EventDate DESC LIMIT 50`;
    let records;
    try {
      ({ records } = await runSoql(soql));
    } catch {
      return 0; // object not queryable / storage disabled in this org
    }
    const now = Date.now();
    let emitted = 0;
    for (const r of records.reverse()) {
      const key = `${category}:${r.EventIdentifier}`;
      if (seenEvents.has(key)) continue;
      seenEvents.add(key);
      const m = mapFn(r);
      const historical = force ? false : !baselined[category];
      const ts = r.EventDate ? Date.parse(r.EventDate) : now;
      sseSend(res, mkEvent(category, m.name, m.status, { detail: m.detail, ts, live: !historical }));
      emitted++;
    }
    baselined[category] = true;
    if (seenEvents.size > 4000) seenEvents.clear();
    return emitted;
  };

  const pollLogins = makeEventPoller(
    "login", "LoginEvent", "Username, LoginType, Status, Application, Platform, Browser",
    (r) => ({
      name: r.Application || r.LoginType || r.Platform || "Login",
      status: /success/i.test(r.Status || "") ? "success" : "failed",
      detail: `${r.Username || ""}${r.Browser ? " · " + r.Browser : ""}`.trim(),
    })
  );

  const pollReports = makeEventPoller(
    "report", "ReportEvent", "Username, Operation",
    (r) => ({
      name: (r.Username || "report").split("@")[0],
      status: "success",
      detail: r.Operation || "report run",
    })
  );

  const pollApi = makeEventPoller(
    "api", "ApiEvent", "Username, Operation, Application",
    (r) => ({
      name: r.Application || r.Operation || "API",
      status: "success",
      detail: `${r.Username || ""}${r.Operation ? " · " + r.Operation : ""}`.trim(),
    })
  );

  // Mirror inbound API traffic onto the Integrations lane (IN · app).
  const pollInboundIntegrations = makeEventPoller(
    "integration", "ApiEvent", "Username, Operation, Application",
    (r) => ({
      name: `IN · ${(r.Application || r.Operation || "API").slice(0, 34)}`,
      status: "success",
      detail: `${r.Username || ""}${r.Operation ? " · " + r.Operation : ""}`.trim(),
    })
  );

  session.refresh = async (category) => {
    if (!alive) return { ok: false, error: "Stream closed" };
    sseSend(res, { type: "laneRefresh", category, phase: "start" });
    forceCats.add(category);
    let found = 0;
    try {
      if (category === "future" || category === "queueable" || category === "batch") {
        found = (await pollJobs()) || 0;
      } else if (category === "flow") {
        found = (await pollFlows()) || 0;
      } else if (category === "apex" || category === "trigger" || category === "callout") {
        seenLogs.clear();
        parsedBodies.clear();
        await pollApexLogs();
        found = -1;
      } else if (category === "integration") {
        seenLogs.clear();
        parsedBodies.clear();
        await pollApexLogs();
        found = (await pollInboundIntegrations()) || 0;
      } else if (category === "login") {
        found = (await pollLogins()) || 0;
      } else if (category === "report") {
        found = (await pollReports()) || 0;
      } else if (category === "api") {
        found = (await pollApi()) || 0;
      } else {
        return { ok: false, error: `No poller for ${category}` };
      }
      const msg =
        found > 0
          ? `Refreshed ${category} · ${found} item(s)`
          : found === 0
            ? `No current ${category} activity in org`
            : `Refreshed ${category}`;
      sseSend(res, { type: "laneRefresh", category, phase: "done", found, message: msg });
      return { ok: true, found };
    } catch (e) {
      const err = e.message || String(e);
      sseSend(res, { type: "laneRefresh", category, phase: "error", message: err });
      sseSend(res, { type: "warn", message: `${category} refresh: ${err}` });
      return { ok: false, error: err };
    } finally {
      forceCats.delete(category);
    }
  };

  // Run sources in parallel (not sequentially) so a slow query doesn't stall
  // the whole cycle, and stagger the low-churn ones to cut API load.
  let n = 0;
  const cycle = async () => {
    if (!alive) return;
    n++;
    const tasks = [
      pollJobs().catch((e) => sseSend(res, { type: "warn", message: `jobs: ${e.message}` })),
    ];
    if (n % 2 === 0) tasks.push(pollApexLogs().catch(() => {}));
    if (n % 2 === 1) tasks.push(pollFlows().catch(() => {}));
    if (n % 3 === 0) tasks.push(pollLogins().catch(() => {}));
    if (n % 3 === 1) tasks.push(pollReports().catch(() => {}));
    if (n % 3 === 2) {
      tasks.push(pollApi().catch(() => {}));
      tasks.push(pollInboundIntegrations().catch(() => {}));
    }
    if (n % 6 === 1) tasks.push(pollLimits().catch(() => {}));
    await Promise.allSettled(tasks);
  };

  const interval = setInterval(cycle, 2500);
  cycle();

  return () => {
    alive = false;
    activeSessions.delete(session);
    clearInterval(interval);
  };
}

/* ------------------------------------------------------------------ *
 * Public entry
 * ------------------------------------------------------------------ */
async function handleStream(req, res, mode, org) {
  openSse(res);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);

  let stop = () => {};
  if (mode === "live") stop = await startLive(res, org);
  else stop = startSimulation(res);

  const cleanup = () => {
    clearInterval(heartbeat);
    try { stop(); } catch {}
    try { res.end(); } catch {}
  };
  req.on("close", cleanup);
  req.on("aborted", cleanup);
}

module.exports = { handleStream, refreshMonitorLane };
