/** Pure helpers for Salesforce Query Plan / relative cost (explain API). */

export interface QueryPlanNote {
  description: string;
  fields: string[];
  tableEnumOrId: string;
}

export interface QueryPlan {
  relativeCost: number;
  cardinality: number;
  sobjectCardinality: number;
  sobjectType: string;
  leadingOperationType: string;
  fields: string[];
  notes: QueryPlanNote[];
}

export interface QueryCostSummary {
  bestRelativeCost: number | null;
  selective: boolean | null;
  planCount: number;
}

function asNumber(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asString(v: unknown, fallback = ""): string {
  return v == null ? fallback : String(v);
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

export function normalizeQueryPlans(body: unknown): QueryPlan[] {
  const plansRaw =
    body && typeof body === "object" && Array.isArray((body as { plans?: unknown }).plans)
      ? ((body as { plans: unknown[] }).plans)
      : [];

  return plansRaw.map((raw) => {
    const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const notesRaw = Array.isArray(p.notes) ? p.notes : [];
    const notes: QueryPlanNote[] = notesRaw.map((n) => {
      const note = (n && typeof n === "object" ? n : {}) as Record<string, unknown>;
      return {
        description: asString(note.description),
        fields: asStringArray(note.fields),
        tableEnumOrId: asString(note.tableEnumOrId),
      };
    });
    return {
      relativeCost: asNumber(p.relativeCost),
      cardinality: asNumber(p.cardinality),
      sobjectCardinality: asNumber(p.sobjectCardinality),
      sobjectType: asString(p.sobjectType),
      leadingOperationType: asString(p.leadingOperationType),
      fields: asStringArray(p.fields),
      notes,
    };
  });
}

export function summarizeQueryCost(plans: QueryPlan[]): QueryCostSummary {
  if (!plans.length) {
    return { bestRelativeCost: null, selective: null, planCount: 0 };
  }
  const bestRelativeCost = plans[0].relativeCost;
  return {
    bestRelativeCost,
    selective: bestRelativeCost <= 1,
    planCount: plans.length,
  };
}

/** Strip trailing semicolons; do not rewrite LIMIT (explain should match user SOQL). */
export function normalizeSoqlForExplain(soql: string): string {
  return String(soql || "")
    .trim()
    .replace(/;+\s*$/, "");
}
