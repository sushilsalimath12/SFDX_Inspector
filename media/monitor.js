/* Org Live Heat Map — client. Consumes SSE, builds heat map + KPIs + feed. */
(() => {
  "use strict";

  const CAT_META = {
    future:      { label: "Apex Future",            ico: "↗", tier: "core",     need: "none" },
    queueable:   { label: "Queueable",              ico: "⧉", tier: "core",     need: "none" },
    batch:       { label: "Batch Classes",          ico: "▣", tier: "core",     need: "none" },
    flow:        { label: "Flows",                  ico: "❯", tier: "core",     need: "none" },
    apex:        { label: "Apex Classes",           ico: "λ", tier: "extended", need: "debug" },
    trigger:     { label: "Triggers",               ico: "⚡", tier: "extended", need: "debug" },
    integration: { label: "Integrations (in · out)", ico: "⇄", tier: "extended", need: "mixed" },
    callout:     { label: "Callouts",               ico: "☁", tier: "extended", need: "debug" },
    login:       { label: "Logins (org-wide)",       ico: "⇲", tier: "extended", need: "eventmon" },
    report:      { label: "Reports (org-wide)",      ico: "▦", tier: "extended", need: "eventmon" },
    api:         { label: "API (org-wide)",          ico: "⇋", tier: "extended", need: "eventmon" },
  };
  // Core always-on first; extended (debug / Event Monitoring) demoted below.
  const CAT_ORDER = [
    "future", "queueable", "batch", "flow",
    "apex", "trigger", "integration", "callout",
    "login", "report", "api",
  ];
  const NEED_BADGE = {
    none: { cls: "always", text: "Always-on" },
    debug: { cls: "debug", text: "Needs debug" },
    eventmon: { cls: "eventmon", text: "Event Mon" },
    mixed: { cls: "mixed", text: "Mixed" },
  };
  const MAX_FEED = 60;
  const RENDER_MS = 125;          // render ~8x/sec (blinks are CSS-driven, not JS)
  const HEAT_DECAY = 0.9;         // per render tick (~cools over a few seconds)
  const STATUS_HOLD_MS = 5000;    // keep PASSED / QUEUED visible longer
  const FAIL_HOLD_MS = 60000;     // failures stay FAILED (red) longer
  const QUIET_MS = 3 * 60 * 1000; // no activity → amber quiet on core lanes
  const LONG_RUN_MS = 5 * 60 * 1000; // processing this long → long-run warn
  const HOT_FAIL_N = 3;           // fails in window → hot-fail outline
  const HOT_FAIL_WINDOW_MS = 15 * 60 * 1000;
  const FLEX_WARM = 10;
  const FLEX_HOT = 40;
  const CALLOUT_WINDOW_MS = 60000; // "recent" window for the Callouts KPI
  const DAY_MS = 24 * 60 * 60 * 1000;
  const TREND_MAX = 120;          // legacy throughput samples (kept for pressure calc helpers)
  const LANE_TREND_MAX = 60;      // per-lane spark · last ~60s
  const REL_TREND_MAX = 300;      // reliability buckets · 1/s → ~5 min
  const ZOOM_MIN = 75;
  const ZOOM_MAX = 125;
  const ZOOM_STEP = 5;
  const ZOOM_DEFAULT = 100;       // 100% keeps lane text sharp in the IDE webview
  const ZOOM_KEY = "sushilSfInspector.monitorZoom";
  const SUMMARY_COLLAPSED_KEY = "sushilSfInspector.summaryCollapsed";
  const FEED_STATUS_LABEL = {
    success: "PASSED",
    failed: "FAILED",
    running: "LIVE",
    queued: "QUEUED",
  };

  /** When hosted in the IDE webview, point API calls at the local heat-map host. */
  const BOOT = (typeof window !== "undefined" && window.__MONITOR_BOOT__) || {};
  const params =
    typeof location !== "undefined"
      ? new URLSearchParams(location.search || "")
      : null;
  const EMBED = !!(params && params.get("embed") === "1");
  const API_BASE =
    (typeof window !== "undefined" && (window.__MONITOR_API_BASE__ || BOOT.apiBase)) ||
    "";
  const apiUrl = (path) => (API_BASE ? API_BASE.replace(/\/$/, "") + path : path);
  const IN_IDE = !!BOOT.inIde;
  const vscodeApi =
    IN_IDE && typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;

  function notifyParent(message, level = "info") {
    try {
      if (EMBED && window.parent && window.parent !== window) {
        window.parent.postMessage(
          { source: "sushil-heatmap", message, level },
          "*"
        );
      }
    } catch {
      /* ignore */
    }
  }

  const el = (id) => document.getElementById(id);
  const state = {
    mode: "sim",
    org:
      (params && params.get("org")) ||
      (typeof window !== "undefined" && window.__MONITOR_BOOT__?.preferredOrg) ||
      "",
    paused: false,
    sound: false,
    autoRoll: false,  // off by default — screen stays static unless toggled on
    zoom: 100,
    es: null,
    components: new Map(),        // key -> component
    lanes: new Map(),             // category -> { root, cellsEl, statEls }
    feed: [],
    totals: { success: 0, failed: 0 },
    recent: [],                   // timestamps of completed execs (for tpm)
    recentByCat: {},              // category -> [timestamps] (per-lane throughput)
    calloutRecent: [],            // timestamps of callouts observed (for KPI)
    lastFailTs: 0,
    limits: null,
    limitsTs: 0,                  // when the current limits snapshot was measured
    trend: [],                    // rolling executions/min samples
    relTrend: [],                 // { ok, bad } per-second buckets for CTO reliability chart
    _relMark: { ok: 0, bad: 0 },  // totals snapshot for delta sampling
    _feedDedup: "",               // last feed signature (dedupe LIVE spam)
    laneTrend: {},                // category -> number[] samples
    coverage: null,               // honesty / instrumentation probe
    flexQueue: { holding: 0, processing: 0 },
    pressureTrend: [],
    incidents: [],
    alertedKeys: new Set(),
  };

  /* ---------- helpers ---------- */
  const keyOf = (c) => `${c.category}:${c.name}`;
  const nowHHMMSS = (t) => new Date(t).toTimeString().slice(0, 8);

  function getComponent(category, name) {
    const key = `${category}:${name}`;
    let c = state.components.get(key);
    if (!c) {
      c = {
        key, category, name,
        status: "idle", running: 0,
        exec: 0, success: 0, fail: 0,
        heat: 0, lastTs: 0, statusUntil: 0,
        lastDetail: "",
        failTimes: [],       // timestamps for hot-fail + 24h count
        runStartedAt: 0,
        durationMs: 0,
        node: null, dotNode: null, countNode: null,
      };
      state.components.set(key, c);
      ensureCell(c);
    }
    return c;
  }

  /* ---------- lanes + cells ---------- */
  function ensureLane(category) {
    let lane = state.lanes.get(category);
    if (lane) return lane;
    clearPlaceholder();
    const meta = CAT_META[category] || { label: category, ico: "•", tier: "extended", need: "unknown" };
    const badge = NEED_BADGE[meta.need] || { cls: "", text: meta.need || "" };
    const startCollapsed =
      state.mode === "live" &&
      meta.tier === "extended" &&
      !(state.coverage?.lanes?.[category]?.status === "ready");
    const root = document.createElement("section");
    root.className =
      "lane " +
      (meta.tier === "core" ? "core-lane" : "extended-lane") +
      (startCollapsed ? " collapsed" : "");
    root.dataset.cat = category;
    root.dataset.tier = meta.tier;
    root.innerHTML = `
      <div class="lane-head">
        <span class="lane-health" data-health title="Lane health"></span>
        <span class="lane-ico">${meta.ico}</span>
        <span class="lane-title">${meta.label}</span>
        <span class="lane-badge ${badge.cls}">${badge.text}</span>
        <span class="lane-cov-note" data-cov-note></span>
        ${meta.tier === "extended" ? `<button type="button" class="lane-toggle" title="Expand / collapse">${startCollapsed ? "Show" : "Hide"}</button>` : ""}
        <span class="lane-stats">
          <span class="lane-tpm" title="Lane throughput (completions / min)">↻ <b class="ls-tpm">0</b>/min</span>
          <span>run <b class="ls-run">0</b></span>
          <span class="s-ok">ok <b class="ls-ok">0</b></span>
          <span class="s-bad">fail <b class="ls-bad">0</b></span>
        </span>
        <button type="button" class="lane-refresh" title="Fetch latest for this lane only">↻</button>
      </div>
      <div class="lane-body">
        <div class="lane-main">
          <div class="cells"></div>
          <div class="lane-empty">${laneEmptyHint(category)}</div>
        </div>
        <div class="lane-spark-wrap" title="Lane throughput — completions per minute (last 60s)">
          <div class="lane-spark-lbl">Throughput · 60s</div>
          <canvas class="lane-spark" aria-hidden="true"></canvas>
        </div>
      </div>`;
    // Mounted via mountLaneFixed so CAT_ORDER stays stable (no row shuffling).
    const toggle = root.querySelector(".lane-toggle");
    if (toggle) {
      toggle.addEventListener("click", () => {
        root.classList.toggle("collapsed");
        toggle.textContent = root.classList.contains("collapsed") ? "Show" : "Hide";
      });
    }
    const refreshBtn = root.querySelector(".lane-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        requestLaneRefresh(category, refreshBtn);
      });
    }
    lane = {
      category,
      root,
      bodyEl: root.querySelector(".lane-body"),
      sparkWrap: root.querySelector(".lane-spark-wrap"),
      spark: root.querySelector(".lane-spark"),
      cellsEl: root.querySelector(".cells"),
      emptyEl: root.querySelector(".lane-empty"),
      covNote: root.querySelector("[data-cov-note]"),
      toggle,
      refreshBtn,
      run: root.querySelector(".ls-run"),
      ok: root.querySelector(".ls-ok"),
      bad: root.querySelector(".ls-bad"),
      tpm: root.querySelector(".ls-tpm"),
      health: root.querySelector("[data-health]"),
    };
    state.lanes.set(category, lane);
    if (!state.recentByCat[category]) state.recentByCat[category] = [];
    if (!state.laneTrend[category]) state.laneTrend[category] = [];
    applyLaneCoverage(category);
    mountLaneFixed(lane);
    return lane;
  }

  function laneEmptyHint(category) {
    if (state.mode === "live") {
      if (category === "future" || category === "queueable" || category === "batch") {
        return "No async jobs yet — class names from AsyncApexJob (no debug logs needed)";
      }
      if (category === "flow") {
        return "No in-progress FlowInterview rows — finished flows drop off; use ↻ to re-check";
      }
      if (category === "apex") {
        return "No class names yet — needs Apex debug logs (CODE_UNIT_STARTED in log body)";
      }
      if (category === "integration") {
        return "OUT needs Apex debug callouts · IN needs ApiEvent (Event Monitoring)";
      }
      if (category === "trigger" || category === "callout") {
        return "No data yet — needs Apex debug logs (or Real-Time Event Monitoring)";
      }
      if (category === "api") {
        return "No data yet — enable ApiEvent storage in Event Monitoring setup";
      }
      if (category === "login" || category === "report") {
        return "No activity yet — org-wide, needs Event Monitoring";
      }
    }
    return "Waiting for activity…";
  }

  function setLaneRefreshing(category, on, title) {
    const lane = state.lanes.get(category);
    if (!lane?.refreshBtn) return;
    lane.refreshBtn.classList.toggle("spinning", !!on);
    lane.refreshBtn.disabled = !!on;
    if (title) lane.refreshBtn.title = title;
    else if (!on) lane.refreshBtn.title = "Fetch latest for this lane only";
  }

  async function requestLaneRefresh(category, btn) {
    if (!state.es) {
      pushSystemFeed("Connect Live Org or Simulation first, then refresh a lane", "queued");
      return;
    }
    setLaneRefreshing(category, true, "Refreshing…");
    try {
      const res = await fetch(apiUrl("/api/monitor/refresh"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, org: state.org || "" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLaneRefreshing(category, false);
        pushSystemFeed(
          res.status === 404
            ? "Lane refresh API missing — restart the local Inspector server, then hard-refresh"
            : `Refresh HTTP ${res.status}`,
          "failed"
        );
        return;
      }
      if (!data.ok) {
        setLaneRefreshing(category, false);
        pushSystemFeed(data.error || `Refresh ${category} failed`, "failed");
        return;
      }
      // Success: spinner cleared by laneRefresh SSE (phase done/error), with timeout fallback.
      setTimeout(() => setLaneRefreshing(category, false), 12000);
    } catch (e) {
      setLaneRefreshing(category, false);
      pushSystemFeed(e.message || "Refresh request failed", "failed");
    }
  }

  function onLaneRefresh(msg) {
    const cat = msg.category;
    if (!cat) return;
    if (msg.phase === "start") {
      setLaneRefreshing(cat, true, "Refreshing…");
      return;
    }
    setLaneRefreshing(cat, false, msg.message || "Fetch latest for this lane only");
    if (msg.phase === "error") {
      pushSystemFeed(msg.message || `${cat} refresh failed`, "failed");
    } else if (msg.message) {
      pushSystemFeed(msg.message, msg.found === 0 ? "queued" : "success");
    }
  }

  function applyLaneCoverage(category) {
    const lane = state.lanes.get(category);
    if (!lane) return;
    const cov = state.coverage?.lanes?.[category];
    if (lane.covNote) {
      lane.covNote.textContent = cov?.note || "";
      lane.covNote.title = cov?.note || "";
    }
    // Never auto-expand/collapse on coverage updates — that shifts rows mid-watch.
  }

  function onCoverage(msg) {
    state.coverage = msg.coverage || msg;
    CAT_ORDER.forEach(applyLaneCoverage);
    updateExecStrip();
  }

  function updateExecStrip() {
    const modeEl = el("execMode");
    const healthEl = el("execHealth");
    const healthDot = el("execHealthDot");
    const completeEl = el("execComplete");
    const flexEl = el("execFlex");
    const risksEl = el("execRisks");
    if (!modeEl) return;

    if (state.mode === "sim") {
      modeEl.textContent = "SIMULATION";
      modeEl.classList.remove("live");
    } else {
      modeEl.textContent = "LIVE ORG";
      modeEl.classList.add("live");
    }

    // Completeness: core always counts; extended counts when ready/partial.
    let score = 0;
    let denom = 0;
    if (state.coverage?.lanes) {
      for (const c of CAT_ORDER) {
        const meta = CAT_META[c];
        const st = state.coverage.lanes[c]?.status;
        denom++;
        if (meta?.tier === "core") score += st === "unavailable" ? 0 : 1;
        else if (st === "ready") score += 1;
        else if (st === "partial") score += 0.5;
      }
    } else {
      denom = CAT_ORDER.length;
      score = state.mode === "sim" ? denom : 4; // assume core until probe returns
    }
    const pct = Math.round((score / Math.max(1, denom)) * 100);
    if (completeEl) completeEl.textContent = `${pct}%`;

    const holding = state.flexQueue?.holding || 0;
    const processing = state.flexQueue?.processing || 0;
    if (flexEl) flexEl.textContent = `${holding} hold · ${processing} active`;

    // Top risks from failed components (prefer live fails).
    const fails = [];
    state.components.forEach((c) => {
      if (c.fail > 0 || c.status === "failed") {
        fails.push({ name: c.name, category: c.category, fail: c.fail, lastTs: c.lastTs });
      }
    });
    fails.sort((a, b) => (b.lastTs || 0) - (a.lastTs || 0) || b.fail - a.fail);
    state.topRisks = fails.slice(0, 5);
    if (risksEl) {
      if (!state.topRisks.length) {
        risksEl.innerHTML = `<span class="risk-ok">No failures in this session</span>`;
      } else {
        risksEl.innerHTML = state.topRisks
          .slice(0, 3)
          .map((r) => `<span class="risk-bad">${escapeHtml(r.category)}:${escapeHtml(r.name)}</span>`)
          .join(" · ");
      }
    }

    // Health pulse
    let tone = "ok";
    let label = "Healthy";
    const limitHot = Object.values(state.limits || {}).some((v) => v && v.max && v.used / v.max >= 0.9);
    const limitWarm = Object.values(state.limits || {}).some((v) => v && v.max && v.used / v.max >= 0.75);
    const recentFail = state.lastFailTs && Date.now() - state.lastFailTs < 120000;
    if (state.mode === "sim") {
      tone = "warn";
      label = "Demo only";
    } else if (recentFail || limitHot || holding > 50) {
      tone = "bad";
      label = recentFail ? "Incidents" : limitHot ? "Limits hot" : "Flex backlog";
    } else if (limitWarm || pct < 45 || holding > 10) {
      tone = "warn";
      label = pct < 45 ? "Partial visibility" : "Watch";
    }
    if (healthEl) healthEl.textContent = label;
    if (healthDot) healthDot.className = "exec-health-dot " + tone;
  }

  // Pre-create every lane in fixed CAT_ORDER so rows never jump as traffic arrives.
  function ensureAllLanes() {
    clearPlaceholder();
    CAT_ORDER.forEach((c) => ensureLane(c));
  }

  /** Insert lane into core/ext parent at its permanent CAT_ORDER index — never reshuffle later. */
  function mountLaneFixed(lane) {
    const tier = CAT_META[lane.category]?.tier === "core" ? "core" : "extended";
    const parent = el(tier === "core" ? "lanesCore" : "lanesExt");
    if (!parent || !lane.root) return;
    const peers = CAT_ORDER.filter((c) => {
      const t = CAT_META[c]?.tier === "core" ? "core" : "extended";
      return t === tier;
    });
    const idx = peers.indexOf(lane.category);
    let before = null;
    for (let i = idx + 1; i < peers.length; i++) {
      const other = state.lanes.get(peers[i]);
      if (other && other.root && other.root.parentNode === parent) {
        before = other.root;
        break;
      }
    }
    if (lane.root.parentNode === parent && !before && parent.lastElementChild === lane.root) {
      return; // already correctly at end
    }
    if (before) parent.insertBefore(lane.root, before);
    else if (lane.root.parentNode !== parent || parent.lastElementChild !== lane.root) {
      parent.appendChild(lane.root);
    }
  }

  function ensureCell(c) {
    const lane = ensureLane(c.category);
    // Activity on an extended lane → expand so executives see the signal.
    if (lane.root.classList.contains("collapsed")) {
      lane.root.classList.remove("collapsed");
      if (lane.toggle) lane.toggle.textContent = "Hide";
    }
    if (lane.emptyEl) { lane.emptyEl.remove(); lane.emptyEl = null; }
    const node = document.createElement("div");
    node.className = "cell idle";
    node.innerHTML = `
      <div class="c-top">
        <span class="c-badge">IDLE</span>
        <span class="c-dot"></span>
      </div>
      <div class="c-name" title="${escapeHtml(c.name)}">${escapeHtml(displayName(c))}</div>
      <div class="c-meta"><span class="c-count">0 runs</span><span class="c-fails24"></span></div>
      <div class="c-err"></div>
      <div class="c-timer">—</div>`;
    // Stable alphabetical slot order — do NOT reshuffle on every event.
    insertCellStable(lane.cellsEl, node, c.name);
    c.node = node;
    c.dotNode = node.querySelector(".c-dot");
    c.countNode = node.querySelector(".c-count");
    c.badgeNode = node.querySelector(".c-badge");
    c.timerNode = node.querySelector(".c-timer");
    c.errNode = node.querySelector(".c-err");
    c.fails24Node = node.querySelector(".c-fails24");
    node.addEventListener("click", () => showCellDetail(c));
    node.title = "Click for error / run detail";
  }

  function displayName(c) {
    // Keep IN · / OUT · prefixes visible for integrations.
    return c.name;
  }

  function insertCellStable(parent, node, name) {
    const kids = Array.from(parent.children);
    const next = kids.find((el) => {
      const n = el.querySelector(".c-name");
      return (n ? n.textContent : "") > name;
    });
    if (next) parent.insertBefore(node, next);
    else parent.appendChild(node);
  }

  function revealCellIfNeeded(c, status) {
    // Opt-in only: keep viewport static unless "Roll screen" is enabled.
    if (!state.autoRoll) return;
    if (status !== "failed" || !c.node) return;
    try {
      c.node.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
    } catch { /* ignore */ }
  }

  function formatAge(ts) {
    if (!ts) return "—";
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    const clock = nowHHMMSS(ts);
    if (sec < 60) return `${clock} · ${sec}s ago`;
    if (sec < 3600) return `${clock} · ${Math.floor(sec / 60)}m ${sec % 60}s`;
    return `${clock} · ${Math.floor(sec / 3600)}h`;
  }

  /* ---------- event handling ---------- */
  function onEvent(ev) {
    const c = getComponent(ev.category, ev.name);
    c.lastTs = ev.ts || Date.now();
    c.heat = Math.min(1, c.heat + 0.5);
    if (ev.detail) c.lastDetail = ev.detail;
    if (ev.durationMs != null) c.durationMs = ev.durationMs;
    if (ev.startedAt) c.runStartedAt = ev.startedAt;

    switch (ev.status) {
      case "running":
        c.running++;
        c.status = "running";
        if (!c.runStartedAt) c.runStartedAt = ev.startedAt || ev.ts || Date.now();
        pushFeed(ev, "running");
        break;
      case "queued":
        if (c.status !== "running") c.status = "queued";
        c.statusUntil = (ev.ts || Date.now()) + STATUS_HOLD_MS;
        pushFeed(ev, "queued");
        break;
      case "success":
        c.running = Math.max(0, c.running - 1);
        c.exec++; c.success++;
        state.totals.success++;
        state.recent.push(ev.ts);
        noteLaneCompletion(ev.category, ev.ts);
        if (c.category === "callout" || (c.category === "integration" && /^OUT\b/i.test(c.name))) {
          state.calloutRecent.push(Date.now());
        }
        c.status = c.running > 0 ? "running" : "success";
        c.statusUntil = (ev.ts || Date.now()) + STATUS_HOLD_MS;
        if (c.running === 0) c.runStartedAt = 0;
        pushFeed(ev, "success");
        break;
      case "failed": {
        c.running = Math.max(0, c.running - 1);
        c.exec++; c.fail++;
        state.totals.failed++;
        state.recent.push(ev.ts);
        noteLaneCompletion(ev.category, ev.ts);
        c.failTimes.push(ev.ts || Date.now());
        if (c.category === "callout" || (c.category === "integration" && /^OUT\b/i.test(c.name))) {
          state.calloutRecent.push(Date.now());
        }
        c.status = "failed";
        c.statusUntil = (ev.ts || Date.now()) + FAIL_HOLD_MS;
        c.heat = 1;
        if (c.running === 0) c.runStartedAt = 0;
        pushFeed(ev, "failed");
        const fresh = ev.live !== false && Date.now() - (ev.ts || Date.now()) < 15000;
        if (fresh) {
          state.lastFailTs = ev.ts || Date.now();
          pushIncident(c, ev);
          flashFailure(ev);
          updateExecStrip();
        }
        break;
      }
    }
    revealCellIfNeeded(c, ev.status);
    updateCell(c);
    updateLaneHealth(c.category);
    if (ev.status === "success" || ev.status === "failed") updateExecStrip();
  }

  function noteLaneCompletion(category, ts) {
    const arr = state.recentByCat[category] || (state.recentByCat[category] = []);
    arr.push(ts || Date.now());
  }

  function updateCell(c) {
    if (!c.node) return;
    const now = Date.now();
    c.failTimes = (c.failTimes || []).filter((t) => now - t < DAY_MS);
    const fails15 = (c.failTimes || []).filter((t) => now - t < HOT_FAIL_WINDOW_MS).length;
    const fails24 = (c.failTimes || []).length;
    const runMs = c.running > 0 && c.runStartedAt ? now - c.runStartedAt : (c.durationMs || 0);
    const isLong = c.running > 0 && runMs >= LONG_RUN_MS;
    const isHot = fails15 >= HOT_FAIL_N;

    // Priority: LIVE (executing) > FAILED > PASSED > QUEUED > idle
    let visual = c.status || "idle";
    let badge = "IDLE";
    if (c.running > 0 || c.status === "running") {
      visual = "running";
      badge = isLong ? "LONG" : "LIVE";
    } else if (c.status === "failed") {
      visual = "failed";
      badge = isHot ? "HOT FAIL" : "FAILED";
    } else if (c.status === "success") {
      visual = "success";
      badge = "PASSED";
    } else if (c.status === "queued") {
      visual = "queued";
      badge = "QUEUED";
    } else if (c.fail > 0 && c.success === 0) {
      visual = "failed";
      badge = "FAILED";
    }

    // Integration direction hint on badge when idle/success/fail
    if (c.category === "integration") {
      if (/^OUT\b/i.test(c.name) && visual !== "running") {
        badge = (visual === "failed" ? "OUT·FAIL" : visual === "success" ? "OUT·OK" : "OUT");
      } else if (/^IN\b/i.test(c.name) && visual !== "running") {
        badge = (visual === "failed" ? "IN·FAIL" : visual === "success" ? "IN·OK" : "IN");
      }
    }

    let cls = `cell ${visual}`;
    if (isHot) cls += " hot-fail";
    if (isLong) cls += " long-run";
    if (c._cls !== cls) { c.node.className = cls; c._cls = cls; }
    const h = c.heat.toFixed(2);
    if (c._h !== h) { c.node.style.setProperty("--heat", h); c._h = h; }

    if (c.badgeNode && c._badge !== badge) {
      c.badgeNode.textContent = badge;
      c._badge = badge;
    }

    let label;
    if (visual === "running") {
      label = isLong ? `LIVE ${Math.round(runMs / 60000)}m` : (c.running > 1 ? `${c.running} LIVE` : "LIVE now");
    } else if (visual === "failed") label = `${c.fail || 1} failed`;
    else if (visual === "success") label = `${c.success || c.exec} passed`;
    else label = `${c.exec} runs`;
    if (c.countNode && c.countNode.textContent !== label) c.countNode.textContent = label;

    if (c.fails24Node) {
      const t24 = fails24 ? `24h:${fails24}` : "";
      if (c._f24 !== t24) { c.fails24Node.textContent = t24; c._f24 = t24; }
    }
    if (c.errNode) {
      const err = visual === "failed" ? (c.lastDetail || "") : "";
      if (c._err !== err) {
        c.errNode.textContent = err;
        c.errNode.title = err;
        c._err = err;
      }
    }
    if (c.timerNode) {
      const t = formatAge(c.lastTs);
      if (c._timer !== t) { c.timerNode.textContent = t; c._timer = t; }
    }
    c._dirty = false;
  }

  function pushIncident(c, ev) {
    const key = `${c.category}|${c.name}|${(ev.detail || "").slice(0, 80)}`;
    const existing = state.incidents.find((i) => i.key === key);
    if (existing) {
      existing.ts = ev.ts || Date.now();
      existing.count = (existing.count || 1) + 1;
    } else {
      state.incidents.unshift({
        key,
        category: c.category,
        name: c.name,
        detail: ev.detail || c.lastDetail || "",
        ts: ev.ts || Date.now(),
        count: 1,
        compKey: c.key,
      });
    }
    if (state.incidents.length > 20) state.incidents.length = 20;
    renderIncidents();
  }

  function renderIncidents() {
    const rail = el("incidentRail");
    const list = el("incidentList");
    const count = el("incidentCount");
    if (!rail || !list) return;
    if (!state.incidents.length) {
      rail.hidden = true;
      return;
    }
    rail.hidden = false;
    if (count) count.textContent = String(state.incidents.length);
    list.innerHTML = state.incidents
      .map(
        (i) => `
      <div class="incident-item" data-key="${escapeHtml(i.compKey || "")}">
        <span class="i-time">${nowHHMMSS(i.ts)}</span>
        <span class="i-body"><strong>${escapeHtml(i.name)}</strong>${
          i.detail ? " — " + escapeHtml(i.detail) : ""
        }${i.count > 1 ? ` (×${i.count})` : ""}</span>
        <span class="i-cat">${escapeHtml(i.category)}</span>
      </div>`
      )
      .join("");
    list.querySelectorAll(".incident-item").forEach((node) => {
      node.addEventListener("click", () => {
        const c = state.components.get(node.getAttribute("data-key"));
        if (c) {
          revealCellIfNeeded(c, "failed");
          showCellDetail(c);
        }
      });
    });
  }

  function showCellDetail(c) {
    const box = el("cellDetail");
    const title = el("cellDetailTitle");
    const body = el("cellDetailBody");
    if (!box || !title || !body) return;
    box.hidden = false;
    title.textContent = `${c.category} · ${c.name}`;
    const fails24 = (c.failTimes || []).filter((t) => Date.now() - t < DAY_MS).length;
    body.textContent = [
      `Status: ${c.status}`,
      `Running: ${c.running}`,
      `Passed: ${c.success}  Failed: ${c.fail}  (24h fails: ${fails24})`,
      `Last activity: ${c.lastTs ? new Date(c.lastTs).toISOString() : "—"}`,
      `Duration: ${c.durationMs ? Math.round(c.durationMs / 1000) + "s" : "—"}`,
      "",
      "Detail / error:",
      c.lastDetail || "(none)",
      "",
      c.category === "integration" && /^OUT\b/i.test(c.name)
        ? "Outbound target (host / named credential hint): " + c.name.replace(/^OUT\s*·\s*/i, "")
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  function updateLaneHealth(category) {
    const lane = state.lanes.get(category);
    if (!lane || !lane.health) return;
    const now = Date.now();
    let running = 0, fails = 0, ok = 0, lastTs = 0;
    state.components.forEach((c) => {
      if (c.category !== category) return;
      running += c.running;
      fails += c.status === "failed" ? 1 : 0;
      ok += c.status === "success" ? 1 : 0;
      if (c.lastTs > lastTs) lastTs = c.lastTs;
    });
    let health = "ok";
    let laneCls = "lane-ok";
    if (fails > 0) { health = "bad"; laneCls = "lane-bad"; }
    else if (running > 0) { health = "live"; laneCls = "lane-live"; }
    else if (CAT_META[category]?.tier === "core" && lastTs && now - lastTs > QUIET_MS) {
      health = "quiet";
      laneCls = "lane-quiet";
    } else if (!lastTs && state.mode === "live" && CAT_META[category]?.tier === "core") {
      // still waiting for first signal after connect — quiet only after QUIET_MS from page
      health = "ok";
      laneCls = "";
    }
    lane.health.className = "lane-health " + health;
    lane.health.title =
      health === "bad" ? "Failures in this lane" :
      health === "live" ? "Executing now" :
      health === "quiet" ? "No activity recently (quiet ≠ healthy)" :
      "OK";
    const base = CAT_META[category]?.tier === "core" ? "lane core-lane" : "lane extended-lane";
    const collapsed = lane.root.classList.contains("collapsed") ? " collapsed" : "";
    lane.root.className = `${base}${collapsed}${laneCls ? " " + laneCls : ""}`;
  }

  function updateFlexMeter() {
    const fill = el("flexMeterFill");
    const val = el("flexMeterVal");
    if (!fill || !val) return;
    const holding = state.flexQueue?.holding || 0;
    const pct = Math.min(100, (holding / Math.max(FLEX_HOT, 1)) * 100);
    fill.style.width = pct + "%";
    fill.className = "flex-meter-fill" + (holding >= FLEX_HOT ? " hot" : holding >= FLEX_WARM ? " warm" : "");
    val.textContent = `${holding} holding · ${state.flexQueue?.processing || 0} active`;
  }

  function exportIncidentsCsv() {
    const rows = [["ts", "category", "name", "status", "detail", "success", "fail", "fails24h"]];
    state.components.forEach((c) => {
      const fails24 = (c.failTimes || []).filter((t) => Date.now() - t < DAY_MS).length;
      if (c.exec || c.fail || c.success || c.running) {
        rows.push([
          c.lastTs ? new Date(c.lastTs).toISOString() : "",
          c.category,
          c.name,
          c.status,
          (c.lastDetail || "").replace(/"/g, '""'),
          c.success,
          c.fail,
          fails24,
        ]);
      }
    });
    state.incidents.forEach((i) => {
      rows.push([
        new Date(i.ts).toISOString(),
        i.category,
        i.name,
        "incident",
        (i.detail || "").replace(/"/g, '""'),
        "",
        i.count || 1,
        "",
      ]);
    });
    const csv = rows.map((r) => r.map((x) => `"${x}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `org-live-audit-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function pushFeed(ev, cls) {
    const ts = ev.ts || Date.now();
    const sig = `${ev.category}|${ev.name}|${cls}|${String(ev.detail || "").slice(0, 48)}`;
    // Deduplicate chatter: same LIVE/QUEUED line within 3s doesn't spam the audit.
    if ((cls === "running" || cls === "queued") &&
        sig === state._feedDedup &&
        state.feed[0] &&
        ts - (state.feed[0].ts || 0) < 3000) {
      return;
    }
    state._feedDedup = sig;
    state.feed.unshift({
      ts,
      category: ev.category || "system",
      name: ev.name || "",
      detail: ev.detail || "",
      status: ev.status || cls,
      cls,
    });
    if (state.feed.length > MAX_FEED) state.feed.length = MAX_FEED;
    renderFeed();
  }

  let feedDirty = false;
  function renderFeed() { feedDirty = true; }
  function flushFeed() {
    if (!feedDirty) return;
    feedDirty = false;
    const ul = el("feed");
    if (!ul) return;
    try {
      const prevScroll = ul.scrollTop;
      if (!state.feed.length) {
        ul.innerHTML = `<li class="feed-empty">No audit entries yet — activity will appear here as jobs start and finish.</li>`;
      } else {
        ul.innerHTML = state.feed
          .map((f) => {
            const st = FEED_STATUS_LABEL[f.cls] || String(f.cls || f.status || "").toUpperCase() || "EVENT";
            return `
        <li class="${escapeHtml(f.cls || "")}">
          <div class="audit-row">
            <span class="f-time">${nowHHMMSS(f.ts || Date.now())}</span>
            <span class="f-status ${escapeHtml(f.cls || "")}">${escapeHtml(st)}</span>
          </div>
          <div class="audit-main">
            <span class="f-cat">${escapeHtml(f.category || "")}</span>
            <span class="f-name">${escapeHtml(f.name || "")}</span>
          </div>
          ${f.detail ? `<div class="f-detail">${escapeHtml(f.detail)}</div>` : ""}
        </li>`;
          })
          .join("");
      }
      const fc = el("feedCount");
      if (fc) fc.textContent = String(state.feed.length);
      if (state.autoRoll) ul.scrollTop = 0;
      else ul.scrollTop = prevScroll;
    } catch (err) {
      console.warn("audit feed render failed", err);
    }
  }

  function flashFailure(ev) {
    // Dedupe: only toast/sound once per category+name+detail signature.
    const sig = `${ev.category}|${ev.name}|${(ev.detail || "").slice(0, 80)}`;
    if (state.alertedKeys.has(sig)) return;
    state.alertedKeys.add(sig);
    // Allow re-alert after 2 minutes for the same signature.
    setTimeout(() => state.alertedKeys.delete(sig), 120000);

    const banner = el("alertBanner");
    if (banner) {
      el("alertText").textContent = `${ev.category.toUpperCase()} failure — ${ev.name}${ev.detail ? " · " + ev.detail : ""}`;
      banner.hidden = false;
    }
    ["kFailed"].forEach((id) => {
      const node = el(id);
      if (!node) return;
      const k = node.closest(".kpi");
      if (!k) return;
      k.classList.remove("flash-bad"); void k.offsetWidth; k.classList.add("flash-bad");
    });
    if (state.sound) beep();
  }

  /* ---------- KPIs + render loop (throttled, dirty-checked) ---------- */
  const laneStats = {}; // cat -> { run, ok, bad }
  function tickRender() {
    const now = Date.now();
    let executing = 0, callouts = 0;
    for (const k in laneStats) delete laneStats[k];

    state.components.forEach((c) => {
      // Decay heat (only mark dirty when it visibly changes).
      if (c.heat > 0) {
        c.heat *= HEAT_DECAY;
        if (c.heat < 0.01) c.heat = 0;
        c._dirty = true;
      }
      // Expire transient status back toward idle/running.
      if ((c.status === "success" || c.status === "queued" || c.status === "failed") &&
          c.statusUntil && now > c.statusUntil) {
        c.status = c.running > 0 ? "running" : "idle";
        c._dirty = true;
      }
      if (c.running > 0 && c.status === "idle") { c.status = "running"; c._dirty = true; }

      if (c.running > 0 && c.runStartedAt && now - c.runStartedAt >= LONG_RUN_MS) {
        c._dirty = true; // flip LIVE → LONG badge
      }

      if (c.status === "running") {
        executing += c.running || 1;
        if (c.category === "callout" || (c.category === "integration" && /^OUT\b/i.test(c.name))) {
          callouts += c.running || 1;
        }
      }

      const ls = laneStats[c.category] || (laneStats[c.category] = { run: 0, ok: 0, bad: 0 });
      ls.run += c.running; ls.ok += c.success; ls.bad += c.fail;

      if (c._dirty) updateCell(c); // touch DOM only when needed
      // Keep per-slot timers ticking even when status is idle.
      else if (c.timerNode && c.lastTs) {
        const t = formatAge(c.lastTs);
        if (c._timer !== t) { c.timerNode.textContent = t; c._timer = t; }
      }
    });

    // lane stats + health lights
    const cutoff60 = now - 60000;
    state.lanes.forEach((lane, cat) => {
      const s = laneStats[cat] || { run: 0, ok: 0, bad: 0 };
      setNode(lane.run, s.run);
      setNode(lane.ok, s.ok);
      setNode(lane.bad, s.bad);
      const recent = state.recentByCat[cat] || [];
      state.recentByCat[cat] = recent.filter((t) => t >= cutoff60);
      if (lane.tpm) setNode(lane.tpm, state.recentByCat[cat].length);
      updateLaneHealth(cat);
    });
    updateFlexMeter();

    // rolling throughput (last 60s)
    const cutoff = now - 60000;
    state.recent = state.recent.filter((t) => t >= cutoff);

    // Callouts observed in the last 60s. Live callouts are parsed from Apex
    // logs *after* they finish (never "running"), so a pure "active" count is
    // always 0 against a real org — count recent completions too so the KPI
    // reflects real callout activity in both live and simulation modes.
    state.calloutRecent = state.calloutRecent.filter((t) => t >= now - CALLOUT_WINDOW_MS);

    const total = state.totals.success + state.totals.failed;
    const rate = total ? Math.round((state.totals.success / total) * 100) : 100;

    setText("kExecuting", executing);
    setText("kSuccess", state.totals.success);
    setText("kFailed", state.totals.failed);
    setText("kRate", rate + "%");
    setText("kCallouts", callouts + state.calloutRecent.length);
    setText("kTpm", state.recent.length);

    if (now - state.lastFailTs > 4000) {
      const banner = el("alertBanner");
      if (banner) banner.hidden = true;
    }

    try { flushFeed(); } catch { /* keep render loop alive */ }
  }

  function setText(id, v) { const n = el(id); if (n && n.textContent != v) n.textContent = v; }
  function setNode(n, v) { if (n && n.textContent != v) n.textContent = v; }

  /* ---------- limits ---------- */
  function onKpi(msg) {
    if (msg.flexQueue) state.flexQueue = msg.flexQueue;
    if (!msg.limits) {
      updateExecStrip();
      return;
    }
    state.limits = msg.limits;
    state.limitsTs = msg.ts || Date.now();
    const bar = el("limitsBar");
    const rows = Object.entries(msg.limits)
      .filter(([, v]) => v && v.max)
      .map(([k, v]) => {
        const pct = Math.min(100, Math.round((v.used / v.max) * 100));
        return `
          <div class="limit">
            <div class="limit-top"><span>${prettyLimit(k)}</span><span>${fmt(v.used)}/${fmt(v.max)} · ${pct}%</span></div>
            <div class="limit-track"><div class="limit-fill ${pct > 75 ? "high" : ""}" style="width:${pct}%"></div></div>
          </div>`;
      });
    bar.innerHTML = rows.join("");
    updateLimitsAsOf();
    updateExecStrip();
    updateFlexMeter();
  }

  const prettyLimit = (k) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/Daily /, "");
  const fmt = (n) => Number(n).toLocaleString();

  // "as of HH:MM:SS · updated Ns ago" — makes clear when these numbers were
  // last measured (the server stamps every KPI heartbeat with `ts`).
  function updateLimitsAsOf() {
    const n = el("limitsAsOf");
    if (!n) return;
    if (!state.limitsTs) {
      n.textContent = state.mode === "live" ? "awaiting org limits…" : "awaiting data…";
      return;
    }
    const secs = Math.max(0, Math.round((Date.now() - state.limitsTs) / 1000));
    const ago = secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ${secs % 60}s ago`;
    n.textContent = `as of ${nowHHMMSS(state.limitsTs)} · updated ${ago}`;
  }

  /* ---------- reliability (CTO) + throughput helpers ---------- */
  function sampleTrend() {
    // executions completed in the trailing 60s == executions/min right now.
    state.trend.push(state.recent.length);
    if (state.trend.length > TREND_MAX) state.trend.shift();

    // CTO reliability: per-second pass/fail deltas → stacked pulse over ~5 min.
    const okNow = state.totals.success;
    const badNow = state.totals.failed;
    const okDelta = Math.max(0, okNow - (state._relMark.ok || 0));
    const badDelta = Math.max(0, badNow - (state._relMark.bad || 0));
    state._relMark = { ok: okNow, bad: badNow };
    state.relTrend.push({ ok: okDelta, bad: badDelta });
    if (state.relTrend.length > REL_TREND_MAX) state.relTrend.shift();
    drawReliability();

    // Org pressure score 0–100 from limits + flex + failure share + load.
    const pressure = computeOrgPressure();
    state.pressureTrend.push(pressure);
    if (state.pressureTrend.length > LANE_TREND_MAX) state.pressureTrend.shift();
    drawPressure(pressure);

    // Per-lane transparent throughput (same 60s window → /min).
    const cutoff = Date.now() - 60000;
    state.lanes.forEach((lane, cat) => {
      const recent = (state.recentByCat[cat] || []).filter((t) => t >= cutoff);
      state.recentByCat[cat] = recent;
      const series = state.laneTrend[cat] || (state.laneTrend[cat] = []);
      series.push(recent.length);
      if (series.length > LANE_TREND_MAX) series.shift();
      drawLaneSpark(lane, series);
    });
  }

  function computeOrgPressure() {
    let limitPct = 0;
    let n = 0;
    Object.values(state.limits || {}).forEach((v) => {
      if (v && v.max) {
        limitPct += Math.min(100, (v.used / v.max) * 100);
        n++;
      }
    });
    const avgLimit = n ? limitPct / n : 0;
    const holding = state.flexQueue?.holding || 0;
    const flexPct = Math.min(100, holding * 2); // 50 holding ≈ 100
    const total = state.totals.success + state.totals.failed;
    const failPct = total ? (state.totals.failed / total) * 100 : 0;
    const loadPct = Math.min(100, (state.recent.length / 40) * 100);
    // Weighted blend for a single "pressure" dial.
    return Math.round(
      avgLimit * 0.45 + flexPct * 0.2 + failPct * 0.25 + loadPct * 0.1
    );
  }

  function drawPressure(current) {
    const cv = el("pressureCanvas");
    const valEl = el("pressureVal");
    const hint = el("pressureHint");
    if (valEl) {
      valEl.textContent = `${current}%`;
      valEl.className = "pressure-val" + (current >= 75 ? " hot" : current >= 45 ? " warm" : "");
    }
    if (hint) {
      const hold = state.flexQueue?.holding || 0;
      const fail = state.totals.failed || 0;
      hint.textContent = `flex hold ${hold} · fails ${fail} · exec/min ${state.recent.length}`;
    }
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 300;
    const h = 64;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = w + "px";
      cv.style.height = h + "px";
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const data = state.pressureTrend;
    const pad = 4;
    if (data.length < 2) {
      ctx.fillStyle = "rgba(159,176,204,0.5)";
      ctx.font = "11px 'Segoe UI', sans-serif";
      ctx.fillText("collecting pressure…", 8, h / 2 + 4);
      return;
    }
    const peak = Math.max(20, ...data);
    const dx = (w - pad * 2) / (LANE_TREND_MAX - 1);
    const n = data.length;
    const xOf = (i) => w - pad - (n - 1 - i) * dx;
    const yOf = (v) => h - pad - (v / peak) * (h - pad * 2);
    const hot = current >= 75;
    const grad = ctx.createLinearGradient(0, pad, 0, h - pad);
    grad.addColorStop(0, hot ? "rgba(255,77,94,0.45)" : "rgba(255,176,32,0.35)");
    grad.addColorStop(1, "rgba(77,163,255,0.04)");
    ctx.beginPath();
    ctx.moveTo(xOf(0), h - pad);
    data.forEach((v, i) => ctx.lineTo(xOf(i), yOf(v)));
    ctx.lineTo(xOf(n - 1), h - pad);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    data.forEach((v, i) => (i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v))));
    ctx.strokeStyle = hot ? "#ff4d5e" : "#ffb020";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawLaneSpark(lane, data) {
    const cv = lane && lane.spark;
    const wrap = lane && lane.sparkWrap;
    if (!cv || !wrap) return;
    const ctx = cv.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth || cv.clientWidth;
    const h = 52;
    if (!w) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = w + "px";
      cv.style.height = h + "px";
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!data || data.length < 2) {
      ctx.fillStyle = "rgba(159,176,204,0.45)";
      ctx.font = "11px 'Segoe UI', sans-serif";
      ctx.fillText("collecting throughput…", 8, h / 2 + 4);
      return;
    }

    const pad = 6;
    const peak = Math.max(3, ...data);
    const dx = (w - pad * 2) / (LANE_TREND_MAX - 1);
    const n = data.length;
    const xOf = (i) => w - pad - (n - 1 - i) * dx;
    const yOf = (v) => h - pad - (v / peak) * (h - pad * 2);

    // subtle grid
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    for (let g = 1; g <= 2; g++) {
      const y = pad + ((h - pad * 2) * g) / 3;
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(w - pad, y);
      ctx.stroke();
    }

    const grad = ctx.createLinearGradient(0, pad, 0, h - pad);
    grad.addColorStop(0, "rgba(77,163,255,0.45)");
    grad.addColorStop(1, "rgba(77,163,255,0.04)");
    ctx.beginPath();
    ctx.moveTo(xOf(0), h - pad);
    data.forEach((v, i) => ctx.lineTo(xOf(i), yOf(v)));
    ctx.lineTo(xOf(n - 1), h - pad);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    data.forEach((v, i) => (i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v))));
    ctx.strokeStyle = "#7dc4ff";
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke();

    const last = data[data.length - 1];
    ctx.beginPath();
    ctx.arc(xOf(n - 1), yOf(last), 3.5, 0, Math.PI * 2);
    ctx.fillStyle = "#e6ecf7";
    ctx.fill();
    ctx.fillStyle = "rgba(230,236,247,0.9)";
    ctx.font = "700 11px 'Cascadia Code', Consolas, monospace";
    ctx.fillText(`${last}/min`, pad + 2, pad + 11);
  }

  function drawReliability() {
    const cv = el("reliabilityCanvas");
    const rateEl = el("reliabilityRate");
    const subEl = el("reliabilitySub");
    const hintEl = el("reliabilityHint");
    const data = state.relTrend || [];
    let okSum = 0;
    let badSum = 0;
    for (const b of data) {
      okSum += b.ok || 0;
      badSum += b.bad || 0;
    }
    const total = okSum + badSum;
    const rate = total ? Math.round((okSum / total) * 100) : 100;
    if (rateEl) {
      rateEl.textContent = total ? `${rate}%` : "—";
      rateEl.className =
        "reliability-rate" + (rate < 90 ? " hot" : rate < 97 ? " warm" : "");
    }
    if (subEl) {
      const mins = Math.max(1, Math.round(data.length / 60)) || 1;
      subEl.textContent = `pass ${okSum} · fail ${badSum} · ~${mins} min window`;
    }
    if (hintEl) {
      hintEl.textContent =
        rate >= 97
          ? "Healthy — failures within tolerance"
          : rate >= 90
            ? "Elevated failure share — investigate top risks"
            : "Unhealthy — failures dominating the window";
    }
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || cv.offsetWidth || 320;
    const h = cv.clientHeight || 88;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pad = 6;
    if (data.length < 2) {
      ctx.fillStyle = "rgba(159,176,204,0.55)";
      ctx.font = "11px 'Segoe UI', sans-serif";
      ctx.fillText("collecting reliability pulse…", pad + 2, h / 2);
      return;
    }

    // Soft grid
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    for (let g = 1; g <= 3; g++) {
      const y = pad + ((h - pad * 2) * g) / 4;
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(w - pad, y);
      ctx.stroke();
    }

    const peak = Math.max(2, ...data.map((b) => (b.ok || 0) + (b.bad || 0)));
    const n = data.length;
    const dx = (w - pad * 2) / Math.max(1, REL_TREND_MAX - 1);
    const xOf = (i) => w - pad - (n - 1 - i) * dx;
    const yOf = (v) => h - pad - (v / peak) * (h - pad * 2);

    // Stacked areas: failed (top of stack visually as red band) then passed.
    // Draw fail first (bottom), then ok on top of total — classic SRE reliability pulse.
    ctx.beginPath();
    ctx.moveTo(xOf(0), h - pad);
    data.forEach((b, i) => ctx.lineTo(xOf(i), yOf(b.bad || 0)));
    ctx.lineTo(xOf(n - 1), h - pad);
    ctx.closePath();
    ctx.fillStyle = "rgba(255,77,94,0.55)";
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(data[0].bad || 0));
    data.forEach((b, i) => ctx.lineTo(xOf(i), yOf((b.ok || 0) + (b.bad || 0))));
    for (let i = n - 1; i >= 0; i--) {
      ctx.lineTo(xOf(i), yOf(data[i].bad || 0));
    }
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, pad, 0, h - pad);
    grad.addColorStop(0, "rgba(47,209,122,0.5)");
    grad.addColorStop(1, "rgba(47,209,122,0.08)");
    ctx.fillStyle = grad;
    ctx.fill();

    // Outline total volume
    ctx.beginPath();
    data.forEach((b, i) => {
      const y = yOf((b.ok || 0) + (b.bad || 0));
      i ? ctx.lineTo(xOf(i), y) : ctx.moveTo(xOf(i), y);
    });
    ctx.strokeStyle = rate < 90 ? "#ff4d5e" : "#2fd17a";
    ctx.lineWidth = 1.75;
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  function drawTrend() {
    // Kept as no-op alias — reliability chart is the executive surface now.
    drawReliability();
  }

  /* ---------- connection ---------- */
  let connectWatchdog = null;
  function connect(mode) {
    disconnect();
    state.mode = mode;
    resetView();
    // Show core + extended lane rows immediately so Refresh never looks "empty".
    ensureAllLanes();
    scrollBoardToCore();
    setDot("warn");
    el("orgLabel").textContent = mode === "live" ? "Connecting to org (CLI)…" : "Starting simulation…";
    const banner = el("alertBanner");
    if (banner) banner.hidden = true;
    state.lastFailTs = 0;

    let streamUrl = apiUrl(`/api/monitor/stream?mode=${mode}`);
    if (mode === "live" && state.org) streamUrl += `&org=${encodeURIComponent(state.org)}`;
    const es = new EventSource(streamUrl);
    state.es = es;

    if (connectWatchdog) clearTimeout(connectWatchdog);
    connectWatchdog = setTimeout(() => {
      if (!state.es) return;
      const label = el("orgLabel")?.textContent || "";
      if (/connecting|CLI/i.test(label)) {
        el("orgLabel").textContent = "Still connecting… CLI can take 30–60s on first Live open";
        showPlaceholder("Waiting on Salesforce CLI (sf org display). Simulation works offline if Live is slow.");
      }
    }, 12000);

    es.onopen = () => {
      if (mode === "sim") setDot("warn");
    };
    es.onmessage = (e) => {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      // Always process refresh ACKs so spinners clear even while paused.
      if (msg.type === "laneRefresh") {
        onLaneRefresh(msg);
        return;
      }
      if (state.paused) return;
      if (msg.type === "event") onEvent(msg);
      else if (msg.type === "kpi") onKpi(msg);
      else if (msg.type === "hello") {
        if (connectWatchdog) { clearTimeout(connectWatchdog); connectWatchdog = null; }
        el("orgLabel").textContent = msg.org?.label || (mode === "sim" ? "Simulation" : "Live Org");
        setDot(mode === "live" ? "live" : "sim");
        clearPlaceholder();
        if (msg.coverage) onCoverage({ coverage: msg.coverage });
        ensureAllLanes();
        scrollBoardToCore();
        updateExecStrip();
        notifyParent(
          mode === "live"
            ? `Live stream · ${msg.org?.label || state.org || "org"}`
            : "Simulation stream running",
          "ok"
        );
      } else if (msg.type === "coverage") {
        onCoverage(msg);
      } else if (msg.type === "status") {
        el("orgLabel").textContent = msg.message || "connecting…";
        showPlaceholder(msg.message || "Connecting…");
        notifyParent(msg.message || "Connecting…", "info");
      } else if (msg.type === "error" || msg.type === "warn") {
        pushSystemFeed(msg.message, msg.type === "error" ? "failed" : "queued");
        notifyParent(msg.message, msg.type === "error" ? "error" : "info");
        if (msg.type === "error") {
          el("orgLabel").textContent = "⚠ " + msg.message;
          showPlaceholder("⚠ " + msg.message);
        }
      } else if (msg.type === "fatal") {
        setDot("dead");
        notifyParent("Heat Map stream closed", "error");
        if (connectWatchdog) { clearTimeout(connectWatchdog); connectWatchdog = null; }
      }
    };
    es.onerror = () => {
      setDot("dead");
      const label = el("orgLabel");
      if (label && /connecting|CLI|simulation/i.test(label.textContent || "")) {
        label.textContent = "Stream interrupted — click Refresh or switch Simulation ↔ Live";
      }
    };
  }

  function disconnect() {
    if (connectWatchdog) { clearTimeout(connectWatchdog); connectWatchdog = null; }
    if (state.es) { state.es.close(); state.es = null; }
  }

  function resetView() {
    state.components.clear();
    state.lanes.clear();
    state.feed = [];
    state.totals = { success: 0, failed: 0 };
    state.recent = [];
    state.recentByCat = {};
    state.calloutRecent = [];
    state.lastFailTs = 0;
    state.limits = null;
    state.limitsTs = 0;
    state.trend = [];
    state.relTrend = [];
    state._relMark = { ok: 0, bad: 0 };
    state._feedDedup = "";
    state.laneTrend = {};
    state.coverage = null;
    state.flexQueue = { holding: 0, processing: 0 };
    state.pressureTrend = [];
    state.incidents = [];
    state.alertedKeys = new Set();
    const core = el("lanesCore");
    const ext = el("lanesExt");
    if (core) core.innerHTML = "";
    if (ext) ext.innerHTML = "";
    // Remove connecting placeholder if any
    const board = el("lanes");
    if (board) {
      board.querySelectorAll(".board-empty").forEach((n) => n.remove());
    }
    feedDirty = true;
    flushFeed();
    el("limitsBar").innerHTML = "";
    el("alertBanner").hidden = true;
    const rail = el("incidentRail");
    if (rail) rail.hidden = true;
    const detail = el("cellDetail");
    if (detail) detail.hidden = true;
    const rateEl = el("reliabilityRate");
    if (rateEl) {
      rateEl.textContent = "—";
      rateEl.className = "reliability-rate";
    }
    renderIncidents();
    updateFlexMeter();
    updateLimitsAsOf();
    drawReliability();
    drawPressure(0);
    updateExecStrip();
    showPlaceholder(state.mode === "live" ? "Connecting to org…" : "Starting simulation…");
  }

  function showPlaceholder(text) {
    // Never cover Future/Queueable/etc once lanes exist (status msgs used to prepend a spinner).
    if (state.lanes.size > 0) return;
    const board = el("lanes");
    if (!board) return;
    board.querySelectorAll(".board-empty").forEach((n) => n.remove());
    const empty = document.createElement("div");
    empty.className = "board-empty";
    empty.innerHTML = `<div class="board-empty-spin"></div><div class="board-empty-txt">${escapeHtml(text)}</div>`;
    board.prepend(empty);
  }
  function clearPlaceholder() {
    const board = el("lanes");
    if (!board) return;
    board.querySelectorAll(".board-empty").forEach((n) => n.remove());
  }

  function scrollBoardToCore() {
    const board = el("lanes");
    if (board) board.scrollTop = 0;
    const shell = el("appShell");
    if (shell) shell.scrollTop = 0;
  }

  function pushSystemFeed(text, cls) {
    state.feed.unshift({ ts: Date.now(), category: "system", name: text, detail: "", cls });
    if (state.feed.length > MAX_FEED) state.feed.length = MAX_FEED;
    renderFeed();
  }

  function setDot(kind) {
    const d = el("connDot");
    d.className = "pulse-dot" + (kind === "live" ? " live" : kind === "dead" ? " dead" : "");
  }

  /* ---------- sound ---------- */
  let audioCtx = null;
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "square"; o.frequency.value = 660;
      g.gain.value = 0.05;
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.frequency.exponentialRampToValueAtTime(330, audioCtx.currentTime + 0.15);
      o.stop(audioCtx.currentTime + 0.16);
    } catch {}
  }

  /* ---------- utils ---------- */
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  /* ---------- connected orgs ---------- */
  async function loadOrgs() {
    const picker = document.querySelector(".org-picker");
    picker.classList.add("loading");
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => ac?.abort(), 20000);
    try {
      const res = await fetch(apiUrl("/api/message"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "listOrgs", requestId: "monitor-orgs" }),
        signal: ac?.signal,
      });
      const json = await res.json();
      const orgs = json?.data?.orgs || [];
      const current =
        orgs.find((o) => o.isDefault)?.alias ||
        orgs.find((o) => o.isDefault)?.username ||
        "";
      const sel = el("orgSelect");
      const prev = state.org;
      sel.innerHTML = `<option value="">Default org${current ? ` (${current})` : ""}</option>`;
      let stillExists = false;
      for (const o of orgs) {
        const opt = document.createElement("option");
        opt.value = o.alias || o.username;
        opt.textContent = `${o.alias || o.username}${o.isSandbox ? " · sandbox" : ""}${o.isDefault ? " ★" : ""}`;
        if (opt.value === prev) stillExists = true;
        sel.appendChild(opt);
      }
      // Keep the user's current selection if that org is still authenticated.
      if (stillExists) sel.value = prev;
      else if (prev && ![...sel.options].some((o) => o.value === prev)) {
        const opt = document.createElement("option");
        opt.value = prev;
        opt.textContent = `${prev} (from settings)`;
        sel.appendChild(opt);
        sel.value = prev;
      } else {
        sel.value = "";
        if (!state.org && current) {
          /* keep empty = CLI default */
        }
      }
      state.org = sel.value;
    } catch {
      /* orgs unavailable (CLI slow/missing) — keep preferred/default option */
      pushSystemFeed("Org list slow or unavailable — you can still use Simulation or pick an alias manually", "queued");
    } finally {
      clearTimeout(timer);
      picker.classList.remove("loading");
    }
  }

  /* ---------- wire UI ---------- */
  function loadZoom() {
    try {
      const saved = localStorage.getItem(ZOOM_KEY);
      const n = saved ? parseInt(saved, 10) : ZOOM_DEFAULT;
      if (!Number.isFinite(n)) return ZOOM_DEFAULT;
      // Old builds allowed ~50–70% zoom which made lane text unreadable in IDE.
      if (n < ZOOM_MIN) return ZOOM_DEFAULT;
      return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
    } catch {
      return ZOOM_DEFAULT;
    }
  }

  function applyZoom() {
    const z = state.zoom || ZOOM_DEFAULT;
    const shell = el("appShell") || document.body;
    // CSS zoom (not transform:scale) — readable text in Electron/Cursor webviews.
    if (shell && shell.id === "appShell") {
      shell.style.setProperty("--monitor-zoom", String(z / 100));
      shell.style.zoom = ""; // rely on CSS var
    } else {
      document.body.style.zoom = String(z / 100);
    }
    try { localStorage.setItem(ZOOM_KEY, String(z)); } catch { /* ignore */ }
    const label = el("zoomLevel");
    const out = el("zoomOut");
    const inn = el("zoomIn");
    if (label) label.textContent = `${z}%`;
    if (out) out.disabled = z <= ZOOM_MIN;
    if (inn) inn.disabled = z >= ZOOM_MAX;
    requestAnimationFrame(() => {
      drawReliability();
      drawPressure(state.pressureTrend[state.pressureTrend.length - 1] || 0);
      state.lanes.forEach((lane, cat) => {
        drawLaneSpark(lane, state.laneTrend[cat] || []);
      });
    });
  }

  function setZoom(next) {
    state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    applyZoom();
  }

  function loadSummaryCollapsed() {
    try {
      return localStorage.getItem(SUMMARY_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  }

  function applySummaryCollapsed(collapsed) {
    const panel = el("summaryPanel");
    const btn = el("btnCollapseSummary");
    const hint = el("summaryCollapsedHint");
    if (!panel || !btn) return;
    panel.classList.toggle("collapsed", !!collapsed);
    btn.textContent = collapsed ? "▶" : "▼";
    btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    btn.title = collapsed ? "Expand summary metrics" : "Collapse summary metrics";
    if (hint) hint.hidden = !collapsed;
  }

  function setSummaryCollapsed(next) {
    const collapsed = !!next;
    try {
      localStorage.setItem(SUMMARY_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
    applySummaryCollapsed(collapsed);
  }

  function initSummaryCollapse() {
    applySummaryCollapsed(loadSummaryCollapsed());
    const btn = el("btnCollapseSummary");
    const hint = el("summaryCollapsedHint");
    if (btn) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        setSummaryCollapsed(!el("summaryPanel")?.classList.contains("collapsed"));
      });
    }
    if (hint) {
      hint.addEventListener("click", () => setSummaryCollapsed(false));
    }
  }

  function initUI() {
    state.zoom = loadZoom();
    applyZoom();
    el("zoomOut")?.addEventListener("click", () => setZoom(state.zoom - ZOOM_STEP));
    el("zoomIn")?.addEventListener("click", () => setZoom(state.zoom + ZOOM_STEP));
    initSummaryCollapse();
    // Ctrl/Cmd + / - and Ctrl/Cmd + 0 reset
    window.addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key === "=" || e.key === "+") { e.preventDefault(); setZoom(state.zoom + ZOOM_STEP); }
      else if (e.key === "-") { e.preventDefault(); setZoom(state.zoom - ZOOM_STEP); }
      else if (e.key === "0") { e.preventDefault(); setZoom(ZOOM_DEFAULT); }
    });
    const ideSwitch = el("ideSwitch");
    const ideSelect = el("ideToolSelect");
    if (IN_IDE && ideSwitch && ideSelect && vscodeApi) {
      ideSwitch.hidden = false;
      ideSelect.addEventListener("change", () => {
        const tab = ideSelect.value;
        if (!tab) return;
        vscodeApi.postMessage({ type: "openInspector", tab });
        ideSelect.value = "";
      });
    }
    el("btnSim").addEventListener("click", () => switchMode("sim"));
    el("btnLive").addEventListener("click", () => switchMode("live"));
    el("orgSelect").addEventListener("change", (e) => {
      state.org = e.target.value || "";
      // Choosing an org implies you want to watch a real org → go Live.
      el("btnSim").classList.remove("active");
      el("btnLive").classList.add("active");
      connect("live");
    });
    el("btnPause").addEventListener("click", () => {
      state.paused = !state.paused;
      el("btnPause").classList.toggle("on", state.paused);
      el("btnPause").textContent = state.paused ? "▶ Resume" : "⏸ Pause";
    });
    el("btnSound").addEventListener("click", () => {
      state.sound = !state.sound;
      el("btnSound").classList.toggle("on", state.sound);
      el("btnSound").textContent = state.sound ? "🔔 Alerts" : "🔕 Alerts";
      if (state.sound) beep();
    });
    const btnRoll = el("btnAutoRoll");
    if (btnRoll) {
      btnRoll.addEventListener("click", () => {
        state.autoRoll = !state.autoRoll;
        btnRoll.classList.toggle("on", state.autoRoll);
        btnRoll.textContent = state.autoRoll ? "Roll screen: On" : "Roll screen: Off";
      });
    }
    const btnExport = el("btnExportCsv");
    if (btnExport) btnExport.addEventListener("click", exportIncidentsCsv);
    const btnClear = el("btnClearIncidents");
    if (btnClear) {
      btnClear.addEventListener("click", () => {
        state.incidents = [];
        renderIncidents();
        const banner = el("alertBanner");
        if (banner) banner.hidden = true;
      });
    }
    const btnCloseDetail = el("btnCloseDetail");
    if (btnCloseDetail) {
      btnCloseDetail.addEventListener("click", () => {
        const d = el("cellDetail");
        if (d) d.hidden = true;
      });
    }
    el("btnRefresh").addEventListener("click", async () => {
      const btn = el("btnRefresh");
      if (btn.disabled) return;   // already refreshing
      btn.disabled = true;
      btn.classList.add("spinning");
      el("btnRefreshLabel").textContent = "Refreshing…";
      state.paused = false;
      el("btnPause").classList.remove("on");
      el("btnPause").textContent = "⏸ Pause";
      // Reconnect immediately — don't block on slow org list.
      connect(state.mode);
      try {
        await loadOrgs();
      } finally {
        btn.classList.remove("spinning");
        btn.disabled = false;
        el("btnRefreshLabel").textContent = "Refresh";
      }
    });
    setInterval(() => {
      el("clock").textContent = new Date().toTimeString().slice(0, 8);
      sampleTrend();
      updateLimitsAsOf();
    }, 1000);
    el("clock").textContent = new Date().toTimeString().slice(0, 8);
    window.addEventListener("resize", () => {
      drawReliability();
      drawPressure(state.pressureTrend[state.pressureTrend.length - 1] || 0);
    });
  }

  function switchMode(mode) {
    if (mode === state.mode && state.es) return;
    el("btnSim").classList.toggle("active", mode === "sim");
    el("btnLive").classList.toggle("active", mode === "live");
    notifyParent(mode === "live" ? "Switching to Live Org…" : "Switching to Simulation…");
    connect(mode);
  }

  initUI();
  loadOrgs();
  connect("sim");
  setInterval(tickRender, RENDER_MS);
})();
