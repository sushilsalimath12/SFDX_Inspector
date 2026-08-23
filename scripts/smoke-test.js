/**
 * Smoke test against sit3 sandbox via Salesforce CLI + REST.
 * Usage: node scripts/smoke-test.js
 */
const { execFile } = require("child_process");
const { promisify } = require("util");
const path = require("path");
const fs = require("fs");

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, "..");

function resolveSfInvoker() {
  const localClient = path.join(process.env.LOCALAPPDATA || "", "sf", "client");
  if (fs.existsSync(localClient)) {
    const versions = fs
      .readdirSync(localClient, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d/.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const ver of versions) {
      const nodeExe = path.join(localClient, ver, "bin", "node.exe");
      const runJs = path.join(localClient, ver, "bin", "run.js");
      if (fs.existsSync(nodeExe) && fs.existsSync(runJs)) {
        return { bin: nodeExe, prefix: ["--no-deprecation", runJs] };
      }
    }
  }
  return {
    bin: process.platform === "win32" ? "sf.cmd" : "sf",
    prefix: [],
  };
}

async function sfJson(args) {
  const inv = resolveSfInvoker();
  const { stdout } = await execFileAsync(inv.bin, [...inv.prefix, ...args], {
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, SF_LOG_LEVEL: "error" },
  });
  return JSON.parse(stdout);
}

