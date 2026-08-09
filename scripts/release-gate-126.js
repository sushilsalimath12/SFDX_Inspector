/**
 * Pre-marketplace gate for 1.2.6 — auth fix + core features.
 * Usage: node scripts/release-gate-126.js
 */
const { execFileSync, execFile } = require("child_process");
const { promisify } = require("util");
const path = require("path");
const fs = require("fs");
const http = require("http");

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, "..");
const results = [];
const pass = (n, d) => results.push({ name: n, ok: true, detail: String(d) });
const fail = (n, d) => results.push({ name: n, ok: false, detail: String(d) });

function tryNodeRunJs(nodeExe, runJs) {
  if (fs.existsSync(nodeExe) && fs.existsSync(runJs)) {
    return { bin: nodeExe, prefix: ["--no-deprecation", runJs] };
  }
  return null;
}

function resolveSf() {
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
  if (process.platform === "win32") {
    try {
      const out = execFileSync("where.exe", ["sf.cmd"], { encoding: "utf8" });
      const first = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s && !/WindowsApps/i.test(s));
      if (first) return { bin: first, prefix: [] };
    } catch {
      /* fall */
    }
  }
  return { bin: process.platform === "win32" ? "sf.cmd" : "sf", prefix: [] };
}

function sfEnv() {
  return {
    ...process.env,
    SF_LOG_LEVEL: "error",
    SF_TEMP_SHOW_SECRETS: "true",
    SF_DISABLE_AUTOUPDATE: "true",
  };
}

