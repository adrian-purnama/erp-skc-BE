import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PurchasingSeqCounterModel } from "../models/seqCounter.model";
import { numberingPeriod } from "../utils/numbering";
import { allocateDocumentNumber } from "./documentNumber";

const series = { prefix: "PO", scope: "po", label: "PO" };

describe("allocateDocumentNumber", () => {
  it("counts per series and month, and pads the sequence", async (t) => {
    const scopes: unknown[] = [];
    t.mock.method(PurchasingSeqCounterModel, "findOneAndUpdate", (filter: unknown) => {
      scopes.push(filter);
      return { exec: async () => ({ nextSeq: 7 }) };
    });
    const { roman, year, scopeKey } = numberingPeriod();
    assert.equal(
      await allocateDocumentNumber(PurchasingSeqCounterModel, series),
      `PO/${roman}/${year}/0007`,
    );
    assert.deepEqual(scopes, [{ scopeKey: `po:${scopeKey}` }]);
  });

  it("fails instead of returning a number without a sequence", async (t) => {
    t.mock.method(PurchasingSeqCounterModel, "findOneAndUpdate", () => ({ exec: async () => null }));
    await assert.rejects(
      allocateDocumentNumber(PurchasingSeqCounterModel, series),
      /Failed to allocate PO number/,
    );
  });
});
