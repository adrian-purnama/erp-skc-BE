import { Types } from "mongoose";
import { withTx } from "../../core/audit/context";
import { logger } from "../../core/logger";
import type { CreateSubProjectDto, ProjectCombinedItemOutDto } from "../../dto/project.dto";
import { ProjectRepo, type ProjectInterface } from "../../models/project.model";
import { ProjectProductionFileRepo } from "../../models/projectProductionFile.model";
import { ProjectRabRepo, type ProjectRabLine } from "../../models/projectRab.model";
import { ProjectRabChangeRepo } from "../../models/projectRabChange.model";
import {
  ProjectShopDrawingBoqRepo,
  type ProjectShopDrawingBoqInterface,
} from "../../models/projectShopDrawingBoq.model";
import {
  ProjectShopDrawingDocumentRepo,
  type ProjectShopDrawingDocumentInterface,
} from "../../models/projectShopDrawingDocument.model";
import {
  ProjectShopDrawingItemRepo,
  type ProjectShopDrawingItemInterface,
} from "../../models/projectShopDrawingItem.model";
import { quotationPort } from "./project.ports";
import { allocateSubProjectNumber } from "./projectNumber";
import { projectRabService } from "./projectRab.service";
import {
  SUB_PROJECT_LABELS,
  assertCanAddSubProject,
  combineItemQtys,
  subProjectRabLines,
  subProjectState,
  type CopiedItem,
  type SubProjectKind,
  type SubProjectRabLine,
} from "./projectSub.planner";
import { shopDrawingItemLabel } from "./projectShared";
import { shopDrawingOriginalFilename } from "./projectShopDrawing.service";
import { purgeShopDrawingItem } from "./projectShopDrawingPurge";

type WithId<T> = T & { _id: Types.ObjectId };
type LeanProject = WithId<ProjectInterface>;
type LeanItem = WithId<ProjectShopDrawingItemInterface>;
/** SD files and File Produksi share these fields. */
type LeanFile = WithId<ProjectShopDrawingDocumentInterface>;
type LeanBoq = WithId<ProjectShopDrawingBoqInterface>;

/** What the picked items hold on the main project, read before the copy. */
type Source = {
  items: Array<{
    item: LeanItem;
    qty: string;
    drawing: LeanFile | null;
    boq: LeanBoq | null;
    productionFile: LeanFile | null;
  }>;
  rabLines: SubProjectRabLine[];
};

async function loadSource(
  parentId: Types.ObjectId,
  picks: CreateSubProjectDto["items"],
): Promise<Source> {
  if (picks.length === 0) return { items: [], rabLines: [] };
  const itemIds = picks.map((p) => new Types.ObjectId(p.itemId));
  const current = {
    projectId: parentId,
    itemId: { $in: itemIds },
    isCurrent: true,
    isDeleted: { $ne: true },
  };
  const [items, drawings, productionFiles, rab] = await Promise.all([
    ProjectShopDrawingItemRepo.model
      .find({ _id: { $in: itemIds }, projectId: parentId, isDeleted: false })
      .lean()
      .exec() as unknown as Promise<LeanItem[]>,
    ProjectShopDrawingDocumentRepo.model
      .find(current)
      .lean()
      .exec() as unknown as Promise<LeanFile[]>,
    ProjectProductionFileRepo.model
      .find(current)
      .lean()
      .exec() as unknown as Promise<LeanFile[]>,
    ProjectRabRepo.model.findOne({ projectId: parentId }).select({ lines: 1 }).lean().exec(),
  ]);
  const boqs = (await ProjectShopDrawingBoqRepo.model
    .find({ shopDrawingFileId: { $in: drawings.map((d) => d._id) } })
    .lean()
    .exec()) as unknown as LeanBoq[];

  const itemById = new Map(items.map((i) => [String(i._id), i]));
  const drawingByItem = new Map(drawings.map((d) => [String(d.itemId), d]));
  const productionByItem = new Map(productionFiles.map((d) => [String(d.itemId), d]));
  const boqByFile = new Map(boqs.map((b) => [String(b.shopDrawingFileId), b]));

  return {
    items: picks.map((pick) => {
      const item = itemById.get(pick.itemId);
      if (!item) {
        throw new Error("A picked item is no longer on the main project: reload and try again");
      }
      const drawing = drawingByItem.get(pick.itemId) ?? null;
      return {
        item,
        qty: pick.qty,
        drawing,
        boq: drawing ? (boqByFile.get(String(drawing._id)) ?? null) : null,
        productionFile: productionByItem.get(pick.itemId) ?? null,
      };
    }),
    rabLines: (rab?.lines ?? []).map((l) => ({
      key: l.key,
      materialItemId: String(l.materialItemId),
      itemUomId: String(l.itemUomId),
      totalQty: l.totalQty,
      unitPrice: l.unitPrice ?? null,
      tarifId: l.tarifId ? String(l.tarifId) : null,
      origin: l.origin ?? null,
      shopDrawingItemId: l.shopDrawingItemId ? String(l.shopDrawingItemId) : null,
      role: l.role ?? null,
      executor: l.executor ?? null,
      sequence: l.sequence ?? null,
      weightPercent: l.weightPercent ?? null,
    })),
  };
}

