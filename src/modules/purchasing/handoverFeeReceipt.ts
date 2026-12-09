import Decimal from "decimal.js";
import { Types } from "mongoose";
import { withTx } from "../../core/audit/context";
import { deleteFileIfExists, uploadFile } from "../../core/gridfs";
import { PurchaseOrderRepo } from "../../models/purchaseOrder.model";
import {
  PurchaseRealizationRepo,
  type PurchaseRealizationInterface,
} from "../../models/purchaseRealization.model";
import { PurchasingSeqCounterModel } from "../../models/seqCounter.model";
import { numberingPeriod } from "../../utils/numbering";
import { PURCHASING_BUCKET } from "./purchaseOrder.service";
import { checkRealizationLines, sumRealized, type PoLineRef } from "./purchaseRealization.planner";
import { assertRealizationNotPaid } from "./purchasePayment.service";
import { notifyPurchaseOrderEvent } from "./purchasingNotify";
import { productionPort } from "./purchasing.ports";
import { repriceVendorReceipts } from "./vendorMoney";

/**
 * Vendor fee receipts (GR) that a production handover (BAST) posts and voids
 * with it, so the fee PO is received in step with the units handed over.
 */

/** A proof file of the handover, copied onto each receipt. */
export type HandoverFeeFileDto = {
  buffer: Buffer;
  filename: string;
  contentType: string;
  sizeBytes: number;
};

export type PostHandoverFeeReceiptsInDto = {
  handoverId: string;
  handoverNumber: string;
  userId: string;
  /** YYYY-MM-DD, the handover date. */
  date: string;
  deliveryNoteNumber: string;
  receivedByUserId: string | null;
  receivedByName: string;
  files: HandoverFeeFileDto[];
  /** Fee qty per PO line; lines of several POs give one receipt per PO. */
  lines: Array<{ purchaseOrderId: string; poLineId: string; qty: string }>;
};

type LeanRealization = PurchaseRealizationInterface & { _id: Types.ObjectId };

async function allocateNumber(): Promise<string> {
  const parts = numberingPeriod();
  const scopeKey = `nr:${parts.scopeKey}`;
  const counter = await PurchasingSeqCounterModel.findOneAndUpdate(
    { scopeKey },
    { $inc: { nextSeq: 1 }, $setOnInsert: { scopeKey } },
    { upsert: true, returnDocument: "after" },
  ).exec();
  if (!counter || counter.nextSeq < 1) throw new Error("Failed to allocate nota number");
  return `NR/${parts.roman}/${parts.year}/${String(counter.nextSeq).padStart(4, "0")}`;
}

/** Qty per PO line held by live (draft / posted) receipts. */
async function realizedOnOrder(orderId: Types.ObjectId): Promise<Map<string, Decimal>> {
  const docs = await PurchaseRealizationRepo.model
    .find({ purchaseOrderId: orderId, status: { $in: ["draft", "posted"] } })
    .select({ lines: 1 })
    .lean()
    .exec();
  return sumRealized(docs.flatMap((d) => d.lines.map((l) => ({ poLineId: String(l.poLineId), qty: l.qty }))));
}

/**
 * Post one vendor GR per PO for the handover's fee qty, with the handover's
 * files as proof. Returns the receipt numbers. On failure nothing is kept.
 */
