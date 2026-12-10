import { Types } from "mongoose";
import { listAuditedCollections, type AuditAction } from "../../core/audit/auditedModel";
import { changedKeys, humanizeModelName, snapshotLabel } from "../../core/audit/summary";
import type {
  ActivityAction,
  ActivityEventOutDto,
  ActivityFeedOutDto,
  MyTasksOutDto,
  TeamMemberOutDto,
  TeamOverviewOutDto,
  WorkTaskOutDto,
} from "../../dto/workspace.dto";
import { jakartaYmdString } from "../../utils/time";
import { getUserDisplayNames, listAssignableUsers } from "../auth";
import { productionService } from "../production";
import {
  calendarTasks,
  documentTasks,
  getProjectRefs,
  shopDrawingTasks,
  type ProjectCalendarTaskOutDto,
  type ProjectDocumentTaskOutDto,
  type ShopDrawingFileTaskOutDto,
} from "../project";
import { countTasks, sortTasks, taskState } from "./workspace.planner";

const DOCUMENT_LABELS: Record<string, string> = {
  sph: "SPH",
  content: "Content",
  bboq: "BOQ Excel",
  siteSurvey: "Site Survey",
  meetingMinutes: "Minutes of Meeting",
  kopShopDrawing: "Kop Shop Drawing",
};

/** Only these SPK statuses are still someone's work. */
const OPEN_SPK_STATUSES = ["released", "in_progress"] as const;

/** Housekeeping fields left out of "what changed". */
const IGNORED_FIELDS = new Set(["updatedAt", "createdAt", "__v", "_id"]);

/** Plain names for audited records; others fall back to the split model name. */
const RECORD_NAMES: Record<string, string> = {
  Project: "project",
  ProjectRab: "RAB",
  ProjectRabChange: "RAB change",
  ProjectQuotation: "quotation",
  ProjectCalendarEvent: "calendar event",
  ProjectDocument: "tender document",
  ProjectDocumentPlan: "tender document plan",
  ProjectSchedule: "schedule",
  ProjectShopDrawingItem: "shop drawing item",
  ProjectShopDrawingBoq: "shop drawing BOQ",
  ProjectShopDrawingDocument: "shop drawing file",
  ProjectProductionFile: "production file",
  ProjectLooseFile: "project file",
  ProductionOrder: "SPK",
  ProductionReport: "production report",
  ProductionHandover: "vendor handover",
  MaterialDispatch: "material dispatch",
  PurchaseRab: "purchase RAB",
  PurchaseRequest: "purchase request",
  PurchaseOrder: "PO",
  PurchaseOrderQuotation: "PO quotation",
  PurchaseRealization: "purchase realization",
  PurchasePayment: "payment",
  VendorInvoice: "vendor invoice",
  TermOfPayment: "term of payment",
  Uom: "UoM",
  ItemUom: "item UoM",
};

function recordName(modelName: string): string {
  return RECORD_NAMES[modelName] ?? humanizeModelName(modelName).toLowerCase();
}

const ACTION_NAMES: Record<AuditAction, ActivityAction> = {
  A: "created",
  U: "updated",
  D: "deleted",
};

function ymd(iso: string): string {
  return jakartaYmdString(new Date(iso));
}

async function spkTasks(today: string, userId?: string): Promise<WorkTaskOutDto[]> {
  const lists = await Promise.all(
    OPEN_SPK_STATUSES.map((status) =>
      productionService.listOrders(userId ? { status, assignedTo: userId } : { status }),
    ),
  );
  return lists.flat().flatMap((o) => {
    if (!o.picUserId) return [];
    return [
      {
        id: `spk:${o.id}`,
        kind: "spk" as const,
        title: o.labourName.trim() ? `${o.number} · ${o.labourName.trim()}` : o.number,
        detail: `${o.itemLabel} · ${o.doneQty} of ${o.qty} done`,
        projectId: o.projectId,
        projectNumber: o.projectNumber,
        projectName: o.projectName,
        start: o.plannedStart,
        end: o.plannedFinish,
        startAt: null,
        endAt: null,
        state: taskState(o.plannedStart, o.plannedFinish, today),
        progressPercent: o.progressPercent,
        picUserId: o.picUserId,
        picName: o.pic || null,
        ref: o.id,
      },
    ];
  });
}

function documentTask(d: ProjectDocumentTaskOutDto, today: string): WorkTaskOutDto {
  return {
    id: `document:${d.projectId}:${d.kind}`,
    kind: "document",
    title: DOCUMENT_LABELS[d.kind] ?? d.kind,
    detail: "Tender document to upload",
    projectId: d.projectId,
    projectNumber: d.projectNumber,
    projectName: d.projectName,
    start: d.plannedStart,
    end: d.plannedFinish,
    startAt: null,
    endAt: null,
    state: taskState(d.plannedStart, d.plannedFinish, today),
    progressPercent: null,
    picUserId: d.picUserId,
    picName: d.picName,
    ref: d.kind,
  };
}

