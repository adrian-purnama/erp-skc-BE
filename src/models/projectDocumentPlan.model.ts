import { Schema, type Types } from "mongoose";
import { auditedModel } from "../core/audit/auditedModel";
import { PROJECT_DOCUMENT_KINDS, type ProjectDocumentKind } from "./projectDocument.model";

/**
 * Optional plan for one tender document kind of a project: who prepares it
 * and when. Realization is the first upload of that kind (not stored here).
 */
export interface ProjectDocumentPlanInterface {
  projectId: Types.ObjectId;
  kind: ProjectDocumentKind;
  picUserId?: Types.ObjectId | null;
  /** YYYY-MM-DD (Jakarta) or null. */
  plannedStart?: string | null;
  plannedFinish?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const projectDocumentPlanSchema = new Schema<ProjectDocumentPlanInterface>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    kind: { type: String, enum: PROJECT_DOCUMENT_KINDS, required: true },
    picUserId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    plannedStart: { type: String, default: null },
    plannedFinish: { type: String, default: null },
  },
  { timestamps: true },
);

projectDocumentPlanSchema.index({ projectId: 1, kind: 1 }, { unique: true });

export const ProjectDocumentPlanRepo = auditedModel<ProjectDocumentPlanInterface>(
  "ProjectDocumentPlan",
  projectDocumentPlanSchema,
);
