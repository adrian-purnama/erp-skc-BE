import Decimal from "decimal.js";
import { Types } from "mongoose";
import type {
  ProductionHandoverOutDto,
  ProductionVendorFeeOutDto,
} from "../../dto/production.dto";
import type { ProjectRabUserRefOutDto } from "../../dto/projectRab.dto";
import {
  ProductionHandoverRepo,
  type ProductionHandoverInterface,
} from "../../models/productionHandover.model";
import {
  ProductionOrderRepo,
  type ProductionOrderInterface,
} from "../../models/productionOrder.model";
import { ProductionReportRepo } from "../../models/productionReport.model";
import { userEmailsById } from "../auth";
import { formatDecimal } from "../../utils/decimal";
import { labourItemIds, loadItemMeta } from "../itemMaster";
import { getPurchaseOrderLines, listSpkPurchaseOrders, realizedQtyByPoLine } from "../purchasing";
import { assertFeeWithinHandover, feeReceivableQty } from "./production.planner";
import { getVendorNames } from "../vendor";

/**
 * Vendor SPK helpers shared by production and purchasing: handovers as DTOs,
 * and the vendor fee received in step with handovers.
 */

type LeanOrder = ProductionOrderInterface & { _id: Types.ObjectId };
type LeanHandover = ProductionHandoverInterface & { _id: Types.ObjectId };
type FeeLine = { key: string; materialItemId: string; itemUomId: string; qty: string };

/** Vendor SPKs carry their labour line as the vendor fee; inhouse ones do not. */
export function hasVendorFee(order: Pick<ProductionOrderInterface, "executor">): boolean {
  return order.executor === "vendor";
}

/** The item's BOQ materials ride on its first making stage's SPKs. */
export function carriesMaterials(
  order: Pick<ProductionOrderInterface, "role" | "sequence">,
): boolean {
  return order.role === "making" && order.sequence === 1;
}

/** A vendor SPK with the materials: they are sent to the vendor (surat jalan). */
export function sendsMaterialToVendor(
  order: Pick<ProductionOrderInterface, "executor" | "role" | "sequence">,
): boolean {
  return hasVendorFee(order) && carriesMaterials(order);
}

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

function feeKey(materialItemId: string, itemUomId: string): string {
  return `${materialItemId}:${itemUomId}`;
}

/** Finished qty on one SPK: its live (not voided) production reports. */
export async function doneOnOrder(orderId: Types.ObjectId): Promise<string> {
  const rows = await ProductionReportRepo.model
    .find({ productionOrderId: orderId, isVoided: false })
    .select({ qtyDone: 1 })
    .lean()
    .exec();
  return formatDecimal(rows.reduce((sum, r) => sum.plus(r.qtyDone), new Decimal(0)));
}

/** A released vendor SPK's fee lines: the snapshot materials that are labour items. */
async function feeLines(order: LeanOrder): Promise<FeeLine[]> {
  if (!hasVendorFee(order) || !order.snapshot) return [];
  const materials = order.snapshot.materials.map((m) => ({
    materialItemId: String(m.materialItemId),
    itemUomId: String(m.itemUomId),
    qty: m.qty,
  }));
  const labour = await labourItemIds(materials.map((m) => m.materialItemId));
  return materials
    .filter((m) => labour.has(m.materialItemId))
    .map((m) => ({ ...m, key: feeKey(m.materialItemId, m.itemUomId) }));
}

/** The SPK's PO lines, each mapped to its material / fee key. */
async function feeKeyByPoLine(orderId: Types.ObjectId): Promise<Map<string, string>> {
  const pos = await listSpkPurchaseOrders(String(orderId));
  return new Map(
    pos.flatMap((po) => po.lines.map((l) => [l.id, feeKey(l.materialItemId, l.itemUomId)] as const)),
  );
}

/** Fee qty per fee key on live (draft / posted) realizations of the SPK's PO lines. */
async function receivedFees(
  orderId: Types.ObjectId,
  exceptRealizationId?: string,
  exceptRealizationIds: readonly string[] = [],
): Promise<Map<string, Decimal>> {
  const keyByPoLine = await feeKeyByPoLine(orderId);
  const sums = new Map<string, Decimal>();
  if (keyByPoLine.size === 0) return sums;
  const realized = await realizedQtyByPoLine([...keyByPoLine.keys()], {
    exceptRealizationId,
    exceptRealizationIds,
  });
  for (const [poLineId, qty] of realized) {
    const key = keyByPoLine.get(poLineId)!;
    sums.set(key, (sums.get(key) ?? new Decimal(0)).plus(qty.toUs).plus(qty.toVendor));
  }
  return sums;
}

