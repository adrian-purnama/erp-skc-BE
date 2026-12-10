import type {
  BoqExcelPreviewOutDto,
  ImportBoqExcelInDto,
  ImportBoqExcelOutDto,
} from "../../dto/projectBoqExcel.dto";
import { ProjectRepo } from "../../models/project.model";
import { ProjectDocumentRepo } from "../../models/projectDocument.model";
import {
  buildBoqExcelTemplate,
  planBoqImport,
  readBoqExcel,
} from "./projectBoqExcel.planner";
import { rabLockState } from "./projectRabLock";
import { assertProjectExists, readProjectBlob } from "./projectShared";
import { projectShopDrawingService } from "./projectShopDrawing.service";

export class ProjectBoqExcelService {
  async template(
    projectId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    await assertProjectExists(projectId);
    const project = await ProjectRepo.model
      .findById(projectId)
      .select({ name: 1 })
      .lean()
      .exec();
    const name = project?.name?.trim() ?? "";
    const safe = name.replace(/[^\w .-]+/g, "").trim();
    return {
      buffer: await buildBoqExcelTemplate(name || undefined),
      filename: safe ? `BOQ ${safe}.xlsx` : "BOQ template.xlsx",
    };
  }

  /** Current BOQ Excel read and matched against live Shop Drawing items by kode. */
  async preview(projectId: string): Promise<BoqExcelPreviewOutDto> {
    await assertProjectExists(projectId);
    const doc = await ProjectDocumentRepo.model
      .findOne({
        projectId,
        kind: "bboq",
        isCurrent: true,
        isDeleted: { $ne: true },
      })
      .select({ _id: 1, version: 1, originalFilename: 1, gridFsId: 1 })
      .lean()
      .exec();
    if (!doc) {
      return { document: null, recognized: false, rows: [], errors: [] };
    }

    const read = await readBoqExcel(await readProjectBlob(doc.gridFsId));
    const items = await projectShopDrawingService.listByProject(projectId);
    // Locked RAB, no open change: items with a BOQ keep their qty (same rule
    // as editing the qty on the shop drawing list).
    const { locked, change } = await rabLockState(projectId);
    const qtyLocked = new Set(
      locked && !change
        ? items
            .filter((i) => i.versions.some((v) => v.hasBoq))
            .map((i) => i.id)
        : [],
    );
    return {
      document: {
        id: String(doc._id),
        version: doc.version,
        originalFilename: doc.originalFilename,
      },
      recognized: read.recognized,
      rows: planBoqImport(
        read.rows,
        items.map((i) => ({
          id: i.id,
          code: i.code,
          name: i.name,
          dimension: i.dimension,
          makeQty: i.makeQty,
        })),
        qtyLocked,
      ),
      errors: read.errors,
    };
  }

  /** Create new kodes and update changed ones, using the same rules as manual edits. */
  async importItems(
    projectId: string,
    input: ImportBoqExcelInDto,
    userId?: string,
  ): Promise<ImportBoqExcelOutDto> {
    const preview = await this.preview(projectId);
    if (!preview.document) throw new Error("Upload a BOQ Excel first");
    const wanted = new Set(input.codes);
    const picked = preview.rows.filter(
      (r) => wanted.has(r.code) && r.status !== "same",
    );
    if (picked.length === 0) throw new Error("Nothing to import");
    const blocked = picked.filter((r) => r.qtyBlocked).map((r) => r.code);
    if (blocked.length > 0) {
      throw new Error(
        `RAB is locked: open a RAB change before importing the qty of ${blocked.join(", ")}`,
      );
    }

    const items = await projectShopDrawingService.listByProject(projectId);
    const byId = new Map(items.map((i) => [i.id, i]));
    let created = 0;
    let updated = 0;
    for (const row of picked) {
      const current = row.itemId ? byId.get(row.itemId) : undefined;
      if (current) {
        await projectShopDrawingService.updateItem(projectId, current.id, {
          code: row.code,
          name: row.name,
          dimension: row.dimension,
          category: current.category,
          mockupApproveDate: current.mockupApproveDate,
          ...(row.qty !== null ? { makeQty: row.qty } : {}),
        });
        updated += 1;
      } else {
        await projectShopDrawingService.createItem(
          projectId,
          {
            code: row.code,
            name: row.name,
            dimension: row.dimension,
            category: null,
            mockupApproveDate: null,
            makeQty: row.qty,
          },
          userId,
        );
        created += 1;
      }
    }
    return { created, updated };
  }
}

export const projectBoqExcelService = new ProjectBoqExcelService();
