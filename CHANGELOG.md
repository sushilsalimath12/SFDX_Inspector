# Changelog

<<<<<<< HEAD
## 1.2.0

### Org Live Heat Map (in-editor)
- New command **SFDX Inspector: Org Live Heat Map** (`Ctrl+Shift+H` / `Cmd+Shift+H`)
- Opens the war-room board in a side panel (local host started by the extension)
- Activity Bar + Inspector home / nav entry points
- Per-lane ↻ refresh, static screen by default, optional Roll screen
- Reliability · Pass vs Fail executive chart
- Org Live Audit feed improvements

### Production safety
- Data Import **blocked on production by default**
- New setting `sushilSfInspector.allowWritesOnProduction` (default `false`)
- When enabled, production imports still require typing the org alias to confirm
- Local `npm start` host also refuses production imports

### Packaging & marketplace
- Categories / keywords updated for discoverability (heat map, async apex, event monitoring)
- `.sfdx` and other local junk excluded from the VSIX
- Masked demo screenshots (synthetic data only)
- README aligned with the shipped in-editor Heat Map experience

## 1.1.1

- Resizable sidebar: drag the divider between nav and main panel (double-click to reset)
- Sidebar width is remembered across sessions

## 1.1.0

- Zoom in / out controls in the top bar
- Data Export: **Copy CSV** and **Download CSV**
- Record Id hyperlinks with Copy / View in Salesforce (org alias) / Download record
- **Ctrl+Shift** between `SELECT` and `FROM` inserts all fields for the object
- Selecting a field suggestion auto-appends a comma for the next field
- Query history (last 10) with tags, opened from a compact History picklist

## 1.0.4

- Document both launch shortcuts: **Ctrl+Shift+I** (Windows/Linux) and **Cmd+Shift+I** (Mac)

## 1.0.3

- README cleanup: emphasized **Ctrl+Shift+I** open instructions

## 1.0.2

- Marketplace description now tells users to open with **Ctrl+Shift+I** (Cmd+Shift+I on Mac) after install

## 1.0.1

- Updated Inspector UI (nav collapse, Data Export workspace, activity log, theme polish)

## 1.0.0

- Initial release of **SFDX Inspector**
- Data Export, Data Import, Show All Data, Objects, Users, REST Explorer, Org & Limits, Setup shortcuts
- Dark + light themes
=======
## 1.0.0

- Initial release of **SFDX Inspector**
- Data Export (multi-tab SOQL, results grid, CSV export)
- Data Import (insert / update / upsert / delete from CSV)
- Show All Data by record Id
- Objects & field describe browser
- Users search
- REST Explorer (REST + Tooling)
- Org info and API limits
- Setup shortcuts
- Dark developer theme + light theme
>>>>>>> bf81db3f05ead67e8cbbb1a9944fab9d4ffd1745