/** Each fee line with what may be received so far (by handover) and what is. */
export async function vendorFeesOut(order: LeanOrder): Promise<ProductionVendorFeeOutDto[]> {
  const fees = await feeLines(order);
  if (fees.length === 0) return [];
  const [received, done, meta] = await Promise.all([
    receivedFees(order._id),
    doneOnOrder(order._id),
    loadItemMeta(fees.map((f) => f.materialItemId)),
  ]);
  return fees.map((f) => ({
    materialItemId: f.materialItemId,
    materialName: meta.items.get(f.materialItemId)?.name ?? "Unknown",
    itemUomId: f.itemUomId,
    uomSymbol: meta.uoms.get(f.itemUomId)?.symbol ?? "—",
    feeQty: f.qty,
    receivableQty: formatDecimal(feeReceivableQty(f.qty, order.qty, done)),
    receivedQty: formatDecimal(received.get(f.key) ?? new Decimal(0)),
  }));
}

/**
 * Voiding a handover would leave fee received past the new handed-over share.
 * `exceptRealizationIds`: the handover's own fee receipts, voided with it.
 */
export async function assertFeeCoveredAfterVoid(
  order: LeanOrder,
  doneAfter: string,
  exceptRealizationIds: readonly string[] = [],
): Promise<void> {
  const fees = await feeLines(order);
  if (fees.length === 0) return;
  const [received, meta] = await Promise.all([
    receivedFees(order._id, undefined, exceptRealizationIds),
    loadItemMeta(fees.map((f) => f.materialItemId)),
  ]);
  for (const f of fees) {
    try {
      assertFeeWithinHandover({
        label: meta.items.get(f.materialItemId)?.name ?? "Vendor fee",
        feeQty: f.qty,
        spkQty: order.qty,
        doneQty: doneAfter,
        realizedQty: formatDecimal(received.get(f.key) ?? new Decimal(0)),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Void the vendor fee realization first. After this void, ${message}`);
    }
  }
}

/**
 * A realization may receive a vendor fee only in step with the handovers:
 * fee received (all realizations) ≤ fee × handed over / SPK qty.
 */
export async function assertRealizationFeeWithinHandover(input: {
  purchaseOrderId: string;
  lines: Array<{ poLineId: string; qty: string }>;
  exceptRealizationId?: string;
}): Promise<void> {
  const lines = await getPurchaseOrderLines(input.purchaseOrderId);
  if (!lines) return;
  const poLines = new Map(lines.map((l) => [l.id, l]));
  const qtyByOrder = new Map<string, Map<string, Decimal>>();
  for (const l of input.lines) {
    const poLine = poLines.get(l.poLineId);
    if (!poLine?.productionOrderId) continue;
    const orderId = String(poLine.productionOrderId);
    const byKey = qtyByOrder.get(orderId) ?? new Map<string, Decimal>();
    const key = feeKey(String(poLine.materialItemId), String(poLine.itemUomId));
    byKey.set(key, (byKey.get(key) ?? new Decimal(0)).plus(l.qty));
    qtyByOrder.set(orderId, byKey);
  }
  for (const [orderId, thisQty] of qtyByOrder) {
    const order = (await ProductionOrderRepo.model.findById(orderId).lean().exec()) as LeanOrder | null;
    if (!order) continue;
    const fees = (await feeLines(order)).filter((f) => thisQty.has(f.key));
    if (fees.length === 0) continue;
    const [received, done, meta] = await Promise.all([
      receivedFees(order._id, input.exceptRealizationId),
      doneOnOrder(order._id),
      loadItemMeta(fees.map((f) => f.materialItemId)),
    ]);
    for (const f of fees) {
      assertFeeWithinHandover({
        label: `${meta.items.get(f.materialItemId)?.name ?? "Vendor fee"} (${order.number})`,
        feeQty: f.qty,
        spkQty: order.qty,
        doneQty: done,
        realizedQty: formatDecimal((received.get(f.key) ?? new Decimal(0)).plus(thisQty.get(f.key)!)),
      });
    }
  }
}

/** An SPK's handovers, newest first. */
export async function handoversOut(orderId: Types.ObjectId): Promise<ProductionHandoverOutDto[]> {
  const docs = (await ProductionHandoverRepo.model
    .find({ productionOrderId: orderId })
    .sort({ handoverDate: -1, createdAt: -1 })
    .lean()
    .exec()) as LeanHandover[];
  if (docs.length === 0) return [];
  const names = await userEmailsById(
    docs.flatMap((d) => [d.createdBy, d.postedBy, d.voidedBy]).filter(Boolean).map(String),
  );
  const ref = (oid: Types.ObjectId | null | undefined): ProjectRabUserRefOutDto | null =>
    oid ? { id: String(oid), name: names.get(String(oid)) ?? String(oid) } : null;
  return docs.map((d) => ({
    id: String(d._id),
    number: d.number,
    productionOrderId: String(d.productionOrderId),
    status: d.status,
    handoverDate: d.handoverDate,
    qty: d.qty,
    deliveryNoteNumber: d.deliveryNoteNumber ?? "",
    receivedByUserId: d.receivedByUserId ? String(d.receivedByUserId) : null,
    receivedByName: d.receivedByName ?? "",
    notes: d.notes ?? "",
    checklist: (d.checklist ?? []).map((c) => ({
      label: c.label,
      result: c.result ?? null,
      note: c.note ?? "",
    })),
    photos: (d.photos ?? []).map((p) => ({
      id: String(p._id),
      originalFilename: p.originalFilename,
      contentType: p.contentType,
      sizeBytes: p.sizeBytes,
      uploadedAt: p.uploadedAt.toISOString(),
    })),
    createdBy: ref(d.createdBy),
    createdAt: iso(d.createdAt),
    postedAt: iso(d.postedAt),
    postedBy: ref(d.postedBy),
    voidedAt: iso(d.voidedAt),
    voidedBy: ref(d.voidedBy),
    voidReason: d.voidReason ?? "",
  }));
}

/** A subcon SPK's approved fee POs: the vendor it works with (the first one leads). */
export async function approvedFeeOrders(
  orderId: Types.ObjectId,
): Promise<Array<{ _id: Types.ObjectId; number: string; vendorId: Types.ObjectId }>> {
  const pos = await listSpkPurchaseOrders(String(orderId), { approvedOnly: true, sort: "firstApproved" });
  const labour = await labourItemIds(pos.flatMap((p) => p.lines.map((l) => l.materialItemId)));
  return pos
    .filter((p) => p.lines.some((l) => labour.has(l.materialItemId)))
    .map((p) => ({ _id: new Types.ObjectId(p.id), number: p.number, vendorId: new Types.ObjectId(p.vendorId) }));
}

/** Refuses a handover on a vendor SPK whose vendor fee has no approved PO yet. */
export async function assertFeeOrdered(order: LeanOrder): Promise<void> {
  if ((await feeLines(order)).length === 0) return;
  if ((await approvedFeeOrders(order._id)).length > 0) return;
  throw new Error(
    "Order the vendor fee first: this SPK has no approved vendor fee PO, so there is no vendor to hand over",
  );
}

/**
 * Fee qty a handover of `handoverQty` units receives, spread over the SPK's
 * approved fee PO lines (oldest approval first, up to what each has left).
 * Rounded down to 4 decimals; the last handover receives the remainder.
 */
export async function handoverFeePlan(
  order: LeanOrder,
  handoverQty: string,
): Promise<Array<{ purchaseOrderId: string; poLineId: string; qty: string }>> {
  const fees = await feeLines(order);
  if (fees.length === 0) return [];
  const pos = await listSpkPurchaseOrders(String(order._id), { approvedOnly: true, sort: "firstApproved" });
  const poLines = pos.flatMap((po) =>
    po.lines.map((l) => ({ poId: po.id, line: l, key: feeKey(l.materialItemId, l.itemUomId) })),
  );
  const [realized, received, done] = await Promise.all([
    realizedQtyByPoLine(poLines.map((x) => x.line.id)),
    receivedFees(order._id),
    doneOnOrder(order._id),
  ]);
  const doneAfter = formatDecimal(new Decimal(done).plus(handoverQty));
  const out: Array<{ purchaseOrderId: string; poLineId: string; qty: string }> = [];
  for (const f of fees) {
    let need = feeReceivableQty(f.qty, order.qty, doneAfter)
      .minus(received.get(f.key) ?? new Decimal(0))
      .toDecimalPlaces(4, Decimal.ROUND_DOWN);
    for (const x of poLines.filter((p) => p.key === f.key)) {
      if (need.lte(0)) break;
      const r = realized.get(x.line.id);
      const room = new Decimal(x.line.qty).minus(r ? new Decimal(r.toUs).plus(r.toVendor) : 0);
      if (room.lte(0)) continue;
      const take = Decimal.min(need, room);
      out.push({ purchaseOrderId: x.poId, poLineId: x.line.id, qty: formatDecimal(take) });
      need = need.minus(take);
    }
  }
  return out;
}

/** Per SPK material: posted receipts that arrived at us, and those the supplier sent straight to the vendor. */
export async function postedReceiptsByKey(
  orderId: Types.ObjectId,
): Promise<{ atUs: Map<string, Decimal>; direct: Map<string, Decimal> }> {
  const keyByPoLine = await feeKeyByPoLine(orderId);
  const atUs = new Map<string, Decimal>();
  const direct = new Map<string, Decimal>();
  if (keyByPoLine.size === 0) return { atUs, direct };
  const realized = await realizedQtyByPoLine([...keyByPoLine.keys()], { postedOnly: true });
  const zero = new Decimal(0);
  for (const [poLineId, qty] of realized) {
    const key = keyByPoLine.get(poLineId)!;
    atUs.set(key, (atUs.get(key) ?? zero).plus(qty.toUs));
    direct.set(key, (direct.get(key) ?? zero).plus(qty.toVendor));
  }
  return { atUs, direct };
}

/**
 * Names of a released SPK's materials (not the vendor fee) whose posted
 * receipts, at us or straight to the vendor, are still below the SPK's need.
 */
export async function materialsNotArrived(order: LeanOrder): Promise<string[]> {
  if (!order.snapshot || !carriesMaterials(order)) return [];
  const all = order.snapshot.materials.map((m) => ({
    materialItemId: String(m.materialItemId),
    itemUomId: String(m.itemUomId),
    qty: m.qty,
  }));
  const labour = await labourItemIds(all.map((m) => m.materialItemId));
  const materials = all.filter((m) => !labour.has(m.materialItemId));
  if (materials.length === 0) return [];
  const receipts = await postedReceiptsByKey(order._id);
  const zero = new Decimal(0);
  const short = materials.filter((m) => {
    const key = feeKey(m.materialItemId, m.itemUomId);
    const received = (receipts.atUs.get(key) ?? zero).plus(receipts.direct.get(key) ?? zero);
    return received.lt(m.qty);
  });
  if (short.length === 0) return [];
  const { items } = await loadItemMeta(short.map((m) => m.materialItemId));
  return short.map((m) => items.get(m.materialItemId)?.name ?? "Material");
}

/**
 * A receipt may go straight to the vendor when every line is material (not
 * the fee) of a subcon SPK that already has an approved fee PO. Returns the
 * vendors it would reach, or null when it may not.
 */
export async function directToVendorTargets(purchaseOrderId: string): Promise<string[] | null> {
  const lines = await getPurchaseOrderLines(purchaseOrderId);
  if (!lines || lines.length === 0) return null;
  const orderIds = [...new Set(lines.map((l) => l.productionOrderId ?? ""))];
  if (orderIds.includes("")) return null;
  const labour = await labourItemIds(lines.map((l) => l.materialItemId));
  if (lines.some((l) => labour.has(l.materialItemId))) return null;
  const vendorIds = new Set<string>();
  for (const id of orderIds) {
    const order = (await ProductionOrderRepo.model
      .findById(id)
      .select({ executor: 1, role: 1, sequence: 1 })
      .lean()
      .exec()) as Pick<LeanOrder, "_id" | "executor" | "role" | "sequence"> | null;
    if (!order || !sendsMaterialToVendor(order)) return null;
    const fee = await approvedFeeOrders(order._id);
    if (fee.length === 0) return null;
    vendorIds.add(String(fee[0]!.vendorId));
  }
  return [...(await getVendorNames([...vendorIds])).values()];
}
