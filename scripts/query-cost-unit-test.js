/**
 * Unit tests for Query Cost / explain plan helpers + UI wiring presence.
 * Usage: node scripts/query-cost-unit-test.js
 */
const assert = require("assert");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const modPath = path.join(root, "out", "queryCost.js");

if (!fs.existsSync(modPath)) {
  console.error("Missing out/queryCost.js — run npm run compile first.");
  process.exit(1);
}

const {
  normalizeQueryPlans,
  summarizeQueryCost,
  normalizeSoqlForExplain,
} = require(modPath);

const results = [];
function pass(name, detail) {
  results.push({ name, ok: true, detail });
}
function fail(name, detail) {
  results.push({ name, ok: false, detail });
}
function test(name, fn) {
  try {
    fn();
    pass(name, "ok");
  } catch (e) {
    fail(name, e.message || String(e));
  }
}

test("normalizeSoqlForExplain strips trailing semicolons", () => {
  assert.strictEqual(
    normalizeSoqlForExplain("SELECT Id FROM Account;"),
    "SELECT Id FROM Account"
  );
});

test("normalizeSoqlForExplain trims whitespace", () => {
  assert.strictEqual(
    normalizeSoqlForExplain("  SELECT Id FROM Contact  \n"),
    "SELECT Id FROM Contact"
  );
});

test("normalizeQueryPlans maps explain payload", () => {
  const plans = normalizeQueryPlans({
    plans: [
      {
        relativeCost: 0.01,
        cardinality: 2,
        sobjectCardinality: 1000,
        sobjectType: "Account",
        leadingOperationType: "Index",
        fields: ["Id"],
        notes: [
          {
            description: "Not considering filter",
            fields: ["IsDeleted"],
            tableEnumOrId: "Account",
          },
        ],
      },
      {
        relativeCost: 1.5,
        cardinality: 1000,
        sobjectCardinality: 1000,
        sobjectType: "Account",
        leadingOperationType: "TableScan",
        fields: [],
        notes: [],
      },
    ],
  });
  assert.strictEqual(plans.length, 2);
  assert.strictEqual(plans[0].relativeCost, 0.01);
  assert.strictEqual(plans[0].leadingOperationType, "Index");
  assert.strictEqual(plans[0].notes[0].fields[0], "IsDeleted");
  assert.strictEqual(plans[1].relativeCost, 1.5);
});

test("summarizeQueryCost selective when best <= 1", () => {
  const s = summarizeQueryCost([
    {
      relativeCost: 0.2,
      cardinality: 1,
      sobjectCardinality: 10,
      sobjectType: "Account",
      leadingOperationType: "Index",
      fields: [],
      notes: [],
    },
  ]);
  assert.strictEqual(s.bestRelativeCost, 0.2);
  assert.strictEqual(s.selective, true);
  assert.strictEqual(s.planCount, 1);
});

test("summarizeQueryCost not selective when best > 1", () => {
  const s = summarizeQueryCost([
    {
      relativeCost: 1.2,
      cardinality: 1,
      sobjectCardinality: 10,
      sobjectType: "Account",
      leadingOperationType: "TableScan",
      fields: [],
      notes: [],
    },
  ]);
  assert.strictEqual(s.selective, false);
});

test("summarizeQueryCost empty plans", () => {
  const s = summarizeQueryCost([]);
  assert.strictEqual(s.bestRelativeCost, null);
  assert.strictEqual(s.selective, null);
  assert.strictEqual(s.planCount, 0);
});

test("UI places Query Cost between Run Query and Copy SOQL", () => {
  const js = fs.readFileSync(path.join(root, "media", "inspector.js"), "utf8");
  const run = js.indexOf('id="runSoql"');
  const cost = js.indexOf('id="queryCost"');
  const copy = js.indexOf('id="copySoql"');
  assert.ok(run >= 0 && cost >= 0 && copy >= 0, "buttons missing");
  assert.ok(run < cost && cost < copy, "button order incorrect");
  assert.ok(/disabled.*queryCost|queryCost.*disabled/.test(js) || /id="queryCost" \$\{result \? "" : "disabled"\}/.test(js));
  assert.ok(js.includes('request("explainSoql"'), "explainSoql request missing");
  assert.ok(js.includes("showQueryCostDialog"), "dialog helper missing");
  assert.ok(js.includes('id="queryCostClose"'), "close X missing");
});

test("Query Cost is prefetched during Run Query for instant open", () => {
  const js = fs.readFileSync(path.join(root, "media", "inspector.js"), "utf8");
  assert.ok(js.includes("prefetchQueryCost(tab, soql)"), "prefetch on run missing");
  assert.ok(js.includes("resolveQueryCost"), "resolve helper missing");
  assert.ok(js.includes("(cached)"), "cached open path missing");
});

test("panel wires explainSoql handler", () => {
  const ts = fs.readFileSync(path.join(root, "src", "inspectorPanel.ts"), "utf8");
  assert.ok(ts.includes('case "explainSoql"'));
  assert.ok(ts.includes("api.explainSoql"));
});

test("CSS includes modal close and query cost card", () => {
  const css = fs.readFileSync(path.join(root, "media", "inspector.css"), "utf8");
  assert.ok(css.includes(".modal-close"));
  assert.ok(css.includes(".query-cost-card"));
});

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail && !r.ok ? " — " + r.detail : ""}`);
}
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