const SHOP_DRAWING_FILE_LABELS: Record<ShopDrawingFileTaskOutDto["fileKind"], string> = {
  drawing: "Shop drawing",
  production: "File Produksi",
};

function shopDrawingTask(t: ShopDrawingFileTaskOutDto, today: string): WorkTaskOutDto {
  const what = SHOP_DRAWING_FILE_LABELS[t.fileKind];
  return {
    id: `shopDrawing:${t.itemId}:${t.fileKind}`,
    kind: "shopDrawing",
    title: `${what} · ${t.itemLabel}`,
    detail: `${what} to upload`,
    projectId: t.projectId,
    projectNumber: t.projectNumber,
    projectName: t.projectName,
    start: t.plannedStart,
    end: t.plannedFinish,
    startAt: null,
    endAt: null,
    state: taskState(t.plannedStart, t.plannedFinish, today),
    progressPercent: null,
    picUserId: t.picUserId,
    picName: t.picName,
    ref: t.itemId,
  };
}

function eventTask(e: ProjectCalendarTaskOutDto, today: string): WorkTaskOutDto {
  const start = ymd(e.startAt);
  const end = e.endAt ? ymd(e.endAt) : start;
  const note = e.notes.split("\n")[0]?.trim() ?? "";
  return {
    id: `event:${e.id}`,
    kind: "event",
    title: e.title,
    detail: note || (e.type === "deadline" ? "Deadline" : "Calendar event"),
    projectId: e.projectId,
    projectNumber: e.projectNumber,
    projectName: e.projectName,
    start,
    end,
    startAt: e.startAt,
    endAt: e.endAt,
    state: taskState(start, end, today),
    progressPercent: null,
    picUserId: e.picUserId,
    picName: e.picName,
    ref: e.id,
  };
}

/**
 * Open work: SPKs not completed, documents and shop drawing files not
 * uploaded, events not over.
 */
async function openTasks(today: string, userId?: string): Promise<WorkTaskOutDto[]> {
  const [spks, docs, drawings, events] = await Promise.all([
    spkTasks(today, userId),
    documentTasks(userId),
    shopDrawingTasks(userId),
    calendarTasks({ userId, sinceYmd: today }),
  ]);
  return sortTasks([
    ...spks,
    ...docs.filter((d) => !d.realizedAt).map((d) => documentTask(d, today)),
    ...drawings.filter((d) => !d.realizedAt).map((d) => shopDrawingTask(d, today)),
    ...events.map((e) => eventTask(e, today)),
  ]);
}

/** Per person: last change in the window and how many in the last 7 days. */
async function activityStats(): Promise<Map<string, { last: Date; n7: number }>> {
  const now = Date.now();
  const since30 = new Date(now - 30 * 86_400_000);
  const since7 = new Date(now - 7 * 86_400_000);
  const out = new Map<string, { last: Date; n7: number }>();
  const perCollection = await Promise.all(
    listAuditedCollections().map(({ AuditModel }) =>
      AuditModel.aggregate<{ _id: Types.ObjectId; last: Date; n7: number }>([
        { $match: { at: { $gte: since30 }, by: { $ne: null } } },
        {
          $group: {
            _id: "$by",
            last: { $max: "$at" },
            n7: { $sum: { $cond: [{ $gte: ["$at", since7] }, 1, 0] } },
          },
        },
      ]).exec(),
    ),
  );
  for (const rows of perCollection) {
    for (const r of rows) {
      const id = String(r._id);
      const prev = out.get(id);
      out.set(id, {
        last: prev && prev.last > r.last ? prev.last : r.last,
        n7: (prev?.n7 ?? 0) + r.n7,
      });
    }
  }
  return out;
}

type AuditHead = {
  _id: Types.ObjectId;
  at: Date;
  by?: Types.ObjectId | null;
  action: AuditAction;
};

type AuditFull = AuditHead & {
  refId: Types.ObjectId;
  before: unknown;
  after: unknown;
};

function projectIdOf(row: AuditFull, isProjectCollection: boolean): string | null {
  if (isProjectCollection) return String(row.refId);
  for (const snap of [row.after, row.before]) {
    if (snap && typeof snap === "object") {
      const v = (snap as Record<string, unknown>).projectId;
      if (v instanceof Types.ObjectId || typeof v === "string") return String(v);
    }
  }
  return null;
}

export class WorkspaceService {
  async myTasks(userId: string): Promise<MyTasksOutDto> {
    const today = jakartaYmdString();
    const tasks = await openTasks(today, userId);
    return { today, counts: countTasks(tasks), tasks };
  }

