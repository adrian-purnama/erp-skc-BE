import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkTaskOutDto } from "../../dto/workspace.dto";
import { countTasks, sortTasks, taskState } from "./workspace.planner";

const TODAY = "2026-12-09";

function task(id: string, start: string | null, end: string | null): WorkTaskOutDto {
  return {
    id,
    kind: "spk",
    title: id,
    detail: "",
    projectId: "p",
    projectNumber: "P-1",
    projectName: "Project",
    start,
    end,
    startAt: null,
    endAt: null,
    state: taskState(start, end, TODAY),
    progressPercent: null,
    picUserId: "u",
    picName: "U",
    ref: id,
  };
}

describe("taskState", () => {
  it("is overdue once the end date has passed", () => {
    assert.equal(taskState("2026-12-01", "2026-12-08", TODAY), "overdue");
  });
  it("is active from start through the end date", () => {
    assert.equal(taskState("2026-12-09", "2026-12-09", TODAY), "active");
    assert.equal(taskState("2026-12-01", "2026-12-20", TODAY), "active");
  });
  it("is upcoming before the start date", () => {
    assert.equal(taskState("2026-12-10", "2026-12-12", TODAY), "upcoming");
  });
  it("handles one-sided dates", () => {
    assert.equal(taskState(null, "2026-12-08", TODAY), "overdue");
    assert.equal(taskState(null, "2026-12-20", TODAY), "active");
    assert.equal(taskState("2026-12-20", null, TODAY), "upcoming");
    assert.equal(taskState("2026-12-01", null, TODAY), "active");
  });
  it("is unscheduled without dates", () => {
    assert.equal(taskState(null, null, TODAY), "unscheduled");
  });
});

describe("sortTasks", () => {
  it("puts late work first, then by nearest end, then upcoming by start, then undated", () => {
    const sorted = sortTasks([
      task("undated", null, null),
      task("next-far", "2026-12-30", "2026-12-31"),
      task("now-later", "2026-12-01", "2026-12-20"),
      task("late-recent", "2026-12-01", "2026-12-08"),
      task("next-soon", "2026-12-11", "2026-12-31"),
      task("late-old", "2026-11-01", "2026-11-05"),
      task("now-soon", "2026-12-05", "2026-12-10"),
    ]);
    assert.deepEqual(
      sorted.map((t) => t.id),
      ["late-old", "late-recent", "now-soon", "now-later", "next-soon", "next-far", "undated"],
    );
  });
});

describe("countTasks", () => {
  it("counts per state and in total", () => {
    const counts = countTasks([
      task("a", null, "2026-12-01"),
      task("b", null, null),
      task("c", "2026-12-20", null),
    ]);
    assert.deepEqual(counts, { overdue: 1, active: 0, upcoming: 1, unscheduled: 1, total: 3 });
  });
});
