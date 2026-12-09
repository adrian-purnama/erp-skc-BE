import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { Types, type ClientSession } from "mongoose";
import { als } from "../../core/audit/context";
import { PurchaseOrderRepo } from "../../models/purchaseOrder.model";
import { PurchasePaymentRepo } from "../../models/purchasePayment.model";
import { PurchaseRealizationRepo } from "../../models/purchaseRealization.model";
import { PurchasingSeqCounterModel } from "../../models/seqCounter.model";
import { VendorInvoiceRepo } from "../../models/vendorInvoice.model";
import { assertVendorNotOverpaid, type MoneyWhatIf } from "./vendorMoney";

function query<T>(value: T) {
  const q = { select: () => q, sort: () => q, lean: () => q, exec: async () => value };
  return q;
}

const oid = (s: string) => new Types.ObjectId(s);
const PO = "6ae9bd7a2e3bbc05e9139580";
const LINE = "6ae9bd7a2e3bbc05e9139581";
const GR = "6ae9bd7a2e3bbc05e9139582";
const NR = "6ae9bd7a2e3bbc05e9139583";

/** PO: 10 × Rp 1,000, no estimates. */
const order = {
  _id: oid(PO),
  lines: [{ _id: oid(LINE), qty: "10", unitPrice: "1000" }],
  total: "10000",
  estimatedCharges: [],
  closedPartial: false,
} as unknown as Parameters<typeof assertVendorNotOverpaid>[0];

type Doc = { _id: Types.ObjectId; status: string };

/** Enough of a Mongo filter for what vendorMoney asks: status, _id ($ne / equal), $or. */
function matches(doc: Doc, filter: Record<string, unknown>): boolean {
  if (Array.isArray(filter.$or)) {
    if (!(filter.$or as Record<string, unknown>[]).some((f) => matches(doc, f))) return false;
  }
  if (filter.status !== undefined && doc.status !== filter.status) return false;
  const id = filter._id as Types.ObjectId | { $ne: Types.ObjectId } | undefined;
  if (id instanceof Types.ObjectId && !doc._id.equals(id)) return false;
  if (id && !(id instanceof Types.ObjectId) && doc._id.equals(id.$ne)) return false;
  return true;
}

function receipt(id: string, method: "vendor" | "staff", status: string, qty: string) {
  return {
    _id: oid(id),
    purchaseOrderId: oid(PO),
    method,
    status,
    invoiceId: null,
    lines: [{ _id: oid(id), poLineId: oid(LINE), qty, unitPrice: "1000" }],
  };
}

function setup(realizations: Array<ReturnType<typeof receipt>>, committedToVendor: string) {
  mock.method(PurchaseRealizationRepo.model, "find", (f: Record<string, unknown>) =>
    query(realizations.filter((r) => matches(r, f))),
  );
  mock.method(VendorInvoiceRepo.model, "find", () => query([]));
  mock.method(PurchasePaymentRepo.model, "find", () => query([{ amount: committedToVendor }]));
  mock.method(PurchasingSeqCounterModel, "updateOne", () => ({ exec: async () => ({}) }));
}

function check(whatIf: MoneyWhatIf) {
  return als.run({ session: {} as ClientSession }, () => assertVendorNotOverpaid(order, whatIf));
}

describe("assertVendorNotOverpaid", () => {
  beforeEach(() => mock.method(PurchaseOrderRepo.model, "findById", () => query(order)));
  afterEach(() => mock.restoreAll());

  describe("posting a staff NR (it lowers what the vendor is owed)", () => {
    it("refuses when the vendor already has more than they would be owed", async () => {
      setup([receipt(NR, "staff", "draft", "3")], "10000");
      await assert.rejects(check({ postRealizationId: NR }), /vendor would be owed Rp 7000/);
    });

    it("allows it when the vendor's payments still fit", async () => {
      setup([receipt(NR, "staff", "draft", "3")], "7000");
      await check({ postRealizationId: NR });
    });
  });

  describe("cancelling the PO (nothing more will arrive)", () => {
    it("refuses when the vendor was paid more than what arrived", async () => {
      setup([receipt(GR, "vendor", "posted", "2")], "5000");
      await check({});
      await assert.rejects(check({ closeOrder: true }), /vendor would be owed Rp 2000/);
    });

    it("refuses a paid DP when nothing arrived", async () => {
      setup([], "5000");
      await assert.rejects(check({ closeOrder: true }), /vendor would be owed Rp 0/);
    });

    it("allows it when payments fit what arrived", async () => {
      setup([receipt(GR, "vendor", "posted", "2")], "2000");
      await check({ closeOrder: true });
    });
  });
});
