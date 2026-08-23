/**
 * Pure Bulk API 1.0 XML/JSON helpers (no VS Code / network deps).
 * Used by Job Tracking and unit-tested in scripts/job-tracking-unit-test.js.
 */

export function parseBulkV1Payload(text: string): Record<string, unknown> {
  const trimmed = String(text || "").trim();
  if (!trimmed) {
    return {};
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  // Bulk API 1.0 often returns XML even when Accept: application/json is set.
  return parseBulkV1Xml(trimmed);
}

export function parseBulkV1Xml(xml: string): Record<string, unknown> {
  const clean = xml.replace(/\sxmlns="[^"]*"/g, "");
  if (/<batchInfoList[\s>]/i.test(clean)) {
    const blocks =
      clean.match(/<batchInfo\b[^>]*>[\s\S]*?<\/batchInfo>/gi) || [];
    return {
      batchInfo: blocks.map((b) => extractBulkXmlFields(b)),
    };
  }
  if (/<jobInfo[\s>]/i.test(clean)) {
    return extractBulkXmlFields(clean.replace(/<\/?jobInfo\b[^>]*>/gi, " "));
  }
  if (/<batchInfo[\s>]/i.test(clean)) {
    return extractBulkXmlFields(clean.replace(/<\/?batchInfo\b[^>]*>/gi, " "));
  }
  return extractBulkXmlFields(clean);
}

export function extractBulkXmlFields(xml: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // Leaf tags only (text or CDATA) — skip wrappers that nest other elements.
  const re =
    /<([A-Za-z_][\w.]*)>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const key = m[1];
    if (/^(jobInfo|batchInfo|batchInfoList|sObjects|results)$/i.test(key)) {
      continue;
    }
    let raw = m[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
    let val: unknown = raw;
    if (/^-?\d+(\.\d+)?$/.test(raw)) {
      val = Number(raw);
    } else if (raw === "true" || raw === "false") {
      val = raw === "true";
    }
    out[key] = val;
  }
  return out;
}

export function listBulkV1BatchIds(
  listJson: unknown,
  fallbackJobId: string
): string[] {
  const found = new Set<string>();

  const takeId = (v: unknown) => {
    const s = String(v || "").trim();
    if (/^751[a-zA-Z0-9]{12,15}$/.test(s)) {
      found.add(s);
    }
  };

  const walk = (node: unknown, depth = 0) => {
    if (node == null || depth > 8) {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
      }
      return;
    }
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>;
      takeId(obj.id);
      takeId(obj.Id);
      takeId(obj.batchId);
      for (const v of Object.values(obj)) {
        walk(v, depth + 1);
      }
      return;
    }
    if (typeof node === "string") {
      const re = /\b(751[a-zA-Z0-9]{12,15})\b/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(node))) {
        found.add(m[1]);
      }
    }
  };

  walk(listJson);

  if (!found.size && /^751[a-zA-Z0-9]{12,15}$/.test(fallbackJobId)) {
    found.add(fallbackJobId);
  }
  return Array.from(found);
}

export function batchIdsFromJobRaw(rawHint: unknown): string[] {
  if (!rawHint || typeof rawHint !== "object") {
    return [];
  }
  const raw = rawHint as Record<string, unknown>;
  return listBulkV1BatchIds(raw.batches ?? raw, "");
}

export function resolveBulkV1ApiVersion(
  rawHint?: unknown,
  job?: Record<string, unknown>,
  fallback = "62.0"
): string {
  const fromJob =
    job?.apiVersion ??
    (rawHint as { job?: { apiVersion?: unknown } })?.job?.apiVersion;
  if (fromJob != null && String(fromJob).trim()) {
    const v = String(fromJob).trim();
    return v.includes(".") ? v : `${v}.0`;
  }
  return fallback;
}

