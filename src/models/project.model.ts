import { Schema } from "mongoose";
import { auditedModel } from "../core/audit/auditedModel";

export const PROJECT_GENDERS = ["male", "female"] as const;
export type ProjectGender = (typeof PROJECT_GENDERS)[number];

export const PROJECT_STATUSES = [
  "open",
  "win",
  "lose",
  "close",
  "completed",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/**
 * `main`: a customer project. The others are sub-projects of a main one:
 * `sample` is made to show the customer (same flow without a quotation),
 * `extra` is kerja tambah: work added after the win, with its own quotation.
 */
export const PROJECT_KINDS = ["main", "sample", "extra"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const PROJECT_LOSE_REASONS = [
  "price",
  "competitor",
  "timing",
  "budget",
  "other",
] as const;
export type ProjectLoseReason = (typeof PROJECT_LOSE_REASONS)[number];

export const PROJECT_CLOSE_REASONS = [
  "completed",
  "cancelled_customer",
  "cancelled_internal",
  "superseded",
  "other",
] as const;
export type ProjectCloseReason = (typeof PROJECT_CLOSE_REASONS)[number];

export type ProjectCustomerContact = {
  name: string;
  gender: ProjectGender;
  contact: Record<string, string>;
};

export interface ProjectInterface {
  name: string;
  description: string;
  customerId: import("mongoose").Types.ObjectId;
  projectNumber: string;
  /** Absent on projects from before sub-projects: main. */
  kind?: ProjectKind;
  /** The main project of a sub-project; null on main projects. */
  parentProjectId?: import("mongoose").Types.ObjectId | null;
  customerContact: ProjectCustomerContact;
  status: ProjectStatus;
  loseReason?: ProjectLoseReason | null;
  closeReason?: ProjectCloseReason | null;
  isActive?: boolean;
  /** Set once the project is released to production (all SD ready, quotation won). */
  productionReleasedAt?: Date | null;
  productionReleasedBy?: import("mongoose").Types.ObjectId | null;
  /** Planned project start (YYYY-MM-DD, Jakarta); the S-curve's day 1. */
  plannedStartDate?: string | null;
  /** Planned project finish (YYYY-MM-DD, Jakarta). */
  plannedFinishDate?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const customerContactSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    gender: {
      type: String,
      enum: PROJECT_GENDERS,
      required: true,
    },
    contact: {
      type: Map,
      of: String,
      default: {},
    },
  },
  { _id: false },
);

const projectSchema = new Schema<ProjectInterface>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: "",
    },
    customerId: {
      type: Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
      index: true,
    },
    projectNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    kind: {
      type: String,
      enum: PROJECT_KINDS,
      required: true,
      default: "main",
    },
    parentProjectId: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      default: null,
    },
    customerContact: {
      type: customerContactSchema,
      required: true,
    },
    status: {
      type: String,
      enum: PROJECT_STATUSES,
      required: true,
      default: "open",
      index: true,
    },
    loseReason: {
      type: String,
      enum: PROJECT_LOSE_REASONS,
      default: null,
    },
    closeReason: {
      type: String,
      enum: PROJECT_CLOSE_REASONS,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    productionReleasedAt: {
      type: Date,
      default: null,
    },
    productionReleasedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    plannedStartDate: { type: String, default: null },
    plannedFinishDate: { type: String, default: null },
  },
  { timestamps: true },
);

projectSchema.index({ name: 1 });
projectSchema.index({ projectNumber: 1 });
projectSchema.index({ status: 1 });
/** Sub-projects of a main project. */
projectSchema.index(
  { parentProjectId: 1, createdAt: 1 },
  { partialFilterExpression: { parentProjectId: { $type: "objectId" } } },
);

export const ProjectRepo = auditedModel<ProjectInterface>(
  "Project",
  projectSchema,
);
