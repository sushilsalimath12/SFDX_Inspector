/**
 * Unit tests for Bulk API 1.0 Job Tracking parsers.
 * Usage: npm run test:unit
 */
const assert = require("assert");
const path = require("path");
const fs = require("fs");

const root = path.resolve(__dirname, "..");
const parsePath = path.join(root, "out", "bulkV1Parse.js");

if (!fs.existsSync(parsePath)) {
  console.error("Missing out/bulkV1Parse.js — run npm run compile first.");
  process.exit(1);
}

const {
  parseBulkV1Xml,
  parseBulkV1Payload,
  listBulkV1BatchIds,
  batchIdsFromJobRaw,
  resolveBulkV1ApiVersion,
  parseXmlRequestRows,
  parseXmlResultRows,
  responseSuccessFromRow,
  formatBulkRowLabel,
  orderBulkTableColumns,
} = require(parsePath);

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

const CLASSIC_BATCH_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<batchInfoList xmlns="http://www.force.com/2009/06/asyncapi/dataload">
  <batchInfo>
    <id>751WH00000rCnmfYAC</id>
    <jobId>750WH00000dY92RYAS</jobId>
    <state>Completed</state>
    <numberRecordsProcessed>494</numberRecordsProcessed>
    <numberRecordsFailed>418</numberRecordsFailed>
  </batchInfo>
</batchInfoList>`;

const CLASSIC_JOB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<jobInfo xmlns="http://www.force.com/2009/06/asyncapi/dataload">
  <id>750WH00000dY92RYAS</id>
  <operation>upsert</operation>
  <object>Product2</object>
  <contentType>XML</contentType>
  <apiVersion>49.0</apiVersion>
  <state>Open</state>
  <numberRecordsProcessed>494</numberRecordsProcessed>
  <numberRecordsFailed>418</numberRecordsFailed>
</jobInfo>`;

const REQUEST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<sObjects xmlns="http://www.force.com/2009/06/asyncapi/dataload" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <sObject>
    <GIM_ID__c>G001</GIM_ID__c>
    <Name>Widget A</Name>
  </sObject>
  <sObject>
    <GIM_ID__c>G002</GIM_ID__c>
    <Name>Widget B</Name>
  </sObject>
</sObjects>`;

const RESULT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<results>
  <result>
    <id>01tWH00000AAAAA</id>
    <success>true</success>
    <created>false</created>
  </result>
  <result>
    <errors>
      <statusCode>DUPLICATE_VALUE</statusCode>
      <message>duplicate value found</message>
      <fields>GIM_ID__c</fields>
    </errors>
    <success>false</success>
    <created>false</created>
  </result>
</results>`;

test("parseBulkV1Xml.batchInfoList finds batch id", () => {
  const parsed = parseBulkV1Xml(CLASSIC_BATCH_LIST_XML);
  assert.ok(Array.isArray(parsed.batchInfo));
  assert.strictEqual(parsed.batchInfo[0].id, "751WH00000rCnmfYAC");
  const ids = listBulkV1BatchIds(parsed, "750WH00000dY92RYAS");
  assert.deepStrictEqual(ids, ["751WH00000rCnmfYAC"]);
});

test("parseBulkV1Xml.jobInfo reads apiVersion + contentType", () => {
  const job = parseBulkV1Xml(CLASSIC_JOB_XML);
  assert.strictEqual(job.id, "750WH00000dY92RYAS");
  assert.strictEqual(job.apiVersion, 49);
  assert.strictEqual(job.contentType, "XML");
  assert.strictEqual(job.operation, "upsert");
});

test("parseBulkV1Payload accepts XML that looks like <?xml", () => {
  const parsed = parseBulkV1Payload(CLASSIC_BATCH_LIST_XML);
  assert.ok(listBulkV1BatchIds(parsed, "").includes("751WH00000rCnmfYAC"));
});

test("listBulkV1BatchIds walks nested JSON", () => {
  const ids = listBulkV1BatchIds(
    { batchInfo: [{ id: "751WH00000rCnmfYAC", state: "Completed" }] },
    ""
  );
  assert.deepStrictEqual(ids, ["751WH00000rCnmfYAC"]);
});

test("listBulkV1BatchIds regex-scans raw XML string", () => {
  const ids = listBulkV1BatchIds(CLASSIC_BATCH_LIST_XML, "");
  assert.ok(ids.includes("751WH00000rCnmfYAC"));
});

test("batchIdsFromJobRaw uses tracked job.batches", () => {
  const ids = batchIdsFromJobRaw({
    job: { id: "750WH00000dY92RYAS" },
    batches: parseBulkV1Xml(CLASSIC_BATCH_LIST_XML),
  });
  assert.deepStrictEqual(ids, ["751WH00000rCnmfYAC"]);
});

