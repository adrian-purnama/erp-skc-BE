/** What a to-do points at. */
export const WORK_TASK_KINDS = ["spk", "document", "event", "shopDrawing"] as const;
export type WorkTaskKind = (typeof WORK_TASK_KINDS)[number];

/**
 * - `overdue`: the end date passed and it is not done.
 * - `active`: started (or due today) and not done.
 * - `upcoming`: starts after today.
 * - `unscheduled`: no dates set.
 */
export const WORK_TASK_STATES = ["overdue", "active", "upcoming", "unscheduled"] as const;
export type WorkTaskState = (typeof WORK_TASK_STATES)[number];

export type WorkTaskOutDto = {
  /** Unique across kinds, e.g. `spk:<id>`. */
  id: string;
  kind: WorkTaskKind;
  title: string;
  /** One short line under the title (item, stage, notes). */
  detail: string;
  projectId: string;
  projectNumber: string;
  projectName: string;
  /** Planned start / end, YYYY-MM-DD (Jakarta) or null. */
  start: string | null;
  end: string | null;
  /** Timed calendar events only (ISO); null otherwise. */
  startAt: string | null;
  endAt: string | null;
  state: WorkTaskState;
  /** SPKs only: done qty / qty, 0–100. */
  progressPercent: number | null;
  picUserId: string | null;
  picName: string | null;
  /** SPK id, document kind, calendar event id, or shop drawing item id. */
  ref: string;
};

export type WorkTaskCountsOutDto = Record<WorkTaskState, number> & { total: number };

export type MyTasksOutDto = {
  today: string;
  counts: WorkTaskCountsOutDto;
  tasks: WorkTaskOutDto[];
};

export type TeamMemberOutDto = {
  userId: string;
  name: string;
  email: string;
  counts: WorkTaskCountsOutDto;
  /** Last recorded change by this person in the last 30 days (ISO), or null. */
  lastActiveAt: string | null;
  /** Changes recorded in the last 7 days. */
  actions7d: number;
  tasks: WorkTaskOutDto[];
};

export type TeamOverviewOutDto = {
  today: string;
  members: TeamMemberOutDto[];
};

export type ActivityAction = "created" | "updated" | "deleted";

export type ActivityEventOutDto = {
  id: string;
  at: string;
  userId: string | null;
  userName: string | null;
  action: ActivityAction;
  /** What kind of record, in plain words, e.g. "calendar event", "SPK". */
  what: string;
  /** The record's name / number / title, when it has one. */
  label: string | null;
  projectId: string | null;
  projectNumber: string | null;
  projectName: string | null;
  /** Updated fields (top level), without timestamps. */
  changedFields: string[];
};

export type ActivityFeedOutDto = {
  items: ActivityEventOutDto[];
  /** Pass as `before` for the next page; null when there is no more. */
  nextBefore: string | null;
};
