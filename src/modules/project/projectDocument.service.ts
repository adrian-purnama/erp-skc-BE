import { Types } from "mongoose";
import type {
  ProjectDocumentOutDto,
  ProjectDocumentPlanOutDto,
  ProjectDocumentsByKindOutDto,
  ProjectDocumentTaskOutDto,
  SaveProjectDocumentPlanDto,
} from "../../dto/projectDocument.dto";
import { ProjectRepo } from "../../models/project.model";
import {
  PROJECT_DOCUMENT_KINDS,
  ProjectDocumentRepo,
  type ProjectDocumentKind,
} from "../../models/projectDocument.model";
import {
  ProjectDocumentPlanRepo,
  type ProjectDocumentPlanInterface,
} from "../../models/projectDocumentPlan.model";
import { assertProjectDocumentFile } from "../../validation/projectDocument";
import { assertAssignableUser, getUserDisplayNames } from "../auth";
import { assertProjectExists } from "./projectShared";
import {
  sameAsVersionFor,
  VersionedProjectFileService,
  type VersionedFileDoc,
} from "./versionedProjectFile.service";

function toOut(
  doc: VersionedFileDoc,
  names: Map<string, string>,
  extras?: { linked?: boolean; sameAsVersion?: number | null },
): ProjectDocumentOutDto {
  const uploadedById = doc.uploadedBy ? String(doc.uploadedBy) : null;
  const deletedById = doc.deletedBy ? String(doc.deletedBy) : null;
  return {
    id: String(doc._id),
    kind: doc.kind as ProjectDocumentKind,
    version: doc.version,
    isCurrent: Boolean(doc.isCurrent) && doc.isDeleted !== true,
    isDeleted: doc.isDeleted === true,
    contentHash: doc.contentHash ?? null,
    sameAsVersion:
      extras?.sameAsVersion !== undefined ? extras.sameAsVersion : null,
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
  repo: ProjectDocumentRepo,
  scopeField: "kind",
  noun: "document",
  toOut,
  assertUpload: (_projectId, _kind, file) => assertProjectDocumentFile(file),
});

type LeanPlan = ProjectDocumentPlanInterface & { _id: Types.ObjectId };

const EMPTY_PLAN: ProjectDocumentPlanOutDto = {
  picUserId: null,
  picName: null,
  plannedStart: null,
  plannedFinish: null,
};

function planOut(plan: LeanPlan | undefined, names: Map<string, string>): ProjectDocumentPlanOutDto {
  if (!plan) return EMPTY_PLAN;
  const picUserId = plan.picUserId ? String(plan.picUserId) : null;
  return {
    picUserId,
    picName: picUserId ? (names.get(picUserId) ?? null) : null,
    plannedStart: plan.plannedStart ?? null,
    plannedFinish: plan.plannedFinish ?? null,
  };
}

/** First live upload per `projectId:kind` (ISO). */
async function realizedByKind(
  projectIds: Types.ObjectId[],
): Promise<Map<string, string>> {
  const rows = (await ProjectDocumentRepo.model
    .aggregate([
      { $match: { projectId: { $in: projectIds }, isDeleted: { $ne: true } } },
      { $group: { _id: { projectId: "$projectId", kind: "$kind" }, first: { $min: "$createdAt" } } },
    ])
    .exec()) as Array<{ _id: { projectId: Types.ObjectId; kind: string }; first: Date }>;
  return new Map(
    rows.map((r) => [`${String(r._id.projectId)}:${r._id.kind}`, r.first.toISOString()] as const),
  );
}

export class ProjectDocumentService {
  async listByProject(
    projectId: string,
  ): Promise<ProjectDocumentsByKindOutDto[]> {
    await assertProjectExists(projectId);
    const { docs, names } = await files.list(
      { projectId },
      { kind: 1, version: -1 },
    );

    const plans = (await ProjectDocumentPlanRepo.model
      .find({ projectId })
      .lean()
      .exec()) as LeanPlan[];
    const planBy = new Map(plans.map((p) => [p.kind, p] as const));
    const picNames = await getUserDisplayNames(
      plans.flatMap((p) => (p.picUserId ? [p.picUserId] : [])),
    );

    return PROJECT_DOCUMENT_KINDS.map((kind) => {
      const kindDocs = docs.filter((d) => d.kind === kind);
      const versions = kindDocs.map((d) =>
        toOut(d, names, { sameAsVersion: sameAsVersionFor(d, kindDocs) }),
      );
      const current =
        versions.find((v) => v.isCurrent && !v.isDeleted) ?? null;
      const live = versions
        .filter((v) => !v.isDeleted && v.uploadedAt)
        .map((v) => v.uploadedAt as string)
        .sort();
      return {
        kind,
        current,
        versions,
        plan: planOut(planBy.get(kind), picNames),
        realizedAt: live[0] ?? null,
      };
    });
  }

