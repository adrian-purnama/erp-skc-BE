import { Schema, type Types } from "mongoose";
import { auditedModel } from "../core/audit/auditedModel";
import { purchaseChargeSchema, type PurchaseCharge } from "./charge.schema";

export const PURCHASE_REALIZATION_STATUSES = ["draft", "posted", "voided"] as const;
export type PurchaseRealizationStatus = (typeof PURCHASE_REALIZATION_STATUSES)[number];

/** `vendor`: the vendor delivered / invoiced; `staff`: our staff bought it. */
export const PURCHASE_REALIZATION_METHODS = ["vendor", "staff"] as const;
export type PurchaseRealizationMethod = (typeof PURCHASE_REALIZATION_METHODS)[number];

export type PurchaseRealizationLine = {
  _id?: Types.ObjectId;
  /** `_id` of the line inside the PO. */
  poLineId: Types.ObjectId;
  /** Copied from the PO line so arrived qty rolls up per SPP line / SPK. */
  requestLineId: Types.ObjectId;
  qty: string;
  /** Actual integer rupiah per unit. */
  unitPrice: string;
  note: string;
};

/** Extra cost on top of the goods, e.g. PPN 11%, ongkir, biaya admin. */
export type PurchaseRealizationCharge = PurchaseCharge;

/** A nota / invoice photo or scan, stored in the `purchasing` GridFS bucket. */
export type PurchaseRealizationPhoto = {
  _id?: Types.ObjectId;
  gridFsId: Types.ObjectId;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy?: Types.ObjectId | null;
  uploadedAt: Date;
};

/**
 * What actually happened on an approved PO, with proof: `vendor` = Penerimaan
 * (GR: goods only), `staff` = Nota Realisasi (staff bought it, with prices).
 * Posted qty is what arrived; posted money (+ charges) is the actual cost.
 * A vendor GR's money is never typed: it is calculated from its vendor invoice,
 * or the PO price until one exists (see `vendorMoney.ts`).
 */
export interface PurchaseRealizationInterface {
  number: string;
  purchaseOrderId: Types.ObjectId;
  /** Copied from the PO for roll-ups. */
  requestId: Types.ObjectId;
  status: PurchaseRealizationStatus;
  method: PurchaseRealizationMethod;
  /** Who bought it (staff) or received the invoice (vendor). */
  buyerUserId?: Types.ObjectId | null;
  buyerName: string;
  /** YYYY-MM-DD. */
  purchaseDate: string;
  /** Shop / vendor where it was bought. */
  place: string;
  /** Number printed on the nota / invoice, if any. */
  notaNumber: string;
  /** Who took the goods in, if recorded. */
  receivedByUserId?: Types.ObjectId | null;
  receivedByName: string;
  /** Surat jalan / delivery note number, if any. */
  deliveryNoteNumber: string;
  /** Vendor GR: the live (draft / posted) vendor invoice covering it. */
  invoiceId?: Types.ObjectId | null;
  /** `vendor`: the supplier delivered straight to a subcon SPK's vendor (arrived and at the vendor). */
  deliveredTo?: "us" | "vendor";
  /** Vendor fee receipt posted by a production handover (BAST); voided only with it. */
  handoverId?: Types.ObjectId | null;
  handoverNumber?: string;
  comments: string;
  lines: PurchaseRealizationLine[];
  charges: PurchaseRealizationCharge[];
  /** Σ qty × unitPrice, integer rupiah. */
  subtotal: string;
  chargesTotal: string;
  /** subtotal + chargesTotal. */
  total: string;
  photos: PurchaseRealizationPhoto[];
  createdBy?: Types.ObjectId;
  postedAt?: Date | null;
  postedBy?: Types.ObjectId | null;
  voidedAt?: Date | null;
  voidedBy?: Types.ObjectId | null;
  voidReason?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const lineSchema = new Schema(
  {
    poLineId: { type: Schema.Types.ObjectId, required: true },
    requestLineId: { type: Schema.Types.ObjectId, required: true },
    qty: { type: String, required: true, trim: true },
    unitPrice: { type: String, required: true, trim: true },
    note: { type: String, trim: true, default: "" },
  },
  { _id: true },
);


const photoSchema = new Schema(
  {
    gridFsId: { type: Schema.Types.ObjectId, required: true },
    originalFilename: { type: String, required: true, trim: true },
    contentType: { type: String, required: true, trim: true },
    sizeBytes: { type: Number, required: true, min: 0 },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    uploadedAt: { type: Date, required: true },
  },
  { _id: true },
);

const purchaseRealizationSchema = new Schema<PurchaseRealizationInterface>(
  {
    number: { type: String, required: true, unique: true, trim: true },
    purchaseOrderId: {
      type: Schema.Types.ObjectId,
      ref: "PurchaseOrder",
      required: true,
      index: true,
    },
    requestId: { type: Schema.Types.ObjectId, ref: "PurchaseRequest", required: true },
    status: {
      type: String,
      enum: PURCHASE_REALIZATION_STATUSES,
      required: true,
      default: "draft",
      index: true,
    },
    method: { type: String, enum: PURCHASE_REALIZATION_METHODS, required: true },
    buyerUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    buyerName: { type: String, trim: true, default: "" },
    purchaseDate: { type: String, required: true, trim: true },
    place: { type: String, trim: true, default: "" },
    notaNumber: { type: String, trim: true, default: "" },
    receivedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    receivedByName: { type: String, trim: true, default: "" },
    deliveryNoteNumber: { type: String, trim: true, default: "" },
    invoiceId: { type: Schema.Types.ObjectId, ref: "VendorInvoice", default: null, index: true },
    deliveredTo: { type: String, enum: ["us", "vendor"], default: "us" },
    handoverId: { type: Schema.Types.ObjectId, ref: "ProductionHandover", default: null, index: true },
    handoverNumber: { type: String, trim: true, default: "" },
    comments: { type: String, trim: true, default: "" },
    lines: { type: [lineSchema], default: [] },
    charges: { type: [purchaseChargeSchema], default: [] },
    subtotal: { type: String, required: true, default: "0" },
    chargesTotal: { type: String, required: true, default: "0" },
    total: { type: String, required: true, default: "0" },
    photos: { type: [photoSchema], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    postedAt: { type: Date, default: null },
    postedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    voidReason: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);

purchaseRealizationSchema.index({ status: 1, createdAt: -1 });
purchaseRealizationSchema.index({ requestId: 1, status: 1 });

export const PurchaseRealizationRepo = auditedModel<PurchaseRealizationInterface>(
  "PurchaseRealization",
  purchaseRealizationSchema,
);
