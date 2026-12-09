import {
  WORK_TASK_STATES,
  type WorkTaskCountsOutDto,
  type WorkTaskOutDto,
  type WorkTaskState,
} from "../../dto/workspace.dto";

/**
 * State of an open task on `today` (all YYYY-MM-DD, Jakarta). Callers pass
 * only work that is not done yet.
 */
export function taskState(
  start: string | null,
  end: string | null,
  today: string,
): WorkTaskState {
  if (end && end < today) return "overdue";
  if (start && start > today) return "upcoming";
  if (start || end) return "active";
  return "unscheduled";
}

const STATE_ORDER: Record<WorkTaskState, number> = {
  overdue: 0,
  active: 1,
  upcoming: 2,
  unscheduled: 3,
};

/**
 * Late work first (most late on top), then running work by nearest end,
 * then upcoming by nearest start, then undated.
 */
export function sortTasks(tasks: WorkTaskOutDto[]): WorkTaskOutDto[] {
  const key = (t: WorkTaskOutDto): string =>
    t.state === "upcoming" ? (t.start ?? "") : (t.end ?? t.start ?? "9999-99-99");
  return [...tasks].sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      key(a).localeCompare(key(b)) ||
      a.title.localeCompare(b.title),
  );
}

export function countTasks(tasks: WorkTaskOutDto[]): WorkTaskCountsOutDto {
  const counts = Object.fromEntries(WORK_TASK_STATES.map((s) => [s, 0])) as Record<
    WorkTaskState,
    number
  >;
  for (const t of tasks) counts[t.state] += 1;
  return { ...counts, total: tasks.length };
}
