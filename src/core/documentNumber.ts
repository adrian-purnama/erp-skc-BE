import type { ClientSession, Model } from "mongoose";
import type { SeqCounterInterface } from "../models/seqCounter.model";
import { numberingPeriod } from "../utils/numbering";

/**
 * Next number of a monthly document series, e.g. `PO/XI/2026/0001`.
 * The counter scope is `<prefix>:<YYYY-MM>`, so each series counts on its own.
 * Pass `session` to allocate inside a transaction: an aborted save then leaves no gap.
 */
export async function allocateDocumentNumber(
  counters: Model<SeqCounterInterface>,
  series: { prefix: string; scope: string; label: string },
  session?: ClientSession,
): Promise<string> {
  const parts = numberingPeriod();
  const scopeKey = `${series.scope}:${parts.scopeKey}`;
  const counter = await counters
    .findOneAndUpdate(
      { scopeKey },
      { $inc: { nextSeq: 1 }, $setOnInsert: { scopeKey } },
      { upsert: true, returnDocument: "after", session },
    )
    .exec();
  if (!counter || counter.nextSeq < 1) {
    throw new Error(`Failed to allocate ${series.label} number`);
  }
  return `${series.prefix}/${parts.roman}/${parts.year}/${String(counter.nextSeq).padStart(4, "0")}`;
}
