import { Types } from "mongoose";
import type {
  CreateProjectCalendarEventDto,
  ProjectCalendarAgendaOutDto,
  ProjectCalendarEventOutDto,
  ProjectCalendarTaskOutDto,
  UpdateProjectCalendarEventDto,
} from "../../dto/projectCalendar.dto";
import { ProjectRepo } from "../../models/project.model";
import {
  ProjectCalendarEventRepo,
  type ProjectCalendarEventType,
} from "../../models/projectCalendarEvent.model";
import { addJakartaDays, jakartaYmdString } from "../../utils/time";
import { assertAssignableUser, getUserDisplayNames } from "../auth";
import { projectScheduleService } from "./projectSchedule.service";
import { assertProjectExists } from "./projectShared";

type LeanEvent = {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  type: ProjectCalendarEventType;
  title: string;
  notes?: string;
  startAt: Date;
  endAt?: Date | null;
  picUserId?: Types.ObjectId | null;
};

function toOut(doc: LeanEvent, names: Map<string, string>): ProjectCalendarEventOutDto {
  const picUserId = doc.picUserId ? String(doc.picUserId) : null;
  return {
    id: String(doc._id),
    projectId: String(doc.projectId),
    type: doc.type,
    title: doc.title,
    notes: doc.notes ?? "",
    startAt: new Date(doc.startAt).toISOString(),
    endAt: doc.endAt ? new Date(doc.endAt).toISOString() : null,
    source: "event",
    shopDrawingItemId: null,
    picUserId,
    picName: picUserId ? (names.get(picUserId) ?? null) : null,
  };
}

/** Display names of every PIC in `rows`. */
function picNames(rows: LeanEvent[]): Promise<Map<string, string>> {
  return getUserDisplayNames(rows.flatMap((r) => (r.picUserId ? [r.picUserId] : [])));
}

async function outMany(rows: LeanEvent[]): Promise<ProjectCalendarEventOutDto[]> {
  const names = await picNames(rows);
  return rows.map((r) => toOut(r, names));
}

async function outOne(row: LeanEvent): Promise<ProjectCalendarEventOutDto> {
  return toOut(row, await picNames([row]));
}

function picObjectId(picUserId: string | null | undefined): Types.ObjectId | null {
  return picUserId ? new Types.ObjectId(picUserId) : null;
}

function byStart(a: ProjectCalendarEventOutDto, b: ProjectCalendarEventOutDto): number {
  return a.startAt.localeCompare(b.startAt);
}

export class ProjectCalendarService {
  async listByProject(projectId: string): Promise<ProjectCalendarEventOutDto[]> {
    await assertProjectExists(projectId);
    const rows = (await ProjectCalendarEventRepo.model
      .find({ projectId })
      .sort({ startAt: 1 })
      .lean()
      .exec()) as LeanEvent[];
    const schedule = await projectScheduleService.calendarEvents(projectId);
    return [...(await outMany(rows)), ...schedule].sort(byStart);
  }

  async create(
    projectId: string,
    dto: CreateProjectCalendarEventDto,
  ): Promise<ProjectCalendarEventOutDto> {
    await assertProjectExists(projectId);
    if (dto.picUserId) await assertAssignableUser(dto.picUserId, "PIC user");
    const created = await ProjectCalendarEventRepo.create({
      projectId: new Types.ObjectId(projectId),
      type: dto.type,
      title: dto.title,
      notes: dto.notes ?? "",
      startAt: new Date(dto.startAt),
      endAt: dto.type === "range" && dto.endAt ? new Date(dto.endAt) : null,
      picUserId: picObjectId(dto.picUserId),
    });
    return outOne(created as unknown as LeanEvent);
  }

  async update(
    projectId: string,
    eventId: string,
    dto: UpdateProjectCalendarEventDto,
  ): Promise<ProjectCalendarEventOutDto> {
    await assertProjectExists(projectId);
    if (!Types.ObjectId.isValid(eventId)) {
      throw new Error("Invalid event id");
    }

    const existing = (await ProjectCalendarEventRepo.model
      .findOne({ _id: eventId, projectId })
      .lean()
      .exec()) as LeanEvent | null;
    if (!existing) throw new Error("Event not found");

    const nextType = dto.type ?? existing.type;
    const nextStart = dto.startAt
      ? new Date(dto.startAt)
      : new Date(existing.startAt);
    let nextEnd: Date | null =
      dto.endAt !== undefined
        ? dto.endAt
          ? new Date(dto.endAt)
          : null
        : existing.endAt
          ? new Date(existing.endAt)
          : null;

    if (nextType === "deadline") {
      nextEnd = null;
    } else if (!nextEnd) {
      throw new Error("range requires endAt");
    } else if (nextEnd.getTime() < nextStart.getTime()) {
      throw new Error("endAt must be on or after startAt");
    }

    if (dto.picUserId) await assertAssignableUser(dto.picUserId, "PIC user");
    const nextPic =
      dto.picUserId !== undefined ? picObjectId(dto.picUserId) : (existing.picUserId ?? null);

    const updated = await ProjectCalendarEventRepo.findOneAndUpdate(
      { _id: eventId, projectId },
      {
        $set: {
          type: nextType,
          title: dto.title ?? existing.title,
          notes: dto.notes !== undefined ? dto.notes : (existing.notes ?? ""),
          startAt: nextStart,
          endAt: nextEnd,
          picUserId: nextPic,
        },
      },
    );
    if (!updated) throw new Error("Event not found");
    return outOne(updated as unknown as LeanEvent);
  }

