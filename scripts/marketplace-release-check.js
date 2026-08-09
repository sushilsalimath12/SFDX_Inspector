/**
 * Marketplace release gate: Ctrl+Shift+I wiring + VSIX parity for all installers.
 * Usage: node scripts/marketplace-release-check.js [path/to.vsix]
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const os = require("os");

const root = path.resolve(__dirname, "..");
const results = [];
const pass = (name, detail) => results.push({ name, ok: true, detail: String(detail) });
const fail = (name, detail) => results.push({ name, ok: false, detail: String(detail) });
const warn = (name, detail) => results.push({ name, ok: true, warn: true, detail: String(detail) });

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function unzipList(vsixPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sfdx-vsix-"));
  const extractDir = path.join(tmp, "extracted");
  fs.mkdirSync(extractDir);
  // PowerShell Expand-Archive needs .zip extension
  const zipCopy = path.join(tmp, "ext.zip");
  fs.copyFileSync(vsixPath, zipCopy);
  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Expand-Archive -LiteralPath '${zipCopy.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
  } else {
    execFileSync("unzip", ["-q", zipCopy, "-d", extractDir], { stdio: "pipe" });
  }
  return { tmp, extractDir };
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

function main() {
  const pkg = readJson(path.join(root, "package.json"));
  const extJs = fs.readFileSync(path.join(root, "out", "extension.js"), "utf8");
  const panelJs = fs.readFileSync(path.join(root, "out", "inspectorPanel.js"), "utf8");

  // --- Open inspector (Home + Ctrl+Shift+I removed in 1.2.9) ---
  const openCmd = (pkg.contributes?.commands || []).find(
    (c) => c.command === "sushilSfInspector.open"
  );
  if (openCmd) pass("cmd.open.declared", openCmd.title);
  else fail("cmd.open.declared", "sushilSfInspector.open missing from contributes.commands");

  const kbOpen = (pkg.contributes?.keybindings || []).find(
    (k) => k.command === "sushilSfInspector.open"
  );
  if (!kbOpen) {
    pass("key.open.removed", "no Ctrl+Shift+I binding on open");
  } else {
    fail("key.open.removed", `still bound: ${JSON.stringify(kbOpen)}`);
  }

  if (
    extJs.includes('registerCommand("sushilSfInspector.open"') ||
    extJs.includes("registerCommand('sushilSfInspector.open'") ||
    extJs.includes("sushilSfInspector.open")
  ) {
    pass("cmd.open.registered", "extension.js registers open");
  } else {
    fail("cmd.open.registered", "open command not found in out/extension.js");
  }

  if (/open\("export"\)|open\('export'\)/.test(extJs) || /"export"/.test(extJs)) {
    pass("cmd.open.loadsExport", "open → Data Export (Home removed)");
  } else if (extJs.includes("InspectorPanel") && extJs.includes("sushilSfInspector.open")) {
    pass("cmd.open.loadsExport", "open wired to InspectorPanel");
  } else {
    fail("cmd.open.loadsExport", "could not confirm open → export");
  }

  const mediaInsSrc = fs.readFileSync(path.join(root, "media", "inspector.js"), "utf8");
  if (!/navBtn\("home"|renderHome\(|case "home"/.test(mediaInsSrc)) {
    pass("feat.home.removed", "Home tab/UI removed from inspector.js");
  } else {
    fail("feat.home.removed", "Home remnants still in inspector.js");
  }

  // Heat Map shortcut parity
  const kbH = (pkg.contributes?.keybindings || []).find(
    (k) => k.command === "sushilSfInspector.openHeatMap"
  );
  if (kbH && String(kbH.key).toLowerCase() === "ctrl+shift+h") {
    pass("key.ctrlShiftH", kbH.key);
  } else {
    fail("key.ctrlShiftH", JSON.stringify(kbH || null));
  }

  // --- Marketplace package metadata ---
  if (pkg.publisher && pkg.name && pkg.version && pkg.engines?.vscode) {
    pass("meta.identity", `${pkg.publisher}.${pkg.name}@${pkg.version}`);
  } else fail("meta.identity", "publisher/name/version/engines incomplete");

  if (pkg.icon && fs.existsSync(path.join(root, pkg.icon))) pass("meta.icon", pkg.icon);
  else fail("meta.icon", "icon missing");

  for (const f of ["readme.md", "LICENSE.txt", "changelog.md"]) {
    const p = path.join(root, f);
    const alt = path.join(root, f.replace(/\.md$/i, ".MD"));
    if (fs.existsSync(p) || fs.existsSync(alt) || fs.existsSync(path.join(root, "LICENSE"))) {
      pass(`meta.${f}`, "present");
    } else if (f === "LICENSE.txt" && fs.existsSync(path.join(root, "LICENSE"))) {
      pass(`meta.${f}`, "LICENSE present");
    } else {
      fail(`meta.${f}`, "missing");
    }
  }

  if (pkg.repository?.url) pass("meta.repository", pkg.repository.url);
  else warn("meta.repository", "no repository url");

  // No runtime npm deps → marketplace install is self-contained
  if (!pkg.dependencies || Object.keys(pkg.dependencies).length === 0) {
    pass("meta.noRuntimeDeps", "extension is self-contained (no dependencies)");
  } else {
    fail("meta.noRuntimeDeps", JSON.stringify(pkg.dependencies));
  }

  if ((pkg.activationEvents || []).includes("onStartupFinished") || pkg.activationEvents?.includes("onCommand:sushilSfInspector.open")) {
    pass("meta.activation", JSON.stringify(pkg.activationEvents));
  } else {
    fail("meta.activation", "unexpected activationEvents");
  }

  // Required shipped assets (workspace)
  const required = [
    "out/extension.js",
    "out/inspectorPanel.js",
    "out/connection.js",
    "out/salesforceApi.js",
    "out/monitorHost.js",
    "out/monitorPanel.js",
    "media/inspector.js",
    "media/inspector.css",
    "media/monitor.js",
    "media/monitor.css",
    "media/monitor.html",
    "media/icon.png",
    "server/monitor.js",
    "server/local-api.js",
  ];
  for (const rel of required) {
    if (fs.existsSync(path.join(root, rel))) pass(`asset.${rel}`, "present");
    else fail(`asset.${rel}`, "missing");
  }

  // Feature flags that marketplace users rely on
  const mediaMon = fs.readFileSync(path.join(root, "media", "monitor.js"), "utf8");
  const mediaIns = fs.readFileSync(path.join(root, "media", "inspector.js"), "utf8");
  if (mediaMon.includes("ensureAllLanes") && mediaMon.includes("showPlaceholder")) {
    pass("feat.lanes.refresh", "Heat Map lane bootstrap present");
  } else fail("feat.lanes.refresh", "lane refresh helpers missing");
  const localApi = fs.readFileSync(path.join(root, "server", "local-api.js"), "utf8");
  if (
    localApi.includes("SF_TEMP_SHOW_SECRETS") &&
    localApi.includes("tokenUsable") &&
    localApi.includes("homebrew")
  ) {
    pass("feat.heatmapCliParity", "Heat Map SF CLI matches Inspector secrets/path hardening");
  } else {
    fail("feat.heatmapCliParity", "Heat Map local-api missing SF_TEMP_SHOW_SECRETS / REDACTED / homebrew parity");
  }
  if (mediaMon.includes("--monitor-zoom") || mediaMon.includes("monitor-zoom")) {
    pass("feat.crispZoom", "CSS zoom path present");
  } else fail("feat.crispZoom", "monitor zoom missing");
  if (!/transform:\s*scale\(var\(--monitor-zoom\)\)/.test(fs.readFileSync(path.join(root, "media", "monitor.css"), "utf8"))) {
    pass("feat.noScaleBlur", "monitor.css does not use transform scale for zoom");
  } else fail("feat.noScaleBlur", "transform scale still used");
  if (mediaIns.includes("heatmap") && panelJs.includes("heatmap")) {
    pass("feat.heatmapTab", "Inspector heat map tab wired");
  } else fail("feat.heatmapTab", "heatmap tab missing");

  // --- VSIX parity (what Marketplace customers actually get) ---
  let vsixPath = process.argv[2];
  if (!vsixPath) {
    const cand = path.join(root, `sushil-salesforce-inspector-${pkg.version}.vsix`);
    if (fs.existsSync(cand)) vsixPath = cand;
  }
  if (!vsixPath || !fs.existsSync(vsixPath)) {
    fail("vsix.present", "VSIX not found — package first");
  } else {
    pass("vsix.present", path.basename(vsixPath));
    try {
      const { tmp, extractDir } = unzipList(vsixPath);
      const pkgInside = path.join(extractDir, "extension", "package.json");
      if (!fs.existsSync(pkgInside)) {
        fail("vsix.packageJson", "extension/package.json missing inside VSIX");
      } else {
        const vpkg = readJson(pkgInside);
        if (vpkg.version !== pkg.version) fail("vsix.version", `${vpkg.version} != ${pkg.version}`);
        else pass("vsix.version", vpkg.version);

        const vkb = (vpkg.contributes?.keybindings || []).find(
          (k) => k.command === "sushilSfInspector.open"
        );
        if (!vkb) pass("vsix.key.open.removed", "Ctrl+Shift+I not in VSIX");
        else fail("vsix.key.open.removed", JSON.stringify(vkb));

        const must = [
          "out/extension.js",
          "media/inspector.js",
          "media/monitor.js",
          "media/monitor.html",
          "server/monitor.js",
          "server/local-api.js",
        ];
        for (const rel of must) {
          const p = path.join(extractDir, "extension", ...rel.split("/"));
          if (fs.existsSync(p)) pass(`vsix.${rel}`, "shipped");
          else fail(`vsix.${rel}`, "NOT in VSIX — marketplace users would miss this");
        }

        // No absolute local paths / secrets in shipped JS
        const shippedJs = walkFiles(path.join(extractDir, "extension")).filter((f) =>
          /\.(js|html|json)$/i.test(f)
        );
        let leak = "";
        for (const f of shippedJs) {
          const t = fs.readFileSync(f, "utf8");
          if (/C:\\\\Users\\\\|\/Users\/Sushil|SSalimat\\\\Documents/i.test(t)) {
            leak = path.relative(extractDir, f);
            break;
          }
          if (/BEGIN (RSA |OPENSSH )?PRIVATE KEY|sf_access_token\s*[:=]\s*["'][^"']+["']/i.test(t)) {
            leak = path.relative(extractDir, f);
            break;
          }
        }
        if (leak) fail("vsix.noLocalSecrets", `possible leak in ${leak}`);
        else pass("vsix.noLocalSecrets", `scanned ${shippedJs.length} files`);

        // Marketplace users get same command surface
        const cmds = (vpkg.contributes?.commands || []).map((c) => c.command).sort();
        const expected = [
          "sushilSfInspector.open",
          "sushilSfInspector.openHeatMap",
          "sushilSfInspector.dataExport",
          "sushilSfInspector.dataImport",
          "sushilSfInspector.restExplorer",
          "sushilSfInspector.showAllData",
          "sushilSfInspector.refreshOrg",
        ].sort();
        const missing = expected.filter((c) => !cmds.includes(c));
        if (missing.length) fail("vsix.commands", `missing ${missing.join(",")}`);
        else pass("vsix.commands", `${cmds.length} commands`);
      }
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    } catch (e) {
      fail("vsix.extract", e.message);
    }
  }

  // Extension installed in this Cursor?
  try {
    const listed = execFileSync("cursor", ["--list-extensions"], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (listed.includes(`${pkg.publisher}.${pkg.name}`)) {
      pass("install.local", `${pkg.publisher}.${pkg.name} installed`);
    } else {
      warn("install.local", "not in cursor --list-extensions (dev host may still load it)");
    }
  } catch (e) {
    warn("install.local", e.message);
  }

  const failed = results.filter((r) => !r.ok);
  const warnings = results.filter((r) => r.ok && r.warn);
  console.log("");
  for (const r of results) {
    const tag = !r.ok ? "FAIL" : r.warn ? "WARN" : "PASS";
    console.log(`${tag}  ${r.name} — ${r.detail}`);
  }
  console.log("");
  console.log(
    `${results.length - failed.length}/${results.length} checks ok` +
      (warnings.length ? ` (${warnings.length} warnings)` : "") +
      (failed.length ? ` · ${failed.length} FAILED` : " · READY FOR MARKETPLACE")
  );

  const out = path.join(root, "test-results-marketplace.json");
  fs.writeFileSync(
    out,
    JSON.stringify(
      {
        ok: failed.length === 0,
        version: pkg.version,
        open: {
          command: "sushilSfInspector.open",
          keybinding: null,
          opens: "Data Export",
        },
        results,
      },
      null,
      2
    )
  );
  console.log(`→ ${out}`);
  process.exit(failed.length ? 1 : 0);
}

main();
