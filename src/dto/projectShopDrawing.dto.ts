import type {
  ShopDrawingFileKind,
  ShopDrawingMakeType,
} from "../models/projectShopDrawingItem.model";

export type ProjectShopDrawingFileOutDto = {
  id: string;
  itemId: string;
  version: number;
  isCurrent: boolean;
  isDeleted: boolean;
  contentHash: string | null;
  sameAsVersion: number | null;
  hasBoq: boolean;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  linked?: boolean;
  uploadedAt: string | null;
  uploadedByName: string | null;
  deletedAt: string | null;
  deletedByName: string | null;
};

/** PIC + plan of one file of an item; realization is its first upload. */
export type ShopDrawingFilePlanOutDto = {
  picUserId: string | null;
  picName: string | null;
  /** YYYY-MM-DD (Jakarta) or null. */
  plannedStart: string | null;
  plannedFinish: string | null;
  /** First upload of this file on the item (ISO), or null. */
  realizedAt: string | null;
};

/**
 * Set the plan of one or both files on many items at once.
 * A field left out keeps each item's value; null clears it.
 */
export type SaveShopDrawingPlansInDto = {
  itemIds: string[];
  fileKinds: ShopDrawingFileKind[];
  picUserId?: string | null;
  plannedStart?: string | null;
  plannedFinish?: string | null;
};

/** A shop drawing file someone is PIC of, for their to-do list. */
export type ShopDrawingFileTaskOutDto = Omit<ShopDrawingFilePlanOutDto, "realizedAt"> & {
  projectId: string;
  projectNumber: string;
  projectName: string;
  itemId: string;
  /** `{code}-{name}`. */
  itemLabel: string;
  fileKind: ShopDrawingFileKind;
  realizedAt: string | null;
};

export type ProjectShopDrawingItemOutDto = {
  id: string;
  code: string;
  name: string;
  /** `{code}-{name}`. */
  label: string;
  /** Keterangan, built from the current BOQ's materials (read-only). */
  descriptions: string[];
  dimension: string;
  category: string | null;
  mockupApproveDate: string | null;
  /** Who makes it (a tag); outsource needs no BOQ and File Produksi is optional. */
  makeType: ShopDrawingMakeType;
  /** Outsource make qty (no BOQ); null otherwise or when unset. */
  makeQty: string | null;
  current: ProjectShopDrawingFileOutDto | null;
  versions: ProjectShopDrawingFileOutDto[];
  /** File Produksi (CNC / cutting files); `hasBoq` is always false here. */
  productionCurrent: ProjectShopDrawingFileOutDto | null;
  productionVersions: ProjectShopDrawingFileOutDto[];
  drawingPlan: ShopDrawingFilePlanOutDto;
  productionPlan: ShopDrawingFilePlanOutDto;
  /** Removed in the open RAB change; deleted on commit. */
  removedInChange: boolean;
};
