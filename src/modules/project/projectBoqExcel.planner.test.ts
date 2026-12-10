import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import {
  buildBoqExcelTemplate,
  planBoqImport,
  readBoqExcel,
} from "./projectBoqExcel.planner";

async function sheetBuffer(
  rows: unknown[][],
  name = "Sheet1",
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name);
  for (const r of rows) ws.addRow(r);
  return Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}

describe("readBoqExcel", () => {
  it("recognizes the blank template", async () => {
    const read = await readBoqExcel(await buildBoqExcelTemplate("Aspen"));
    assert.equal(read.recognized, true);
    assert.deepEqual(read.rows, []);
    assert.deepEqual(read.errors, []);
  });

  it("finds the header under a title and accepts the old column names", async () => {
    const buf = await sheetBuffer([
      ["BQ Adam Malik Medan"],
      [],
      [],
      ["NO", "KODE", "NAMA", "Tipe", "DIMENSION (P x L x T MM)"],
      [1, "sg-01", "blade sign", "Blade", "200 x 40 x 400"],
      [2, "SG02", "Nurse station", "Mounted", "1876 x 190\n1876 x 200"],
      [],
    ]);
    const read = await readBoqExcel(buf);
    assert.equal(read.recognized, true);
    assert.equal(read.rows.length, 1);
    assert.deepEqual(read.rows[0], {
      row: 6,
      code: "SG02",
      name: "NURSE STATION",
      dimension: "1876 x 190 1876 x 200",
      qty: null,
    });
    assert.deepEqual(read.errors, [
      { row: 5, message: 'code cannot contain spaces or "-"' },
    ]);
  });

  it("flags missing kode and duplicates", async () => {
    const buf = await sheetBuffer([
      ["Kode", "Nama"],
      ["", "NO KODE"],
      ["A1", "ONE"],
      ["A1", "TWO"],
    ]);
    const read = await readBoqExcel(buf);
    assert.deepEqual(
      read.rows.map((r) => r.code),
      ["A1"],
    );
    assert.deepEqual(read.errors, [
      { row: 2, message: "code is required" },
      { row: 4, message: "Kode A1 is also on row 3" },
    ]);
  });

  it("reads an optional Qty column", async () => {
    const buf = await sheetBuffer([
      ["Kode", "Nama", "Dimensi", "Qty (pcs)"],
      ["A1", "ONE", "", 4],
      ["A2", "TWO", "", ""],
      ["A3", "THREE", "", "2.50"],
      ["A4", "FOUR", "", "lots"],
      ["A5", "FIVE", "", 0],
    ]);
    const read = await readBoqExcel(buf);
    assert.deepEqual(
      read.rows.map((r) => [r.code, r.qty]),
      [
        ["A1", "4"],
        ["A2", null],
        ["A3", "2.5"],
      ],
    );
    assert.deepEqual(
      read.errors.map((e) => e.row),
      [5, 6],
    );
  });

  it("puts a Qty column in the template", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      (await buildBoqExcelTemplate()) as unknown as ExcelJS.Buffer,
    );
    const header = wb.getWorksheet("BOQ")!.getRow(3).values as unknown[];
    assert.ok(header.includes("Qty (pcs)"));
  });

  it("is not recognized without a Kode + Nama header", async () => {
    const read = await readBoqExcel(
      await sheetBuffer([
        ["Item", "Qty"],
        ["X", 1],
      ]),
    );
    assert.equal(read.recognized, false);
    const junk = await readBoqExcel(Buffer.from("not an excel file"));
    assert.equal(junk.recognized, false);
  });
});

describe("planBoqImport", () => {
  it("marks rows new, changed or same by kode", () => {
    const plan = planBoqImport(
      [
        { row: 2, code: "A1", name: "ONE", dimension: "10 x 10", qty: null },
        { row: 3, code: "A2", name: "TWO", dimension: "", qty: null },
        { row: 4, code: "A3", name: "THREE", dimension: "", qty: null },
      ],
      [
        { id: "i1", code: "A1", name: "ONE", dimension: "10 x 10", makeQty: "2" },
        { id: "i2", code: "a2", name: "TWO OLD", dimension: "", makeQty: null },
      ],
    );
    assert.deepEqual(
      plan.map((p) => [p.code, p.status, p.itemId, p.currentName]),
      [
        ["A1", "same", "i1", "ONE"],
        ["A2", "changed", "i2", "TWO OLD"],
        ["A3", "new", null, null],
      ],
    );
  });

  it("compares qty only when the sheet has one", () => {
    const plan = planBoqImport(
      [
        { row: 2, code: "A1", name: "ONE", dimension: "", qty: "2" },
        { row: 3, code: "A2", name: "TWO", dimension: "", qty: "5" },
        { row: 4, code: "A3", name: "THREE", dimension: "", qty: null },
        { row: 5, code: "A4", name: "FOUR", dimension: "", qty: "3" },
      ],
      [
        { id: "i1", code: "A1", name: "ONE", dimension: "", makeQty: "2" },
        { id: "i2", code: "A2", name: "TWO", dimension: "", makeQty: "4" },
        { id: "i3", code: "A3", name: "THREE", dimension: "", makeQty: "7" },
      ],
    );
    assert.deepEqual(
      plan.map((p) => [p.code, p.status, p.qty, p.currentQty]),
      [
        ["A1", "same", "2", "2"],
        ["A2", "changed", "5", "4"],
        ["A3", "same", null, "7"],
        ["A4", "new", "3", null],
      ],
    );
  });

  it("blocks a qty change on an item the locked RAB holds", () => {
    const plan = planBoqImport(
      [
        { row: 2, code: "A1", name: "ONE", dimension: "", qty: "9" },
        { row: 3, code: "A2", name: "TWO NEW", dimension: "", qty: "4" },
        { row: 4, code: "A3", name: "THREE", dimension: "", qty: "1" },
      ],
      [
        { id: "i1", code: "A1", name: "ONE", dimension: "", makeQty: "2" },
        { id: "i2", code: "A2", name: "TWO", dimension: "", makeQty: "4" },
        { id: "i3", code: "A3", name: "THREE", dimension: "", makeQty: null },
      ],
      new Set(["i1", "i2"]),
    );
    assert.deepEqual(
      plan.map((p) => [p.code, p.status, p.qtyBlocked !== null]),
      [
        ["A1", "changed", true],
        ["A2", "changed", false],
        ["A3", "changed", false],
      ],
    );
  });
});