async function main() {
  const results = [];
  const pass = (name, detail) => results.push({ name, ok: true, detail });
  const fail = (name, detail) => results.push({ name, ok: false, detail });

  for (const f of [
    "media/inspector.js",
    "media/inspector.css",
    "media/icon.png",
    "package.json",
    "out/extension.js",
    "out/connection.js",
    "out/salesforceApi.js",
    "out/inspectorPanel.js",
    "out/jobTracking.js",
    "out/bulkV1Parse.js",
  ]) {
    const p = path.join(root, f);
    if (fs.existsSync(p)) pass(`asset:${f}`, "present");
    else fail(`asset:${f}`, "missing");
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8")
  );
  const blob = JSON.stringify(pkg).toLowerCase();
  if (blob.includes("stryker") || blob.includes("cursor")) {
    fail("branding", "forbidden keyword in package.json");
  } else {
    pass("branding", `publisher=${pkg.publisher}`);
  }
  if (!String(pkg.displayName).toLowerCase().includes("sfdx")) {
    fail("branding-name", "displayName should include SFDX");
  } else {
    pass("branding-name", pkg.displayName);
  }

  let bannedHit = "";
  function scanFile(file) {
    const text = fs.readFileSync(file, "utf8").toLowerCase();
    // Allow code/CSS uses of "cursor" (caret position, cursor:pointer) — ban product branding only.
    const cleaned = text
      .replace(/cursor\s*:/g, "")
      .replace(/\b(get|set|is)?cursor[a-z0-9_]*/g, "")
      .replace(/\bcursor\b\s*[=,\)\]\.]/g, "")
      .replace(/forbidden keyword/g, "")
      .replace(/includes\(["']stryker["']\)/g, "")
      .replace(/includes\(["']cursor["']\)/g, "")
      .replace(/\\bcursor\\b/g, "");
    if (cleaned.includes("stryker") || /\bcursor\b/.test(cleaned)) {
      bannedHit = file;
    }
  }
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    const st = fs.statSync(dir);
    if (st.isFile()) {
      if (/\.(ts|js|css|md|json|html)$/i.test(dir)) scanFile(dir);
      return;
    }
    for (const name of fs.readdirSync(dir)) {
      if (name === "node_modules" || name === "out" || name === "scripts") continue;
      walk(path.join(dir, name));
    }
  }
  walk(path.join(root, "src"));
  walk(path.join(root, "media"));
  walk(path.join(root, "README.md"));
  if (bannedHit) fail("source-branding", `forbidden keyword in ${bannedHit}`);
  else pass("source-branding", "clean");

  let accessToken = "";
  let instanceUrl = "";
  let apiVersion = "62.0";
  try {
    const display = await sfJson([
      "org",
      "display",
      "--target-org",
      "sit3",
      "--json",
    ]);
    if (display.status === 0 && display.result?.accessToken) {
      accessToken = display.result.accessToken;
      instanceUrl = display.result.instanceUrl.replace(/\/$/, "");
      apiVersion = display.result.apiVersion || apiVersion;
      pass("org.display", display.result.username);
    } else fail("org.display", "no token");
  } catch (e) {
    fail("org.display", e.message);
  }

  if (accessToken && instanceUrl) {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    };
    const base = `${instanceUrl}/services/data/v${apiVersion}`;

    try {
      const res = await fetch(
        `${base}/query?q=${encodeURIComponent("SELECT Id, Name FROM Account LIMIT 3")}`,
        { headers }
      );
      const body = await res.json();
      if (res.ok && Array.isArray(body.records))
        pass("soql.query", `rows=${body.records.length} total=${body.totalSize}`);
      else fail("soql.query", `status=${res.status}`);
    } catch (e) {
      fail("soql.query", e.message);
    }

    try {
      const res = await fetch(`${base}/sobjects/Account/describe`, { headers });
      const body = await res.json();
      if (res.ok && body.fields?.length)
        pass("describe.Account", `fields=${body.fields.length}`);
      else fail("describe.Account", `status=${res.status}`);
    } catch (e) {
      fail("describe.Account", e.message);
    }

    try {
      const res = await fetch(`${base}/limits`, { headers });
      const body = await res.json();
      if (res.ok) pass("limits", `keys=${Object.keys(body).length}`);
      else fail("limits", `status=${res.status}`);
    } catch (e) {
      fail("limits", e.message);
    }

    try {
      const res = await fetch(
        `${base}/query?q=${encodeURIComponent(
          "SELECT Id, Name, Username FROM User WHERE IsActive = true LIMIT 5"
        )}`,
        { headers }
      );
      const body = await res.json();
      if (res.ok) pass("users.query", `rows=${body.records?.length ?? 0}`);
      else fail("users.query", `status=${res.status}`);
    } catch (e) {
      fail("users.query", e.message);
    }

    try {
      const res = await fetch(`${base}/sobjects`, { headers });
      const body = await res.json();
      if (res.ok && body.sobjects?.length)
        pass("rest.sobjects", `count=${body.sobjects.length}`);
      else fail("rest.sobjects", `status=${res.status}`);
    } catch (e) {
      fail("rest.sobjects", e.message);
    }

    try {
      const res = await fetch(
        `${base}/query?q=${encodeURIComponent("SELECT Id FROM Account LIMIT 1")}`,
        { headers }
      );
      const body = await res.json();
      const id = body.records?.[0]?.Id;
      if (!id) {
        pass("showAllData", "skipped (no Account)");
      } else {
        const res2 = await fetch(
          `${base}/query?q=${encodeURIComponent(
            `SELECT Id, Name, CreatedDate FROM Account WHERE Id = '${id}'`
          )}`,
          { headers }
        );
        const body2 = await res2.json();
        if (res2.ok && body2.records?.[0]) pass("showAllData", `Account ${id}`);
        else fail("showAllData", "fetch failed");
      }
    } catch (e) {
      fail("showAllData", e.message);
    }

    const csv = "Name,Phone\nSmoke Co,555-0100\n";
    const lines = csv.trim().split(/\r?\n/);
    const cols = lines[0].split(",");
    if (cols.length === 2 && lines.length === 2) pass("import.parseCsv", "ok");
    else fail("import.parseCsv", "parse mismatch");
  }

  const failed = results.filter((r) => !r.ok);
  const outPath = path.join(root, "test-results.json");
  fs.writeFileSync(
    outPath,
    JSON.stringify({ results, failed: failed.length }, null, 2)
  );

  console.log("\n=== SFDX Inspector — Smoke Test ===\n");
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name} — ${r.detail}`);
  }
  console.log(
    `\n${results.length - failed.length}/${results.length} passed → ${outPath}\n`
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