  /** Everyone's open work, with how active each person has been. */
  async team(): Promise<TeamOverviewOutDto> {
    const today = jakartaYmdString();
    const [users, tasks, stats] = await Promise.all([
      listAssignableUsers(),
      openTasks(today),
      activityStats(),
    ]);
    const byPic = new Map<string, WorkTaskOutDto[]>();
    for (const t of tasks) {
      if (!t.picUserId) continue;
      const list = byPic.get(t.picUserId);
      if (list) list.push(t);
      else byPic.set(t.picUserId, [t]);
    }
    const members: TeamMemberOutDto[] = users.map((u) => {
      const own = byPic.get(u.id) ?? [];
      const st = stats.get(u.id);
      return {
        userId: u.id,
        name: u.name,
        email: u.email,
        counts: countTasks(own),
        lastActiveAt: st ? st.last.toISOString() : null,
        actions7d: st?.n7 ?? 0,
        tasks: own,
      };
    });
    members.sort(
      (a, b) =>
        b.counts.overdue - a.counts.overdue ||
        b.counts.total - a.counts.total ||
        (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? "") ||
        a.name.localeCompare(b.name),
    );
    return { today, members };
  }

  /**
   * Who changed what, newest first, across every audited record. Reads only
   * the headers to pick the page, then loads those rows in full.
   */
  async activity(opts: {
    userId?: string;
    before?: Date;
    limit: number;
  }): Promise<ActivityFeedOutDto> {
    const collections = listAuditedCollections();
    const filter: Record<string, unknown> = {
      by: opts.userId ? new Types.ObjectId(opts.userId) : { $ne: null },
    };
    if (opts.before) filter.at = { $lt: opts.before };

    const heads = await Promise.all(
      collections.map(async (c, idx) => {
        const rows = await c.AuditModel.find(filter)
          .select({ at: 1, by: 1, action: 1 })
          .sort({ at: -1 })
          .limit(opts.limit + 1)
          .lean<AuditHead[]>()
          .exec();
        return rows.map((r) => ({ idx, row: r }));
      }),
    );
    const merged = heads
      .flat()
      .sort((a, b) => b.row.at.getTime() - a.row.at.getTime());
    const page = merged.slice(0, opts.limit);
    const hasMore = merged.length > opts.limit;

    const idsByCollection = new Map<number, Types.ObjectId[]>();
    for (const h of page) {
      const list = idsByCollection.get(h.idx);
      if (list) list.push(h.row._id);
      else idsByCollection.set(h.idx, [h.row._id]);
    }
    const fullById = new Map<string, AuditFull>();
    await Promise.all(
      [...idsByCollection].map(async ([idx, ids]) => {
        const rows = await collections[idx].AuditModel.find({ _id: { $in: ids } })
          .lean<AuditFull[]>()
          .exec();
        for (const r of rows) fullById.set(`${idx}:${String(r._id)}`, r);
      }),
    );

    const projectIds: string[] = [];
    const userIds: string[] = [];
    const prepared = page.flatMap((h) => {
      const full = fullById.get(`${h.idx}:${String(h.row._id)}`);
      if (!full) return [];
      const info = collections[h.idx];
      const projectId = projectIdOf(full, info.modelName === "Project");
      if (projectId) projectIds.push(projectId);
      if (full.by) userIds.push(String(full.by));
      return [{ full, info, projectId }];
    });

    const [projects, names] = await Promise.all([
      getProjectRefs(projectIds.filter((id) => Types.ObjectId.isValid(id))),
      getUserDisplayNames(userIds),
    ]);

    const items: ActivityEventOutDto[] = prepared.map(({ full, info, projectId }) => {
      const project = projectId ? projects.get(projectId) : undefined;
      const userId = full.by ? String(full.by) : null;
      const fields =
        full.action === "U"
          ? (changedKeys(full.before, full.after) ?? []).filter((k) => !IGNORED_FIELDS.has(k))
          : [];
      return {
        id: `${info.sourceCollection}:${String(full._id)}`,
        at: full.at.toISOString(),
        userId,
        userName: userId ? (names.get(userId) ?? null) : null,
        action: ACTION_NAMES[full.action],
        what: recordName(info.modelName),
        label: snapshotLabel(full.after) ?? snapshotLabel(full.before) ?? null,
        projectId: project ? projectId : null,
        projectNumber: project?.projectNumber ?? null,
        projectName: project?.name ?? null,
        changedFields: fields,
      };
    });

    return {
      items,
      nextBefore: hasMore && page.length > 0 ? page[page.length - 1].row.at.toISOString() : null,
    };
  }
}

export const workspaceService = new WorkspaceService();
