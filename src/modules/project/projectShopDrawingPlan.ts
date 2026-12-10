import { Types } from "mongoose";
import { withTx } from "../../core/audit/context";
import type {
  SaveShopDrawingPlansInDto,
  ShopDrawingFilePlanOutDto,
  ShopDrawingFileTaskOutDto,
} from "../../dto/projectShopDrawing.dto";
import { ProjectRepo } from "../../models/project.model";
import { ProjectProductionFileRepo } from "../../models/projectProductionFile.model";
import { ProjectShopDrawingDocumentRepo } from "../../models/projectShopDrawingDocument.model";
import {
  ProjectShopDrawingItemRepo,
  type ShopDrawingFileKind,
  type ShopDrawingFilePlanInterface,
} from "../../models/projectShopDrawingItem.model";
import { assertAssignableUser, getUserDisplayNames } from "../auth";
import { assertProjectExists, shopDrawingItemLabel } from "./projectShared";
import {
  applyFilePlanPatch,
  shopDrawingFileTasks,
  type FilePlan,
  type PlannedItem,
} from "./projectShopDrawingPlan.planner";

const PLAN_FIELD: Record<ShopDrawingFileKind, "drawingPlan" | "productionPlan"> = {
  drawing: "drawingPlan",
  production: "productionPlan",
};

type PlanItem = {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  code?: string;
  name: string;
  drawingPlan?: ShopDrawingFilePlanInterface | null;
  productionPlan?: ShopDrawingFilePlanInterface | null;
};

export function filePlanOf(raw: ShopDrawingFilePlanInterface | null | undefined): FilePlan {
  return {
    picUserId: raw?.picUserId ? String(raw.picUserId) : null,
    plannedStart: raw?.plannedStart ?? null,
    plannedFinish: raw?.plannedFinish ?? null,
  };
}

/** PIC user ids of both files of these items (for one name lookup). */
export function planPicIds(items: PlanItem[]): string[] {
  return items.flatMap((i) =>
    [i.drawingPlan?.picUserId, i.productionPlan?.picUserId].flatMap((id) =>
      id ? [String(id)] : [],
    ),
  );
}

export function filePlanOut(
  raw: ShopDrawingFilePlanInterface | null | undefined,
  names: Map<string, string>,
  realizedAt: string | null,
): ShopDrawingFilePlanOutDto {
  const plan = filePlanOf(raw);
  return {
    ...plan,
    picName: plan.picUserId ? (names.get(plan.picUserId) ?? null) : null,
    realizedAt,
  };
}

/**
 * First upload per `itemId:kind` (ISO). Counts every stored version: files
 * are hard-deleted, and a shrunk old version was still uploaded.
 */
export async function realizedByItemFile(
  match: { projectId: Types.ObjectId } | { itemId: { $in: Types.ObjectId[] } },
): Promise<Map<string, string>> {
  const pipeline = [
    { $match: match },
    { $group: { _id: "$itemId", first: { $min: "$createdAt" } } },
  ];
  type Row = { _id: Types.ObjectId; first: Date };
  const [drawings, production] = await Promise.all([
    ProjectShopDrawingDocumentRepo.model.aggregate<Row>(pipeline).exec(),
    ProjectProductionFileRepo.model.aggregate<Row>(pipeline).exec(),
  ]);
  const out = new Map<string, string>();
  for (const r of drawings) out.set(`${String(r._id)}:drawing`, r.first.toISOString());
  for (const r of production) out.set(`${String(r._id)}:production`, r.first.toISOString());
  return out;
}

/**
 * Sets PIC / plan dates of the chosen files on many items in one go. All
 * items are checked before anything is written; nothing changes on error.
 */
