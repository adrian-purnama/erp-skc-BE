import { Types } from "mongoose";
import type { SaveProjectDocumentPlanDto } from "../dto/projectDocument.dto";
import {
  PROJECT_DOCUMENT_KINDS,
  type ProjectDocumentKind,
} from "../models/projectDocument.model";
import { asRecord } from "./asRecord";
import { parseOptionalYmdDate } from "./fields";
import { assertUploadFile, parseFileKind } from "./uploadFile";

export const PROJECT_DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;

export function parseProjectDocumentKind(raw: unknown): ProjectDocumentKind {
  return parseFileKind(PROJECT_DOCUMENT_KINDS, raw);
}

/** Any file type; size capped at 20MB (also enforced by multer). */
export function assertProjectDocumentFile(file: {
  originalname: string;
  mimetype: string;
  size: number;
}): void {
  assertUploadFile(file, PROJECT_DOCUMENT_MAX_BYTES);
}

/** Empty means "no PIC". */
export function parseOptionalPicUserId(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !Types.ObjectId.isValid(raw)) {
    throw new Error("picUserId must be a user id");
  }
  return raw;
}

/** All optional; when both dates are set, finish is on or after start. */
export function parseSaveProjectDocumentPlanDto(body: unknown): SaveProjectDocumentPlanDto {
  const row = asRecord(body);
  const plannedStart = parseOptionalYmdDate(row.plannedStart, "plannedStart");
  const plannedFinish = parseOptionalYmdDate(row.plannedFinish, "plannedFinish");
  if (plannedStart && plannedFinish && plannedFinish < plannedStart) {
    throw new Error("Plan end is before plan start");
  }
  return {
    picUserId: parseOptionalPicUserId(row.picUserId),
    plannedStart,
    plannedFinish,
  };
}
