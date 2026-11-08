(/* SFDX Inspector webview */ () => {
  const isLocal =
    typeof acquireVsCodeApi !== "function" ||
    document.getElementById("app")?.dataset.mode === "local";
  const vscode = isLocal
    ? null
    : acquireVsCodeApi();
  const app = document.getElementById("app");
  const ZOOM_MIN = 75;
  const ZOOM_MAX = 150;
  const ZOOM_STEP = 10;
  const ZOOM_KEY = "sushilSfInspector.zoom";
  const NAV_WIDTH_KEY = "sushilSfInspector.navWidth";
  const NAV_WIDTH_DEFAULT = 260;
  const NAV_WIDTH_MIN = 180;
  const NAV_WIDTH_MAX = 480;
  const QUERY_HISTORY_KEY = "sushilSfInspector.queryHistory";
  const QUERY_HISTORY_MAX = 10;
  const FONT_KEY = "sushilSfInspector.uiFont";
  const FONT_OPTIONS = [
    { id: "system", label: "System UI", stack: 'system-ui, "Segoe UI", sans-serif' },
    { id: "segoe", label: "Segoe UI", stack: '"Segoe UI", Tahoma, sans-serif' },
    { id: "arial", label: "Arial", stack: "Arial, Helvetica, sans-serif" },
    { id: "verdana", label: "Verdana", stack: "Verdana, Geneva, sans-serif" },
    { id: "tahoma", label: "Tahoma", stack: "Tahoma, Geneva, sans-serif" },
    { id: "trebuchet", label: "Trebuchet MS", stack: '"Trebuchet MS", Helvetica, sans-serif' },
    { id: "calibri", label: "Calibri", stack: "Calibri, Candara, sans-serif" },
    { id: "georgia", label: "Georgia", stack: 'Georgia, "Times New Roman", serif' },
    { id: "cambria", label: "Cambria", stack: "Cambria, Georgia, serif" },
    { id: "garamond", label: "Garamond", stack: 'Garamond, "Times New Roman", serif' },
    { id: "palatino", label: "Palatino", stack: '"Palatino Linotype", Palatino, serif' },
    { id: "times", label: "Times New Roman", stack: '"Times New Roman", Times, serif' },
    { id: "consolas", label: "Consolas", stack: 'Consolas, "Courier New", monospace' },
    { id: "cascadia", label: "Cascadia Code", stack: '"Cascadia Code", Consolas, monospace' },
    { id: "courier", label: "Courier New", stack: '"Courier New", Courier, monospace' },
  ];

  function loadFontId() {
    const saved = localStorage.getItem(FONT_KEY);
    if (saved && FONT_OPTIONS.some((f) => f.id === saved)) return saved;
    return "system";
  }

  function fontStackFor(id) {
    return (FONT_OPTIONS.find((f) => f.id === id) || FONT_OPTIONS[0]).stack;
  }

  function applyFont() {
    const stack = fontStackFor(state.font);
    const root = document.documentElement;
    root.style.setProperty("--sans", stack);
    // Keep code/SOQL readable: monospace picks also drive --mono; others keep a solid mono fallback.
    const isMono = /monospace/i.test(stack);
    root.style.setProperty(
      "--mono",
      isMono ? stack : '"Cascadia Code", Consolas, "Courier New", monospace'
    );
    try {
      localStorage.setItem(FONT_KEY, state.font);
    } catch {
      /* ignore */
    }
  }

  function setFont(id) {
    if (!FONT_OPTIONS.some((f) => f.id === id)) return;
    state.font = id;
    applyFont();
    const sel = document.getElementById("fontSelect");
    if (sel && sel.value !== id) sel.value = id;
  }

  function loadZoom() {
    const saved = localStorage.getItem(ZOOM_KEY);
    const n = saved ? parseInt(saved, 10) : 100;
    return Number.isFinite(n) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n)) : 100;
  }

  function loadNavWidth() {
    const saved = localStorage.getItem(NAV_WIDTH_KEY);
    const n = saved ? parseInt(saved, 10) : NAV_WIDTH_DEFAULT;
    return Number.isFinite(n)
      ? Math.min(NAV_WIDTH_MAX, Math.max(NAV_WIDTH_MIN, n))
      : NAV_WIDTH_DEFAULT;
  }

  function applyNavWidth() {
    app.style.setProperty("--nav-width", `${state.navWidth}px`);
    localStorage.setItem(NAV_WIDTH_KEY, String(state.navWidth));
  }

  function setNavWidth(next) {
    state.navWidth = Math.min(NAV_WIDTH_MAX, Math.max(NAV_WIDTH_MIN, Math.round(next)));
    applyNavWidth();
  }

  function loadQueryHistory() {
    try {
      const raw = localStorage.getItem(QUERY_HISTORY_KEY);
      const list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) return [];
      return list
        .filter((h) => h && typeof h.soql === "string")
        .slice(0, QUERY_HISTORY_MAX)
        .map((h) => ({
          id: h.id || `q${h.at || Date.now()}`,
          soql: h.soql,
          tag: String(h.tag || "").trim() || "Untitled",
          at: h.at || Date.now(),
        }));
    } catch {
      return [];
    }
  }

  function persistQueryHistory() {
    localStorage.setItem(QUERY_HISTORY_KEY, JSON.stringify(state.queryHistory));
  }

  function normalizeSoql(s) {
    return String(s || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function guessQueryTag(soql) {
    const fromObj = (soql.match(/\bfrom\s+([a-zA-Z0-9_]+)/i) || [])[1];
    return fromObj || "Untitled";
  }

  function saveQueryToHistory(soql, tag) {
    const trimmed = String(soql || "").trim();
    if (!trimmed) return;
    const key = normalizeSoql(trimmed);
    const existingIdx = state.queryHistory.findIndex((h) => normalizeSoql(h.soql) === key);
    const prior = existingIdx >= 0 ? state.queryHistory[existingIdx] : null;
    const entry = {
      id: prior?.id || `q${Date.now()}`,
      soql: trimmed,
      tag: String(tag || "").trim() || prior?.tag || guessQueryTag(trimmed),
      at: Date.now(),
    };
    if (existingIdx >= 0) state.queryHistory.splice(existingIdx, 1);
    state.queryHistory.unshift(entry);
    if (state.queryHistory.length > QUERY_HISTORY_MAX) {
      state.queryHistory.length = QUERY_HISTORY_MAX;
    }
    persistQueryHistory();
  }

  function updateHistoryTag(id, tag) {
    const item = state.queryHistory.find((h) => h.id === id);
    if (!item) return;
    item.tag = String(tag || "").trim() || guessQueryTag(item.soql);
    persistQueryHistory();
  }

  function removeHistoryItem(id) {
    state.queryHistory = state.queryHistory.filter((h) => h.id !== id);
    persistQueryHistory();
  }

  function snippetSoql(soql, max = 72) {
    const one = String(soql || "").replace(/\s+/g, " ").trim();
    return one.length > max ? `${one.slice(0, max - 1)}…` : one;
  }

  function applyZoom() {
    // Clear legacy body zoom (causes black empty bands when zoomed out).
    document.body.style.zoom = "";
    if (app) {
      // Never scale the Heat Map iframe — outer scale blurs all lane text.
      const z = state.tab === "heatmap" ? 1 : state.zoom / 100;
      app.style.setProperty("--inspector-zoom", String(z));
    }
    localStorage.setItem(ZOOM_KEY, String(state.zoom));
  }

  function setZoom(next) {
    state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    applyZoom();
    const label = document.getElementById("zoomLevel");
    const zoomOut = document.getElementById("zoomOut");
    const zoomIn = document.getElementById("zoomIn");
    if (label) label.textContent = `${state.zoom}%`;
    if (zoomOut) zoomOut.disabled = state.zoom <= ZOOM_MIN;
    if (zoomIn) zoomIn.disabled = state.zoom >= ZOOM_MAX;
  }

  const state = {
    tab: app?.dataset.initialTab || "export",
    theme: app?.dataset.theme || "dark",
    font: loadFontId(),
    zoom: loadZoom(),
    navWidth: loadNavWidth(),
    org: null,
    orgs: [],
    exportTabs: [{ id: 1, name: "Query 1", soql: "SELECT Id, Name FROM Account LIMIT 20", result: null }],
    activeExport: 1,
    objects: null,
    fieldCache: {},
    suggestKind: null,
    suggestItems: [],
    suggestIndex: 0,
    selectedObject: null,
    describe: null,
    users: [],
    showAll: null,
    orgInfo: null,
    importPreview: null,
    restResult: null,
    jobIdDraft: "",
    jobTrack: null,
    jobTrackBusy: false,
    jobTrackError: null,
    jobView: "json", // json | request | response
    jobBulkTables: null,
    jobBulkTablesBusy: false,
    jobRequestPage: 1,
    jobResponsePage: 1,
    jobOutputFilter: "",
    resultFilter: "",
    resultSort: { column: null, dir: "asc" }, // dir: asc | desc
    activityLog: [],
    soqlCollapsed: false,
    navCollapsed: false,
    queryHistory: loadQueryHistory(),
    queryTagDraft: "",
    historyOpen: false,
    pending: {},
    error: null,
    heatApiBase: null,
    heatOrg: "",
  };

  // After CSP remount, host injects data-heat-api so the iframe can load immediately.
  {
    const seeded = app?.dataset?.heatApi || "";
    if (seeded) {
      state.heatApiBase = seeded;
      state.heatOrg = state.org?.alias || "";
    }
  }

  function pushLog(message, level = "info") {
    const ts = new Date().toLocaleTimeString();
    state.activityLog.unshift({ ts, message, level });
    if (state.activityLog.length > 80) state.activityLog.length = 80;
    const el = document.getElementById("activityLog");
    if (el) renderActivityLog(el);
  }

  function renderActivityLog(el) {
    if (!el) return;
    if (!state.activityLog.length) {
      el.innerHTML = `<div class="log-empty">No activity yet</div>`;
      return;
    }
    el.innerHTML = state.activityLog
      .map(
        (e) =>
          `<div class="log-line log-${esc(e.level)}"><span class="log-ts">${esc(e.ts)}</span><span class="log-msg">${esc(e.message)}</span></div>`
      )
      .join("");
  }

  let reqSeq = 0;
  function request(type, payload) {
    const requestId = `r${++reqSeq}`;
    if (isLocal) {
      return fetch("/api/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, payload, requestId }),
      })
        .then((r) => r.json())
        .then((msg) => {
          if (msg.error) throw new Error(msg.error);
          if (type === "exportCsv" && msg.data?.csv) {
            const blob = new Blob([msg.data.csv], { type: "text/csv" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = payload?.filename || "soql-export.csv";
            a.click();
            URL.revokeObjectURL(a.href);
          }
          if (type === "copyText" && payload?.text != null) {
            return navigator.clipboard.writeText(String(payload.text)).then(() => msg.data);
          }
          if (type === "openExternal" && payload?.url) {
            window.open(payload.url, "_blank");
          }
          return msg.data;
        });
    }
    return new Promise((resolve, reject) => {
      state.pending[requestId] = { resolve, reject };
      vscode.postMessage({ type, payload, requestId });
    });
  }

  window.addEventListener("message", (event) => {
    const msg = event.data;
    // Logs from the embedded Heat Map iframe (same board, Activity / Trace rail).
    if (msg && msg.source === "sushil-heatmap") {
      pushLog(msg.message || msg.text || "Heat Map event", msg.level || "info");
      return;
    }
    if (msg.type === "navigate" && msg.tab) {
      state.tab = msg.tab;
      state.error = null;
      render();
      onTabEnter();
      return;
    }
    if (msg.requestId && state.pending[msg.requestId]) {
      const { resolve, reject } = state.pending[msg.requestId];
      delete state.pending[msg.requestId];
      if (msg.error) {
        reject(new Error(msg.error));
      } else {
        resolve(msg.data);
      }
    }
  });

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function setTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    app.dataset.theme = theme;
  }

  const titles = {
    export: "Data Export",
    import: "Data Import",
    showAll: "Show All Data",
    objects: "Objects & Fields",
    users: "Users",
    rest: "REST Explorer",
    org: "Org & Limits",
    heatmap: "Org Live Heat Map",
    jobs: "Job Tracking",
  };

  function render() {
    const orgLabel = state.org
      ? `${state.org.alias || "org"} · ${state.org.username}`
      : "Not connected";
    const orgCount = (state.orgs || []).length;
    const orgOptions = (state.orgs || [])
      .map(
        (o) =>
          `<option value="${esc(o.alias)}" ${
            state.org && (state.org.alias === o.alias || state.org.username === o.username)
              ? "selected"
              : ""
          }>${esc(o.alias)}${o.isDefault ? " ★" : ""}${o.isSandbox ? " · sandbox" : " · prod"} — ${esc(o.username)}</option>`
      )
      .join("");

    app.innerHTML = `
      <aside class="nav ${state.navCollapsed ? "nav-collapsed" : ""}">
        <div class="brand">
          <div class="logo-mark">SF</div>
          <div>
            <div class="brand-title">SFDX Inspector</div>
            <div class="brand-sub">${esc(orgLabel)}</div>
          </div>
        </div>
        <div class="nav-menu-header">
          <span class="nav-menu-label">${state.navCollapsed ? "Menu" : "Navigation"}</span>
          <button type="button" class="collapse-toggle" id="toggleNav">
            ${state.navCollapsed ? "▸ Expand" : "Collapse ▴"}
          </button>
        </div>
        <div class="nav-links">
          ${navBtn("export", "Data Export")}
          ${navBtn("import", "Data Import")}
          ${navBtn("showAll", "Show All Data")}
          ${navBtn("objects", "Objects")}
          ${navBtn("users", "Users")}
          ${navBtn("rest", "REST Explorer")}
          ${navBtn("org", "Org & Limits")}
          ${navBtn("heatmap", "Org Live Heat Map")}
          ${navBtn("jobs", "Job Tracking")}
        </div>
        <div class="activity-panel">
          <div class="activity-head">
            <span>Activity / Trace</span>
            <button type="button" class="collapse-toggle" id="clearLog" title="Clear log">Clear</button>
          </div>
          <div class="activity-log" id="activityLog"></div>
        </div>
        <div class="nav-foot">
          <label class="font-picker-label" for="fontSelect">UI font</label>
          <select id="fontSelect" class="font-select" title="Choose UI font">
            ${FONT_OPTIONS.map(
              (f) =>
                `<option value="${f.id}" ${state.font === f.id ? "selected" : ""} style="font-family:${f.stack}">${f.label}</option>`
            ).join("")}
          </select>
          <div class="theme-toggle">
            <button data-theme-set="dark" class="${state.theme === "dark" ? "active" : ""}">Dark</button>
            <button data-theme-set="light" class="${state.theme === "light" ? "active" : ""}">Light</button>
          </div>
        </div>
      </aside>
      <div
        class="nav-resizer"
        id="navResizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        title="Drag to resize · double-click to reset"
      ></div>
      <section class="main ${state.tab === "heatmap" ? "main-heatmap" : ""}">
        <div class="topbar ${state.tab === "heatmap" ? "topbar-heatmap" : ""}">
          <h1>${titles[state.tab] || "Inspector"}</h1>
          <div class="topbar-actions org-bar">
            ${
              state.tab === "heatmap"
                ? ""
                : `<div class="zoom-controls" title="Zoom in / out">
              <button type="button" class="zoom-btn" id="zoomOut" aria-label="Zoom out" ${state.zoom <= ZOOM_MIN ? "disabled" : ""}>−</button>
              <span class="zoom-level" id="zoomLevel">${state.zoom}%</span>
              <button type="button" class="zoom-btn" id="zoomIn" aria-label="Zoom in" ${state.zoom >= ZOOM_MAX ? "disabled" : ""}>+</button>
            </div>`
            }
            <span class="org-count-badge" title="Salesforce CLI authenticated orgs">${orgCount} org${orgCount === 1 ? "" : "s"}</span>
            <label class="org-picker-label">Target org</label>
            <select id="orgSelect" class="org-select" title="Choose authenticated org">
              ${orgOptions || '<option value="">No orgs — run sf org login web</option>'}
            </select>
            <span class="status" id="connStatus">${state.org ? "Connected" : "Disconnected"}</span>
            <button class="btn secondary" id="btnRefresh"><span id="btnRefreshLabel">Refresh Orgs</span></button>
          </div>
        </div>
        <div class="content ${state.tab === "heatmap" ? "content-heatmap" : ""}" id="content">${renderTab()}</div>
      </section>
    `;

    bindCommon();
    bindTab();
    renderActivityLog(document.getElementById("activityLog"));
  }

  function navBtn(id, label) {
    const heat = id === "heatmap" ? " heat-nav" : "";
    return `<button data-nav="${id}" class="${state.tab === id ? "active" : ""}${heat}">${label}</button>`;
  }

  function openHeatMapFromUi() {
    state.tab = "heatmap";
    state.error = null;
    pushLog("Opening Org Live Heat Map…", "ok");
    render();
    onTabEnter();
  }

  function bindCommon() {
    app.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.getAttribute("data-nav");
        state.tab = tab;
        state.error = null;
        pushLog(`Open ${state.tab}`);
        render();
        onTabEnter();
      });
    });
    app.querySelectorAll("[data-theme-set]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const theme = btn.getAttribute("data-theme-set");
        try {
          await request("setTheme", { theme });
          setTheme(theme);
          render();
        } catch (e) {
          showError(e.message);
        }
      });
    });
    document.getElementById("fontSelect")?.addEventListener("change", (e) => {
      setFont(e.target.value);
      pushLog(`UI font → ${FONT_OPTIONS.find((f) => f.id === e.target.value)?.label || e.target.value}`);
    });
    document.getElementById("zoomOut")?.addEventListener("click", () => setZoom(state.zoom - ZOOM_STEP));
    document.getElementById("zoomIn")?.addEventListener("click", () => setZoom(state.zoom + ZOOM_STEP));
    const orgSelect = document.getElementById("orgSelect");
    if (orgSelect) {
      orgSelect.addEventListener("change", async () => {
        try {
          pushLog(`Switching org → ${orgSelect.value}`);
          state.org = await request("setOrg", { alias: orgSelect.value });
          state.objects = null;
          state.fieldCache = {};
          state.orgInfo = null;
          pushLog(`Org ready: ${state.org.alias || state.org.username}`, "ok");
          render();
          onTabEnter();
          const status = document.getElementById("connStatus");
          if (status) {
            status.textContent = `Using ${state.org.alias || state.org.username}`;
            status.className = "status ok";
          }
        } catch (e) {
          showError(e.message);
        }
      });
    }
    document.getElementById("btnRefresh")?.addEventListener("click", async () => {
      const btn = document.getElementById("btnRefresh");
      const label = document.getElementById("btnRefreshLabel");
      const status = document.getElementById("connStatus");
      if (btn) btn.classList.add("loading");
      if (label) label.innerHTML = `<span class="spinner"></span>Refreshing…`;
      if (status) {
        status.innerHTML = `<span class="spinner"></span>Loading orgs…`;
        status.className = "status";
      }
      pushLog("Refreshing authenticated orgs…");
      try {
        const data = await request("ready");
        state.org = data.org;
        state.orgs = data.orgs || [];
        if (state.org?.alias || state.org?.username) {
          state.org = await request("refreshOrg");
        }
        state.objects = null;
        state.fieldCache = {};
        pushLog(`Loaded ${state.orgs.length} orgs · active ${state.org?.alias || "default"}`, "ok");
        render();
        onTabEnter();
        const s2 = document.getElementById("connStatus");
        if (s2) {
          s2.textContent = `Ready · ${state.orgs.length} orgs · ${state.org?.alias || "default"}`;
          s2.className = "status ok";
        }
      } catch (e) {
        if (btn) btn.classList.remove("loading");
        if (label) label.textContent = "Refresh Orgs";
        if (status) {
          status.textContent = "Refresh failed";
          status.className = "status err";
        }
        showError(e.message);
      }
    });
    document.getElementById("clearLog")?.addEventListener("click", () => {
      state.activityLog = [];
      renderActivityLog(document.getElementById("activityLog"));
      pushLog("Log cleared", "info");
    });
    document.getElementById("toggleNav")?.addEventListener("click", () => {
      state.navCollapsed = !state.navCollapsed;
      pushLog(state.navCollapsed ? "Navigation collapsed" : "Navigation expanded");
      render();
    });
    bindNavResizer();
  }

  function bindNavResizer() {
    const resizer = document.getElementById("navResizer");
    if (!resizer) return;

    const onMove = (e) => {
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const nav = document.querySelector(".nav");
      if (!nav) return;
      const rect = nav.getBoundingClientRect();
      const scale = rect.width / (nav.offsetWidth || 1) || 1;
      setNavWidth((clientX - rect.left) / scale);
    };
    const onUp = () => {
      document.body.classList.remove("nav-resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
    };

    resizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      document.body.classList.add("nav-resizing");
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
    resizer.addEventListener("touchstart", (e) => {
      if (!e.touches?.[0]) return;
      document.body.classList.add("nav-resizing");
      window.addEventListener("touchmove", onMove, { passive: true });
      window.addEventListener("touchend", onUp);
    }, { passive: true });
    resizer.addEventListener("dblclick", () => {
      setNavWidth(NAV_WIDTH_DEFAULT);
      pushLog(`Sidebar reset to ${NAV_WIDTH_DEFAULT}px`);
    });
  }

  function errorBannerHtml(msg) {
    return `<div class="banner error"><span class="banner-msg">${esc(msg)}</span><button type="button" class="banner-dismiss" data-dismiss-error title="Dismiss" aria-label="Dismiss">×</button></div>`;
  }

  function dismissErrorBanner(btn) {
    state.error = null;
    const banner = btn?.closest?.(".banner.error");
    if (banner) banner.remove();
  }

  function showError(msg) {
    state.error = msg;
    pushLog(msg, "error");
    const c = document.getElementById("content");
    if (c && !c.querySelector(".banner.error")) {
      c.insertAdjacentHTML("afterbegin", errorBannerHtml(msg));
    }
  }

  function closeQueryCostDialog() {
    document.getElementById("queryCostModal")?.remove();
  }

  function clearTabQueryCost(tab) {
    if (!tab) return;
    tab.queryCost = null;
    tab.queryCostKey = null;
    tab.queryCostError = null;
    tab.queryCostPromise = null;
  }

  /** Prefetch explain in parallel with Run Query so the button can open instantly. */
  function prefetchQueryCost(tab, soql) {
    if (!tab) return Promise.resolve(null);
    const key = normalizeSoql(soql);
    tab.queryCost = null;
    tab.queryCostError = null;
    tab.queryCostKey = key;
    const p = request("explainSoql", { soql })
      .then((cost) => {
        if (tab.queryCostKey === key) {
          tab.queryCost = cost;
          tab.queryCostError = null;
        }
        return cost;
      })
      .catch((e) => {
        if (tab.queryCostKey === key) {
          tab.queryCost = null;
          tab.queryCostError = e.message || String(e);
        }
        return null;
      });
    tab.queryCostPromise = p;
    return p;
  }

  async function resolveQueryCost(tab, soql) {
    const key = normalizeSoql(soql);
    if (tab.queryCost && tab.queryCostKey === key) {
      return tab.queryCost;
    }
    if (tab.queryCostPromise && tab.queryCostKey === key) {
      const cached = await tab.queryCostPromise;
      if (cached) return cached;
      if (tab.queryCostError) throw new Error(tab.queryCostError);
    }
    const cost = await request("explainSoql", { soql });
    tab.queryCost = cost;
    tab.queryCostKey = key;
    tab.queryCostError = null;
    tab.queryCostPromise = Promise.resolve(cost);
    return cost;
  }

  function bindQueryCostModalChrome(el) {
    el.querySelector("#queryCostClose")?.addEventListener("click", closeQueryCostDialog);
    el.addEventListener("click", (e) => {
      if (e.target === el) closeQueryCostDialog();
    });
    const onKey = (e) => {
      if (e.key === "Escape") {
        closeQueryCostDialog();
        document.removeEventListener("keydown", onKey);
      }
    };
    document.addEventListener("keydown", onKey);
  }

  function showQueryCostLoadingDialog(soql) {
    closeQueryCostDialog();
    const el = document.createElement("div");
    el.id = "queryCostModal";
    el.className = "modal";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "queryCostTitle");
    el.innerHTML = `
      <div class="modal-card query-cost-card">
        <div class="modal-header">
          <h2 id="queryCostTitle">Query Cost</h2>
          <button type="button" class="modal-close" id="queryCostClose" title="Close" aria-label="Close">×</button>
        </div>
        <p class="status">Loading query plan…</p>
        <pre class="qc-soql">${esc(soql || "")}</pre>
      </div>`;
    document.body.appendChild(el);
    bindQueryCostModalChrome(el);
  }

  function showQueryCostDialog(cost) {
    closeQueryCostDialog();
    const plans = Array.isArray(cost?.plans) ? cost.plans : [];
    const selective =
      cost?.selective === true
        ? `<span class="qc-badge ok">Selective (≤ 1.0)</span>`
        : cost?.selective === false
          ? `<span class="qc-badge warn">Not selective (&gt; 1.0)</span>`
          : `<span class="qc-badge">No plan</span>`;
    const best =
      cost?.bestRelativeCost == null ? "—" : String(cost.bestRelativeCost);
    const planRows = plans.length
      ? plans
          .map((p, i) => {
            const notes = (p.notes || [])
              .map(
                (n) =>
                  `<li>${esc(n.description || "")}${
                    n.fields?.length ? ` <span class="muted">[${esc(n.fields.join(", "))}]</span>` : ""
                  }</li>`
              )
              .join("");
            return `<tr>
              <td>${i + 1}</td>
              <td><strong>${esc(p.relativeCost)}</strong></td>
              <td>${esc(p.leadingOperationType || "—")}</td>
              <td>${esc(p.sobjectType || "—")}</td>
              <td>${esc(p.cardinality)}</td>
              <td>${esc(p.sobjectCardinality)}</td>
              <td>${esc((p.fields || []).join(", ") || "—")}</td>
              <td>${notes ? `<ul class="qc-notes">${notes}</ul>` : "—"}</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="8" class="muted">No query plans returned.</td></tr>`;

    const el = document.createElement("div");
    el.id = "queryCostModal";
    el.className = "modal";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "queryCostTitle");
    el.innerHTML = `
      <div class="modal-card query-cost-card">
        <div class="modal-header">
          <h2 id="queryCostTitle">Query Cost</h2>
          <button type="button" class="modal-close" id="queryCostClose" title="Close" aria-label="Close">×</button>
        </div>
        <div class="qc-summary">
          <div><span class="muted">Best relative cost</span><div class="qc-metric">${esc(best)}</div></div>
          <div><span class="muted">Selectivity</span><div>${selective}</div></div>
          <div><span class="muted">Plans</span><div class="qc-metric">${esc(cost?.planCount ?? plans.length)}</div></div>
          <div><span class="muted">Explain time</span><div class="qc-metric">${esc(cost?.elapsedMs ?? "—")} ms</div></div>
        </div>
        <p class="muted qc-hint">Relative cost compares the plan to the SOQL selective-query threshold. Values &gt; 1.0 usually mean the query is not selective.</p>
        <pre class="qc-soql">${esc(cost?.soql || "")}</pre>
        <div class="qc-table-wrap">
          <table class="data qc-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Relative Cost</th>
                <th>Leading Op</th>
                <th>Object</th>
                <th>Cardinality</th>
                <th>Object Cardinality</th>
                <th>Fields</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>${planRows}</tbody>
          </table>
        </div>
      </div>`;
    document.body.appendChild(el);
    bindQueryCostModalChrome(el);
  }

  function renderTab() {
    const err = state.error ? errorBannerHtml(state.error) : "";
    switch (state.tab) {
      case "export":
        return err + renderExport();
      case "import":
        return err + renderImport();
      case "showAll":
        return err + renderShowAll();
      case "objects":
        return err + renderObjects();
      case "users":
        return err + renderUsers();
      case "rest":
        return err + renderRest();
      case "org":
        return err + renderOrg();
      case "heatmap":
        return err + renderHeatMap();
      case "jobs":
        return err + renderJobs();
      default:
        return err + renderExport();
    }
  }

  function renderHeatMap() {
    if (!state.heatApiBase) {
      return `
        <div class="heatmap-boot">
          <div class="banner info">Starting Org Live Heat Map… Activity / Trace on the left will show connection logs.</div>
          <div class="heatmap-boot-spin" aria-hidden="true"></div>
        </div>`;
    }
    const org = encodeURIComponent(state.org?.alias || state.heatOrg || "");
    const src = `${state.heatApiBase.replace(/\/$/, "")}/monitor?embed=1&org=${org}`;
    return `
      <div class="heatmap-embed">
        <iframe
          id="heatFrame"
          title="Org Live Heat Map"
          src="${esc(src)}"
          allow="clipboard-read; clipboard-write"
        ></iframe>
      </div>`;
  }

  function renderExport() {
    const tab = state.exportTabs.find((t) => t.id === state.activeExport) || state.exportTabs[0];
    const result = tab.result;
    const filtered = result ? getSortedFilteredRecords(result.records, state.resultFilter, state.resultSort) : [];
    const filterVal = esc(state.resultFilter || "");
    return `
      <div class="stack">
        <div class="tabs-row">
          <div class="tabs">
            ${state.exportTabs
              .map(
                (t) =>
                  `<div class="tab-chip ${t.id === state.activeExport ? "active" : ""}">
                    <button type="button" class="tab-label" data-ex-tab="${t.id}">${esc(t.name)}</button>
                    <button type="button" class="tab-close" data-close-tab="${t.id}" title="Close ${esc(t.name)}" ${state.exportTabs.length <= 1 ? "disabled" : ""}>×</button>
                  </div>`
              )
              .join("")}
            <button type="button" class="tab" id="addExportTab" title="New query tab">+</button>
          </div>
          <button type="button" class="collapse-toggle workspace-toggle" id="toggleSoql" title="Collapse or expand SOQL workspace">
            ${state.soqlCollapsed ? "▸ Expand SOQL workspace" : "Collapse SOQL workspace ▴"}
          </button>
          ${renderQueryHistoryPicklist()}
        </div>
        ${
          state.soqlCollapsed
            ? `<textarea id="soqlInput" style="display:none">${esc(tab.soql)}</textarea>`
            : `<div class="panel stack soql-panel" id="soqlPanel">
          <div class="soql-body">
            <div class="suggest-wrap">
              <textarea id="soqlInput" spellcheck="false" autocomplete="off">${esc(tab.soql)}</textarea>
              <div id="soqlSuggest" class="suggest-panel hidden"></div>
            </div>
            <div class="suggest-meta" id="suggestMeta">Loading object catalog…</div>
          </div>
          <div class="export-actions-row">
            <div class="row">
              <button class="btn" id="runSoql">Run Query</button>
              <button class="btn secondary" id="queryCost" ${result ? "" : "disabled"} title="${
                result && tab.queryCost && tab.queryCostKey === normalizeSoql(tab.soql)
                  ? "Open cached query plan (ready)"
                  : "Salesforce query plan / relative cost"
              }">Query Cost</button>
              <button class="btn secondary" id="copySoql">Copy SOQL</button>
              <button class="btn secondary" id="copyCsv" ${result ? "" : "disabled"}>Copy CSV</button>
              <button class="btn secondary" id="exportCsv" ${result ? "" : "disabled"}>Download CSV</button>
              <label class="query-tag-wrap" title="Tag saved with this query in history">
                <span>Tag</span>
                <input id="queryTagInput" class="query-tag-input" type="text" maxlength="40" placeholder="e.g. Active Accounts" value="${esc(state.queryTagDraft)}" />
              </label>
              <span class="status" id="queryStatus">${result ? `${result.elapsedMs} ms` : "Ready"}</span>
              <div class="record-count-side" id="recordCountSide">
                <span class="rc-label">Fetched</span>
                <span class="rc-value">${result ? result.records.length : "—"}</span>
                <span class="rc-sub">${
                  result
                    ? `of ${result.totalSize}${state.resultFilter ? ` · filtered ${filtered.length}` : ""}`
                    : "run query"
                }</span>
              </div>
            </div>
          </div>
        </div>`
        }
        ${
          result
            ? `<div class="panel stack results-panel">
                <div class="row spread">
                  <label>Export Result</label>
                  <div class="row" style="flex:1;justify-content:flex-end">
                    <input id="resultFilter" class="filter-input" type="search" placeholder="Filter results (any column / keyword)…" value="${filterVal}" />
                    <span class="status" id="filterStatus">${filtered.length} / ${result.records.length} shown</span>
                    ${
                      state.soqlCollapsed
                        ? `<div class="record-count-side" id="recordCountSide"><span class="rc-label">Fetched</span><span class="rc-value">${result.records.length}</span><span class="rc-sub">of ${result.totalSize}</span></div>`
                        : ""
                    }
                  </div>
                </div>
                <div class="grid-wrap ${state.soqlCollapsed ? "grid-wrap-tall" : ""}"><table class="data" id="resultTable"><thead><tr>${result.columns
                .map((c) => renderSortableHeader(c))
                .join("")}</tr></thead><tbody>${filtered
                .map(
                  (r) =>
                    `<tr>${result.columns
                      .map((c) => renderResultCell(c, r[c], r))
                      .join("")}</tr>`
                )
                .join("")}</tbody></table></div>
              <div id="idContextMenu" class="id-context-menu hidden" role="menu"></div>
              </div>`
            : state.soqlCollapsed
              ? `<div class="banner info">SOQL workspace hidden — expand to edit or run a query. Or load one from history below.</div>`
              : `<div class="banner info">Tip: after <code>SELECT</code> you get field suggestions; after <code>FROM</code> you get object suggestions. Place the caret between <code>SELECT</code> and <code>FROM</code> and press <code>Ctrl+Shift</code> to insert all fields. Use <strong>History</strong> to reload tagged queries.</div>`
        }
      </div>
    `;
  }

  function renderQueryHistoryPicklist() {
    const items = state.queryHistory || [];
    const count = items.length;
    return `
      <div class="history-pick ${state.historyOpen ? "open" : ""}" id="historyPick">
        <button type="button" class="btn secondary history-pick-btn" id="toggleHistory" title="Saved queries (last ${QUERY_HISTORY_MAX})">
          History ${count}/${QUERY_HISTORY_MAX} ▾
        </button>
        <div class="history-dropdown ${state.historyOpen ? "" : "hidden"}" id="historyDropdown" role="listbox">
          ${
            count
              ? items
                  .map(
                    (h) => `
              <div class="history-option" role="option" data-history-id="${esc(h.id)}">
                <button type="button" class="history-option-main" data-history-load="${esc(h.id)}" title="${esc(h.soql)}">
                  <span class="history-option-tag">${esc(h.tag)}</span>
                  <span class="history-option-soql">${esc(snippetSoql(h.soql, 56))}</span>
                </button>
                <input class="history-tag-edit" data-history-tag="${esc(h.id)}" value="${esc(h.tag)}" maxlength="40" title="Edit tag" />
                <button type="button" class="history-del" data-history-del="${esc(h.id)}" title="Remove">×</button>
              </div>`
                  )
                  .join("")
              : `<div class="history-empty">No saved queries yet. Run a query to store it here.</div>`
          }
        </div>
      </div>
    `;
  }

  function filterRecords(records, keyword) {
    const q = (keyword || "").trim().toLowerCase();
    if (!q) return records;
    return records.filter((r) =>
      Object.values(r).some((v) => {
        if (v === null || v === undefined) return false;
        return String(v).toLowerCase().includes(q);
      })
    );
  }

  function sortValue(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "number" && Number.isFinite(v)) return { kind: "num", n: v };
    if (typeof v === "boolean") return { kind: "num", n: v ? 1 : 0 };
    if (typeof v === "object") return { kind: "str", s: JSON.stringify(v).toLowerCase() };
    const s = String(v).trim();
    if (s === "") return null;
    const n = Number(s);
    if (s !== "" && Number.isFinite(n) && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) {
      return { kind: "num", n };
    }
    const t = Date.parse(s);
    if (!Number.isNaN(t) && /^\d{4}-\d{2}-\d{2}/.test(s)) return { kind: "num", n: t };
    return { kind: "str", s: s.toLowerCase() };
  }

  function compareSortValues(a, b) {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    if (a.kind === "num" && b.kind === "num") return a.n - b.n;
    if (a.kind === "num") return -1;
    if (b.kind === "num") return 1;
    return a.s < b.s ? -1 : a.s > b.s ? 1 : 0;
  }

  function sortRecords(records, sort) {
    const column = sort?.column;
    if (!column || !records?.length) return records;
    const dir = sort.dir === "desc" ? -1 : 1;
    const indexed = records.map((r, i) => ({ r, i, key: sortValue(r[column]) }));
    indexed.sort((a, b) => {
      const cmp = compareSortValues(a.key, b.key);
      if (cmp !== 0) return cmp * dir;
      return a.i - b.i;
    });
    return indexed.map((x) => x.r);
  }

  function getSortedFilteredRecords(records, keyword, sort) {
    return sortRecords(filterRecords(records, keyword), sort);
  }

  function renderSortableHeader(column) {
    const active = state.resultSort?.column === column;
    const dir = active ? state.resultSort.dir : null;
    const sortClass = active ? (dir === "desc" ? " sorted sorted-desc" : " sorted sorted-asc") : "";
    const title = active
      ? `Sorted ${dir === "desc" ? "descending — click for ascending" : "ascending — click for descending"}`
      : "Sort ascending";
    // Salesforce-style: ▲ ascending, ▼ descending — only on the active column
    const arrow = active ? (dir === "desc" ? "▼" : "▲") : "";
    return `<th class="sortable-th${sortClass}" data-sort-col="${esc(column)}" title="${esc(title)}" role="button" tabindex="0"><span class="th-label">${esc(column)}</span>${
      arrow ? `<span class="sort-ind" aria-hidden="true">${arrow}</span>` : ""
    }</th>`;
  }

  function toggleResultSort(column) {
    if (!column) return;
    if (state.resultSort.column === column) {
      state.resultSort = {
        column,
        dir: state.resultSort.dir === "asc" ? "desc" : "asc",
      };
    } else {
      state.resultSort = { column, dir: "asc" };
    }
    refreshResultTable();
  }

  function bindResultSortHeaders(root) {
    const scope = root || document.getElementById("resultTable") || document;
    scope.querySelectorAll("th[data-sort-col]").forEach((th) => {
      const toggle = () => toggleResultSort(th.getAttribute("data-sort-col"));
      th.addEventListener("click", toggle);
      th.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });
  }

  function formatCell(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  }

  function isSalesforceId(value) {
    return typeof value === "string" && /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(value);
  }

  function resolveObjectFromId(recordId) {
    const prefix = String(recordId || "").slice(0, 3);
    if (!prefix) return null;
    const hit = (state.objects || []).find((o) => o.keyPrefix === prefix);
    return hit?.name || null;
  }

  function orgDisplayName() {
    if (!state.org) return "org";
    return state.org.alias || state.org.username || "org";
  }

  function recordLightningUrl(recordId) {
    const base = state.org?.instanceUrl;
    const objectName = resolveObjectFromId(recordId);
    if (!base || !objectName) return null;
    return `${base.replace(/\/$/, "")}/lightning/r/${objectName}/${recordId}/view`;
  }

  function recordsToCsvClient(columns, records) {
    const escCsv = (v) => {
      if (v === null || v === undefined) return "";
      const s = typeof v === "object" ? JSON.stringify(v) : String(v);
      if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    return [columns.join(","), ...records.map((r) => columns.map((c) => escCsv(r[c])).join(","))].join("\n");
  }

  function getExportFilteredRecords() {
    const tab = currentExportTab();
    if (!tab?.result) return null;
    const filtered = getSortedFilteredRecords(tab.result.records, state.resultFilter, state.resultSort);
    return {
      columns: tab.result.columns,
      records: filtered.length ? filtered : sortRecords(tab.result.records, state.resultSort),
      all: tab.result.records,
    };
  }

  function renderResultCell(column, value, record) {
    const raw = formatCell(value);
    const shown = state.resultFilter ? highlightMatch(raw, state.resultFilter) : esc(raw);
    const idValue = value == null ? "" : String(value);
    const linkable =
      (column === "Id" || /Id$/i.test(column)) && isSalesforceId(idValue);
    if (!linkable) {
      return `<td title="${esc(value)}">${shown}</td>`;
    }
    return `<td title="${esc(value)}"><a href="#" class="record-id-link" data-record-id="${esc(idValue)}">${shown}</a></td>`;
  }

  function showIdMenu(anchor, recordId) {
    const menu = document.getElementById("idContextMenu");
    if (!menu) return;
    document.querySelectorAll(".record-id-link.is-active").forEach((el) => el.classList.remove("is-active"));
    anchor.classList.add("is-active");
    const orgName = orgDisplayName();
    menu.innerHTML = `
      <div class="id-menu-header" title="${esc(recordId)}">${esc(recordId)}</div>
      <button type="button" role="menuitem" data-id-action="copy" data-record-id="${esc(recordId)}">Copy Id</button>
      <button type="button" role="menuitem" data-id-action="view" data-record-id="${esc(recordId)}">View in Salesforce (${esc(orgName)})</button>
      <button type="button" role="menuitem" data-id-action="download" data-record-id="${esc(recordId)}">Download record</button>
    `;
    menu.classList.remove("hidden");
    const rect = anchor.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    // Place to the right of the Id so the selected value stays visible
    let left = rect.right + 10;
    let top = rect.top;
    if (left + menuRect.width > window.innerWidth - 8) {
      left = Math.max(8, rect.left - menuRect.width - 10);
    }
    if (top + menuRect.height > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - menuRect.height - 8);
    }
    if (top < 8) top = 8;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function hideIdMenu() {
    const menu = document.getElementById("idContextMenu");
    if (menu) {
      menu.classList.add("hidden");
      menu.innerHTML = "";
    }
    document.querySelectorAll(".record-id-link.is-active").forEach((el) => el.classList.remove("is-active"));
  }

  async function handleIdMenuAction(action, recordId) {
    hideIdMenu();
    if (!recordId) return;
    try {
      if (action === "copy") {
        await request("copyText", { text: recordId });
        pushLog(`Copied Id ${recordId}`, "ok");
        return;
      }
      if (action === "view") {
        await ensureObjectsLoaded();
        const url = recordLightningUrl(recordId);
        if (!url) {
          showError(`Could not build Salesforce URL for ${recordId}. Refresh orgs / load objects and try again.`);
          return;
        }
        await request("openExternal", { url });
        pushLog(`Open in ${orgDisplayName()}: ${recordId}`, "ok");
        return;
      }
      if (action === "download") {
        const pack = getExportFilteredRecords();
        if (!pack) return;
        const record =
          pack.all.find((r) => String(r.Id) === recordId) ||
          pack.records.find((r) => Object.values(r).some((v) => String(v) === recordId));
        if (!record) {
          showError(`Record ${recordId} not found in current results.`);
          return;
        }
        await request("exportCsv", {
          columns: pack.columns,
          records: [record],
          filename: `record-${recordId}.csv`,
        });
        pushLog(`Downloaded record ${recordId}`, "ok");
      }
    } catch (e) {
      showError(e.message);
    }
  }

  function bindIdMenu() {
    const table = document.getElementById("resultTable");
    table?.addEventListener("click", (e) => {
      const link = e.target.closest(".record-id-link");
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      showIdMenu(link, link.getAttribute("data-record-id"));
    });
    const menu = document.getElementById("idContextMenu");
    menu?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-id-action]");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      handleIdMenuAction(btn.getAttribute("data-id-action"), btn.getAttribute("data-record-id"));
    });
  }

  function renderImport() {
    return `
      <div class="panel stack">
        <div class="row">
          <div>
            <label>Action</label><br/>
            <select id="importAction">
              <option value="insert">Insert</option>
              <option value="update">Update</option>
              <option value="upsert">Upsert</option>
              <option value="delete">Delete</option>
            </select>
          </div>
          <div>
            <label>sObject</label><br/>
            <input id="importObject" placeholder="Account" style="width:180px" />
          </div>
          <div>
            <label>External Id (upsert)</label><br/>
            <input id="importExtId" placeholder="ExternalId__c" style="width:180px" />
          </div>
        </div>
        <label>CSV (header row required)</label>
        <textarea id="importCsv" placeholder="Name,Phone&#10;Acme,555-0100"></textarea>
        <div class="row">
          <button class="btn secondary" id="previewImport">Preview</button>
          <button class="btn" id="runImport">Run Import</button>
          <span class="status" id="importStatus"></span>
        </div>
        <div id="importPreview"></div>
      </div>
    `;
  }

  function renderShowAll() {
    const data = state.showAll;
    return `
      <div class="stack">
        <div class="panel row">
          <input id="recordId" placeholder="Record Id (15 or 18 chars)" style="flex:1;min-width:220px" value="${esc(data?.record?.Id || "")}" />
          <button class="btn" id="loadShowAll">Show All Data</button>
        </div>
        ${
          data
            ? `<div class="banner ok">${esc(data.objectName)} · ${esc(data.record.Id)}</div>
               <div class="field-grid">
                 <div class="fh">Field</div><div class="fh">Label</div><div class="fh">Type</div><div class="fh">Value</div>
                 ${data.fields
                   .map((f) => {
                     const v = data.record[f.name];
                     const isNull = v === null || v === undefined || v === "";
                     return `<div class="fc">${esc(f.name)}</div>
                       <div class="fc">${esc(f.label)}</div>
                       <div class="fc">${esc(f.type)}</div>
                       <div class="fc ${isNull ? "null" : ""}">${esc(isNull ? "null" : formatCell(v))}</div>`;
                   })
                   .join("")}
               </div>`
            : `<div class="banner info">Paste any Salesforce record Id to inspect all field values.</div>`
        }
      </div>
    `;
  }

  function renderObjects() {
    const objects = state.objects || [];
    const d = state.describe;
    return `
      <div class="split-2">
        <div class="stack">
          <input id="objFilter" placeholder="Filter objects…" />
          <div class="list" id="objList">
            ${objects
              .map(
                (o) =>
                  `<div class="list-item ${state.selectedObject === o.name ? "active" : ""}" data-obj="${esc(o.name)}">
                    <div>${esc(o.name)}</div>
                    <div class="label">${esc(o.label)}${o.custom ? " · custom" : ""}</div>
                  </div>`
              )
              .join("")}
          </div>
        </div>
        <div>
          ${
            d
              ? `<div class="panel stack">
                  <div class="row spread">
                    <div>
                      <strong>${esc(d.name)}</strong>
                      <div class="status">${esc(d.label)} · prefix ${esc(d.keyPrefix || "—")} · ${d.fields.length} fields</div>
                    </div>
                    <button class="btn secondary" id="queryObject">Query in Export</button>
                  </div>
                  <div class="grid-wrap" style="max-height:calc(100vh - 260px)">
                    <table class="data">
                      <thead><tr><th>API Name</th><th>Label</th><th>Type</th><th>Nillable</th><th>Custom</th></tr></thead>
                      <tbody>
                        ${d.fields
                          .map(
                            (f) =>
                              `<tr><td>${esc(f.name)}</td><td>${esc(f.label)}</td><td>${esc(f.type)}</td><td>${f.nillable}</td><td>${f.custom}</td></tr>`
                          )
                          .join("")}
                      </tbody>
                    </table>
                  </div>
                </div>`
              : `<div class="banner info">Select an object to describe fields.</div>`
          }
        </div>
      </div>
    `;
  }

  function renderUsers() {
    const rows = state.users || [];
    return `
      <div class="stack">
        <div class="panel stack">
          <div class="row">
            <input id="userSearch" class="grow" placeholder="Search name, username, or email — blank shows recent active users" />
            <button class="btn" id="runUserSearch">Search</button>
          </div>
        </div>
        <div class="panel">
          <div class="grid-wrap" style="max-height:calc(100vh - 220px)">
            <table class="data">
              <thead><tr><th>Name</th><th>Username</th><th>Email</th><th>Profile</th><th>Role</th><th>Active</th><th></th></tr></thead>
              <tbody>
                ${
                  rows.length
                    ? rows
                        .map(
                          (u) => `<tr>
                            <td>${esc(u.Name)}</td>
                            <td>${esc(u.Username)}</td>
                            <td>${esc(u.Email)}</td>
                            <td>${esc(u.Profile?.Name || "")}</td>
                            <td>${esc(u.UserRole?.Name || "")}</td>
                            <td>${u.IsActive}</td>
                            <td><button class="btn secondary open-user" data-id="${esc(u.Id)}">Open</button></td>
                          </tr>`
                        )
                        .join("")
                    : `<tr><td colspan="7" class="empty">No users loaded.</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderRest() {
    const r = state.restResult;
    return `
      <div class="panel stack">
        <div class="row">
          <select id="restMethod">
            ${["GET", "POST", "PATCH", "PUT", "DELETE"]
              .map((m) => `<option>${m}</option>`)
              .join("")}
          </select>
          <input id="restPath" style="flex:1" value="/sobjects" placeholder="/query?q=SELECT+Id+FROM+Account+LIMIT+1" />
          <button class="btn" id="runRest">Send</button>
        </div>
        <label>Body (JSON)</label>
        <textarea id="restBody" style="min-height:90px" placeholder='{"Name":"Demo"}'></textarea>
        <div class="chips">
          <span class="chip" data-rest="/sobjects">/sobjects</span>
          <span class="chip" data-rest="/limits">/limits</span>
          <span class="chip" data-rest="/tooling/query?q=SELECT+Id,Name+FROM+ApexClass+LIMIT+5">Tooling ApexClass</span>
          <span class="chip" data-rest="/query?q=SELECT+Id,Name+FROM+Organization">Organization</span>
        </div>
        ${
          r
            ? `<div class="status ${r.status < 400 ? "ok" : "err"}">${r.status} ${esc(r.statusText)} · ${r.elapsedMs} ms</div>
               <pre style="background:var(--bg-input);border:1px solid var(--border);border-radius:8px;padding:12px;overflow:auto;max-height:50vh;font-family:var(--mono);font-size:11.5px;margin:0">${esc(JSON.stringify(r.body, null, 2))}</pre>`
            : ""
        }
      </div>
    `;
  }

  function isBulkV1Kind(kind) {
    return kind === "bulkV1" || kind === "bulkV1Batch";
  }

  const JOB_RECORD_PAGE_SIZE = 1000;

  function jobRecordPageInfo(rows, page) {
    const totalRows = Array.isArray(rows) ? rows.length : 0;
    const totalPages = Math.max(1, Math.ceil(totalRows / JOB_RECORD_PAGE_SIZE) || 1);
    const current = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const start = (current - 1) * JOB_RECORD_PAGE_SIZE;
    const slice = totalRows ? rows.slice(start, start + JOB_RECORD_PAGE_SIZE) : [];
    return {
      current,
      totalPages,
      totalRows,
      start,
      end: Math.min(start + slice.length, totalRows),
      slice,
    };
  }

  function renderJobPager(kind, pageInfo) {
    if (!pageInfo.totalRows) {
      return "";
    }
    const { current, totalPages, start, end, totalRows } = pageInfo;
    return `
      <div class="job-pager">
        <button type="button" class="btn secondary" data-job-page="prev" data-job-page-kind="${kind}" ${current <= 1 ? "disabled" : ""}>Previous</button>
        <span class="job-pager-label">${current} of ${totalPages}</span>
        <button type="button" class="btn secondary" data-job-page="next" data-job-page-kind="${kind}" ${current >= totalPages ? "disabled" : ""}>Next</button>
        <span class="job-pager-range">Showing ${start + 1}–${end} of ${totalRows} · ${JOB_RECORD_PAGE_SIZE}/page</span>
      </div>`;
  }

  function filterJobTableRows(rows, keyword) {
    const q = (keyword || "").trim().toLowerCase();
    if (!q) return rows || [];
    return (rows || []).filter((r) => {
      const cells = r.cells || {};
      if (
        Object.values(cells).some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(q)
        )
      ) {
        return true;
      }
      return [r.batchId, r.error, r.success === false ? "error" : r.success === true ? "success" : ""]
        .some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(q)
        );
    });
  }

  function renderJobOutputSearch(extraMeta = "") {
    const q = state.jobOutputFilter || "";
    return `
      <div class="row job-search-row">
        <input id="jobOutputFilter" class="filter-input job-output-filter" type="search"
          placeholder="Search output — Row A0001, BatchId, Error, field values…"
          value="${esc(q)}" spellcheck="false" />
        ${extraMeta ? `<span class="job-search-meta">${extraMeta}</span>` : ""}
      </div>
      <div class="job-search-hint">Match request ↔ response by the same <strong>BatchId</strong> + <strong>Row</strong> (e.g. Row A0042).</div>`;
  }

  function renderJobRecordTable(columns, rows, mode, keyword) {
    if (!rows || !rows.length) {
      return `<div class="banner info">No ${mode} records${keyword ? " match this search" : " loaded for this job"}.</div>`;
    }
    const cols = (columns && columns.length
      ? columns
      : Object.keys(rows[0].cells || {})).filter(Boolean);
    const head = cols.map((c) => `<th>${esc(c)}</th>`).join("");
    const body = rows
      .map((r) => {
        const fail = mode === "response" && r.success === false;
        const ok = mode === "response" && r.success === true;
        const rowClass = fail ? "job-row-fail" : ok ? "job-row-ok" : "";
        const tds = cols
          .map((c) => {
            const val = r.cells?.[c] ?? "";
            const isResult = c === "Result";
            const cls = isResult
              ? fail
                ? "job-cell-fail"
                : ok
                  ? "job-cell-ok"
                  : ""
              : "";
            const wide = /^(Error|Message|errors|Row)$/i.test(c) ? " job-cell-wide" : "";
            const shown = keyword ? highlightMatch(val, keyword) : esc(val);
            return `<td class="${cls}${wide}" title="${esc(val)}">${shown}</td>`;
          })
          .join("");
        return `<tr class="${rowClass}">${tds}</tr>`;
      })
      .join("");
    return `
      <div class="grid-wrap job-grid-wrap">
        <table class="data job-record-table">
          <thead><tr>${head}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>`;
  }

  function renderJobs() {
    const t = state.jobTrack;
    const outcome = t?.outcome || "unknown";
    const outcomeClass =
      outcome === "success"
        ? "success"
        : outcome === "failure"
          ? "failure"
          : outcome === "running"
            ? "running"
            : "unknown";
    const statusClass =
      outcome === "success" ? "ok" : outcome === "failure" ? "err" : "";
    const bulkV1 = t && isBulkV1Kind(t.kind);
    const view = state.jobView || "json";
    const tables = state.jobBulkTables;
    const filter = state.jobOutputFilter || "";
    let bodyHtml = "";
    if (t) {
      if (view === "json") {
        const text = t.detailText || "";
        const lines = text.split(/\r?\n/);
        const q = filter.trim().toLowerCase();
        const matchedLines = q
          ? lines.filter((l) => l.toLowerCase().includes(q))
          : lines;
        const shown = q
          ? matchedLines.length
            ? matchedLines.join("\n")
            : "(no matching lines in job JSON)"
          : text;
        const meta = q
          ? `${matchedLines.length} / ${lines.length} lines`
          : "";
        bodyHtml = `
          ${renderJobOutputSearch(meta)}
          <pre class="job-terminal job-terminal-${outcomeClass}" id="jobTerminal">${
            q ? highlightMatch(shown, filter) : esc(shown)
          }</pre>`;
      } else if (state.jobBulkTablesBusy) {
        bodyHtml = `
          ${renderJobOutputSearch()}
          <div class="banner info">Loading Bulk v1 ${view} records…</div>`;
      } else if (!tables) {
        bodyHtml = `
          ${renderJobOutputSearch()}
          <div class="banner info">Click “Load ${view} records” to fetch Bulk API 1.0 batch request/result rows.</div>`;
      } else if (view === "request") {
        const filtered = filterJobTableRows(tables.requestRows, filter);
        const pageInfo = jobRecordPageInfo(filtered, state.jobRequestPage);
        state.jobRequestPage = pageInfo.current;
        const meta = filter.trim()
          ? `${filtered.length} / ${tables.requestRows.length} rows`
          : "";
        bodyHtml = `
          ${renderJobOutputSearch(meta)}
          <div class="job-table-meta">${tables.requestRows.length} request row(s) · ${tables.batchCount} batch(es) · contentType=${esc(tables.contentType || "")}</div>
          ${renderJobPager("request", pageInfo)}
          ${renderJobRecordTable(tables.requestColumns, pageInfo.slice, "request", filter)}
          ${renderJobPager("request", pageInfo)}`;
      } else {
        const filtered = filterJobTableRows(tables.responseRows, filter);
        const pageInfo = jobRecordPageInfo(filtered, state.jobResponsePage);
        state.jobResponsePage = pageInfo.current;
        const meta = filter.trim()
          ? `${filtered.length} / ${tables.responseRows.length} rows`
          : "";
        bodyHtml = `
          ${renderJobOutputSearch(meta)}
          <div class="job-table-meta">
            <span class="job-cell-ok">${tables.successCount} success</span>
            · <span class="job-cell-fail">${tables.failureCount} error</span>
            · ${tables.responseRows.length} response row(s)
          </div>
          ${renderJobPager("response", pageInfo)}
          ${renderJobRecordTable(tables.responseColumns, pageInfo.slice, "response", filter)}
          ${renderJobPager("response", pageInfo)}`;
      }
    }
    return `
      <div class="panel stack job-track">
        <div class="banner info">
          Paste a Salesforce job Id. Inspector auto-detects Bulk API 1.0, Batch Apex, Future, Queueable, or Scheduled Apex and shows the org’s native job detail below.
        </div>
        <div class="row job-track-row">
          <input id="jobIdInput" class="job-id-input" style="flex:1" value="${esc(state.jobIdDraft || "")}"
            placeholder="Job Id — e.g. 750… (Bulk) or 707… (Async Apex)" spellcheck="false" />
          <button class="btn" id="btnTrackJob" ${state.jobTrackBusy ? "disabled" : ""}>
            ${state.jobTrackBusy ? "Looking up…" : "Track job"}
          </button>
        </div>
        ${
          state.jobTrackError
            ? `<div class="banner error job-track-error"><span class="banner-msg">${esc(state.jobTrackError)}</span></div>`
            : ""
        }
        ${
          t
            ? `<div class="job-meta">
                <span class="chip job-kind">${esc(t.kindLabel || t.kind)}</span>
                <span class="job-outcome job-outcome-${outcomeClass}">${esc(t.outcomeLabel || outcomeClass.toUpperCase())}</span>
                <span class="status ${statusClass}">${esc(t.summary || "")}</span>
                <span class="job-detected" title="How this job type was resolved">${esc(t.detectedBy || "")}</span>
              </div>
              ${
                bulkV1
                  ? `<div class="row job-view-tabs">
                      <button type="button" class="btn secondary ${view === "json" ? "active" : ""}" data-job-view="json">Job JSON</button>
                      <button type="button" class="btn secondary ${view === "request" ? "active" : ""}" data-job-view="request">Request records</button>
                      <button type="button" class="btn secondary ${view === "response" ? "active" : ""}" data-job-view="response">Response records</button>
                      <button type="button" class="btn secondary" id="btnLoadBulkV1Records" ${state.jobBulkTablesBusy ? "disabled" : ""}>
                        ${state.jobBulkTablesBusy ? "Loading…" : state.jobBulkTables ? "Refresh records" : "Load request / response tables"}
                      </button>
                    </div>`
                  : ""
              }
              <label class="job-term-label">${
                view === "json"
                  ? `Output terminal · ${esc(t.outcomeLabel || "")}`
                  : view === "request"
                    ? "Bulk v1 request records"
                    : "Bulk v1 response records · success / error"
              }</label>
              ${bodyHtml}`
            : state.jobTrackError
              ? ""
              : `<div class="banner info">No job loaded yet. Enter an Id and click Track job.</div>`
        }
      </div>`;
  }

  function renderOrg() {
    const info = state.orgInfo;
    if (!info) {
      return `<div class="banner info">Loading org info…</div>`;
    }
    const limits = info.limits || {};
    const cards = Object.entries(limits)
      .slice(0, 40)
      .map(([name, val]) => {
        const Max = val?.Max ?? 0;
        const Remaining = val?.Remaining ?? 0;
        const used = Max ? Math.round(((Max - Remaining) / Max) * 100) : 0;
        return `<div class="limit-card">
          <div class="name">${esc(name)}</div>
          <div class="bar"><span style="width:${used}%"></span></div>
          <div class="limit-meta">${Remaining} / ${Max} remaining · ${used}% used</div>
        </div>`;
      })
      .join("");
    return `
      <div class="stack">
        <div class="panel">
          <div class="row" style="gap:24px">
            <div><label>Username</label><div>${esc(info.username)}</div></div>
            <div><label>Org Id</label><div class="status">${esc(info.orgId)}</div></div>
            <div><label>Alias</label><div>${esc(info.alias || "—")}</div></div>
            <div><label>API</label><div>${esc(info.apiVersion)}</div></div>
            <div><label>Type</label><div>${info.isSandbox ? "Sandbox" : "Production"}</div></div>
          </div>
          <div style="margin-top:10px"><label>Instance</label><div class="status">${esc(info.instanceUrl)}</div></div>
        </div>
        <h3 style="margin:8px 0">Limits</h3>
        <div class="limits-grid">${cards || "<div class='banner info'>No limits returned</div>"}</div>
      </div>
    `;
  }

  function bindTab() {
    if (state.tab === "export") bindExport();
    if (state.tab === "import") bindImport();
    if (state.tab === "showAll") bindShowAll();
    if (state.tab === "objects") bindObjects();
    if (state.tab === "users") bindUsers();
    if (state.tab === "rest") bindRest();
    if (state.tab === "jobs") bindJobs();
    if (state.tab === "heatmap") {
      /* iframe is self-contained; logs arrive via postMessage */
    }
  }

  function bindJobs() {
    const input = document.getElementById("jobIdInput");
    input?.addEventListener("input", () => {
      state.jobIdDraft = input.value || "";
    });
    input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        document.getElementById("btnTrackJob")?.click();
      }
    });

    document.getElementById("btnTrackJob")?.addEventListener("click", async () => {
      const jobId = (document.getElementById("jobIdInput")?.value || "").trim();
      state.jobIdDraft = jobId;
      if (!jobId) {
        state.jobTrack = null;
        state.jobTrackError = "Enter a Salesforce job Id first.";
        state.error = state.jobTrackError;
        render();
        pushLog(state.jobTrackError, "error");
        return;
      }
      state.jobTrackBusy = true;
      state.jobTrackError = null;
      state.jobBulkTables = null;
      state.jobRequestPage = 1;
      state.jobResponsePage = 1;
      state.jobOutputFilter = "";
      state.jobView = "json";
      state.error = null;
      render();
      pushLog(`Tracking job ${jobId}…`);
      try {
        state.jobTrack = await request("trackJob", { jobId });
        state.jobTrackBusy = false;
        state.jobTrackError = null;
        const outcome = state.jobTrack.outcome || "unknown";
        pushLog(
          `${state.jobTrack.outcomeLabel || outcome.toUpperCase()} · ${state.jobTrack.kindLabel || state.jobTrack.kind} · ${state.jobTrack.summary || ""}`,
          outcome === "failure" ? "error" : outcome === "success" ? "ok" : "info"
        );
        render();
      } catch (e) {
        state.jobTrackBusy = false;
        state.jobTrack = null;
        state.jobBulkTables = null;
        state.jobRequestPage = 1;
        state.jobResponsePage = 1;
        state.jobTrackError =
          e.message ||
          "Job Id is invalid or was not found in this org.";
        state.error = state.jobTrackError;
        render();
        pushLog(state.jobTrackError, "error");
      }
    });

    document.querySelectorAll("[data-job-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.jobView = btn.getAttribute("data-job-view") || "json";
        render();
      });
    });

    const jobFilterInput = document.getElementById("jobOutputFilter");
    jobFilterInput?.addEventListener("input", () => {
      state.jobOutputFilter = jobFilterInput.value || "";
      state.jobRequestPage = 1;
      state.jobResponsePage = 1;
      render();
      const again = document.getElementById("jobOutputFilter");
      if (again) {
        again.focus();
        const n = again.value.length;
        try {
          again.setSelectionRange(n, n);
        } catch {
          /* ignore */
        }
      }
    });

    document.querySelectorAll("[data-job-page]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.getAttribute("data-job-page-kind") || "response";
        const dir = btn.getAttribute("data-job-page");
        const rawRows =
          kind === "request"
            ? state.jobBulkTables?.requestRows
            : state.jobBulkTables?.responseRows;
        const rows = filterJobTableRows(rawRows, state.jobOutputFilter);
        const pageKey = kind === "request" ? "jobRequestPage" : "jobResponsePage";
        const info = jobRecordPageInfo(rows, state[pageKey]);
        if (dir === "prev") {
          state[pageKey] = Math.max(1, info.current - 1);
        } else if (dir === "next") {
          state[pageKey] = Math.min(info.totalPages, info.current + 1);
        }
        render();
      });
    });

    document.getElementById("btnLoadBulkV1Records")?.addEventListener("click", async () => {
      if (!state.jobTrack || !isBulkV1Kind(state.jobTrack.kind)) return;
      state.jobBulkTablesBusy = true;
      render();
      pushLog("Loading Bulk v1 request/response records…");
      try {
        state.jobBulkTables = await request("loadBulkV1Records", {
          jobId: state.jobTrack.jobId,
          raw: state.jobTrack.raw,
        });
        state.jobBulkTablesBusy = false;
        state.jobRequestPage = 1;
        state.jobResponsePage = 1;
        if (state.jobView === "json") {
          state.jobView = "response";
        }
        pushLog(
          `Loaded Bulk v1 tables · ${state.jobBulkTables.requestRows.length} request · ${state.jobBulkTables.responseRows.length} response · ${state.jobBulkTables.successCount} ok / ${state.jobBulkTables.failureCount} err`,
          state.jobBulkTables.failureCount ? "error" : "ok"
        );
        render();
      } catch (e) {
        state.jobBulkTablesBusy = false;
        render();
        showError(e.message || "Could not load Bulk v1 records");
      }
    });

  }

  function currentExportTab() {
    return state.exportTabs.find((t) => t.id === state.activeExport);
  }

  function bindExport() {
    app.querySelectorAll(".tab-label[data-ex-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = currentExportTab();
        if (tab) tab.soql = document.getElementById("soqlInput")?.value || tab.soql;
        state.activeExport = Number(btn.getAttribute("data-ex-tab"));
        render();
      });
    });
    app.querySelectorAll("[data-close-tab]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.exportTabs.length <= 1) return;
        const id = Number(btn.getAttribute("data-close-tab"));
        const current = currentExportTab();
        if (current) current.soql = document.getElementById("soqlInput")?.value || current.soql;
        state.exportTabs = state.exportTabs.filter((t) => t.id !== id);
        if (state.activeExport === id) {
          state.activeExport = state.exportTabs[0].id;
        }
        pushLog(`Closed Query tab ${id}`);
        render();
      });
    });
    document.getElementById("addExportTab")?.addEventListener("click", () => {
      const id = Math.max(...state.exportTabs.map((t) => t.id)) + 1;
      state.exportTabs.push({
        id,
        name: `Query ${id}`,
        soql: "SELECT Id FROM Account LIMIT 10",
        result: null,
        queryCost: null,
        queryCostKey: null,
      });
      state.activeExport = id;
      pushLog(`Opened Query ${id}`);
      render();
    });
    document.getElementById("queryCost")?.addEventListener("click", async () => {
      const tab = currentExportTab();
      if (!tab?.result) return;
      const soql = document.getElementById("soqlInput")?.value || tab.soql || "";
      const key = normalizeSoql(soql);
      if (tab.queryCost && tab.queryCostKey === key) {
        showQueryCostDialog(tab.queryCost);
        pushLog(
          `Query Cost · relative ${tab.queryCost.bestRelativeCost ?? "n/a"} · ${tab.queryCost.planCount} plan(s) (cached)`,
          "ok"
        );
        return;
      }
      const btn = document.getElementById("queryCost");
      if (btn) btn.disabled = true;
      showQueryCostLoadingDialog(soql);
      pushLog("Query Cost: loading plan…");
      try {
        const cost = await resolveQueryCost(tab, soql);
        if (!document.getElementById("queryCostModal")) return;
        showQueryCostDialog(cost);
        pushLog(
          `Query Cost · relative ${cost.bestRelativeCost ?? "n/a"} · ${cost.planCount} plan(s) · ${cost.elapsedMs} ms`,
          "ok"
        );
      } catch (e) {
        closeQueryCostDialog();
        showError(e.message);
      } finally {
        if (btn && currentExportTab()?.result) btn.disabled = false;
      }
    });
    document.getElementById("copySoql")?.addEventListener("click", async () => {
      const soql = document.getElementById("soqlInput")?.value || "";
      try {
        await request("copyText", { text: soql });
        pushLog("Copied SOQL", "ok");
      } catch (e) {
        showError(e.message);
      }
    });
    document.getElementById("copyCsv")?.addEventListener("click", async () => {
      const pack = getExportFilteredRecords();
      if (!pack) return;
      try {
        const csv = recordsToCsvClient(pack.columns, pack.records);
        await request("copyText", { text: csv });
        pushLog(`Copied CSV · ${pack.records.length} rows`, "ok");
      } catch (e) {
        showError(e.message);
      }
    });
    document.getElementById("queryTagInput")?.addEventListener("input", (e) => {
      state.queryTagDraft = e.target.value;
    });
    document.getElementById("toggleHistory")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.historyOpen = !state.historyOpen;
      render();
    });
    app.querySelectorAll("[data-history-load]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-history-load");
        const item = state.queryHistory.find((h) => h.id === id);
        if (!item) return;
        const tab = currentExportTab();
        if (tab) {
          tab.soql = item.soql;
          tab.result = null;
          clearTabQueryCost(tab);
        }
        state.queryTagDraft = item.tag || "";
        state.soqlCollapsed = false;
        state.historyOpen = false;
        state.error = null;
        pushLog(`Loaded query · ${item.tag}`, "ok");
        render();
      });
    });
    app.querySelectorAll("[data-history-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.getAttribute("data-history-del");
        removeHistoryItem(id);
        pushLog("Removed query from history");
        render();
      });
    });
    app.querySelectorAll("[data-history-tag]").forEach((input) => {
      input.addEventListener("click", (e) => e.stopPropagation());
      const commit = () => {
        const id = input.getAttribute("data-history-tag");
        updateHistoryTag(id, input.value);
        const label = input.closest(".history-option")?.querySelector(".history-option-tag");
        if (label) label.textContent = input.value.trim() || "Untitled";
      };
      input.addEventListener("change", commit);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          input.blur();
        }
      });
    });
    document.getElementById("runSoql")?.addEventListener("click", async () => {
      const tab = currentExportTab();
      const soql = document.getElementById("soqlInput")?.value || "";
      const tag = document.getElementById("queryTagInput")?.value || state.queryTagDraft || "";
      if (tab) tab.soql = soql;
      state.queryTagDraft = tag;
      const status = document.getElementById("queryStatus");
      if (status) status.textContent = "Running…";
      pushLog(`SOQL start on ${state.org?.alias || "default"}`);
      // Overlap explain with the query so Query Cost is ready when results arrive.
      prefetchQueryCost(tab, soql);
      try {
        const result = await request("runSoql", { soql });
        if (tab) tab.result = result;
        state.error = null;
        state.resultFilter = "";
        state.resultSort = { column: null, dir: "asc" };
        saveQueryToHistory(soql, tag);
        pushLog(
          `SOQL done · ${result.records.length} rows · ${result.elapsedMs} ms · saved as “${tag.trim() || guessQueryTag(soql)}”`,
          "ok"
        );
        render();
      } catch (e) {
        clearTabQueryCost(tab);
        if (status) {
          status.textContent = e.message;
          status.className = "status err";
        }
        showError(e.message);
      }
    });
    document.getElementById("exportCsv")?.addEventListener("click", async () => {
      const pack = getExportFilteredRecords();
      if (!pack) return;
      try {
        await request("exportCsv", {
          columns: pack.columns,
          records: pack.records,
          filename: "soql-export.csv",
        });
        pushLog(`Downloaded CSV · ${pack.records.length} rows`, "ok");
      } catch (e) {
        showError(e.message);
      }
    });

    document.getElementById("toggleSoql")?.addEventListener("click", () => {
      const tab = currentExportTab();
      const input = document.getElementById("soqlInput");
      if (tab && input) tab.soql = input.value;
      state.soqlCollapsed = !state.soqlCollapsed;
      pushLog(state.soqlCollapsed ? "SOQL workspace collapsed" : "SOQL workspace expanded");
      render();
    });

    const filterInput = document.getElementById("resultFilter");
    if (filterInput) {
      filterInput.addEventListener("input", () => {
        state.resultFilter = filterInput.value;
        refreshResultTable();
      });
    }

    bindResultSortHeaders();

    bindIdMenu();

    bindSoqlAutocomplete();
    ensureObjectsLoaded().then(() => updateSoqlSuggestions());
  }

  function refreshResultTable() {
    const tab = currentExportTab();
    const result = tab?.result;
    const table = document.getElementById("resultTable");
    const status = document.getElementById("filterStatus");
    const side = document.getElementById("recordCountSide");
    if (!result || !table) return;
    const filtered = getSortedFilteredRecords(result.records, state.resultFilter, state.resultSort);
    if (status) status.textContent = `${filtered.length} / ${result.records.length} shown`;
    if (side) {
      side.innerHTML = `
        <span class="rc-label">Fetched</span>
        <span class="rc-value">${result.records.length}</span>
        <span class="rc-sub">of ${result.totalSize}${state.resultFilter ? ` · filtered ${filtered.length}` : ""}</span>
      `;
    }
    const theadRow = table.querySelector("thead tr");
    if (theadRow) {
      theadRow.innerHTML = result.columns.map((c) => renderSortableHeader(c)).join("");
      bindResultSortHeaders(theadRow);
    }
    const tbody = table.querySelector("tbody");
    if (!tbody) return;
    tbody.innerHTML = filtered
      .map(
        (r) =>
          `<tr>${result.columns
            .map((c) => renderResultCell(c, r[c], r))
            .join("")}</tr>`
      )
      .join("");
  }

  function highlightMatch(text, keyword) {
    const s = String(text ?? "");
    const q = (keyword || "").trim();
    if (!q) return esc(s);
    const lower = s.toLowerCase();
    const qi = q.toLowerCase();
    let out = "";
    let i = 0;
    while (i < s.length) {
      const idx = lower.indexOf(qi, i);
      if (idx === -1) {
        out += esc(s.slice(i));
        break;
      }
      out += esc(s.slice(i, idx));
      out += `<mark class="hl">${esc(s.slice(idx, idx + q.length))}</mark>`;
      i = idx + q.length;
    }
    return out;
  }

  async function ensureObjectsLoaded() {
    const meta = document.getElementById("suggestMeta");
    if (state.objects?.length) {
      if (meta) meta.textContent = `${state.objects.length} objects ready · Ctrl+Shift between SELECT and FROM inserts all fields`;
      return state.objects;
    }
    if (meta) meta.textContent = "Loading objects from org…";
    try {
      state.objects = await request("listObjects");
      if (meta) meta.textContent = `${state.objects.length} objects ready · type after FROM for objects, after SELECT for fields · Ctrl+Shift = all fields`;
    } catch (e) {
      if (meta) meta.textContent = `Could not load objects: ${e.message}`;
    }
    return state.objects || [];
  }

  async function ensureFields(objectName) {
    if (!objectName) return [];
    if (state.fieldCache[objectName]) return state.fieldCache[objectName];
    const desc = await request("describeObject", { name: objectName });
    state.fieldCache[objectName] = desc.fields || [];
    return state.fieldCache[objectName];
  }

  function getSoqlContext(soql, cursor) {
    const before = soql.slice(0, cursor);
    const fromMatch = before.match(/\bfrom\s+([a-zA-Z0-9_]*)$/i);
    if (fromMatch) {
      return { kind: "object", prefix: fromMatch[1] || "", objectName: null };
    }
    const obj = (soql.match(/\bfrom\s+([a-zA-Z0-9_]+)/i) || [])[1] || null;
    const selectMatch = before.match(/\bselect\b([\s\S]*)$/i);
    if (selectMatch && !/\bfrom\b/i.test(selectMatch[1])) {
      const chunk = selectMatch[1];
      const fieldPrefix = (chunk.match(/(?:^|,|\()\s*([a-zA-Z0-9_.]*)$/) || [])[1] || "";
      return { kind: "field", prefix: fieldPrefix, objectName: obj };
    }
    const whereMatch = before.match(/\b(?:where|and|or)\s+([a-zA-Z0-9_.]*)$/i);
    if (whereMatch && obj) {
      return { kind: "field", prefix: whereMatch[1] || "", objectName: obj };
    }
    const orderMatch = before.match(/\border\s+by\s+([a-zA-Z0-9_.]*)$/i);
    if (orderMatch && obj) {
      return { kind: "field", prefix: orderMatch[1] || "", objectName: obj };
    }
    return { kind: null, prefix: "", objectName: obj };
  }

  function renderSuggestPanel(items, kind) {
    const panel = document.getElementById("soqlSuggest");
    if (!panel) return;
    state.suggestItems = items;
    state.suggestKind = kind;
    state.suggestIndex = 0;
    if (!items.length) {
      panel.classList.add("hidden");
      panel.innerHTML = "";
      return;
    }
    panel.classList.remove("hidden");
    const title = kind === "object" ? "Objects suggestions:" : "Fields suggestions:";
    panel.innerHTML =
      `<div class="suggest-title">${title}</div><div class="suggest-list">` +
      items
        .map(
          (it, i) =>
            `<button type="button" class="suggest-item ${i === 0 ? "active" : ""}" data-suggest-idx="${i}" title="${esc(it.label || "")}">
              <span class="suggest-name">${esc(it.name)}</span>
            </button>`
        )
        .join("") +
      `</div>`;
    panel.querySelectorAll("[data-suggest-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        applySuggestion(Number(btn.getAttribute("data-suggest-idx")));
      });
    });
  }

  function applySuggestion(idx) {
    const input = document.getElementById("soqlInput");
    const item = state.suggestItems[idx];
    if (!input || !item) return;
    const soql = input.value;
    const cursor = input.selectionStart || 0;
    const ctx = getSoqlContext(soql, cursor);
    if (!ctx.kind) return;
    const start = cursor - (ctx.prefix || "").length;
    let insert = item.name;
    // In SELECT list, auto-append ", " so the next field can be picked immediately
    if (ctx.kind === "field" && isCursorBetweenSelectAndFrom(soql, cursor)) {
      const rest = soql.slice(cursor);
      if (!/^\s*,/.test(rest)) {
        insert += ", ";
      }
    }
    const next = soql.slice(0, start) + insert + soql.slice(cursor);
    input.value = next;
    const pos = start + insert.length;
    input.focus();
    input.setSelectionRange(pos, pos);
    const tab = currentExportTab();
    if (tab) tab.soql = next;
    renderSuggestPanel([], null);
    updateSoqlSuggestions();
  }

  async function updateSoqlSuggestions() {
    const input = document.getElementById("soqlInput");
    const meta = document.getElementById("suggestMeta");
    if (!input) return;
    const soql = input.value;
    const cursor = input.selectionStart || soql.length;
    const ctx = getSoqlContext(soql, cursor);
    if (!ctx.kind) {
      renderSuggestPanel([], null);
      if (meta && state.objects?.length) {
        meta.textContent = `${state.objects.length} objects ready · type after FROM for objects, after SELECT for fields · Ctrl+Shift = all fields`;
      }
      return;
    }
    const prefix = (ctx.prefix || "").toLowerCase();
    if (ctx.kind === "object") {
      await ensureObjectsLoaded();
      const items = (state.objects || [])
        .filter((o) => !prefix || o.name.toLowerCase().startsWith(prefix) || o.label.toLowerCase().includes(prefix))
        .slice(0, 40)
        .map((o) => ({ name: o.name, label: o.label + (o.custom ? " · custom" : "") }));
      renderSuggestPanel(items, "object");
      if (meta) meta.textContent = `Object suggestions · matching "${ctx.prefix || ""}" (${items.length})`;
      return;
    }
    if (ctx.kind === "field") {
      if (!ctx.objectName) {
        renderSuggestPanel([], null);
        if (meta) meta.textContent = "Add FROM ObjectName to get field suggestions";
        return;
      }
      try {
        if (meta) meta.textContent = `Loading fields for ${ctx.objectName}…`;
        const fields = await ensureFields(ctx.objectName);
        const items = fields
          .filter(
            (f) =>
              !prefix ||
              f.name.toLowerCase().startsWith(prefix) ||
              (f.label || "").toLowerCase().includes(prefix)
          )
          .slice(0, 50)
          .map((f) => ({ name: f.name, label: `${f.label} · ${f.type}` }));
        renderSuggestPanel(items, "field");
        if (meta) meta.textContent = `Field suggestions for ${ctx.objectName} · matching "${ctx.prefix || ""}" (${items.length})`;
      } catch (e) {
        renderSuggestPanel([], null);
        if (meta) meta.textContent = e.message;
      }
    }
  }

  function isCursorBetweenSelectAndFrom(soql, cursor) {
    const selectMatch = soql.match(/\bselect\b/i);
    const fromMatch = soql.match(/\bfrom\b/i);
    if (!selectMatch || fromMatch == null || selectMatch.index == null || fromMatch.index == null) {
      return false;
    }
    const selectEnd = selectMatch.index + selectMatch[0].length;
    return cursor >= selectEnd && cursor <= fromMatch.index;
  }

  function getFromObjectName(soql) {
    return (soql.match(/\bfrom\s+([a-zA-Z0-9_]+)/i) || [])[1] || null;
  }

  async function expandSelectAllFields() {
    const input = document.getElementById("soqlInput");
    const meta = document.getElementById("suggestMeta");
    if (!input || input.style.display === "none") return false;
    const soql = input.value;
    const cursor = input.selectionStart ?? 0;
    if (!isCursorBetweenSelectAndFrom(soql, cursor)) {
      if (meta) meta.textContent = "Place caret between SELECT and FROM, then press Ctrl+Shift to insert all fields";
      return false;
    }
    const objectName = getFromObjectName(soql);
    if (!objectName) {
      if (meta) meta.textContent = "Add FROM ObjectName first, then Ctrl+Shift to select all fields";
      showError("Add a FROM object before expanding fields.");
      return false;
    }
    try {
      if (meta) meta.textContent = `Loading all fields for ${objectName}…`;
      pushLog(`Expand SELECT * for ${objectName}`);
      const fields = await ensureFields(objectName);
      const selectable = fields
        .filter((f) => f.type !== "address" && f.type !== "location" && f.type !== "complexvalue")
        .map((f) => f.name);
      if (!selectable.length) {
        showError(`No selectable fields found for ${objectName}`);
        return false;
      }
      const selectMatch = soql.match(/\bselect\b/i);
      const fromMatch = soql.match(/\bfrom\b/i);
      const selectEnd = selectMatch.index + selectMatch[0].length;
      const fromStart = fromMatch.index;
      const fieldList = selectable.join(", ");
      const next = `${soql.slice(0, selectEnd)} ${fieldList} ${soql.slice(fromStart)}`;
      input.value = next;
      const tab = currentExportTab();
      if (tab) tab.soql = next;
      const newCursor = selectEnd + 1 + fieldList.length + 1;
      input.focus();
      input.setSelectionRange(newCursor, newCursor);
      renderSuggestPanel([], null);
      if (meta) {
        meta.textContent = `Inserted ${selectable.length} fields for ${objectName} · Ctrl+Shift between SELECT and FROM`;
      }
      pushLog(`SELECT expanded · ${selectable.length} fields on ${objectName}`, "ok");
      return true;
    } catch (e) {
      showError(e.message);
      if (meta) meta.textContent = e.message;
      return false;
    }
  }

  function bindSoqlAutocomplete() {
    const input = document.getElementById("soqlInput");
    if (!input) return;
    let timer = null;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(updateSoqlSuggestions, 120);
    };
    input.addEventListener("input", () => {
      const tab = currentExportTab();
      if (tab) tab.soql = input.value;
      schedule();
    });
    input.addEventListener("click", schedule);
    input.addEventListener("keyup", (e) => {
      if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return;
      schedule();
    });
    input.addEventListener("keydown", (e) => {
      // Ctrl+Shift (no other letter): expand all fields when cursor is between SELECT and FROM
      if (
        e.ctrlKey &&
        e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key === "Shift" || e.code === "ShiftLeft" || e.code === "ShiftRight")
      ) {
        e.preventDefault();
        e.stopPropagation();
        expandSelectAllFields();
        return;
      }
      const panel = document.getElementById("soqlSuggest");
      const open = panel && !panel.classList.contains("hidden") && state.suggestItems.length;
      if (!open) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        state.suggestIndex = Math.min(state.suggestIndex + 1, state.suggestItems.length - 1);
        highlightSuggest();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.suggestIndex = Math.max(state.suggestIndex - 1, 0);
        highlightSuggest();
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applySuggestion(state.suggestIndex);
      } else if (e.key === "Escape") {
        renderSuggestPanel([], null);
      }
    });
  }

  function highlightSuggest() {
    const panel = document.getElementById("soqlSuggest");
    if (!panel) return;
    panel.querySelectorAll(".suggest-item").forEach((el, i) => {
      el.classList.toggle("active", i === state.suggestIndex);
      if (i === state.suggestIndex) el.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  function bindImport() {
    document.getElementById("previewImport")?.addEventListener("click", async () => {
      const csv = document.getElementById("importCsv")?.value || "";
      try {
        const parsed = await request("parseCsv", { csv });
        state.importPreview = parsed;
        const el = document.getElementById("importPreview");
        if (el) {
          el.innerHTML = `<div class="banner ok">${parsed.records.length} rows · columns: ${esc(parsed.columns.join(", "))}</div>`;
        }
      } catch (e) {
        showError(e.message);
      }
    });
    document.getElementById("runImport")?.addEventListener("click", async () => {
      const status = document.getElementById("importStatus");
      const action = document.getElementById("importAction")?.value || "insert";
      const sobject = document.getElementById("importObject")?.value || "";
      if (state.org && state.org.isSandbox === false) {
        const label = state.org.alias || state.org.username || "production";
        const ok = window.confirm(
          `This targets PRODUCTION org "${label}".\n\nAction: ${action} on ${sobject || "records"}.\n\nProduction writes are blocked by default. Continue only if you enabled "Allow writes on production" and are ready to confirm the org alias.`
        );
        if (!ok) {
          if (status) {
            status.textContent = "Cancelled";
            status.className = "status";
          }
          return;
        }
      }
      if (status) status.textContent = "Importing…";
      try {
        const result = await request("importData", {
          action,
          sobject,
          externalIdField: document.getElementById("importExtId")?.value,
          csv: document.getElementById("importCsv")?.value,
        });
        if (status) {
          status.textContent = `Success ${result.success} · Failed ${result.failure}`;
          status.className = result.failure ? "status err" : "status ok";
        }
      } catch (e) {
        if (status) {
          status.textContent = e.message;
          status.className = "status err";
        }
      }
    });
  }

  function bindShowAll() {
    document.getElementById("loadShowAll")?.addEventListener("click", async () => {
      const recordId = document.getElementById("recordId")?.value?.trim();
      try {
        state.showAll = await request("showAllData", { recordId });
        state.error = null;
        render();
      } catch (e) {
        showError(e.message);
      }
    });
  }

  function bindObjects() {
    const filter = document.getElementById("objFilter");
    filter?.addEventListener("input", () => {
      const q = filter.value.toLowerCase();
      app.querySelectorAll("#objList .list-item").forEach((el) => {
        const name = el.getAttribute("data-obj") || "";
        el.style.display = name.toLowerCase().includes(q) ? "" : "none";
      });
    });
    app.querySelectorAll("[data-obj]").forEach((el) => {
      el.addEventListener("click", async () => {
        const name = el.getAttribute("data-obj");
        state.selectedObject = name;
        try {
          state.describe = await request("describeObject", { name });
          state.error = null;
          render();
        } catch (e) {
          showError(e.message);
        }
      });
    });
    document.getElementById("queryObject")?.addEventListener("click", () => {
      if (!state.describe) return;
      const fields = state.describe.fields.slice(0, 15).map((f) => f.name);
      const soql = `SELECT ${fields.join(", ")} FROM ${state.describe.name} LIMIT 20`;
      const id = Math.max(...state.exportTabs.map((t) => t.id)) + 1;
      state.exportTabs.push({ id, name: state.describe.name, soql, result: null });
      state.activeExport = id;
      state.tab = "export";
      render();
    });
  }

  function bindUsers() {
    const run = async () => {
      try {
        state.users = await request("searchUsers", {
          term: document.getElementById("userSearch")?.value || "",
        });
        state.error = null;
        render();
      } catch (e) {
        showError(e.message);
      }
    };
    document.getElementById("runUserSearch")?.addEventListener("click", run);
    document.getElementById("userSearch")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") run();
    });
    app.querySelectorAll(".open-user").forEach((btn) =>
      btn.addEventListener("click", () => {
        const base = state.org?.instanceUrl || "";
        const id = btn.getAttribute("data-id");
        if (base && id) request("openExternal", { url: `${base.replace(/\/$/, "")}/${id}` });
      })
    );
  }

  function bindRest() {
    app.querySelectorAll("[data-rest]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const input = document.getElementById("restPath");
        if (input) input.value = chip.getAttribute("data-rest");
      });
    });
    document.getElementById("runRest")?.addEventListener("click", async () => {
      try {
        state.restResult = await request("restRequest", {
          method: document.getElementById("restMethod")?.value,
          path: document.getElementById("restPath")?.value,
          body: document.getElementById("restBody")?.value,
        });
        state.error = null;
        render();
      } catch (e) {
        showError(e.message);
      }
    });
  }

  async function onTabEnter() {
    if (state.tab === "export") {
      await ensureObjectsLoaded();
    }
    if (state.tab === "objects" && !state.objects) {
      try {
        state.objects = await request("listObjects");
        render();
      } catch (e) {
        showError(e.message);
      }
    }
    if (state.tab === "users" && !(state.users || []).length) {
      try {
        state.users = await request("searchUsers", { term: "" });
        render();
      } catch (e) {
        showError(e.message);
      }
    }
    if (state.tab === "org") {
      try {
        state.orgInfo = await request("getOrgInfo");
        render();
      } catch (e) {
        showError(e.message);
      }
    }
    if (state.tab === "heatmap") {
      try {
        // Seeded by host after CSP pin remount — skip host request and render iframe.
        if (state.heatApiBase && document.getElementById("heatFrame")) {
          return;
        }
        if (state.heatApiBase && !document.getElementById("heatFrame")) {
          pushLog(
            `Heat Map connected · ${state.heatOrg || state.org?.alias || "default org"} · host ready`,
            "ok"
          );
          render();
          return;
        }
        pushLog("Starting Org Live Heat Map host…");
        const data = await request("ensureHeatMapHost", {
          org: state.org?.alias || "",
        });
        const nextBase = data?.apiBase || "";
        const nextOrg = data?.org || state.org?.alias || "";
        const changed =
          nextBase !== state.heatApiBase || nextOrg !== state.heatOrg;
        state.heatApiBase = nextBase;
        state.heatOrg = nextOrg;
        pushLog(
          `Heat Map connected · ${state.heatOrg || "default org"} · host ready`,
          "ok"
        );
        if (changed || !document.getElementById("heatFrame")) {
          render();
        }
      } catch (e) {
        showError(e.message || "Could not start Heat Map");
        pushLog(e.message || "Heat Map host failed", "error");
      }
    }
  }

  async function boot() {
    applyFont();
    applyZoom();
    applyNavWidth();
    render();
    try {
      pushLog("Connecting via Salesforce CLI…");
      const data = await request("ready");
      if (data.theme) setTheme(data.theme);
      state.org = data.org;
      state.orgs = data.orgs || [];
      state.error = data.org ? null : "No org connected. Authenticate with Salesforce CLI.";
      pushLog(
        data.org
          ? `Connected ${data.org.alias || data.org.username} · ${state.orgs.length} orgs`
          : "No org connected",
        data.org ? "ok" : "error"
      );
      render();
      onTabEnter();
    } catch (e) {
      state.error = e.message;
      pushLog(e.message, "error");
      render();
    }
  }

  boot();

  app.addEventListener("click", (e) => {
    const dismissBtn = e.target.closest("[data-dismiss-error]");
    if (dismissBtn) {
      e.preventDefault();
      dismissErrorBanner(dismissBtn);
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#idContextMenu") && !e.target.closest(".record-id-link")) {
      hideIdMenu();
    }
    if (state.historyOpen && !e.target.closest("#historyPick")) {
      state.historyOpen = false;
      const dd = document.getElementById("historyDropdown");
      const pick = document.getElementById("historyPick");
      if (dd) dd.classList.add("hidden");
      if (pick) pick.classList.remove("open");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideIdMenu();
      if (state.historyOpen) {
        state.historyOpen = false;
        const dd = document.getElementById("historyDropdown");
        const pick = document.getElementById("historyPick");
        if (dd) dd.classList.add("hidden");
        if (pick) pick.classList.remove("open");
      }
    }
  });
})();
