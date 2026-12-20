import { Schema, type Types } from "mongoose";
import { auditedModel } from "../core/audit/auditedModel";

/**
 * Who makes the item: a tag. Outsource: the vendor is fully responsible, so it
 * needs no BOQ (its make qty sits on the item) and File Produksi is optional;
 * its cost is a RAB labour line on the item.
 */
export const SHOP_DRAWING_MAKE_TYPES = ["inhouse", "subcon", "outsource"] as const;
export type ShopDrawingMakeType = (typeof SHOP_DRAWING_MAKE_TYPES)[number];

/** The item's files that can get a PIC: the drawing and File Produksi. */
export const SHOP_DRAWING_FILE_KINDS = ["drawing", "production"] as const;
export type ShopDrawingFileKind = (typeof SHOP_DRAWING_FILE_KINDS)[number];

/**
 * Optional plan for one file of the item: who prepares it and when.
 * Realization is the first upload of that file (not stored here).
 */
export interface ShopDrawingFilePlanInterface {
  picUserId?: Types.ObjectId | null;
  /** YYYY-MM-DD (Jakarta) or null. */
  plannedStart?: string | null;
  plannedFinish?: string | null;
}

export interface ProjectShopDrawingItemInterface {
  projectId: Types.ObjectId;
  /** Kode, e.g. "SA1"; shown as `{code}-{name}`. */
  code?: string;
  name: string;
  /** Ukuran, free text such as "600 x 3 x 500" (p x tebal x t mm). */
  dimension?: string;
  /** Free-text grouping label; distinct values per project form the category list. */
  category?: string | null;
  /** YYYY-MM-DD when client mockup was approved; null/absent if not needed or not yet. */
  mockupApproveDate?: string | null;
  /** Inhouse when absent (items made before make types existed). */
  makeType?: ShopDrawingMakeType;
  /** Outsource only: pcs to make (no BOQ to hold it). */
  makeQty?: string | null;
  /** On a sub-project: the main project's item this was copied from. */
  sourceItemId?: Types.ObjectId | null;
  drawingPlan?: ShopDrawingFilePlanInterface;
  productionPlan?: ShopDrawingFilePlanInterface;
  createdBy?: Types.ObjectId;
  isDeleted: boolean;
  deletedAt?: Date | null;
  deletedBy?: Types.ObjectId | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const filePlanSchema = new Schema<ShopDrawingFilePlanInterface>(
  {
    picUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    plannedStart: { type: String, default: null },
    plannedFinish: { type: String, default: null },
  },
  { _id: false },
);

const projectShopDrawingItemSchema = new Schema<ProjectShopDrawingItemInterface>(
  {
    projectId: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    code: {
      type: String,
      trim: true,
      maxlength: 30,
      default: "",
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    dimension: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },
    category: {
      type: String,
      trim: true,
      maxlength: 80,
      default: null,
    },
    mockupApproveDate: {
      type: String,
      required: false,
      default: null,
      trim: true,
    },
    makeType: {
      type: String,
      enum: SHOP_DRAWING_MAKE_TYPES,
      default: "inhouse",
    },
    makeQty: { type: String, trim: true, default: null },
    sourceItemId: {
      type: Schema.Types.ObjectId,
      ref: "ProjectShopDrawingItem",
      default: null,
    },
    drawingPlan: { type: filePlanSchema, default: undefined },
    productionPlan: { type: filePlanSchema, default: undefined },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    isDeleted: {
      type: Boolean,
      required: true,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

projectShopDrawingItemSchema.index(
  { projectId: 1, code: 1 },
  {
    unique: true,
    partialFilterExpression: { isDeleted: false, code: { $gt: "" } },
  },
);

/** My Work / Team Tracking: items where someone is PIC of a file. */
projectShopDrawingItemSchema.index(
  { "drawingPlan.picUserId": 1 },
  { partialFilterExpression: { "drawingPlan.picUserId": { $type: "objectId" } } },
);
projectShopDrawingItemSchema.index(
  { "productionPlan.picUserId": 1 },
  { partialFilterExpression: { "productionPlan.picUserId": { $type: "objectId" } } },
);

/** Live items of a project in list order. */
projectShopDrawingItemSchema.index({ projectId: 1, isDeleted: 1, code: 1, name: 1 });

export const ProjectShopDrawingItemRepo = auditedModel<ProjectShopDrawingItemInterface>(
  "ProjectShopDrawingItem",
  projectShopDrawingItemSchema,
);
