import { Types } from "mongoose";
import { queryString } from "./query";

export type ActivityQuery = {
  userId?: string;
  before?: Date;
  limit: number;
};

/** `?userId=&before=<ISO>&limit=1..100` (default 50). */
export function parseActivityQuery(query: Record<string, unknown>): ActivityQuery {
  const userId = queryString(query.userId);
  if (userId && !Types.ObjectId.isValid(userId)) throw new Error("userId must be a user id");
  const beforeRaw = queryString(query.before);
  let before: Date | undefined;
  if (beforeRaw) {
    before = new Date(beforeRaw);
    if (Number.isNaN(before.getTime())) throw new Error("before must be a date");
  }
  const limitRaw = queryString(query.limit);
  const limit = limitRaw ? Number(limitRaw) : 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("limit must be 1 to 100");
  }
  return { userId, before, limit };
}