export function parseXmlRequestRows(xml: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const objects = xml.match(/<sObject\b[^>]*>[\s\S]*?<\/sObject>/gi) || [];
  const colSet = new Set<string>();
  const rows: Record<string, string>[] = [];
  for (const block of objects) {
    const row: Record<string, string> = {};
    // Leaf fields only (text or CDATA) so <sObject>…</sObject> does not swallow children.
    const fieldRe =
      /<([A-Za-z0-9_]+)>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/\1>/g;
    let m: RegExpExecArray | null;
    while ((m = fieldRe.exec(block))) {
      const name = m[1];
      if (/^sObject$/i.test(name)) {
        continue;
      }
      const val = m[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
      row[name] = val;
      colSet.add(name);
    }
    if (Object.keys(row).length) {
      rows.push(row);
    }
  }
  return { columns: Array.from(colSet), rows };
}

export function parseXmlResultRows(xml: string): {
  columns: string[];
  rows: Record<string, string>[];
} {
  const results = xml.match(/<result\b[^>]*>[\s\S]*?<\/result>/gi) || [];
  const rows: Record<string, string>[] = [];
  for (const block of results) {
    const idMatch = block.match(/<id>([\s\S]*?)<\/id>/i);
    const successMatch = block.match(/<success>([\s\S]*?)<\/success>/i);
    const createdMatch = block.match(/<created>([\s\S]*?)<\/created>/i);
    const msgMatch = block.match(/<message>([\s\S]*?)<\/message>/i);
    const codeMatch = block.match(/<statusCode>([\s\S]*?)<\/statusCode>/i);
    const success =
      String(successMatch?.[1] || "")
        .trim()
        .toLowerCase() === "true";
    const errorParts = [codeMatch?.[1], msgMatch?.[1]]
      .map((x) => (x || "").trim())
      .filter(Boolean);
    rows.push({
      Id: (idMatch?.[1] || "").trim(),
      Success: success ? "true" : "false",
      Created: (createdMatch?.[1] || "").trim(),
      Error: errorParts.join(": "),
    });
  }
  return {
    columns: ["Id", "Success", "Created", "Error"],
    rows,
  };
}

export function responseSuccessFromRow(row: Record<string, string>): {
  success: boolean;
  error: string;
} {
  const successRaw =
    row.Success ?? row.success ?? row.Status ?? row.status ?? "";
  const error =
    row.Error ||
    row.error ||
    row.Errors ||
    row.Message ||
    row.message ||
    "";
  if (String(successRaw).toLowerCase() === "true") {
    return { success: true, error: "" };
  }
  if (String(successRaw).toLowerCase() === "false") {
    return { success: false, error: String(error || "Failed") };
  }
  if (error && String(error).trim()) {
    return { success: false, error: String(error) };
  }
  return { success: true, error: "" };
}

/**
 * Bulk v1 request/response row labels (1-based index within a batch):
 *   Row A0001 … Row A9999
 *   Row AA001 … Row AA999 → Row AB001 … → Row AZ999
 *   Row BA001 … → Row ZZ999
 *   then Row AAA01 … (3 letters + 2 digits), and so on if ever needed.
 */
export function formatBulkRowLabel(index1Based: number): string {
  const n = Math.max(1, Math.floor(Number(index1Based) || 1));

  // Phase 1: A0001 – A9999
  if (n <= 9999) {
    return `Row A${String(n).padStart(4, "0")}`;
  }

  // Phase 2: AA001 – ZZ999 (26*26 pairs × 999)
  let rem = n - 9999;
  const twoLetterSlots = 26 * 26 * 999;
  if (rem <= twoLetterSlots) {
    const pairIndex = Math.floor((rem - 1) / 999);
    const num = ((rem - 1) % 999) + 1;
    const a = Math.floor(pairIndex / 26);
    const b = pairIndex % 26;
    const prefix =
      String.fromCharCode(65 + a) + String.fromCharCode(65 + b);
    return `Row ${prefix}${String(num).padStart(3, "0")}`;
  }

  // Phase 3+: AAA01 – ZZZ99, then longer prefixes (26^k × 99)
  rem -= twoLetterSlots;
  let letters = 3;
  while (true) {
    const digits = letters === 3 ? 2 : 2;
    const maxNum = letters === 3 ? 99 : 99;
    const combos = Math.pow(26, letters);
    const capacity = combos * maxNum;
    if (rem <= capacity) {
      const comboIndex = Math.floor((rem - 1) / maxNum);
      const num = ((rem - 1) % maxNum) + 1;
      let prefix = "";
      let x = comboIndex;
      for (let i = 0; i < letters; i++) {
        prefix = String.fromCharCode(65 + (x % 26)) + prefix;
        x = Math.floor(x / 26);
      }
      return `Row ${prefix}${String(num).padStart(digits, "0")}`;
    }
    rem -= capacity;
    letters++;
    if (letters > 8) {
      return `Row X${n}`;
    }
  }
}

/** Prefer Row, then BatchId, then remaining columns in stable order. */
export function orderBulkTableColumns(columns: string[]): string[] {
  const rest = columns.filter((c) => c !== "Row" && c !== "BatchId");
  return ["Row", "BatchId", ...rest];
}
