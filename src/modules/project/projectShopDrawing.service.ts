import { extname } from "path";
import { Types } from "mongoose";
import { als } from "../../core/audit/context";
import type {
  ProjectShopDrawingFileOutDto,
  ProjectShopDrawingItemOutDto,
} from "../../dto/projectShopDrawing.dto";
import { ProjectRepo } from "../../models/project.model";
import { ProjectProductionFileRepo } from "../../models/projectProductionFile.model";
import { ProjectShopDrawingBoqRepo } from "../../models/projectShopDrawingBoq.model";
import { ProjectShopDrawingDocumentRepo } from "../../models/projectShopDrawingDocument.model";
import {
  ProjectShopDrawingItemRepo,
  type ShopDrawingFilePlanInterface,
  type ShopDrawingMakeType,
} from "../../models/projectShopDrawingItem.model";
import { getUserDisplayNames } from "../auth";
import {
  assertShopDrawingFile,
  type ShopDrawingItemInDto,
} from "../../validation/projectShopDrawing";
import { projectRabChangeService } from "./projectRabChange.service";
import { rabLockState } from "./projectRabLock";
import { purgeShopDrawingItem } from "./projectShopDrawingPurge";
import { assertProjectExists, shopDrawingItemLabel } from "./projectShared";
import { loadShopDrawingSpecs } from "./projectShopDrawingSpec";
import { filePlanOut, planPicIds, realizedByItemFile } from "./projectShopDrawingPlan";
import {
  sameAsVersionFor,
  VersionedProjectFileService,
  type VersionedFileDoc,
  type VersionedFileExtras,
} from "./versionedProjectFile.service";
import { formatDecimal } from "../../utils/decimal";
import { productionPort } from "./project.ports";

/** Locked RAB with no open change — version switch needs a change first. */
async function assertCanSwitchShopDrawingCurrent(
  projectId: string,
): Promise<void> {
  const { locked, change } = await rabLockState(projectId);
  if (locked && !change) {
    throw new Error(
      "RAB is locked: open a change before switching the current shop drawing version",
    );
  }
}

/**
 * While the RAB is locked, a file that feeds (or fed) the locked numbers must
 * not disappear outside a commit: the current version, any file with a BOQ
 * (live or in the open change), and anything that was current when the
 * change was opened (Discard restores it).
 */
async function assertFilesDeletableWhileLocked(
  projectId: string,
  fileIds: string[],
): Promise<void> {
  if (fileIds.length === 0) return;
  const { locked, change } = await rabLockState(projectId);
  if (!locked) return;

  const protectedIds = new Set<string>();
  const [current, liveBoqs] = await Promise.all([
    ProjectShopDrawingDocumentRepo.model
      .find({
        projectId,
        _id: { $in: fileIds },
        isCurrent: true,
        isDeleted: { $ne: true },
      })
      .select({ _id: 1 })
      .lean()
      .exec(),
    ProjectShopDrawingBoqRepo.model
      .find({ projectId, shopDrawingFileId: { $in: fileIds } })
      .select({ shopDrawingFileId: 1 })
      .lean()
      .exec(),
  ]);
  for (const f of current) protectedIds.add(String(f._id));
  for (const b of liveBoqs) protectedIds.add(String(b.shopDrawingFileId));
  for (const b of change?.boqs ?? []) protectedIds.add(String(b.shopDrawingFileId));
  for (const c of change?.baselineCurrentFiles ?? []) {
    protectedIds.add(String(c.shopDrawingFileId));
  }

  if (fileIds.some((id) => protectedIds.has(id))) {
    throw new Error(
      change
        ? "RAB is locked: this file is (or was) the current version or has a BOQ. Switch the version / remove its BOQ in this change and commit before deleting it"
        : "RAB is locked: this file is the current version or has a BOQ. Open a change, switch the version / remove its BOQ, and commit before deleting it",
    );
  }
}

