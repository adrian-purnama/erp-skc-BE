import type { ProjectCalendarTaskOutDto } from "../../dto/projectCalendar.dto";
import type { ProjectDocumentTaskOutDto } from "../../dto/projectDocument.dto";
import type { ShopDrawingFileTaskOutDto } from "../../dto/projectShopDrawing.dto";
import { projectCalendarService } from "./projectCalendar.service";
import { projectDocumentService } from "./projectDocument.service";
import { shopDrawingFileTasksFor } from "./projectShopDrawingPlan";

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

/**
 * Shop drawing files (drawing / File Produksi) that have a PIC, done or not
 * (`realizedAt`). `userId` limits to one person; omit it for everyone.
 */
export function shopDrawingTasks(userId?: string): Promise<ShopDrawingFileTaskOutDto[]> {
  return shopDrawingFileTasksFor(userId);
}

export type { ProjectCalendarTaskOutDto, ProjectDocumentTaskOutDto, ShopDrawingFileTaskOutDto };
