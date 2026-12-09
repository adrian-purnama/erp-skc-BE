import type { ProjectCalendarEventType } from "../models/projectCalendarEvent.model";

export type ProjectCalendarEventOutDto = {
  id: string;
  projectId: string;
  type: ProjectCalendarEventType;
  title: string;
  notes: string;
  startAt: string;
  endAt: string | null;
  /** `event`: stored, editable. `schedule`: read-only, from the project schedule. */
  source: "event" | "schedule";
  /** Schedule item windows only. */
  shopDrawingItemId: string | null;
  /** Optional person in charge (stored events only). */
  picUserId: string | null;
  picName: string | null;
};

export type CreateProjectCalendarEventDto = {
  type: ProjectCalendarEventType;
  title: string;
  notes?: string;
  startAt: string;
  endAt?: string | null;
  picUserId?: string | null;
};

export type UpdateProjectCalendarEventDto = {
  type?: ProjectCalendarEventType;
  title?: string;
  notes?: string;
  startAt?: string;
  endAt?: string | null;
  picUserId?: string | null;
};

/** A calendar event someone is PIC of, for their to-do list. */
export type ProjectCalendarTaskOutDto = ProjectCalendarEventOutDto & {
  projectNumber: string;
  projectName: string;
};

export type ProjectCalendarAgendaOutDto = {
  today: ProjectCalendarEventOutDto[];
  upcoming: ProjectCalendarEventOutDto[];
  dueIn: ProjectCalendarEventOutDto[];
};
