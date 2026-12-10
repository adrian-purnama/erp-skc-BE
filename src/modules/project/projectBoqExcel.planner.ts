import ExcelJS from "exceljs";
import {
  parseShopDrawingItemCode,
  parseShopDrawingItemDimension,
  parseShopDrawingItemMakeQty,
  parseShopDrawingItemName,
} from "../../validation/projectShopDrawing";
import type {
  BoqExcelRowOutDto,
  BoqExcelRowStatus,
} from "../../dto/projectBoqExcel.dto";

/**
 * BOQ Excel (tender document kind `bboq`): one row per signage item with
 * Kode, Nama, Dimensi and an optional Qty. It seeds Shop Drawing items in the
 * Internal phase; an empty Qty cell leaves the item's qty as it is.
 */
export const BOQ_EXCEL_SHEET = "BOQ";

const HEADERS = [
  "No",
  "Kode",
  "Nama",
  "Dimensi (P x L x T mm)",
  "Qty (pcs)",
] as const;

type HeaderField = "code" | "name" | "dimension" | "qty";

/** Header text (lowercased, trimmed) → field. Accepts the old sheet's names too. */
const HEADER_ALIASES: Record<string, HeaderField> = {
  kode: "code",
  code: "code",
  nama: "name",
  name: "name",
  "nama signage": "name",
  dimensi: "dimension",
  dimension: "dimension",
  ukuran: "dimension",
  qty: "qty",
  quantity: "qty",
  jumlah: "qty",
  jml: "qty",
};

/** How many top rows to scan for the header row (title rows may sit above it). */
const HEADER_SCAN_ROWS = 15;

export type BoqExcelRow = {
  /** 1-based sheet row, for messages. */
  row: number;
  code: string;
  name: string;
  dimension: string;
  /** Null when the Qty cell is empty (or the sheet has no Qty column). */
  qty: string | null;
};

export type BoqExcelRowError = { row: number; message: string };

export type BoqExcelRead = {
  rows: BoqExcelRow[];
  errors: BoqExcelRowError[];
  /** False when no sheet has a Kode + Nama header row. */
  recognized: boolean;
};

export type ExistingShopDrawingItem = {
  id: string;
  code: string;
  name: string;
  dimension: string;
  makeQty: string | null;
};

export async function buildBoqExcelTemplate(title?: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "SKC ERP";
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(BOQ_EXCEL_SHEET, {
    views: [{ state: "frozen", ySplit: 3 }],
  });
  sheet.getCell("A1").value = title ? `BOQ ${title}` : "BOQ";
  sheet.getCell("A1").font = { bold: true, size: 14 };
  sheet.addRow([]);
  const header = sheet.addRow([...HEADERS]);
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFE5E7EB" },
    };
    cell.border = { bottom: { style: "thin" } };
  });
  sheet.getCell("B3").note =
    'Required. Unique per project, e.g. SG01. No spaces or "-".';
  sheet.getCell("C3").note = "Required, e.g. ROOM NAMING SIGN.";
  sheet.getCell("D3").note = "Optional free text, e.g. 600 x 100 x 2300.";
  sheet.getCell("E3").note =
    "Optional. How many pieces; quoted on the quotation and used by the BOQ.";
  sheet.columns = [
    { width: 6 },
    { width: 14 },
    { width: 48 },
    { width: 28 },
    { width: 10 },
  ];
  sheet.getColumn(4).alignment = { wrapText: true, vertical: "top" };

  const help = workbook.addWorksheet("How to fill");
  help.getColumn(1).width = 90;
  for (const line of [
    "One row per signage item, starting under the header row.",
    'Kode: required, unique, no spaces or "-" (e.g. SG01, SA1).',
    "Nama: required. Saved in capitals.",
    "Dimensi: optional, any text (e.g. 600 x 100 x 2300).",
    "Qty: optional number of pieces. Leave it empty to keep the item's current qty.",
    "Example row: 1 | SG01 | EXTERIOR DIRECTION SIGN | 600 x 100 x 2300 | 4",
    "Upload this file as BOQ Excel in Tender. In Internal → Shop Drawing you can then create the items from it.",
  ]) {
    help.addRow([line]);
  }

  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw as ArrayBuffer);
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if ("richText" in value) {
    return value.richText
      .map((t) => t.text)
      .join("")
      .trim();
  }
  if ("text" in value && typeof value.text === "string") {
    return value.text.trim();
  }
  if ("result" in value) {
    return cellText(value.result as ExcelJS.CellValue);
  }
  return "";
}