test("resolveBulkV1ApiVersion prefers job 49.0 over fallback 62.0", () => {
  const v = resolveBulkV1ApiVersion(
    undefined,
    { apiVersion: 49.0 },
    "62.0"
  );
  assert.strictEqual(v, "49.0");
});

test("resolveBulkV1ApiVersion adds .0 when job has integer version", () => {
  assert.strictEqual(
    resolveBulkV1ApiVersion(undefined, { apiVersion: 49 }, "62.0"),
    "49.0"
  );
});

test("resolveBulkV1ApiVersion falls back when missing", () => {
  assert.strictEqual(resolveBulkV1ApiVersion({}, {}, "62.0"), "62.0");
});

test("parseXmlRequestRows builds Product upsert rows", () => {
  const { columns, rows } = parseXmlRequestRows(REQUEST_XML);
  assert.ok(columns.includes("GIM_ID__c"));
  assert.ok(columns.includes("Name"));
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].GIM_ID__c, "G001");
  assert.strictEqual(rows[1].Name, "Widget B");
});

test("parseXmlResultRows marks success and error", () => {
  const { rows } = parseXmlResultRows(RESULT_XML);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].Success, "true");
  assert.strictEqual(rows[0].Id, "01tWH00000AAAAA");
  assert.strictEqual(rows[1].Success, "false");
  assert.ok(rows[1].Error.includes("DUPLICATE_VALUE"));
  assert.ok(rows[1].Error.includes("duplicate value found"));
});

test("responseSuccessFromRow judges true/false/error-only", () => {
  assert.strictEqual(responseSuccessFromRow({ Success: "true" }).success, true);
  assert.strictEqual(
    responseSuccessFromRow({ Success: "false", Error: "boom" }).success,
    false
  );
  assert.strictEqual(
    responseSuccessFromRow({ Error: "only error column" }).success,
    false
  );
  assert.strictEqual(responseSuccessFromRow({ Id: "001xx" }).success, true);
});

test("classic end-to-end table shaping (request + response)", () => {
  const batchIds = listBulkV1BatchIds(
    parseBulkV1Xml(CLASSIC_BATCH_LIST_XML),
    "750WH00000dY92RYAS"
  );
  assert.strictEqual(batchIds.length, 1);
  const req = parseXmlRequestRows(REQUEST_XML);
  const res = parseXmlResultRows(RESULT_XML);
  let ok = 0;
  let failCount = 0;
  for (const cells of res.rows) {
    if (responseSuccessFromRow(cells).success) ok++;
    else failCount++;
  }
  assert.strictEqual(req.rows.length, 2);
  assert.strictEqual(ok, 1);
  assert.strictEqual(failCount, 1);
  assert.strictEqual(
    resolveBulkV1ApiVersion(undefined, parseBulkV1Xml(CLASSIC_JOB_XML), "62.0"),
    "49.0"
  );
});

test("formatBulkRowLabel A0001..A9999 then AA001..AB001", () => {
  assert.strictEqual(formatBulkRowLabel(1), "Row A0001");
  assert.strictEqual(formatBulkRowLabel(42), "Row A0042");
  assert.strictEqual(formatBulkRowLabel(9999), "Row A9999");
  assert.strictEqual(formatBulkRowLabel(10000), "Row AA001");
  assert.strictEqual(formatBulkRowLabel(10001), "Row AA002");
  assert.strictEqual(formatBulkRowLabel(9999 + 999), "Row AA999");
  assert.strictEqual(formatBulkRowLabel(9999 + 999 + 1), "Row AB001");
  assert.strictEqual(formatBulkRowLabel(9999 + 26 * 999 + 1), "Row BA001");
});

test("orderBulkTableColumns puts Row first then BatchId", () => {
  assert.deepStrictEqual(
    orderBulkTableColumns(["Error", "BatchId", "Name", "Row", "Id"]),
    ["Row", "BatchId", "Error", "Name", "Id"]
  );
});

const failed = results.filter((r) => !r.ok);
const outPath = path.join(root, "unit-test-results.json");
fs.writeFileSync(
  outPath,
  JSON.stringify({ results, failed: failed.length }, null, 2)
);

console.log("\n=== SFDX Inspector — Job Tracking Unit Tests ===\n");
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name} — ${r.detail}`);
}
console.log(
  `\n${results.length - failed.length}/${results.length} passed → ${outPath}\n`
);
process.exit(failed.length ? 1 : 0);
