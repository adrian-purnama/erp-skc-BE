import { Types } from "mongoose";

/** Field parsers shared by every module's request validation. */

/** Shape only; use `parseYmdDate` when the calendar date itself must exist. */
export const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function parseYmdDate(raw: unknown, field = "effectiveDate"): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${field} is required`);
  }
  const ymd = raw.trim();
  if (!YMD.test(ymd)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new Error(`${field} is not a valid calendar date`);
  }
  return ymd;
}

/** Empty means "no date"; otherwise a real calendar date. */
export function parseOptionalYmdDate(raw: unknown, field: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  return parseYmdDate(raw, field);
}

/** A Mongo id sent in a request body. */
export function parseObjectId(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !Types.ObjectId.isValid(raw)) {
    throw new Error(`${field} is required`);
  }
  return raw;
}

/** Required text, trimmed. */
export function requireTrimmed(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${field} is required`);
  }
  return raw.trim();
}

/** Optional text, trimmed and capped; missing becomes "". */
export function parseText(raw: unknown, field: string, max: number): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") throw new Error(`${field} must be text`);
  const text = raw.trim();
  if (text.length > max) {
    throw new Error(`${field} must be at most ${max} characters`);
  }
  return text;
}
