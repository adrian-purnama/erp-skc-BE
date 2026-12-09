import { Types } from "mongoose";

/** Fields tried, in order, to name a record in an audit summary. */
const LABEL_KEYS = [
  "name",
  "projectNumber",
  "originalName",
  "originalFilename",
  "filename",
  "title",
  "number",
  "code",
  "email",
  "key",
] as const;

/** `ProjectCalendarEvent` → `Project Calendar Event`. */
export function humanizeModelName(modelName: string): string {
  return modelName
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .trim();
}

/** ObjectIds and Dates to strings, recursively. */
export function jsonSafe(value: unknown): unknown {
  if (value == null) return value;
  if (value instanceof Types.ObjectId) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = jsonSafe(v);
    }
    return out;
  }
  return value;
}

/** A human label for an audited snapshot (its name, number, title, …). */
export function snapshotLabel(snapshot: unknown): string | undefined {
  if (!snapshot || typeof snapshot !== "object") return undefined;
  const doc = snapshot as Record<string, unknown>;
  for (const key of LABEL_KEYS) {
    const v = doc[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

/** Top-level keys whose values differ between two snapshots. */
export function changedKeys(before: unknown, after: unknown): string[] | undefined {
  if (
    !before ||
    !after ||
    typeof before !== "object" ||
    typeof after !== "object"
  ) {
    return undefined;
  }
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (key === "__v") continue;
    if (JSON.stringify(jsonSafe(a[key])) !== JSON.stringify(jsonSafe(b[key]))) {
      changed.push(key);
    }
  }
  return changed;
}