  async remove(projectId: string, eventId: string): Promise<void> {
    await assertProjectExists(projectId);
    if (!Types.ObjectId.isValid(eventId)) {
      throw new Error("Invalid event id");
    }
    const deleted = await ProjectCalendarEventRepo.deleteOne({
      _id: eventId,
      projectId,
    });
    if (!deleted) throw new Error("Event not found");
  }

  /**
   * Events with a PIC that are not over yet (they end, or are due, on or
   * after `sinceYmd`), on open or won projects. `userId` limits to one PIC.
   */
  async assignedTasks(opts: {
    userId?: string;
    sinceYmd: string;
  }): Promise<ProjectCalendarTaskOutDto[]> {
    if (opts.userId && !Types.ObjectId.isValid(opts.userId)) return [];
    const since = new Date(`${opts.sinceYmd}T00:00:00+07:00`);
    const rows = (await ProjectCalendarEventRepo.model
      .find({
        picUserId: opts.userId ? new Types.ObjectId(opts.userId) : { $ne: null },
        $or: [{ endAt: { $gte: since } }, { endAt: null, startAt: { $gte: since } }],
      })
      .sort({ startAt: 1 })
      .limit(500)
      .lean()
      .exec()) as LeanEvent[];
    if (rows.length === 0) return [];
    const projectIds = [...new Set(rows.map((r) => String(r.projectId)))];
    const projects = await ProjectRepo.model
      .find({
        _id: { $in: projectIds.map((id) => new Types.ObjectId(id)) },
        isActive: { $ne: false },
        status: { $in: ["open", "win"] },
      })
      .select({ projectNumber: 1, name: 1 })
      .lean()
      .exec();
    const projectBy = new Map(projects.map((p) => [String(p._id), p] as const));
    const outs = await outMany(rows);
    return outs.flatMap((out) => {
      const project = projectBy.get(out.projectId);
      return project
        ? [{ ...out, projectNumber: project.projectNumber, projectName: project.name }]
        : [];
    });
  }

  async agenda(opts: {
    projectId?: string;
    nearDays: number;
  }): Promise<ProjectCalendarAgendaOutDto> {
    if (opts.projectId) {
      await assertProjectExists(opts.projectId);
    }

    const filter: Record<string, unknown> = {};
    if (opts.projectId) {
      filter.projectId = new Types.ObjectId(opts.projectId);
    }

    const rows = (await ProjectCalendarEventRepo.model
      .find(filter)
      .sort({ startAt: 1 })
      .lean()
      .exec()) as LeanEvent[];
    const events = [
      ...(await outMany(rows)),
      ...(await projectScheduleService.calendarEvents(opts.projectId)),
    ].sort(byStart);

    const todayYmd = jakartaYmdString(new Date());
    const dueUntilYmd = addJakartaDays(todayYmd, opts.nearDays);

    const today: ProjectCalendarEventOutDto[] = [];
    const upcoming: ProjectCalendarEventOutDto[] = [];
    const dueIn: ProjectCalendarEventOutDto[] = [];

    for (const out of events) {
      const startYmd = jakartaYmdString(new Date(out.startAt));
      const endYmd = out.endAt
        ? jakartaYmdString(new Date(out.endAt))
        : startYmd;

      const activeToday =
        out.type === "deadline"
          ? startYmd === todayYmd
          : startYmd <= todayYmd && todayYmd <= endYmd;

      if (activeToday) {
        today.push(out);
      }

      if (startYmd > todayYmd) {
        upcoming.push(out);
      }

      if (
        out.type === "deadline" &&
        startYmd >= todayYmd &&
        startYmd <= dueUntilYmd
      ) {
        dueIn.push(out);
      }
    }

    return {
      today,
      upcoming: upcoming.slice(0, 50),
      dueIn,
    };
  }
}

export const projectCalendarService = new ProjectCalendarService();