export async function saveShopDrawingPlans(
  projectId: string,
  dto: SaveShopDrawingPlansInDto,
): Promise<{ updated: number }> {
  await assertProjectExists(projectId);
  if (dto.picUserId) await assertAssignableUser(dto.picUserId, "PIC user");

  const items = (await ProjectShopDrawingItemRepo.model
    .find({ _id: { $in: dto.itemIds }, projectId, isDeleted: false })
    .select({ drawingPlan: 1, productionPlan: 1 })
    .lean()
    .exec()) as Array<Pick<PlanItem, "_id" | "drawingPlan" | "productionPlan">>;
  if (items.length !== dto.itemIds.length) {
    throw new Error("Some items were not found (deleted or from another project)");
  }

  const patch = {
    ...(dto.picUserId !== undefined ? { picUserId: dto.picUserId } : {}),
    ...(dto.plannedStart !== undefined ? { plannedStart: dto.plannedStart } : {}),
    ...(dto.plannedFinish !== undefined ? { plannedFinish: dto.plannedFinish } : {}),
  };
  const writes = items.flatMap((item) => {
    const set: Record<string, unknown> = {};
    for (const kind of dto.fileKinds) {
      const field = PLAN_FIELD[kind];
      const current = filePlanOf(item[field]);
      const next = applyFilePlanPatch(current, patch);
      if (
        next.picUserId === current.picUserId &&
        next.plannedStart === current.plannedStart &&
        next.plannedFinish === current.plannedFinish
      ) {
        continue;
      }
      set[field] = {
        picUserId: next.picUserId ? new Types.ObjectId(next.picUserId) : null,
        plannedStart: next.plannedStart,
        plannedFinish: next.plannedFinish,
      };
    }
    return Object.keys(set).length > 0 ? [{ id: item._id, set }] : [];
  });

  await withTx(async () => {
    for (const w of writes) {
      await ProjectShopDrawingItemRepo.findByIdAndUpdate(w.id, { $set: w.set });
    }
  });
  return { updated: writes.length };
}

/**
 * Shop drawing files with a PIC on open or won projects, with realization so
 * callers can tell done from open. `userId` limits to one PIC.
 */
export async function shopDrawingFileTasksFor(
  userId?: string,
): Promise<ShopDrawingFileTaskOutDto[]> {
  if (userId && !Types.ObjectId.isValid(userId)) return [];
  const pic: unknown = userId ? new Types.ObjectId(userId) : { $type: "objectId" };
  const filter: Record<string, unknown> = {
    isDeleted: false,
    $or: [{ "drawingPlan.picUserId": pic }, { "productionPlan.picUserId": pic }],
  };
  const items = (await ProjectShopDrawingItemRepo.model
    .find(filter)
    .select({ projectId: 1, code: 1, name: 1, drawingPlan: 1, productionPlan: 1 })
    .lean()
    .exec()) as PlanItem[];
  if (items.length === 0) return [];

  const projectIds = [...new Set(items.map((i) => String(i.projectId)))].map(
    (id) => new Types.ObjectId(id),
  );
  const [projects, realized, names] = await Promise.all([
    ProjectRepo.model
      .find({ _id: { $in: projectIds }, isActive: { $ne: false }, status: { $in: ["open", "win"] } })
      .select({ projectNumber: 1, name: 1 })
      .lean()
      .exec(),
    realizedByItemFile({ itemId: { $in: items.map((i) => i._id) } }),
    getUserDisplayNames(planPicIds(items)),
  ]);
  const projectBy = new Map(projects.map((p) => [String(p._id), p] as const));

  const planned: PlannedItem[] = items
    .filter((i) => projectBy.has(String(i.projectId)))
    .map((i) => ({
      itemId: String(i._id),
      projectId: String(i.projectId),
      label: shopDrawingItemLabel(i),
      drawingPlan: filePlanOf(i.drawingPlan),
      productionPlan: filePlanOf(i.productionPlan),
    }));

  return shopDrawingFileTasks(planned, realized, userId).map((t) => {
    const project = projectBy.get(t.projectId)!;
    return {
      picUserId: t.picUserId,
      picName: t.picUserId ? (names.get(t.picUserId) ?? null) : null,
      plannedStart: t.plannedStart,
      plannedFinish: t.plannedFinish,
      projectId: t.projectId,
      projectNumber: project.projectNumber,
      projectName: project.name,
      itemId: t.itemId,
      itemLabel: t.label,
      fileKind: t.fileKind,
      realizedAt: t.realizedAt,
    };
  });
}
