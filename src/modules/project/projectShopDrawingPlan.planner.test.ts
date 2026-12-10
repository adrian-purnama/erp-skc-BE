import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyFilePlanPatch,
  shopDrawingFileTasks,
  type FilePlan,
  type PlannedItem,
} from "./projectShopDrawingPlan.planner";

const EMPTY: FilePlan = { picUserId: null, plannedStart: null, plannedFinish: null };

describe("applyFilePlanPatch", () => {
  it("keeps fields the patch leaves out", () => {
    const current: FilePlan = { picUserId: "u1", plannedStart: "2026-12-01", plannedFinish: "2026-12-05" };
    assert.deepEqual(applyFilePlanPatch(current, { picUserId: "u2" }), {
      picUserId: "u2",
      plannedStart: "2026-12-01",
      plannedFinish: "2026-12-05",
    });
  });

  it("clears a field set to null", () => {
    const current: FilePlan = { picUserId: "u1", plannedStart: "2026-12-01", plannedFinish: null };
    assert.deepEqual(applyFilePlanPatch(current, { picUserId: null, plannedStart: null }), EMPTY);
  });

  it("treats a missing plan as empty", () => {
    assert.deepEqual(applyFilePlanPatch(undefined, { plannedFinish: "2026-12-20" }), {
      ...EMPTY,
      plannedFinish: "2026-12-20",
    });
  });

  it("rejects an end before the start, also against the kept start", () => {
    const current: FilePlan = { picUserId: null, plannedStart: "2026-12-10", plannedFinish: null };
    assert.throws(() => applyFilePlanPatch(current, { plannedFinish: "2026-12-09" }), /before plan start/);
  });
});

function item(over: Partial<PlannedItem>): PlannedItem {
  return {
    itemId: "i1",
    projectId: "p1",
    label: "SA1-MEJA",
    drawingPlan: EMPTY,
    productionPlan: EMPTY,
    ...over,
  };
}

describe("shopDrawingFileTasks", () => {
  it("makes one task per file kind that has a PIC", () => {
    const tasks = shopDrawingFileTasks(
      [
        item({
          drawingPlan: { picUserId: "u1", plannedStart: "2026-12-01", plannedFinish: "2026-12-03" },
          productionPlan: { picUserId: "u2", plannedStart: null, plannedFinish: null },
        }),
        item({ itemId: "i2" }),
      ],
      new Map(),
    );
    assert.deepEqual(
      tasks.map((t) => [t.itemId, t.fileKind, t.picUserId, t.plannedFinish]),
      [
        ["i1", "drawing", "u1", "2026-12-03"],
        ["i1", "production", "u2", null],
      ],
    );
  });

  it("carries the first upload as realization per item and kind", () => {
    const tasks = shopDrawingFileTasks(
      [
        item({
          drawingPlan: { ...EMPTY, picUserId: "u1" },
          productionPlan: { ...EMPTY, picUserId: "u1" },
        }),
      ],
      new Map([["i1:drawing", "2026-12-02T03:00:00.000Z"]]),
    );
    assert.equal(tasks.find((t) => t.fileKind === "drawing")?.realizedAt, "2026-12-02T03:00:00.000Z");
    assert.equal(tasks.find((t) => t.fileKind === "production")?.realizedAt, null);
  });

  it("limits to one PIC when asked", () => {
    const tasks = shopDrawingFileTasks(
      [
        item({
          drawingPlan: { ...EMPTY, picUserId: "u1" },
          productionPlan: { ...EMPTY, picUserId: "u2" },
        }),
      ],
      new Map(),
      "u2",
    );
    assert.deepEqual(tasks.map((t) => t.fileKind), ["production"]);
  });
});
