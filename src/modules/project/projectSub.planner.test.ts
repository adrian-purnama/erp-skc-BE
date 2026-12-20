import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCreateSubProjectDto } from "../../validation/project";
import {
  assertCanAddSubProject,
  assertSubProjectOpenForWork,
  assertSampleStatus,
  combineItemQtys,
  formatSubProjectNumber,
  subProjectRabLines,
  scaleLabourQty,
  subProjectState,
  type SubProjectRabLine,
} from "./projectSub.planner";

describe("sub-project rules", () => {
  it("numbers a sub-project after its main project", () => {
    assert.equal(formatSubProjectNumber("PRJ/XII/2026/0004", "sample", 2), "PRJ/XII/2026/0004-S2");
    assert.equal(formatSubProjectNumber("PRJ/XII/2026/0004", "extra", 1), "PRJ/XII/2026/0004-KT1");
    assert.throws(() => formatSubProjectNumber("PRJ/XII/2026/0004", "extra", 0), /positive/);
  });

  it("puts samples only under an open or won main project", () => {
    assert.doesNotThrow(() => assertCanAddSubProject({ status: "open" }, "sample"));
    assert.doesNotThrow(() => assertCanAddSubProject({ kind: "main", status: "win" }, "sample"));
    for (const status of ["lose", "close", "completed"] as const) {
      assert.throws(() => assertCanAddSubProject({ kind: "main", status }, "sample"), /open or won/);
    }
  });

  it("puts kerja tambah only under a won or completed main project", () => {
    for (const status of ["win", "completed"] as const) {
      assert.doesNotThrow(() => assertCanAddSubProject({ kind: "main", status }, "extra"));
    }
    for (const status of ["open", "lose", "close"] as const) {
      assert.throws(() => assertCanAddSubProject({ kind: "main", status }, "extra"), /won/);
    }
  });

  it("goes one level deep", () => {
    for (const kind of ["sample", "extra"] as const) {
      for (const add of ["sample", "extra"] as const) {
        assert.throws(() => assertCanAddSubProject({ kind, status: "win" }, add), /main project/);
      }
    }
  });

  it("never wins or loses a sample", () => {
    assert.throws(() => assertSampleStatus("win"));
    assert.throws(() => assertSampleStatus("lose"));
    for (const status of ["open", "completed", "close"] as const) {
      assert.doesNotThrow(() => assertSampleStatus(status));
    }
  });

  it("takes no new work once closed; main projects are not affected", () => {
    assert.throws(() => assertSubProjectOpenForWork({ kind: "sample", status: "close" }), /reopen/);
    assert.throws(() => assertSubProjectOpenForWork({ kind: "extra", status: "lose" }), /kerja tambah is lost/);
    assert.doesNotThrow(() => assertSubProjectOpenForWork({ kind: "extra", status: "win" }));
    assert.doesNotThrow(() => assertSubProjectOpenForWork({ kind: "sample", status: "open" }));
    assert.doesNotThrow(() => assertSubProjectOpenForWork({ kind: "main", status: "completed" }));
  });
});

describe("sub-projects on the main project", () => {
  it("counts kerja tambah once won, samples always, dropped ones apart", () => {
    assert.equal(subProjectState({ kind: "extra", status: "win" }, true), "won");
    assert.equal(subProjectState({ kind: "extra", status: "completed" }, true), "won");
    assert.equal(subProjectState({ kind: "extra", status: "close", closeReason: "completed" }, true), "won");
    assert.equal(subProjectState({ kind: "extra", status: "open" }, false), "waiting");
    assert.equal(subProjectState({ kind: "extra", status: "completed" }, false), "dropped");
    assert.equal(subProjectState({ kind: "extra", status: "lose" }, true), "dropped");
    assert.equal(subProjectState({ kind: "sample", status: "open" }, false), "sample");
    assert.equal(subProjectState({ kind: "sample", status: "completed" }, false), "sample");
    assert.equal(
      subProjectState({ kind: "sample", status: "close", closeReason: "cancelled_customer" }, false),
      "dropped",
    );
  });

  it("adds item qty per state", () => {
    assert.deepEqual(
      combineItemQtys([
        { sourceItemId: "a", qty: "5", state: "won" },
        { sourceItemId: "a", qty: "2.5", state: "won" },
        { sourceItemId: "a", qty: "3", state: "waiting" },
        { sourceItemId: "a", qty: "1", state: "sample" },
        { sourceItemId: "a", qty: "9", state: "dropped" },
        { sourceItemId: "b", qty: null, state: "won" },
      ]),
      [{ itemId: "a", extraWon: "7.5", extraWaiting: "3", sample: "1" }],
    );
  });
});

