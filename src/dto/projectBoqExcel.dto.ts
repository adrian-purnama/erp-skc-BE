/** BOQ Excel row vs live Shop Drawing items (matched by kode). */
export type BoqExcelRowStatus = "new" | "changed" | "same";

export type BoqExcelRowOutDto = {
  /** 1-based sheet row. */
  row: number;
  code: string;
  name: string;
  dimension: string;
  /** Qty from the sheet; null when the cell is empty (the item keeps its qty). */
  qty: string | null;
  status: BoqExcelRowStatus;
  /** Matching item when status is changed / same. */
  itemId: string | null;
  currentName: string | null;
  currentDimension: string | null;
  currentQty: string | null;
  /** Why this row's qty cannot be imported now (RAB locked); null when it can. */
  qtyBlocked: string | null;
};

export type BoqExcelPreviewOutDto = {
  /** Current BOQ Excel version; null when none is uploaded. */
  document: {
    id: string;
    version: number;
    originalFilename: string;
  } | null;
  /** False when the file has no Kode + Nama header row (not the template). */
  recognized: boolean;
  rows: BoqExcelRowOutDto[];
  errors: { row: number; message: string }[];
};

export type ImportBoqExcelInDto = {
  /** Kodes to create or update; rows with status "same" are ignored. */
  codes: string[];
};

export type ImportBoqExcelOutDto = {
  created: number;
  updated: number;
};
