import type { ProjectCalendarTaskOutDto } from "../../dto/projectCalendar.dto";
import type { ProjectDocumentTaskOutDto } from "../../dto/projectDocument.dto";
import { projectCalendarService } from "./projectCalendar.service";
import { projectDocumentService } from "./projectDocument.service";

/**
 * Assigned project work for to-do lists: tender document plans and calendar
 * events that have a PIC. `userId` limits to one person; omit it for everyone.
 */
export function documentTasks(userId?: string): Promise<ProjectDocumentTaskOutDto[]> {
  return userId
    ? projectDocumentService.tasksForPic(userId)
    : projectDocumentService.assignedTasks();
}

/** Calendar events with a PIC that end (or are due) on or after `sinceYmd`. */
export function calendarTasks(opts: {
  userId?: string;
  sinceYmd: string;
}): Promise<ProjectCalendarTaskOutDto[]> {
  return projectCalendarService.assignedTasks(opts);
}

export type { ProjectCalendarTaskOutDto, ProjectDocumentTaskOutDto };