describe("scaleLabourQty", () => {
  it("scales by qty and never reaches 0", () => {
    assert.equal(scaleLabourQty("40", "20", "2"), "4");
    assert.equal(scaleLabourQty("1", "3", "1"), "0.3334");
    assert.equal(scaleLabourQty("1", "100000", "1"), "0.0001");
  });

  it("keeps the labour qty when the main item has no qty", () => {
    assert.equal(scaleLabourQty("5", null, "1"), "5");
    assert.equal(scaleLabourQty("5", "0", "1"), "5");
  });
});

describe("subProjectRabLines", () => {
  const labour = (over: Partial<SubProjectRabLine>): SubProjectRabLine => ({
    key: "main1:weld:day",
    materialItemId: "weld",
    itemUomId: "day",
    totalQty: "10",
    unitPrice: "200000",
    origin: "labour",
    shopDrawingItemId: "main1",
    role: "making",
    executor: "inhouse",
    sequence: 1,
    weightPercent: 60,
    ...over,
  });
  const copied = [{ sourceItemId: "main1", itemId: "new1", sourceQty: "10", qty: "1" }];

  it("copies prices and the making stages of copied items only", () => {
    const lines = subProjectRabLines(
      "sample",
      [
        { key: "steel:kg", materialItemId: "steel", itemUomId: "kg", totalQty: "500", unitPrice: "15000", origin: "append" },
        { key: "paint:l", materialItemId: "paint", itemUomId: "l", totalQty: "5" },
        labour({}),
        labour({ key: "main1:install:day", materialItemId: "install", role: "install" }),
        labour({ key: "main2:weld:day", shopDrawingItemId: "main2" }),
      ],
      copied,
    );
    assert.deepEqual(lines.map((l) => l.key), ["steel:kg", "new1:weld:day"]);
    assert.equal(lines[0]!.origin, undefined);
    assert.equal(lines[1]!.totalQty, "1");
    assert.equal(lines[1]!.shopDrawingItemId, "new1");
    assert.equal(lines[1]!.unitPrice, "200000");
    assert.equal(lines[1]!.weightPercent, 60);
  });

  it("treats labour without a role as making", () => {
    assert.equal(subProjectRabLines("sample", [labour({ role: null })], copied).length, 1);
  });

  it("keeps install labour on kerja tambah", () => {
    const lines = subProjectRabLines(
      "extra",
      [labour({}), labour({ key: "main1:install:day", materialItemId: "install", role: "install" })],
      copied,
    );
    assert.deepEqual(lines.map((l) => [l.key, l.role]), [
      ["new1:weld:day", "making"],
      ["new1:install:day", "install"],
    ]);
  });
});

describe("parseCreateSubProjectDto", () => {
  const itemId = "aaaaaaaaaaaaaaaaaaaaaaaa";

  it("parses kind, name, dates and item qtys", () => {
    assert.deepEqual(
      parseCreateSubProjectDto({
        kind: "sample",
        name: " Sample A ",
        plannedStartDate: "2026-12-21",
        plannedFinishDate: "2026-12-28",
        items: [{ itemId, qty: "2" }],
      }),
      {
        kind: "sample",
        name: "Sample A",
        plannedStartDate: "2026-12-21",
        plannedFinishDate: "2026-12-28",
        items: [{ itemId, qty: "2" }],
      },
    );
    assert.deepEqual(parseCreateSubProjectDto({ kind: "extra", name: "Empty" }).items, []);
  });

  it("refuses no kind, no name, qty 0 and repeated items", () => {
    assert.throws(() => parseCreateSubProjectDto({ kind: "main", name: "A" }), /kind must be/);
    assert.throws(() => parseCreateSubProjectDto({ kind: "sample", items: [] }), /name is required/);
    assert.throws(() => parseCreateSubProjectDto({ kind: "extra", name: "A", items: [{ itemId, qty: "0" }] }), /greater than 0/);
    assert.throws(
      () => parseCreateSubProjectDto({ kind: "extra", name: "A", items: [{ itemId, qty: "1" }, { itemId, qty: "2" }] }),
      /only once/,
    );
  });
});
