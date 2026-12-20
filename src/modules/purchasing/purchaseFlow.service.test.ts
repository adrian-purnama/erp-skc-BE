import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ForbiddenError } from "../../core/errors";
import { PurchaseRequestRepo } from "../../models/purchaseRequest.model";
import { parsePurchaseFlowKind } from "../../validation/purchasing";
import { purchaseFlowFor } from "./purchaseFlow.service";

const ID = "6ae9bd7a2e3bbc05e9139591";
const requester = { userId: "6ae9bd7a2e3bbc05e9139592", viewAll: false, manage: false };

describe("purchase flow access", () => {
  it("refuses a requester on anything but an SPP", async () => {
    await assert.rejects(purchaseFlowFor(requester, "order", ID), ForbiddenError);
  });

  it("refuses a requester on someone else's SPP", async (t) => {
    const asked: unknown[] = [];
    t.mock.method(PurchaseRequestRepo.model, "exists", (filter: unknown) => {
      asked.push(JSON.parse(JSON.stringify(filter)));
      return { exec: async () => null };
    });
    await assert.rejects(purchaseFlowFor(requester, "request", ID), ForbiddenError);
    assert.deepEqual(asked, [{ _id: ID, createdBy: requester.userId }]);
  });

  it("accepts only known document kinds", () => {
    assert.equal(parsePurchaseFlowKind("spk"), "spk");
    assert.throws(() => parsePurchaseFlowKind("nope"), /kind must be/);
    assert.throws(() => parsePurchaseFlowKind(undefined), /kind must be/);
  });
});