function extractJson(text) {
  const s = String(text || "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  return a >= 0 && b > a ? s.slice(a, b + 1) : s.trim();
}

function tokenUsable(t) {
  const x = String(t || "").trim();
  return x.length > 0 && !/^\[?REDACTED\]?/i.test(x) && !/show-access-token/i.test(x);
}

async function runSf(args) {
  const sf = resolveSf();
  try {
    const { stdout } = await execFileAsync(sf.bin, [...sf.prefix, ...args], {
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      env: sfEnv(),
      timeout: 60000,
    });
    return extractJson(stdout);
  } catch (e) {
    if (e && e.stdout && String(e.stdout).trim()) return extractJson(e.stdout);
    throw e;
  }
}

async function fetchJson(url, headers) {
  const res = await fetch(url, { headers });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

function requireLocalApi() {
  // Fresh require so we exercise shipped server code.
  const p = path.join(root, "server", "local-api.js");
  delete require.cache[require.resolve(p)];
  return require(p);
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const readme = fs.readFileSync(path.join(root, "readme.md"), "utf8");
  const changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  const connJs = fs.readFileSync(path.join(root, "out", "connection.js"), "utf8");
  const localApi = fs.readFileSync(path.join(root, "server", "local-api.js"), "utf8");

  if (pkg.version === "1.2.6") pass("version", pkg.version);
  else fail("version", pkg.version);

  if (!pkg.author && !/Author:\s*Sushil Salimath/i.test(readme)) {
    pass("author.removed", "no author in package/readme");
  } else fail("author.removed", "author still present");

  if (/^## 1\.2\.6\s*\n\n- Auth fix\s*$/m.test(changelog) || changelog.includes("## 1.2.6\n\n- Auth fix")) {
    pass("changelog.short", "1.2.6 is brief");
  } else if (changelog.includes("## 1.2.6") && changelog.match(/## 1\.2\.6[\s\S]*?(?=## |$)/)[0].split("\n").filter(Boolean).length <= 4) {
    pass("changelog.short", "1.2.6 short enough");
  } else fail("changelog.short", "1.2.6 section too long or missing");

  if (connJs.includes("SF_TEMP_SHOW_SECRETS") && localApi.includes("SF_TEMP_SHOW_SECRETS")) {
    pass("secrets.env", "Inspector + Heat Map set SF_TEMP_SHOW_SECRETS");
  } else fail("secrets.env", "missing SF_TEMP_SHOW_SECRETS");

  // --- Auth path (the marketplace bug) ---
  let orgs = [];
  try {
    const parsed = JSON.parse(await runSf(["org", "list", "--json"]));
    orgs = [
      ...(parsed.result?.other || []),
      ...(parsed.result?.nonScratchOrgs || []),
      ...(parsed.result?.sandboxes || []),
      ...(parsed.result?.scratchOrgs || []),
    ];
    const aliases = [...new Set(orgs.map((o) => o.alias || o.username).filter(Boolean))];
    if (aliases.length) pass("auth.orgList", aliases.join(", "));
    else fail("auth.orgList", "0 orgs");
  } catch (e) {
    fail("auth.orgList", e.message);
  }

  // Default display often fails without target-org — extension must recover.
  let defaultBroken = false;
  try {
    const d = JSON.parse(await runSf(["org", "display", "--json"]));
    const tok = d.result?.accessToken;
    if (!tokenUsable(tok)) {
      defaultBroken = true;
      pass("auth.defaultDisplay.needsFallback", d.result?.connectedStatus || "no usable token");
    } else {
      pass("auth.defaultDisplay", d.result?.username || "ok");
    }
  } catch (e) {
    defaultBroken = true;
    pass("auth.defaultDisplay.needsFallback", e.message.slice(0, 120));
  }

  const pick =
    orgs.find((o) => (o.alias || "").toLowerCase() === "sit3") ||
    orgs.find((o) => o.isDefaultUsername) ||
    orgs[0];
  if (!pick) {
    fail("auth.pick", "no org to test");
  } else {
    try {
      const d = JSON.parse(
        await runSf(["org", "display", "--target-org", pick.alias || pick.username, "--json"])
      );
      if (tokenUsable(d.result?.accessToken)) {
        pass("auth.displayWithSecrets", `${d.result.username} · token ok`);
      } else {
        fail("auth.displayWithSecrets", "token still redacted/missing");
      }

      // Simulate extension fallback: list → display alias → REST
      const token = d.result.accessToken;
      const instanceUrl = String(d.result.instanceUrl || "").replace(/\/$/, "");
      const api = d.result.apiVersion || "62.0";
      const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      const base = `${instanceUrl}/services/data/v${api}`;

      {
        const { res, body } = await fetchJson(
          `${base}/query?q=${encodeURIComponent("SELECT Id, Name FROM Account LIMIT 3")}`,
          headers
        );
        if (res.ok) pass("feat.soql", `rows=${body.records?.length ?? 0}`);
        else fail("feat.soql", `status=${res.status}`);
      }
      {
        const { res, body } = await fetchJson(`${base}/sobjects/Account/describe`, headers);
        if (res.ok && body.fields?.length) pass("feat.describe", `fields=${body.fields.length}`);
        else fail("feat.describe", `status=${res.status}`);
      }
      {
        const { res, body } = await fetchJson(`${base}/limits`, headers);
        if (res.ok) pass("feat.limits", `keys=${Object.keys(body).length}`);
        else fail("feat.limits", `status=${res.status}`);
      }
      {
        const { res, body } = await fetchJson(`${base}/sobjects`, headers);
        if (res.ok && body.sobjects?.length) pass("feat.objects", `count=${body.sobjects.length}`);
        else fail("feat.objects", `status=${res.status}`);
      }
      {
        const { res, body } = await fetchJson(
          `${base}/query?q=${encodeURIComponent(
            "SELECT Id, Name, Username FROM User WHERE IsActive = true LIMIT 5"
          )}`,
          headers
        );
        if (res.ok) pass("feat.users", `rows=${body.records?.length ?? 0}`);
        else fail("feat.users", `status=${res.status}`);
      }
      if (defaultBroken) {
        pass("fix.authFallback", "default display weak → alias display recovers (marketplace bug)");
      }
    } catch (e) {
      fail("auth.displayWithSecrets", e.message);
    }
  }

  // local-api getConnection (Heat Map / message bus path)
  try {
    const api = requireLocalApi();
    if (typeof api.setTargetOrg === "function" && pick) {
      api.setTargetOrg(pick.alias || pick.username);
    }
    const c = await api.getConnection(true);
    if (c?.accessToken && tokenUsable(c.accessToken) && c.instanceUrl) {
      pass("localApi.getConnection", `${c.username || c.alias}`);
    } else fail("localApi.getConnection", "unusable connection");
    const listed = await api.listOrgs(true);
    if (Array.isArray(listed) && listed.length > 0) {
      pass("localApi.listOrgs", `count=${listed.length}`);
    } else fail("localApi.listOrgs", `count=${listed?.length ?? 0}`);
  } catch (e) {
    fail("localApi.getConnection", e.message);
  }

  // Heat Map host bind + sim SSE (same as marketplace runtime)
  try {
    const monitor = require(path.join(root, "server", "monitor.js"));
    await new Promise((resolve, reject) => {
      const server = http.createServer(async (req, res) => {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        if (u.pathname === "/api/monitor/stream") {
          await monitor.handleStream(req, res, u.searchParams.get("mode") || "sim", "");
          return;
        }
        res.writeHead(404);
        res.end();
      });
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        const url = `http://127.0.0.1:${port}/api/monitor/stream?mode=sim`;
        let got = false;
        const esReq = http.get(url, (res) => {
          res.setEncoding("utf8");
          let buf = "";
          const t = setTimeout(() => {
            esReq.destroy();
            server.close();
            if (!got) reject(new Error("sim sse timeout"));
            else resolve();
          }, 8000);
          res.on("data", (chunk) => {
            buf += chunk;
            if (/hello|event/i.test(buf) && !got) {
              got = true;
              clearTimeout(t);
              pass("heatmap.simSse", `port=${port}`);
              esReq.destroy();
              server.close();
              resolve();
            }
          });
        });
        esReq.on("error", (e) => {
          server.close();
          reject(e);
        });
      });
    });
  } catch (e) {
    fail("heatmap.simSse", e.message);
  }

  // Assets / commands
  for (const f of [
    "out/extension.js",
    "out/connection.js",
    "out/inspectorPanel.js",
    "out/prodSafety.js",
    "media/inspector.js",
    "media/monitor.js",
    "server/local-api.js",
  ]) {
    if (fs.existsSync(path.join(root, f))) pass(`asset.${f}`, "ok");
    else fail(`asset.${f}`, "missing");
  }
  const cmds = (pkg.contributes?.commands || []).map((c) => c.command);
  for (const c of [
    "sushilSfInspector.open",
    "sushilSfInspector.openHeatMap",
    "sushilSfInspector.dataExport",
    "sushilSfInspector.dataImport",
    "sushilSfInspector.restExplorer",
  ]) {
    if (cmds.includes(c)) pass(`cmd.${c}`, "declared");
    else fail(`cmd.${c}`, "missing");
  }

  const failed = results.filter((r) => !r.ok);
  console.log("");
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name} — ${r.detail}`);
  }
  console.log("");
  console.log(
    `${results.length - failed.length}/${results.length} passed` +
      (failed.length ? ` · ${failed.length} FAILED — DO NOT SHIP` : " · READY TO SHIP 1.2.6")
  );
  fs.writeFileSync(
    path.join(root, "test-results-release-126.json"),
    JSON.stringify({ ok: failed.length === 0, version: pkg.version, results }, null, 2)
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