export async function postHandoverFeeReceipts(input: PostHandoverFeeReceiptsInDto): Promise<string[]> {
  const byPo = new Map<string, Array<{ poLineId: string; qty: string }>>();
  for (const l of input.lines) {
    byPo.set(l.purchaseOrderId, [...(byPo.get(l.purchaseOrderId) ?? []), { poLineId: l.poLineId, qty: l.qty }]);
  }
  if (byPo.size === 0) return [];
  if (input.files.length === 0) throw new Error("The handover has no file to attach to the vendor fee receipt");

  const userId = new Types.ObjectId(input.userId);
  const uploaded: Types.ObjectId[] = [];
  const created: Array<{ id: Types.ObjectId; orderId: Types.ObjectId; number: string }> = [];
  try {
    for (const [poId, lines] of byPo) {
      const order = await PurchaseOrderRepo.model.findById(poId).lean().exec();
      if (!order) throw new Error("Vendor fee PO not found");
      if (order.status !== "approved") throw new Error(`${order.number} is not approved`);
      const poLines = new Map<string, PoLineRef & { requestLineId: string }>(
        order.lines.map((l) => [
          String(l._id),
          {
            poLineId: String(l._id),
            label: order.number,
            qty: l.qty,
            unitPrice: l.unitPrice,
            requestLineId: String(l.requestLineId),
          },
        ]),
      );
      // A vendor GR is goods only: priced at the PO until its invoice comes.
      const checked = checkRealizationLines({
        lines: lines.map((l) => ({
          poLineId: l.poLineId,
          qty: l.qty,
          unitPrice: poLines.get(l.poLineId)?.unitPrice ?? "0",
          note: "",
        })),
        poLines,
        realizedElsewhere: await realizedOnOrder(order._id),
      });
      await productionPort().assertRealizationFeeWithinHandover({
        purchaseOrderId: poId,
        lines: checked.lines.map((l) => ({ poLineId: l.poLineId, qty: l.qty })),
      });

      const photos: LeanRealization["photos"] = [];
      for (const f of input.files) {
        const stored = await uploadFile(PURCHASING_BUCKET, {
          buffer: f.buffer,
          filename: f.filename,
          contentType: f.contentType,
          metadata: { handoverId: input.handoverId },
        });
        uploaded.push(stored.id);
        photos.push({
          gridFsId: stored.id,
          originalFilename: f.filename,
          contentType: f.contentType,
          sizeBytes: f.sizeBytes,
          uploadedBy: userId,
          uploadedAt: new Date(),
        });
      }

      const now = new Date();
      const number = await allocateNumber();
      const doc = await withTx(async () =>
        PurchaseRealizationRepo.create({
          number,
          purchaseOrderId: order._id,
          requestId: order.requestId,
          status: "posted",
          method: "vendor",
          buyerUserId: null,
          buyerName: "",
          purchaseDate: input.date,
          place: "",
          notaNumber: "",
          receivedByUserId: input.receivedByUserId ? new Types.ObjectId(input.receivedByUserId) : null,
          receivedByName: input.receivedByName,
          deliveryNoteNumber: input.deliveryNoteNumber,
          deliveredTo: "us",
          handoverId: new Types.ObjectId(input.handoverId),
          handoverNumber: input.handoverNumber,
          comments: `Vendor fee received with handover ${input.handoverNumber}`,
          lines: checked.lines.map((l) => ({
            poLineId: new Types.ObjectId(l.poLineId),
            requestLineId: new Types.ObjectId(poLines.get(l.poLineId)!.requestLineId),
            qty: l.qty,
            unitPrice: l.unitPrice,
            note: "",
          })),
          charges: [],
          subtotal: checked.total,
          chargesTotal: "0",
          total: checked.total,
          photos,
          createdBy: userId,
          postedAt: now,
          postedBy: userId,
        }),
      );
      created.push({ id: doc._id, orderId: order._id, number });
    }
  } catch (error) {
    for (const c of created) await PurchaseRealizationRepo.deleteOne({ _id: c.id });
    for (const id of uploaded) await deleteFileIfExists(PURCHASING_BUCKET, id);
    throw error;
  }

  for (const c of created) {
    await repriceVendorReceipts(c.orderId);
    await notifyPurchaseOrderEvent({
      kind: "goods_received",
      orderId: String(c.orderId),
      actorUserId: input.userId,
      realizationNumber: c.number,
    });
  }
  return created.map((c) => c.number);
}

async function liveHandoverReceipts(handoverId: string): Promise<LeanRealization[]> {
  return (await PurchaseRealizationRepo.model
    .find({ handoverId: new Types.ObjectId(handoverId), status: "posted" })
    .lean()
    .exec()) as LeanRealization[];
}

/** Posted fee receipts of a handover. */
export async function handoverFeeReceiptIds(handoverId: string): Promise<string[]> {
  return (await liveHandoverReceipts(handoverId)).map((r) => String(r._id));
}

/** Refuses when a handover's fee receipt is invoiced or paid, so the handover can't be voided yet. */
export async function assertHandoverFeeReceiptsVoidable(handoverId: string): Promise<void> {
  for (const r of await liveHandoverReceipts(handoverId)) {
    if (r.invoiceId) {
      throw new Error(`Vendor fee receipt ${r.number} is on a vendor invoice: remove it from the invoice first`);
    }
    await assertRealizationNotPaid(r);
  }
}

/** Void a handover's fee receipts (call after `assertHandoverFeeReceiptsVoidable`). */
export async function voidHandoverFeeReceipts(handoverId: string, reason: string, userId: string): Promise<void> {
  const receipts = await liveHandoverReceipts(handoverId);
  for (const r of receipts) {
    const updated = await PurchaseRealizationRepo.findOneAndUpdate(
      { _id: r._id, status: "posted" },
      {
        $set: {
          status: "voided",
          voidedAt: new Date(),
          voidedBy: new Types.ObjectId(userId),
          voidReason: `Handover ${r.handoverNumber ?? ""} voided: ${reason}`,
        },
      },
    );
    if (!updated) throw new Error(`Failed to void vendor fee receipt ${r.number}`);
  }
  for (const orderId of new Set(receipts.map((r) => String(r.purchaseOrderId)))) {
    await repriceVendorReceipts(orderId);
  }
}