type HeaderHit = {
  rowNumber: number;
  columns: Partial<Record<HeaderField, number>>;
};

function findHeader(sheet: ExcelJS.Worksheet): HeaderHit | null {
  const last = Math.min(sheet.rowCount, HEADER_SCAN_ROWS);
  for (let r = 1; r <= last; r += 1) {
    const columns: HeaderHit["columns"] = {};
    sheet.getRow(r).eachCell((cell, col) => {
      const text = cellText(cell.value).toLowerCase().replace(/\s+/g, " ");
      const key = HEADER_ALIASES[text] ?? HEADER_ALIASES[text.split(" (")[0]!];
      if (key && columns[key] === undefined) columns[key] = col;
    });
    if (columns.code !== undefined && columns.name !== undefined) {
      return { rowNumber: r, columns };
    }
  }
  return null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Invalid value";
}

function parseSheetQty(raw: string): string | null {
  try {
    return parseShopDrawingItemMakeQty(raw);
  } catch {
    throw new Error(`Qty must be a number above 0 (got "${raw}")`);
  }
}

/** Read Kode / Nama / Dimensi / Qty rows from the first sheet that has those headers. */
export async function readBoqExcel(buffer: Buffer): Promise<BoqExcelRead> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    return { rows: [], errors: [], recognized: false };
  }

  const preferred = workbook.getWorksheet(BOQ_EXCEL_SHEET);
  const sheets = preferred
    ? [preferred, ...workbook.worksheets.filter((s) => s !== preferred)]
    : workbook.worksheets;

  for (const sheet of sheets) {
    const header = findHeader(sheet);
    if (!header) continue;
    const {
      code: codeCol,
      name: nameCol,
      dimension: dimCol,
      qty: qtyCol,
    } = header.columns;
    const rows: BoqExcelRow[] = [];
    const errors: BoqExcelRowError[] = [];
    const seen = new Map<string, number>();

    for (let r = header.rowNumber + 1; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r);
      const codeRaw = codeCol ? cellText(row.getCell(codeCol).value) : "";
      const nameRaw = nameCol ? cellText(row.getCell(nameCol).value) : "";
      const dimRaw = dimCol ? cellText(row.getCell(dimCol).value) : "";
      const qtyRaw = qtyCol ? cellText(row.getCell(qtyCol).value) : "";
      if (!codeRaw && !nameRaw) continue;
      try {
        const code = parseShopDrawingItemCode(codeRaw);
        const name = parseShopDrawingItemName(nameRaw);
        const dimension = parseShopDrawingItemDimension(dimRaw);
        const qty = parseSheetQty(qtyRaw);
        const first = seen.get(code);
        if (first !== undefined) {
          errors.push({
            row: r,
            message: `Kode ${code} is also on row ${first}`,
          });
          continue;
        }
        seen.set(code, r);
        rows.push({ row: r, code, name, dimension, qty });
      } catch (error) {
        errors.push({ row: r, message: errorText(error) });
      }
    }
    return { rows, errors, recognized: true };
  }
  return { rows: [], errors: [], recognized: false };
}

export const QTY_LOCKED_MESSAGE =
  "RAB locked: needs a RAB change";

/**
 * Match sheet rows to live items by kode: new, changed or the same.
 * `qtyLockedItemIds`: items whose qty only a RAB change may change now.
 */
export function planBoqImport(
  rows: BoqExcelRow[],
  existing: ExistingShopDrawingItem[],
  qtyLockedItemIds: ReadonlySet<string> = new Set(),
): BoqExcelRowOutDto[] {
  const byCode = new Map(existing.map((i) => [i.code.toUpperCase(), i]));
  return rows.map((row) => {
    const match = byCode.get(row.code);
    let status: BoqExcelRowStatus = "new";
    let sameQty = true;
    if (match) {
      sameQty = row.qty === null || row.qty === match.makeQty;
      status =
        match.name === row.name && match.dimension === row.dimension && sameQty
          ? "same"
          : "changed";
    }
    return {
      row: row.row,
      code: row.code,
      name: row.name,
      dimension: row.dimension,
      qty: row.qty,
      status,
      itemId: match?.id ?? null,
      currentName: match?.name ?? null,
      currentDimension: match?.dimension ?? null,
      currentQty: match?.makeQty ?? null,
      qtyBlocked:
        match && !sameQty && qtyLockedItemIds.has(match.id)
          ? QTY_LOCKED_MESSAGE
          : null,
    };
  });
}