  /** Set or clear the plan of one document kind. All fields are optional. */
  async savePlan(
    projectId: string,
    kind: ProjectDocumentKind,
    dto: SaveProjectDocumentPlanDto,
  ): Promise<ProjectDocumentPlanOutDto> {
    await assertProjectExists(projectId);
    if (dto.picUserId) await assertAssignableUser(dto.picUserId, "PIC user");
    const fields = {
      picUserId: dto.picUserId ? new Types.ObjectId(dto.picUserId) : null,
      plannedStart: dto.plannedStart,
      plannedFinish: dto.plannedFinish,
    };
    const filter = { projectId: new Types.ObjectId(projectId), kind };
    const existing = await ProjectDocumentPlanRepo.model.findOne(filter).lean().exec();
    const saved = existing
      ? await ProjectDocumentPlanRepo.findOneAndUpdate(filter, { $set: fields })
      : await ProjectDocumentPlanRepo.create({ ...filter, ...fields });
    const names = await getUserDisplayNames(dto.picUserId ? [dto.picUserId] : []);
    return planOut(saved as unknown as LeanPlan, names);
  }

  /**
   * Document plans where `userId` is PIC, on open or won projects. Each carries
   * its realization (first live upload) so callers can tell done from open.
   */
  async tasksForPic(userId: string): Promise<ProjectDocumentTaskOutDto[]> {
    if (!Types.ObjectId.isValid(userId)) return [];
    const plans = (await ProjectDocumentPlanRepo.model
      .find({ picUserId: new Types.ObjectId(userId) })
      .lean()
      .exec()) as LeanPlan[];
    return this.toTasks(plans);
  }

  /** Every document plan that has a PIC, on open or won projects (team overview). */
  async assignedTasks(): Promise<ProjectDocumentTaskOutDto[]> {
    const plans = (await ProjectDocumentPlanRepo.model
      .find({ picUserId: { $ne: null } })
      .lean()
      .exec()) as LeanPlan[];
    return this.toTasks(plans);
  }

  private async toTasks(plans: LeanPlan[]): Promise<ProjectDocumentTaskOutDto[]> {
    if (plans.length === 0) return [];
    const projectIds = [...new Set(plans.map((p) => String(p.projectId)))].map(
      (id) => new Types.ObjectId(id),
    );
    const [projects, realized, names] = await Promise.all([
      ProjectRepo.model
        .find({ _id: { $in: projectIds }, isActive: { $ne: false }, status: { $in: ["open", "win"] } })
        .select({ projectNumber: 1, name: 1 })
        .lean()
        .exec(),
      realizedByKind(projectIds),
      getUserDisplayNames(plans.flatMap((p) => (p.picUserId ? [p.picUserId] : []))),
    ]);
    const projectBy = new Map(projects.map((p) => [String(p._id), p] as const));
    return plans.flatMap((plan) => {
      const projectId = String(plan.projectId);
      const project = projectBy.get(projectId);
      if (!project) return [];
      return [
        {
          ...planOut(plan, names),
          projectId,
          projectNumber: project.projectNumber,
          projectName: project.name,
          kind: plan.kind,
          realizedAt: realized.get(`${projectId}:${plan.kind}`) ?? null,
        },
      ];
    });
  }

  upload(
    projectId: string,
    kind: ProjectDocumentKind,
    file: Express.Multer.File,
    opts: { force?: boolean; uploadedByUserId?: string } = {},
  ): Promise<ProjectDocumentOutDto> {
    return files.upload(projectId, kind, file, opts);
  }

  setCurrent(projectId: string, docId: string): Promise<ProjectDocumentOutDto> {
    return files.setCurrent(projectId, docId);
  }

  rename(
    projectId: string,
    docId: string,
    originalFilename: string,
  ): Promise<ProjectDocumentOutDto> {
    return files.rename(projectId, docId, originalFilename);
  }

  async softDelete(
    projectId: string,
    docId: string,
    deletedByUserId?: string,
  ): Promise<ProjectDocumentOutDto> {
    await assertProjectExists(projectId);
    const deleted = await files.remove(projectId, docId, deletedByUserId);
    return files.present(deleted);
  }

  openDownload(projectId: string, docId: string) {
    return files.openDownload(projectId, docId);
  }
}

export const projectDocumentService = new ProjectDocumentService();
