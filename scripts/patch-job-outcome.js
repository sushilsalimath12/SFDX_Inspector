const fs = require("fs");
const path = require("path");
const file = path.join(__dirname, "src", "jobTracking.ts");
let s = fs.readFileSync(file, "utf8");

// Normalize helper names if needed
const asyncHelper = s.includes("function outcomeFromAsyncApex")
  ? "outcomeFromAsyncApex"
  : s.includes("function outcomeFromAsync")
    ? "outcomeFromAsync"
    : null;
const bulkHelper = s.includes("function outcomeFromBulkState")
  ? "outcomeFromBulkState"
  : s.includes("function outcomeFromBulk")
    ? "outcomeFromBulk"
    : null;

if (!asyncHelper || !bulkHelper) {
  console.error("Helpers missing", { asyncHelper, bulkHelper });
  process.exit(1);
}

function ensureOutcomeOnReturn(src, marker, computeLines) {
  const idx = src.indexOf(marker);
  if (idx < 0) {
    console.warn("marker not found", marker.slice(0, 60));
    return src;
  }
  // Find the return { after marker within next 800 chars leading to downloads
  const sliceStart = idx;
  const sliceEnd = src.indexOf("downloads:", sliceStart);
  if (sliceEnd < 0) return src;
  const before = src.slice(0, sliceStart);
  const mid = src.slice(sliceStart, sliceEnd);
  const after = src.slice(sliceEnd);
  if (mid.includes("outcomeLabel") || mid.includes(asyncHelper) || mid.includes(bulkHelper)) {
    // Already has outcome near this block — still ensure fields on return object
    if (after.startsWith("downloads:") && !src.slice(sliceEnd, sliceEnd + 200).includes("outcome")) {
      // insert fields before downloads in this return
      return before + mid + `outcome,\n    outcomeLabel,\n    ` + after;
    }
    return src;
  }
  // Insert compute before return {
  const retIdx = mid.lastIndexOf("return {");
  if (retIdx < 0) return src;
  const mid2 =
    mid.slice(0, retIdx) +
    computeLines +
    "\n  " +
    mid.slice(retIdx);
  // Insert outcome fields before downloads
  return before + mid2 + `outcome,\n    outcomeLabel,\n    ` + after;
}

// Async apex
s = ensureOutcomeOnReturn(
  s,
  'detectedBy: "AsyncApexJob SOQL',
  `const { outcome, outcomeLabel } = ${asyncHelper}(\n    record.Status,\n    record.NumberOfErrors\n  );`
);

// Also try alternate detectedBy strings
s = ensureOutcomeOnReturn(
  s,
  "AsyncApexJob SOQL (Id prefix 707",
  `const { outcome, outcomeLabel } = ${asyncHelper}(\n    record.Status,\n    record.NumberOfErrors\n  );`
);

// Bulk v2 ingest
s = ensureOutcomeOnReturn(
  s,
  'kind: "bulkV2Ingest"',
  `const { outcome, outcomeLabel } = ${bulkHelper}(\n    body.state,\n    body.numberRecordsFailed\n  );`
);

// Bulk v2 query
s = ensureOutcomeOnReturn(
  s,
  'kind: "bulkV2Query"',
  `const { outcome, outcomeLabel } = ${bulkHelper}(body.state);`
);

// Bulk v1 job
s = ensureOutcomeOnReturn(
  s,
  'kind: "bulkV1"',
  `const { outcome, outcomeLabel } = ${bulkHelper}(\n    job.state,\n    job.numberRecordsFailed\n  );`
);

// Bulk v1 batch — body or batch variable
s = ensureOutcomeOnReturn(
  s,
  'kind: "bulkV1Batch"',
  `const { outcome, outcomeLabel } = ${bulkHelper}(\n    (payload.batch && payload.batch.state) || body.state\n  );`
);

// Friendlier not-found errors
const replacements = [
  [
    /throw new Error\(`No AsyncApexJob found for Id \$\{jobId\}`\);/,
    `throw new Error(\`Job Id \${jobId} was not found in this org as an Async Apex job (Batch / Future / Queueable / Scheduled). Check the Id and target org, then try again.\`);`,
  ],
  [
    /throw new Error\(`No Bulk API 1\.0 batch found for Id \$\{jobId\}`\);/,
    `throw new Error(\`Bulk batch Id \${jobId} was not found in this org. Confirm it is a Bulk API 1.0 batch Id (751…) for the selected org.\`);`,
  ],
];
for (const [re, to] of replacements) {
  s = s.replace(re, to);
}

// Bulk 750 not found message
s = s.replace(
  /throw new Error\(\s*`Id \$\{jobId\} looks like a Bulk job \(750\)[\s\S]*?`\s*\);/,
  `throw new Error(\`Bulk job Id \${jobId} was not found in this org (checked Bulk 2.0 ingest, Bulk 2.0 query, and Bulk 1.0). Verify the Id and that you are connected to the correct org.\`);`
);

s = s.replace(
  /throw new Error\(\s*`Could not resolve job Id \$\{jobId\}[\s\S]*?`\s*\);/,
  `throw new Error(\`Job Id \${jobId} is not valid for this org (or is an unsupported type). Use an Async Apex Id (707…), Bulk job Id (750…), or Bulk batch Id (751…).\`);`
);

// Fix Holding status spelling in async helper if using preparing/processing vs Preparing
s = s.replace(
  /s === "holding" \|\|\s*s === "queued" \|\|\s*s === "preparing" \|\|\s*s === "processing"/,
  's === "holding" ||\n    s === "queued" ||\n    s === "preparing" ||\n    s === "processing"'
);

fs.writeFileSync(file, s);
console.log("patched", file);

// Verify
const out = fs.readFileSync(file, "utf8");
const re = /return \{\s*jobId[\s\S]*?downloads:[\s\S]*?\n  \};/g;
let m;
let total = 0;
let missing = 0;
while ((m = re.exec(out))) {
  total++;
  if (!m[0].includes("outcomeLabel")) missing++;
}
console.log({ totalReturns: total, missingOutcome: missing });
console.log("async helper calls", (out.match(new RegExp(asyncHelper + "\\(", "g")) || []).length);
console.log("bulk helper calls", (out.match(new RegExp(bulkHelper + "\\(", "g")) || []).length);