/** File ids that have a BOQ, as seen by the open change when there is one. */
async function boqFileIdsFor(
  projectId: string,
  fileIds: Types.ObjectId[],
): Promise<Set<string>> {
  const { change } = await rabLockState(projectId);
  if (change) {
    return new Set(change.boqs.map((b) => String(b.shopDrawingFileId)));
  }
  if (fileIds.length === 0) return new Set();
  const boqs = await ProjectShopDrawingBoqRepo.model
    .find({ projectId, shopDrawingFileId: { $in: fileIds } })
    .select({ shopDrawingFileId: 1 })
    .lean()
    .exec();
  return new Set(boqs.map((b) => String(b.shopDrawingFileId)));
}

async function isRabLockedWithoutChange(projectId: string): Promise<boolean> {
  const { locked, change } = await rabLockState(projectId);
  return locked && !change;
}

export function shopDrawingOriginalFilename(
  version: number,
  itemName: string,
  sourceFilename: string,
): string {
  return `V${version}-${itemName}${extname(sourceFilename)}`;
}

type LeanItem = {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  code?: string;
  name: string;
  dimension?: string;
  category?: string | null;
  mockupApproveDate?: string | null;
  makeType?: ShopDrawingMakeType;
  makeQty?: string | null;
  drawingPlan?: ShopDrawingFilePlanInterface | null;
  productionPlan?: ShopDrawingFilePlanInterface | null;
  isDeleted?: boolean;
  deletedAt?: Date | null;
  deletedBy?: Types.ObjectId | null;
  createdBy?: Types.ObjectId | null;
};

async function assertLiveItem(
  projectId: string,
  itemId: string,
): Promise<LeanItem> {
  if (!Types.ObjectId.isValid(itemId)) throw new Error("Invalid item id");
  const item = (await ProjectShopDrawingItemRepo.model
    .findOne({ _id: itemId, projectId })
    .lean()
    .exec()) as LeanItem | null;
  if (!item) throw new Error("Item not found");
  if (item.isDeleted) throw new Error("Item deleted");
  return item;
}

type ItemMetaOut = Pick<
  ProjectShopDrawingItemOutDto,
  | "id"
  | "code"
  | "name"
  | "label"
  | "descriptions"
  | "dimension"
  | "category"
  | "mockupApproveDate"
  | "makeType"
  | "makeQty"
>;

function toItemMeta(
  item: LeanItem,
  descriptions: string[] = [],
  qty?: string | null,
): ItemMetaOut {
  return {
    id: String(item._id),
    code: item.code ?? "",
    name: item.name,
    label: shopDrawingItemLabel(item),
    descriptions,
    dimension: item.dimension ?? "",
    category: item.category ?? null,
    mockupApproveDate: item.mockupApproveDate?.trim()
      ? item.mockupApproveDate.trim()
      : null,
    makeType: item.makeType ?? "inhouse",
    makeQty: qty !== undefined ? qty : (item.makeQty ?? null),
  };
}

/**
 * Each item's qty as the user should see it: the open change's value when it
 * holds a BOQ of the item (it reaches the item on commit), else the item's,
 * else (items made before qty moved to the item) its current BOQ's.
 */
