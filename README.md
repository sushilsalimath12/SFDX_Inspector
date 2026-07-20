# SFDX Inspector

<<<<<<< HEAD
VS Code extension with Salesforce Inspector–style tools in the editor, plus a real-time **Org Live Heat Map**. Connects through your authenticated Salesforce CLI orgs.

**Author:** Sushil Salimath

## How to open

After install:

- **Inspector:** `Ctrl+Shift+I` (Windows/Linux) or `Cmd+Shift+I` (Mac)
- **Org Live Heat Map:** `Ctrl+Shift+H` / `Cmd+Shift+H`, or **SFDX Inspector: Org Live Heat Map** from the Command Palette
- Or click the **SFDX Inspector** icon in the Activity Bar

1. Pick your target org in the top bar dropdown (or set `sushilSfInspector.targetOrg`).
2. Use Data Export, Show All Data, REST Explorer, Heat Map, and the other tools.

=======
VS Code / Cursor extension with Salesforce Inspector–style tools in the editor. Connects through your authenticated Salesforce CLI orgs.

**Author:** Sushil Salimath

>>>>>>> bf81db3f05ead67e8cbbb1a9944fab9d4ffd1745
## Features

| Tool | What it does |
|------|----------------|
<<<<<<< HEAD
| **Org Live Heat Map** | Real-time war-room: Future / Queueable / Batch / Flows, failures, reliability chart, audit feed (opens inside the editor) |
| **Data Export** | Multi-tab SOQL editor, results grid, CSV export, filter |
| **Data Import** | Insert / update / upsert / delete from CSV — **production writes locked by default** |
=======
| **Data Export** | Multi-tab SOQL editor, results grid, CSV export, filter |
| **Data Import** | Insert / update / upsert / delete records from CSV |
>>>>>>> bf81db3f05ead67e8cbbb1a9944fab9d4ffd1745
| **Show All Data** | Paste a record Id and inspect every field |
| **Objects** | Browse sObjects and field describe metadata |
| **Users** | Search users by name, username, or email |
| **REST Explorer** | Authenticated REST calls (incl. Tooling API) |
| **Org & Limits** | Org identity + API usage / governor limits |
| **Shortcuts** | One-click Setup links in the browser |

<<<<<<< HEAD
## Screenshots

Marketing shots use **synthetic / masked demo data** only (no customer org content).

![Org Live Heat Map — simulation war-room](media/screenshots/heatmap-demo.png)

![Inspector home with Heat Map entry](media/screenshots/inspector-home.png)

## Org Live Heat Map

Executive-style dashboard of what is **executing in your org right now**: Apex async (Future / Queueable / Batch), flows, integrations, plus optional Event Monitoring lanes (logins, reports, API). Cells show **LIVE / PASSED / FAILED**. Built for architects and leads who need a fast org-health pulse.

### Open from the editor

Use **SFDX Inspector: Org Live Heat Map** (or `Ctrl+Shift+H`). The extension starts a local host and opens the board in a side panel.

### Optional: browser-only local host

```bash
npm start
```

Then open **http://127.0.0.1:3847/monitor**.

### Modes

| Mode | Data source | Needs an org? |
|------|-------------|----------------|
| **Simulation** | Synthetic traffic for demos | No |
| **Live Org** | Read-only SOQL + limits (+ Event Monitoring when licensed) | Yes (`sf org login web`) |

Live mode is **read-only** (SOQL `SELECT` + `limits` only).

## Production safety

- **Data Import** refuses production writes unless `sushilSfInspector.allowWritesOnProduction` is enabled.
- Even then, you must **type the org alias** to confirm.
- Heat Map never writes to the org.

## Themes

- **Dark** — developer theme (default)
- **Light** — clean light theme

Toggle in the Inspector sidebar footer, or set `sushilSfInspector.theme`.
=======
## Themes

- **Dark** — VS Code–style developer theme (default)
- **Light** — clean light theme

Toggle in the Inspector sidebar footer, or set `sushilSfInspector.theme` in Settings.
>>>>>>> bf81db3f05ead67e8cbbb1a9944fab9d4ffd1745

## Requirements

- [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) (`sf`)
- At least one authenticated org (`sf org login web`)

<<<<<<< HEAD
=======
## Install (local / marketplace package)

```bash
cd sushil-salesforce-inspector
npm install
npm run compile
npx vsce package
```

Then in VS Code / Cursor: **Extensions → … → Install from VSIX…** and pick the generated `.vsix`.

## Usage

1. Open the **SFDX Inspector** icon in the Activity Bar, or run **SFDX Inspector: Open Inspector** (`Ctrl+Shift+I` / `Cmd+Shift+I`).
2. Pick your target org in the top bar dropdown (or set `sushilSfInspector.targetOrg`).
3. Use Data Export, Show All Data, REST Explorer, and the other tools.

## Local web mode

```bash
cd sushil-salesforce-inspector
npm start
```

Open http://127.0.0.1:3847

>>>>>>> bf81db3f05ead67e8cbbb1a9944fab9d4ffd1745
## Settings

| Setting | Description |
|---------|-------------|
| `sushilSfInspector.targetOrg` | CLI org alias (empty = default org) |
| `sushilSfInspector.theme` | `dark` \| `light` \| `auto` |
| `sushilSfInspector.apiVersion` | REST/SOQL API version |
| `sushilSfInspector.queryLimit` | Auto-`LIMIT` when missing (0 = off) |
<<<<<<< HEAD
| `sushilSfInspector.allowWritesOnProduction` | Default `false` — allow Data Import on production only when explicitly enabled |

## Privacy

Access tokens stay on your machine via Salesforce CLI. The extension calls your org’s REST APIs directly; no third-party relay. Screenshots in this repo use masked demo data only.
=======

## Publish to Visual Studio Marketplace

1. Create a publisher at https://marketplace.visualstudio.com/manage (e.g. `sushilsalimath`).
2. Get a Personal Access Token with Marketplace scope.
3. `npx vsce login sushilsalimath`
4. `npx vsce publish`

## Privacy

Access tokens stay on your machine via Salesforce CLI. The extension calls your org’s REST APIs directly; no third-party relay.
>>>>>>> bf81db3f05ead67e8cbbb1a9944fab9d4ffd1745

## License

MIT © Sushil Salimath
