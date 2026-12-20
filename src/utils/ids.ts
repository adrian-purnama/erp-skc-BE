import { Types } from "mongoose";

/** Mongo ObjectId or its string form; anything with a meaningful `String()`. */
type IdLike = { toString(): string } | string;

/** An id that may be missing, as optional references are stored. */
export type MaybeId = IdLike | null | undefined;

/**
 * Distinct id strings, dropping empty values and `exclude`
 * (e.g. notification recipients minus the acting user).
 */
export function uniqueIdsExcept(
  values: ReadonlyArray<MaybeId>,
  exclude: string,
): string[] {
  return [...new Set(values.filter(Boolean).map(String))].filter(
    (id) => id !== exclude,
  );
}

/** Distinct valid ObjectIds for a query; empty and malformed values are dropped. */
export function toObjectIds(
  values: ReadonlyArray<MaybeId>,
): Types.ObjectId[] {
  return uniqueIdsExcept(values, "")
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));
}