async function itemQtys(
  projectId: string,
  items: LeanItem[],
  currentFileIds: Types.ObjectId[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>(
    items.map((i) => [String(i._id), i.makeQty ?? null]),
  );
  const missing = items.filter((i) => !i.makeQty).map((i) => String(i._id));
  if (missing.length > 0 && currentFileIds.length > 0) {
    const boqs = await ProjectShopDrawingBoqRepo.model
      .find({ projectId, shopDrawingFileId: { $in: currentFileIds } })
      .select({ shopDrawingItemId: 1, makeQty: 1 })
      .lean()
      .exec();
    for (const b of boqs) {
      const id = String(b.shopDrawingItemId);
      if (missing.includes(id) && b.makeQty) out.set(id, b.makeQty);
    }
  }
  const { change } = await rabLockState(projectId);
  const current = new Set(currentFileIds.map(String));
  // Several versions of an item in the change: its current one wins.
  const snaps = [...(change?.boqs ?? [])].sort(
    (a, b) =>
      Number(current.has(String(a.shopDrawingFileId))) -
      Number(current.has(String(b.shopDrawingFileId))),
  );
  for (const snap of snaps) {
    const id = String(snap.shopDrawingItemId);
    if (out.has(id)) out.set(id, snap.makeQty);
  }
  return out;
}

/**
 * Apply a new qty to an in-house / subcon item. Its BOQs carry the same qty
 * (the RAB counts BOQ × qty), so while the RAB is locked the change goes
 * through the open RAB change and reaches the item on commit.
 * Returns true when the item document itself should take the qty now.
 */
async function applyBoqItemQty(
  projectId: string,
  itemId: string,
  makeQty: string | null,
): Promise<boolean> {
  const hasBoq = Boolean(
    await ProjectShopDrawingBoqRepo.model
      .findOne({ projectId, shopDrawingItemId: itemId })
      .select({ _id: 1 })
      .lean()
      .exec(),
  );
  const { locked, change } = await rabLockState(projectId);
  const inChange = Boolean(
    change?.boqs.some((b) => String(b.shopDrawingItemId) === itemId),
  );
  if (makeQty === null && (hasBoq || inChange)) {
    throw new Error("This item has a BOQ: its quantity cannot be empty");
  }
  if (!locked) {
    if (hasBoq && makeQty !== null) {
      await ProjectShopDrawingBoqRepo.model
        .updateMany({ projectId, shopDrawingItemId: itemId }, { $set: { makeQty } })
        .exec();
    }
    return true;
  }
  if (change) {
    if (makeQty !== null && inChange) {
      await projectRabChangeService.setItemQtyInDraft(projectId, itemId, makeQty);
      return false;
    }
    return true;
  }
  if (hasBoq) {
    throw new Error("RAB is locked: open a change before changing the quantity");
  }
  return true;
}

/** An outsource item's qty may not drop below what its labour lines' SPKs hold. */
async function assertMakeQtyKeepsSpks(itemId: string, makeQty: string | null): Promise<void> {
  const held = await productionPort().heldQtyOnItem(new Types.ObjectId(itemId));
  if (held.lte(0)) return;
  if (makeQty === null || held.gt(makeQty)) {
    throw new Error(
      `Qty cannot go below the ${formatDecimal(held)} this item's SPKs already hold`,
    );
  }
}

/** SPKs are typed by the item, so the type is fixed while live ones exist. */
async function assertMakeTypeChangeable(itemId: string): Promise<void> {
  const live = await productionPort().countLiveOrdersForShopDrawingItem(itemId);
  if (live > 0) {
    throw new Error(
      "This item already has SPKs: cancel or delete them before changing who makes it",
    );
  }
}

/** Kode is the item's identity within a project. */
async function assertCodeFree(
  projectId: string,
  code: string,
  exceptItemId?: string,
): Promise<void> {
  const dup = await ProjectShopDrawingItemRepo.model
    .findOne({
      projectId,
      code,
      isDeleted: false,
      ...(exceptItemId ? { _id: { $ne: exceptItemId } } : {}),
    })
    .select({ _id: 1 })
    .lean()
    .exec();
  if (dup) throw new Error(`Kode ${code} is already used by another item`);
}

function toFileOut(
  doc: VersionedFileDoc,
  names: Map<string, string>,
  extras?: VersionedFileExtras,
): ProjectShopDrawingFileOutDto {
  const uploadedById = doc.uploadedBy ? String(doc.uploadedBy) : null;
  const deletedById = doc.deletedBy ? String(doc.deletedBy) : null;
  return {
    id: String(doc._id),
    itemId: String(doc.itemId),
    version: doc.version,
    isCurrent: Boolean(doc.isCurrent) && doc.isDeleted !== true,
    isDeleted: doc.isDeleted === true,
    contentHash: doc.contentHash ?? null,
    sameAsVersion:
      extras?.sameAsVersion !== undefined ? extras.sameAsVersion : null,
    hasBoq: extras?.hasBoq === true,
    originalFilename: doc.originalFilename,
    contentType: doc.contentType,
    sizeBytes: doc.sizeBytes,
    uploadedAt: doc.createdAt ? doc.createdAt.toISOString() : null,
    uploadedByName: uploadedById ? (names.get(uploadedById) ?? null) : null,
    deletedAt: doc.deletedAt ? doc.deletedAt.toISOString() : null,
    deletedByName: deletedById ? (names.get(deletedById) ?? null) : null,
    ...(extras?.linked ? { linked: true } : {}),
  };
}

const files = new VersionedProjectFileService({
  repo: ProjectShopDrawingDocumentRepo,
  scopeField: "itemId",
  noun: "file",
  toOut: toFileOut,
  assertUpload: async (projectId, itemId, file) => {
    await assertLiveItem(projectId, itemId);
    assertShopDrawingFile(file);
  },
  assertScopeLive: assertLiveItem,
  hardDelete: {
    // Hard delete also removes the revision's BOQ.
    beforeDelete: async (projectId, fileId) => {
      const boq = await ProjectShopDrawingBoqRepo.model
        .findOne({ shopDrawingFileId: fileId, projectId })
        .select({ _id: 1 })
        .lean()
        .exec();
      if (boq) await ProjectShopDrawingBoqRepo.deleteOne({ _id: boq._id });
    },
  },
});

/** File Produksi: same versioning as SD files, but no BOQ and no RAB lock. */
const productionFiles = new VersionedProjectFileService({
  repo: ProjectProductionFileRepo,
  scopeField: "itemId",
  noun: "file",
  toOut: toFileOut,
  assertUpload: async (projectId, itemId, file) => {
    await assertLiveItem(projectId, itemId);
    assertShopDrawingFile(file);
  },
  assertScopeLive: assertLiveItem,
  hardDelete: { beforeDelete: async () => {} },
});

/** After release, production must always have a current File Produksi. */
async function assertProductionFileDeletable(
  projectId: string,
  fileId: string,
): Promise<void> {
  const project = await ProjectRepo.model
    .findById(projectId)
    .select({ productionReleasedAt: 1 })
    .lean()
    .exec();
  if (!project?.productionReleasedAt) return;
  const file = await ProjectProductionFileRepo.model
    .findOne({ _id: fileId, projectId })
    .select({ isCurrent: 1 })
    .lean()
    .exec();
  if (file?.isCurrent) {
    throw new Error(
      "Project is released to production: upload or select another version before deleting the current File Produksi",
    );
  }
}

export class ProjectShopDrawingService {
  async listByProject(projectId: string): Promise<ProjectShopDrawingItemOutDto[]> {
    await assertProjectExists(projectId);

    const items = (await ProjectShopDrawingItemRepo.model
      .find({ projectId, isDeleted: false })
      .sort({ code: 1, name: 1 })
      .lean()
      .exec()) as LeanItem[];

    const { docs, names } = await files.list(
      { projectId, isDeleted: { $ne: true } },
      { version: -1 },
    );

    const boqFileIds = await boqFileIdsFor(
      projectId,
      docs.map((f) => f._id),
    );

    const production = await productionFiles.list(
      { projectId, isDeleted: { $ne: true } },
      { version: -1 },
    );
    const { change } = await rabLockState(projectId);
    const [specs, realized, picNames] = await Promise.all([
      loadShopDrawingSpecs(items.map((i) => i._id)),
      realizedByItemFile({ projectId: new Types.ObjectId(projectId) }),
      getUserDisplayNames(planPicIds(items)),
    ]);
    const removedInChange = new Set(
      (change?.removedItemIds ?? []).map(String),
    );
    const qtyByItem = await itemQtys(
      projectId,
      items,
      docs.filter((d) => d.isCurrent).map((d) => d._id),
    );

    return items.map((item) => {
      const itemId = String(item._id);
      const itemProduction = production.docs.filter(
        (d) => String(d.itemId) === itemId,
      );
      const productionVersions = itemProduction.map((d) =>
        toFileOut(d, production.names, {
          sameAsVersion: sameAsVersionFor(d, itemProduction),
        }),
      );
      const productionCurrent =
        productionVersions.find((v) => v.isCurrent && !v.isDeleted) ?? null;
      const itemDocs = docs.filter((d) => String(d.itemId) === itemId);
      const versions = itemDocs.map((d) =>
        toFileOut(d, names, {
          sameAsVersion: sameAsVersionFor(d, itemDocs),
          hasBoq: boqFileIds.has(String(d._id)),
        }),
      );
      const current =
        versions.find((v) => v.isCurrent && !v.isDeleted) ?? null;
      return {
        ...toItemMeta(item, specs.get(itemId) ?? [], qtyByItem.get(itemId) ?? null),
        current,
        versions,
        productionCurrent,
        productionVersions,
        drawingPlan: filePlanOut(
          item.drawingPlan,
          picNames,
          realized.get(`${itemId}:drawing`) ?? null,
        ),
        productionPlan: filePlanOut(
          item.productionPlan,
          picNames,
          realized.get(`${itemId}:production`) ?? null,
        ),
        removedInChange: removedInChange.has(itemId),
      };
    });
  }

  async createItem(
    projectId: string,
    input: ShopDrawingItemInDto,
    createdByUserId?: string,
  ): Promise<ProjectShopDrawingItemOutDto> {
    await assertProjectExists(projectId);
    const actorId =
      createdByUserId || als.getStore()?.userId || undefined;
    await assertCodeFree(projectId, input.code);

    const created = (await ProjectShopDrawingItemRepo.create({
      projectId: new Types.ObjectId(projectId),
      code: input.code,
      name: input.name,
      dimension: input.dimension,
      category: input.category,
      mockupApproveDate: input.mockupApproveDate,
      makeType: input.makeType ?? "inhouse",
      makeQty: input.makeQty ?? null,
      createdBy: actorId ? new Types.ObjectId(actorId) : undefined,
      isDeleted: false,
      deletedAt: null,
      deletedBy: null,
    })) as unknown as LeanItem;

    return {
      ...toItemMeta(created),
      current: null,
      versions: [],
      productionCurrent: null,
      productionVersions: [],
      drawingPlan: filePlanOut(null, new Map(), null),
      productionPlan: filePlanOut(null, new Map(), null),
      removedInChange: false,
    };
  }

  /** Edit kode, name, ukuran, category and make type; file names follow the label. */
  async updateItem(
    projectId: string,
    itemId: string,
    input: ShopDrawingItemInDto,
  ): Promise<ProjectShopDrawingItemOutDto> {
    await assertProjectExists(projectId);
    const existing = await assertLiveItem(projectId, itemId);
    await assertCodeFree(projectId, input.code, itemId);
    const makeTypeChanged =
      input.makeType !== undefined &&
      input.makeType !== (existing.makeType ?? "inhouse");
    if (makeTypeChanged) await assertMakeTypeChangeable(itemId);
    const nextType = input.makeType ?? existing.makeType ?? "inhouse";
    let writeQty = false;
    if (input.makeQty !== undefined) {
      const shownQty =
        (
          await itemQtys(
            projectId,
            [existing],
            (
              await ProjectShopDrawingDocumentRepo.model
                .find({ projectId, itemId, isCurrent: true, isDeleted: { $ne: true } })
                .select({ _id: 1 })
                .lean()
                .exec()
            ).map((d) => d._id),
          )
        ).get(itemId) ?? null;
      if (input.makeQty !== shownQty) {
        if (nextType === "outsource") {
          await assertMakeQtyKeepsSpks(itemId, input.makeQty);
          writeQty = true;
        } else {
          writeQty = await applyBoqItemQty(projectId, itemId, input.makeQty);
        }
      }
    }

    const updated = await ProjectShopDrawingItemRepo.findByIdAndUpdate(itemId, {
      $set: {
        code: input.code,
        name: input.name,
        dimension: input.dimension,
        category: input.category,
        mockupApproveDate: input.mockupApproveDate,
        ...(makeTypeChanged ? { makeType: input.makeType } : {}),
        ...(writeQty ? { makeQty: input.makeQty } : {}),
      },
    });
    if (!updated) throw new Error("Item not found");

    const label = shopDrawingItemLabel(input);
    if (shopDrawingItemLabel(existing) !== label) {
      const docs = (await ProjectShopDrawingDocumentRepo.model
        .find({ projectId, itemId })
        .select({ _id: 1, version: 1, originalFilename: 1 })
        .lean()
        .exec()) as Array<{
        _id: Types.ObjectId;
        version: number;
        originalFilename: string;
      }>;
      for (const doc of docs) {
        await files.rename(
          projectId,
          String(doc._id),
          shopDrawingOriginalFilename(doc.version, label, doc.originalFilename),
        );
      }
    }

    const list = await this.listByProject(projectId);
    const row = list.find((i) => i.id === itemId);
    if (!row) throw new Error("Item not found");
    return row;
  }

  /**
   * RAB not locked: delete now. RAB locked: the item is removed inside the open
   * change and deleted on commit (discard keeps it).
   */
  async hardDeleteItem(
    projectId: string,
    itemId: string,
  ): Promise<{ removedInChange: boolean }> {
    await assertProjectExists(projectId);
    await assertLiveItem(projectId, itemId);

    const { locked, change } = await rabLockState(projectId);
    if (locked) {
      if (!change) {
        throw new Error(
          "RAB is locked: open a RAB change to remove this item",
        );
      }
      await projectRabChangeService.markItemRemovedInDraft(projectId, itemId);
      return { removedInChange: true };
    }

    await purgeShopDrawingItem(projectId, itemId);
    return { removedInChange: false };
  }

  /** Undo "remove" on an item inside the open RAB change. */
  async restoreItem(projectId: string, itemId: string): Promise<void> {
    await assertProjectExists(projectId);
    await assertLiveItem(projectId, itemId);
    await projectRabChangeService.restoreItemInDraft(projectId, itemId);
  }

  async upload(
    projectId: string,
    itemId: string,
    file: Express.Multer.File,
    opts: { force?: boolean; uploadedByUserId?: string } = {},
  ): Promise<ProjectShopDrawingFileOutDto> {
    const item = await assertLiveItem(projectId, itemId);
    // When RAB is locked with no change, keep the current version; upload only
    // stores the new file until the user opens a change and switches.
    const makeCurrent = !(await isRabLockedWithoutChange(projectId));
    const out = await files.upload(projectId, itemId, file, {
      ...opts,
      makeCurrent,
    });
    return files.rename(
      projectId,
      out.id,
      shopDrawingOriginalFilename(
        out.version,
        shopDrawingItemLabel(item),
        file.originalname,
      ),
    );
  }

  async setCurrent(
    projectId: string,
    fileId: string,
  ): Promise<ProjectShopDrawingFileOutDto> {
    await assertCanSwitchShopDrawingCurrent(projectId);
    return files.setCurrent(projectId, fileId);
  }

  async hardDeleteFile(projectId: string, fileId: string): Promise<void> {
    await assertProjectExists(projectId);
    if (!Types.ObjectId.isValid(fileId)) throw new Error("Invalid file id");
    await assertFilesDeletableWhileLocked(projectId, [fileId]);
    await files.remove(projectId, fileId);
  }

  openDownload(projectId: string, fileId: string) {
    return files.openDownload(projectId, fileId);
  }

  async uploadProductionFile(
    projectId: string,
    itemId: string,
    file: Express.Multer.File,
    opts: { force?: boolean; uploadedByUserId?: string } = {},
  ): Promise<ProjectShopDrawingFileOutDto> {
    await assertLiveItem(projectId, itemId);
    return productionFiles.upload(projectId, itemId, file, opts);
  }

  setCurrentProductionFile(
    projectId: string,
    fileId: string,
  ): Promise<ProjectShopDrawingFileOutDto> {
    return productionFiles.setCurrent(projectId, fileId);
  }

  async deleteProductionFile(projectId: string, fileId: string): Promise<void> {
    await assertProjectExists(projectId);
    if (!Types.ObjectId.isValid(fileId)) throw new Error("Invalid file id");
    await assertProductionFileDeletable(projectId, fileId);
    await productionFiles.remove(projectId, fileId);
  }

  openProductionDownload(projectId: string, fileId: string) {
    return productionFiles.openDownload(projectId, fileId);
  }
}

export const projectShopDrawingService = new ProjectShopDrawingService();