/** The copied file row: version 1, on the same stored file (nothing is re-uploaded). */
function fileCopy(
  file: LeanFile,
  projectId: Types.ObjectId,
  itemId: Types.ObjectId,
  originalFilename: string,
  userId: Types.ObjectId,
) {
  return {
    projectId,
    itemId,
    version: 1,
    isCurrent: true,
    gridFsId: file.gridFsId,
    contentHash: file.contentHash,
    forceDifferent: false,
    originalFilename,
    contentType: file.contentType,
    sizeBytes: file.sizeBytes,
    uploadedBy: userId,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
  };
}

function toRabLine(line: SubProjectRabLine, userId: Types.ObjectId): ProjectRabLine {
  const out: ProjectRabLine = {
    key: line.key,
    materialItemId: new Types.ObjectId(line.materialItemId),
    itemUomId: new Types.ObjectId(line.itemUomId),
    totalQty: line.totalQty,
  };
  if (line.unitPrice) out.unitPrice = line.unitPrice;
  if (line.tarifId) out.tarifId = new Types.ObjectId(line.tarifId);
  if (line.shopDrawingItemId) {
    out.origin = "labour";
    out.addedAt = new Date();
    out.addedBy = userId;
    out.shopDrawingItemId = new Types.ObjectId(line.shopDrawingItemId);
    if (line.role) out.role = line.role;
    if (line.executor) out.executor = line.executor;
    if (line.sequence) out.sequence = line.sequence;
    if (line.weightPercent) out.weightPercent = line.weightPercent;
  }
  return out;
}

/**
 * Start a sample or kerja tambah under a main project, copying the picked
 * items with their current drawing, BOQ, File Produksi, prices and labour
 * (making stages only on a sample). Copies are independent: later edits on
 * either side do not reach the other. Returns the sub-project's id.
 */
export async function createSubProject(
  parentId: string,
  input: CreateSubProjectDto,
  userId: string,
): Promise<string> {
  if (!Types.ObjectId.isValid(userId)) throw new Error("Invalid user id");
  const parentOid = new Types.ObjectId(parentId);
  const userOid = new Types.ObjectId(userId);
  const parent = (await ProjectRepo.model
    .findById(parentOid)
    .lean()
    .exec()) as LeanProject | null;
  if (!parent) throw new Error("Project not found");
  assertCanAddSubProject(parent, input.kind);
  if (input.kind === "extra" && !(await quotationPort().hasWonQuotation(parentId))) {
    throw new Error("Mark the main project's quotation as won before adding kerja tambah");
  }
  const source = await loadSource(parentOid, input.items);

  const subProjectId = await withTx(async (session) => {
    const project = await ProjectRepo.create({
      name: input.name,
      description: "",
      customerId: parent.customerId,
      customerContact: parent.customerContact,
      projectNumber: await allocateSubProjectNumber(parent, input.kind, session),
      kind: input.kind,
      parentProjectId: parentOid,
      status: "open",
      loseReason: null,
      closeReason: null,
      isActive: true,
      plannedStartDate: input.plannedStartDate,
      plannedFinishDate: input.plannedFinishDate,
    });

    const isExtra = input.kind === "extra";
    const copied: CopiedItem[] = [];
    for (const { item, qty, drawing, boq, productionFile } of source.items) {
      const created = await ProjectShopDrawingItemRepo.create({
        projectId: project._id,
        code: item.code ?? "",
        name: item.name,
        dimension: item.dimension ?? "",
        category: item.category ?? null,
        // The approval covers more of the same; a sample is there to get one.
        mockupApproveDate: isExtra ? (item.mockupApproveDate ?? null) : null,
        makeType: item.makeType ?? "inhouse",
        makeQty: qty,
        sourceItemId: item._id,
        createdBy: userOid,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
      });
      copied.push({
        sourceItemId: String(item._id),
        itemId: String(created._id),
        sourceQty: item.makeQty ?? boq?.makeQty ?? null,
        qty,
      });
      if (drawing) {
        const file = await ProjectShopDrawingDocumentRepo.create(
          fileCopy(
            drawing,
            project._id,
            created._id,
            shopDrawingOriginalFilename(1, shopDrawingItemLabel(item), drawing.originalFilename),
            userOid,
          ),
        );
        if (boq) {
          await ProjectShopDrawingBoqRepo.create({
            projectId: project._id,
            shopDrawingItemId: created._id,
            shopDrawingFileId: file._id,
            makeQty: qty,
            mockupApproveDate: isExtra ? (boq.mockupApproveDate ?? null) : null,
            main: boq.main ?? { parts: [], assembly: { lines: [] } },
            lighting: boq.lighting ?? { lines: [] },
            mounting: boq.mounting ?? { type: "mounted", lines: [] },
            other: boq.other ?? { lines: [] },
          });
        }
      }
      if (productionFile) {
        await ProjectProductionFileRepo.create(
          fileCopy(
            productionFile,
            project._id,
            created._id,
            productionFile.originalFilename,
            userOid,
          ),
        );
      }
    }

    const rabLines =
      copied.length > 0 ? subProjectRabLines(input.kind, source.rabLines, copied) : [];
    if (rabLines.length > 0) {
      await ProjectRabRepo.create({
        projectId: project._id,
        status: "draft",
        lines: rabLines.map((l) => toRabLine(l, userOid)),
      });
    }
    return String(project._id);
  });

  // Counts the draft RAB from the copied BOQs; opening the RAB does the same.
  try {
    await projectRabService.get(subProjectId, userId);
  } catch (error) {
    logger.error(
      `Failed to build the RAB of sub-project ${subProjectId}: ${error instanceof Error ? error.message : String(error)}`,
      "modules/project/projectSub.service.ts",
      "createSubProject",
    );
  }
  return subProjectId;
}

