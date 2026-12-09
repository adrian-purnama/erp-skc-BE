import type { ProjectDocumentKind } from "../models/projectDocument.model";

export type ProjectDocumentOutDto = {
  id: string;
  kind: ProjectDocumentKind;
  version: number;
  isCurrent: boolean;
  isDeleted: boolean;
  contentHash: string | null;
  sameAsVersion: number | null;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  linked?: boolean;
  uploadedAt: string | null;
  uploadedByName: string | null;
  deletedAt: string | null;
  deletedByName: string | null;
};

/** Optional plan for one document kind; every field may be empty. */
export type ProjectDocumentPlanOutDto = {
  picUserId: string | null;
  picName: string | null;
  /** YYYY-MM-DD (Jakarta) or null. */
  plannedStart: string | null;
  plannedFinish: string | null;
};

export type ProjectDocumentsByKindOutDto = {
  kind: ProjectDocumentKind;
  current: ProjectDocumentOutDto | null;
  versions: ProjectDocumentOutDto[];
  plan: ProjectDocumentPlanOutDto;
  /** Realization: first upload of this kind that is still live (ISO), or null. */
  realizedAt: string | null;
};

export type SaveProjectDocumentPlanDto = {
  picUserId: string | null;
  plannedStart: string | null;
  plannedFinish: string | null;
};

/** A tender document someone is PIC of, for their to-do list. */
export type ProjectDocumentTaskOutDto = ProjectDocumentPlanOutDto & {
  projectId: string;
  projectNumber: string;
  projectName: string;
  kind: ProjectDocumentKind;
  realizedAt: string | null;
};
