# SFDX Inspector

VS Code extension with Salesforce Inspector–style tools in the editor, plus a real-time **Org Live Heat Map**. Connects through your authenticated Salesforce CLI orgs.

**Author:** Sushil Salimath

## How to open

After install:

- **Inspector:** `Ctrl+Shift+I` (Windows/Linux) or `Cmd+Shift+I` (Mac)
- **Org Live Heat Map:** `Ctrl+Shift+H` / `Cmd+Shift+H`, or **SFDX Inspector: Org Live Heat Map** from the Command Palette
- Or click the **SFDX Inspector** icon in the Activity Bar

1. Pick your target org in the top bar dropdown (or set `sushilSfInspector.targetOrg`).
2. Use Data Export, Show All Data, REST Explorer, Heat Map, and the other tools.

## Features

| Tool | What it does |
|------|----------------|
| **Org Live Heat Map** | Real-time war-room: Future / Queueable / Batch / Flows, failures, reliability chart, audit feed (opens inside the editor) |
| **Data Export** | Multi-tab SOQL editor, results grid, CSV export, filter |
| **Data Import** | Insert / update / upsert / delete from CSV — **production writes locked by default** |
| **Show All Data** | Paste a record Id and inspect every field |
| **Objects** | Browse sObjects and field describe metadata |
| **Users** | Search users by name, username, or email |
| **REST Explorer** | Authenticated REST calls (incl. Tooling API) |
| **Org & Limits** | Org identity + API usage / governor limits |
| **Shortcuts** | One-click Setup links in the browser |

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

## Requirements

- [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) (`sf`)
- At least one authenticated org (`sf org login web`)

## Settings

| Setting | Description |
|---------|-------------|
| `sushilSfInspector.targetOrg` | CLI org alias (empty = default org) |
| `sushilSfInspector.theme` | `dark` \| `light` \| `auto` |
| `sushilSfInspector.apiVersion` | REST/SOQL API version |
| `sushilSfInspector.queryLimit` | Auto-`LIMIT` when missing (0 = off) |
| `sushilSfInspector.allowWritesOnProduction` | Default `false` — allow Data Import on production only when explicitly enabled |

## Privacy

Access tokens stay on your machine via Salesforce CLI. The extension calls your org’s REST APIs directly; no third-party relay. Screenshots in this repo use masked demo data only.

## License

MIT © Sushil Salimath
