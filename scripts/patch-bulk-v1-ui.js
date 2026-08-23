const fs = require("fs");
const p = "media/inspector.js";
let s = fs.readFileSync(p, "utf8");

// Ensure state fields
if (!s.includes("jobView:")) {
  s = s.replace(
    /jobTrackError:\s*null,/,
    'jobTrackError: null,\n    jobView: "json",\n    jobBulkTables: null,\n    jobBulkTablesBusy: false,'
  );
}

const marker = 'document.getElementById("btnCopyJobOut")';
const idx = s.indexOf(marker);
if (idx < 0) {
  console.error("btnCopyJobOut not found");
  process.exit(1);
}

// Insert handlers before btnCopyJobOut if missing
if (!s.includes("btnLoadBulkV1Records")) {
  const insert = `
    document.querySelectorAll("[data-job-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.jobView = btn.getAttribute("data-job-view") || "json";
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
        if (state.jobView === "json") state.jobView = "response";
        pushLog(
          \`Loaded Bulk v1 tables · \${state.jobBulkTables.requestRows.length} request · \${state.jobBulkTables.responseRows.length} response · \${state.jobBulkTables.successCount} ok / \${state.jobBulkTables.failureCount} err\`,
          state.jobBulkTables.failureCount ? "error" : "ok"
        );
        render();
      } catch (e) {
        state.jobBulkTablesBusy = false;
        render();
        showError(e.message || "Could not load Bulk v1 records");
      }
    });

    `;
  s = s.slice(0, idx) + insert + s.slice(idx);
}

// Reset tables on track
if (!s.includes("state.jobBulkTables = null;") || s.indexOf("state.jobBulkTables = null;") > s.indexOf('pushLog(`Tracking job')) {
  s = s.replace(
    /state\.jobTrackBusy = true;\s*state\.jobTrackError = null;\s*state\.error = null;/,
    'state.jobTrackBusy = true;\n      state.jobTrackError = null;\n      state.jobBulkTables = null;\n      state.jobView = "json";\n      state.error = null;'
  );
}

// Align property names used in renderJobs with API (batchCount vs batchCount)
// API returns batchCount, successCount, failureCount - UI already uses those

// Fix helper name if mismatch
if (s.includes("isBulkV1Kind(") && !s.includes("function isBulkV1Kind")) {
  s = s.replace(/function isBulkV1Kind/, "function isBulkV1Kind");
}
if (s.includes("isBulkV1Kind(") && s.includes("function isBulkV1Kind")) {
  // render uses isBulkV1Kind but function is isBulkV1Kind — normalize to isBulkV1Kind
  // check
}

// Normalize isBulkV1Kind vs isBulkV1Kind
const hasFnA = s.includes("function isBulkV1Kind");
const hasFnB = s.includes("function isBulkV1Kind");
console.log({ hasFnA, hasFnB, hasLoad: s.includes("btnLoadBulkV1Records"), hasJobView: s.includes("jobView:") });

fs.writeFileSync(p, s);
console.log("patched");