/** Qty per item of a main project on its kerja tambah and samples. */
export async function combinedItemQtys(
  projectId: string,
): Promise<ProjectCombinedItemOutDto[]> {
  const subs = (await ProjectRepo.model
    .find({ parentProjectId: new Types.ObjectId(projectId) })
    .select({ kind: 1, status: 1, closeReason: 1 })
    .lean()
    .exec()) as unknown as Array<WithId<Pick<ProjectInterface, "status" | "closeReason"> & { kind: SubProjectKind }>>;
  if (subs.length === 0) return [];
  const [quotations, items] = await Promise.all([
    quotationPort().contractQuotations(subs.map((s) => String(s._id))),
    ProjectShopDrawingItemRepo.model
      .find({
        projectId: { $in: subs.map((s) => s._id) },
        sourceItemId: { $ne: null },
        isDeleted: false,
      })
      .select({ projectId: 1, sourceItemId: 1, makeQty: 1 })
      .lean()
      .exec(),
  ]);
  const won = new Set(quotations.filter((q) => q.status === "won").map((q) => q.projectId));
  const stateBy = new Map(
    subs.map((s) => [String(s._id), subProjectState(s, won.has(String(s._id)))]),
  );
  return combineItemQtys(
    items.map((i) => ({
      sourceItemId: String(i.sourceItemId),
      qty: i.makeQty ?? null,
      state: stateBy.get(String(i.projectId)) ?? "dropped",
    })),
  );
}

/**
 * Delete a sub-project that never reached production nor the customer, with
 * its copied items, RAB and draft quotation.
 */
export async function removeSubProject(sub: {
  _id: Types.ObjectId;
  kind: SubProjectKind;
  productionReleasedAt?: Date | null;
}): Promise<void> {
  if (sub.productionReleasedAt) {
    throw new Error(
      `This ${SUB_PROJECT_LABELS[sub.kind]} was released to production: close it instead of deleting it`,
    );
  }
  const projectId = String(sub._id);
  // First: refuses when a quotation was already issued to the customer.
  await quotationPort().deleteDraftQuotations(projectId);
  const items = await ProjectShopDrawingItemRepo.model
    .find({ projectId: sub._id })
    .select({ _id: 1 })
    .lean()
    .exec();
  for (const item of items) await purgeShopDrawingItem(projectId, String(item._id));
  await withTx(async () => {
    await ProjectRabChangeRepo.deleteMany({ projectId: sub._id });
    await ProjectRabRepo.deleteMany({ projectId: sub._id });
    await ProjectRepo.deleteOne({ _id: sub._id });
  });
}
