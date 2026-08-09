/**
 * Heat Map pre-release checks: sim SSE, live SSE, listOrgs, scroll CSS, IDE CSP.
 * Usage: node scripts/heatmap-live-test.js [orgAlias]
 */
const http = require("http");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const orgAlias = process.argv[2] || process.env.SF_TARGET_ORG || "uat";

const mon = require(path.join(root, "server", "monitor.js"));
const api = require(path.join(root, "server", "local-api.js"));

const results = [];
const pass = (n, d) => {
  results.push({ name: n, ok: true, detail: String(d) });
  console.log(`PASS  ${n} — ${d}`);
};
const fail = (n, d) => {
  results.push({ name: n, ok: false, detail: String(d) });
  console.log(`FAIL  ${n} — ${d}`);
};

function readSseUntil(url, { timeoutMs, predicate }) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ ok: false, detail: `timeout ${timeoutMs}ms`, buf });
      try {
        req.destroy();
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    let buf = "";
    const req = http.get(url, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buf += chunk;
        if (predicate(buf)) {
          clearTimeout(timer);
          resolve({ ok: true, detail: buf.slice(0, 500), buf });
          req.destroy();
        }
      });
      res.on("end", () => {
        clearTimeout(timer);
        resolve({ ok: false, detail: "stream ended", buf });
      });
      res.on("error", (e) => {
        clearTimeout(timer);
        resolve({ ok: false, detail: e.message, buf });
      });
    });
    req.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: e.message, buf: "" });
    });
  });
}

function checkStaticAssets() {
  for (const f of [
    "media/monitor.html",
    "media/monitor.js",
    "media/monitor.css",
    "out/monitorPanel.js",
    "out/monitorHost.js",
    "server/monitor.js",
    "server/local-api.js",
  ]) {
    if (fs.existsSync(path.join(root, f))) pass(`asset:${f}`, "present");
    else fail(`asset:${f}`, "missing");
  }
}

function checkScrollCss() {
  const css = fs.readFileSync(path.join(root, "media", "monitor.css"), "utf8");
  const js = fs.readFileSync(path.join(root, "media", "monitor.js"), "utf8");
  if (css.includes(".app-shell") && /overflow-y:\s*auto/.test(css)) {
    pass("scroll.css", "app-shell overflow-y auto");
  } else {
    fail("scroll.css", "missing app-shell scroll container");
  }
  if (/--monitor-zoom/.test(css) && /setProperty\(\s*["']--monitor-zoom["']/.test(js)) {
    pass("scroll.zoom", "scale-based zoom via --monitor-zoom");
  } else if (/style\.zoom\s*=/.test(js)) {
    fail("scroll.zoom", "body.style.zoom still primary — breaks IDE scroll");
  } else {
    fail("scroll.zoom", "zoom wiring missing");
  }
  if (/alert-banner\[hidden\]/.test(css) && /display:\s*none\s*!important/.test(css)) {
    pass("banner.hidden", "alert-banner[hidden] forced hidden");
  } else {
    fail("banner.hidden", "alert banner can leak in IDE webviews");
  }
}

function checkIdeCsp() {
  const src = fs.readFileSync(path.join(root, "src", "monitorPanel.ts"), "utf8");
  if (/127\.0\.0\.1:\*/.test(src) && !/u\.origin/.test(src)) {
    fail("ide.csp", "connect-src still uses 127.0.0.1:* without exact origin");
  } else if (/u\.origin/.test(src) || /connectHost/.test(src)) {
    pass("ide.csp", "exact loopback origin pinned for EventSource");
  } else {
    fail("ide.csp", "could not verify CSP port pinning");
  }
  if (/ViewColumn\.Active/.test(src)) {
    pass("ide.exclusive", "Heat Map opens Active column");
  } else {
    fail("ide.exclusive", "missing ViewColumn.Active");
  }
  const html = fs.readFileSync(path.join(root, "media", "monitor.html"), "utf8");
  if (html.includes('id="appShell"') && html.includes("app-shell-inner")) {
    pass("scroll.html", "app-shell wrapper present");
  } else {
    fail("scroll.html", "monitor.html missing app-shell");
  }
}

async function main() {
  checkStaticAssets();
  checkScrollCss();
  checkIdeCsp();

  api.setTargetOrg(orgAlias);

  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/api/monitor/stream") {
      const mode = u.searchParams.get("mode") === "live" ? "live" : "sim";
      const org = u.searchParams.get("org") || "";
      void mon.handleStream(req, res, mode, org);
      return;
    }
    if (u.pathname === "/api/message" && req.method === "POST") {
      let raw = "";
      for await (const c of req) raw += c;
      const msg = JSON.parse(raw || "{}");
      const r = await api.handleMessage(msg.type, msg.payload);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(r));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve, reject) => {
    srv.listen(0, "127.0.0.1", (err) => (err ? reject(err) : resolve()));
  });
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  pass("host.bind", base);

  // Simulation stream
  {
    const started = Date.now();
    const r = await readSseUntil(`${base}/api/monitor/stream?mode=sim`, {
      timeoutMs: 10000,
      predicate: (b) => b.includes('"type":"hello"') && b.includes('"type":"event"'),
    });
    if (r.ok) pass("sim.sse", `hello+event in ${Date.now() - started}ms`);
    else fail("sim.sse", r.detail);
  }

  // Live stream
  {
    const started = Date.now();
    const r = await readSseUntil(
      `${base}/api/monitor/stream?mode=live&org=${encodeURIComponent(orgAlias)}`,
      {
        timeoutMs: 60000,
        predicate: (b) =>
          b.includes('"type":"hello"') ||
          b.includes('"type":"error"') ||
          b.includes('"type":"fatal"'),
      }
    );
    if (!r.ok) fail("live.sse", r.detail);
    else if (r.buf.includes('"type":"error"') || r.buf.includes('"type":"fatal"')) {
      fail("live.sse", r.buf.match(/"message":"[^"]+"/)?.[0] || "error/fatal");
    } else {
      pass("live.sse", `hello in ${Date.now() - started}ms org=${orgAlias}`);
      // Wait for at least one kpi or coverage after hello
      const r2 = await readSseUntil(
        `${base}/api/monitor/stream?mode=live&org=${encodeURIComponent(orgAlias)}`,
        {
          timeoutMs: 20000,
          predicate: (b) =>
            b.includes('"type":"kpi"') ||
            b.includes('"type":"coverage"') ||
            b.includes('"type":"event"'),
        }
      );
      if (r2.ok) pass("live.poll", "kpi/coverage/event received");
      else fail("live.poll", r2.detail);
    }
  }

  // listOrgs
  try {
    const r = await api.handleMessage("listOrgs", {});
    if (r.data?.orgs?.length) pass("listOrgs", `count=${r.data.orgs.length}`);
    else fail("listOrgs", "empty");
  } catch (e) {
    fail("listOrgs", e.message);
  }

  // getConnection via ready
  try {
    api.setTargetOrg(orgAlias);
    const r = await api.handleMessage("ready", {});
    if (r.data?.org?.instanceUrl) pass("ready.conn", r.data.org.alias || r.data.org.username);
    else fail("ready.conn", r.error || "no org");
  } catch (e) {
    fail("ready.conn", e.message);
  }

  srv.close();
  const failed = results.filter((x) => !x.ok).length;
  const out = path.join(root, "test-results-heatmap.json");
  fs.writeFileSync(out, JSON.stringify({ results, failed }, null, 2));
  console.log(`\n${results.length - failed}/${results.length} passed → ${out}\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
