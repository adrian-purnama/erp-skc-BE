import { Types } from "mongoose";
import { withTx } from "../../core/audit/context";
import type {
  CreateProjectDto,
  CreateSubProjectDto,
  ProjectCombinedItemOutDto,
  ProjectCustomerContactDto,
  ProjectDetailOutDto,
  ProjectListItemOutDto,
  ProjectListRowOutDto,
  ProjectParentOutDto,
  ProjectSummaryOutDto,
  UpdateProjectDto,
} from "../../dto/project.dto";
import {
  ProjectRepo,
  type ProjectCloseReason,
  type ProjectKind,
  type ProjectLoseReason,
  type ProjectStatus,
} from "../../models/project.model";
import { escapeRegex } from "../../utils/shared";
import { allocateProjectNumber } from "./projectNumber";
import {
  assertSampleStatus,
  isActiveProjectStatus,
} from "./projectSub.planner";
import {
  combinedItemQtys,
  createSubProject,
  removeSubProject,
} from "./projectSub.service";
import { assertProjectExists } from "./projectShared";
import { summarizeProjects } from "./projectSummary.service";
import { getCustomerNames, getCustomerRef } from "../customer";
import { quotationPort } from "./project.ports";

function contactToRecord(
  contact: Map<string, string> | Record<string, string> | undefined | null,
): Record<string, string> {
  if (!contact) return {};
  if (contact instanceof Map) {
    return Object.fromEntries(contact.entries());
  }
  return { ...contact };
}

function toContactOut(raw: unknown): ProjectCustomerContactDto {
  const row = raw as {
    name?: string;
    gender?: string;
    contact?: Map<string, string> | Record<string, string>;
  };
  return {
    name: row.name ?? "",
    gender: (row.gender === "female" ? "female" : "male") as
      | "male"
      | "female",
    contact: contactToRecord(row.contact),
  };
}

type LeanProject = {
  _id: Types.ObjectId;
  name: string;
  description: string;
  customerId: Types.ObjectId;
  projectNumber: string;
  kind?: ProjectKind;
  parentProjectId?: Types.ObjectId | null;
  customerContact: unknown;
  status?: ProjectStatus;
  loseReason?: ProjectLoseReason | null;
  closeReason?: ProjectCloseReason | null;
  isActive?: boolean;
  productionReleasedAt?: Date | null;
  plannedStartDate?: string | null;
  plannedFinishDate?: string | null;
  createdAt?: Date;
};

/** Finishing a main project while sub-projects are active: the client must confirm. */
export class ActiveSubProjectsError extends Error {
  constructor(readonly subProjects: string[]) {
    super(`Samples or kerja tambah still active: ${subProjects.join(", ")}`);
    this.name = "ActiveSubProjectsError";
  }
}

/** A project is a win only through its won quotation, never by hand. */
async function assertHasWonQuotation(projectId: string): Promise<void> {
  if (!(await quotationPort().hasWonQuotation(projectId))) {
    throw new Error("Status Win is set by marking the project's quotation as won");
  }
}

function normalizeStatus(doc: LeanProject): {
  status: ProjectStatus;
  loseReason: ProjectLoseReason | null;
  closeReason: ProjectCloseReason | null;
} {
  const status = doc.status ?? "open";
  if (status === "lose") {
    return {
      status,
      loseReason: doc.loseReason ?? null,
      closeReason: null,
    };
  }
  if (status === "close") {
    return {
      status,
      loseReason: null,
      closeReason: doc.closeReason ?? null,
    };
  }
  return { status, loseReason: null, closeReason: null };
}

export class ProjectService {
  private async customerNameById(
    customerId: string,
  ): Promise<string | null> {
    return (await getCustomerRef(customerId))?.name ?? null;
  }

  private async assertCustomerExists(customerId: string): Promise<void> {
    if (!Types.ObjectId.isValid(customerId)) {
      throw new Error("Invalid customerId");
    }
    if (!(await getCustomerRef(customerId))) throw new Error("Customer not found");
  }

  private toListItem(
    doc: LeanProject,
    customerName: string | null,
    parent: ProjectParentOutDto | null,
  ): ProjectListItemOutDto {
    const statusFields = normalizeStatus(doc);
    return {
      id: String(doc._id),
      name: doc.name,
      description: doc.description ?? "",
      customerId: String(doc.customerId),
      customerName,
      projectNumber: doc.projectNumber,
      kind: doc.kind ?? "main",
      parent,
      status: statusFields.status,
      loseReason: statusFields.loseReason,
      closeReason: statusFields.closeReason,
      isActive: doc.isActive !== false,
      productionReleasedAt: doc.productionReleasedAt
        ? doc.productionReleasedAt.toISOString()
        : null,
      plannedStartDate: doc.plannedStartDate ?? null,
      plannedFinishDate: doc.plannedFinishDate ?? null,
    };
  }

  private toDetail(
    doc: LeanProject,
    customerName: string | null,
    parent: ProjectParentOutDto | null,
  ): ProjectDetailOutDto {
    return {
      ...this.toListItem(doc, customerName, parent),
      customerContact: toContactOut(doc.customerContact),
    };
  }

  /** Main projects; `withSubProjects` adds their samples and kerja tambah. */
  async list(
    { q, withSubProjects = false }: { q?: string | undefined; withSubProjects?: boolean } = {},
  ): Promise<ProjectListRowOutDto[]> {
    // `$nin`: projects from before sub-projects have no kind.
    const filter: Record<string, unknown> = withSubProjects
      ? {}
      : { kind: { $nin: ["sample", "extra"] } };
    if (q && q.trim()) {
      const rx = escapeRegex(q.trim());

      filter.$or = [
        { name: { $regex: rx, $options: "i" } },
        { projectNumber: { $regex: rx, $options: "i" } },
      ];
    }
    const docs = (await ProjectRepo.model
      .find(filter)
      .sort({ createdAt: -1 })
      .lean()
      .exec()) as LeanProject[];
    return this.toRows(docs);
  }

  /** Samples and kerja tambah of a main project, oldest first. */
  async subProjects(parentId: string): Promise<ProjectListRowOutDto[]> {
    await assertProjectExists(parentId);
    const docs = (await ProjectRepo.model
      .find({ parentProjectId: new Types.ObjectId(parentId) })
      .sort({ createdAt: 1 })
      .lean()
      .exec()) as LeanProject[];
    return this.toRows(docs);
  }

  /** Per item of a main project: qty on its kerja tambah and samples. */
  async combinedItems(id: string): Promise<ProjectCombinedItemOutDto[]> {
    await assertProjectExists(id);
    return combinedItemQtys(id);
  }

  async createSubProject(
    parentId: string,
    input: CreateSubProjectDto,
    userId: string,
  ): Promise<ProjectDetailOutDto> {
    const id = await createSubProject(parentId, input, userId);
    const detail = await this.getById(id);
    if (!detail) throw new Error("Sub-project created but not found");
    return detail;
  }

  /** The main project of each sub-project in `docs`, keyed by the main project's id. */
  private async parentsOf(
    docs: LeanProject[],
  ): Promise<Map<string, ProjectParentOutDto>> {
    const ids = docs.flatMap((d) => (d.parentProjectId ? [d.parentProjectId] : []));
    if (ids.length === 0) return new Map();
    const parents = await ProjectRepo.model
      .find({ _id: { $in: ids } })
      .select({ projectNumber: 1, name: 1 })
      .lean()
      .exec();
    return new Map(
      parents.map((p) => [
        String(p._id),
        { id: String(p._id), projectNumber: p.projectNumber, name: p.name },
      ]),
    );
  }

  private async toRows(docs: LeanProject[]): Promise<ProjectListRowOutDto[]> {
    const customerIds = [
      ...new Set(docs.map((d) => String(d.customerId))),
    ];
    const nameById = await getCustomerNames(customerIds);

    const [summaries, parents] = await Promise.all([
      summarizeProjects(docs.map((d) => String(d._id))),
      this.parentsOf(docs),
    ]);

    return docs.map((doc) => ({
      ...this.toListItem(
        doc,
        nameById.get(String(doc.customerId)) ?? null,
        parents.get(String(doc.parentProjectId)) ?? null,
      ),
      createdAt: doc.createdAt ? doc.createdAt.toISOString() : null,
      summary: summaries.get(String(doc._id))!,
    }));
  }

  /** Roll-up for one project (same numbers as the list row). */
  async summary(id: string): Promise<ProjectSummaryOutDto> {
    await assertProjectExists(id);
    const summaries = await summarizeProjects([id]);
    return summaries.get(id)!;
  }

  async getById(id: string): Promise<ProjectDetailOutDto | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const doc = (await ProjectRepo.model
      .findById(id)
      .lean()
      .exec()) as LeanProject | null;
    if (!doc) return null;
    const [customerName, parents] = await Promise.all([
      this.customerNameById(String(doc.customerId)),
      this.parentsOf([doc]),
    ]);
    return this.toDetail(
      doc,
      customerName,
      parents.get(String(doc.parentProjectId)) ?? null,
    );
  }

  async create(input: CreateProjectDto): Promise<ProjectDetailOutDto> {
    await this.assertCustomerExists(input.customerId);
    if (input.status === "win") {
      throw new Error("Status Win is set by marking the project's quotation as won");
    }

    const created = await withTx(async (session) => {
      const projectNumber = await allocateProjectNumber({ session });
      return ProjectRepo.create({
        name: input.name,
        description: input.description ?? "",
        customerId: new Types.ObjectId(input.customerId),
        projectNumber,
        customerContact: {
          name: input.customerContact.name,
          gender: input.customerContact.gender,
          contact: input.customerContact.contact,
        },
        status: input.status ?? "open",
        loseReason: input.loseReason ?? null,
        closeReason: input.closeReason ?? null,
        isActive: true,
        plannedStartDate: input.plannedStartDate ?? null,
        plannedFinishDate: input.plannedFinishDate ?? null,
      });
    });

    const detail = await this.getById(String(created._id));
    if (!detail) throw new Error("Project created but not found");
    return detail;
  }

  async update(
    id: string,
    patch: UpdateProjectDto,
  ): Promise<ProjectDetailOutDto> {
    const existing = await this.requireLean(id);
    const kind = existing.kind ?? "main";
    const isSample = kind === "sample";
    if (kind !== "main") {
      if (patch.customerId !== undefined || patch.customerContact !== undefined) {
        throw new Error("The customer comes from the main project: change it there");
      }
      if (isSample && patch.status !== undefined) assertSampleStatus(patch.status);
    } else {
      await this.assertNoActiveSubProjects(existing, patch);
    }

    if (patch.customerId !== undefined) {
      await this.assertCustomerExists(patch.customerId);
    }
    if (patch.status === "win") {
      if ((existing.status ?? "open") !== "win") await assertHasWonQuotation(id);
    }
    // A released sample is still `open`: it has no other working status.
    if (!isSample && (patch.status === "open" || patch.status === "lose")) {
      if (existing.productionReleasedAt) {
        throw new Error(
          "Project is released to production: status cannot go back to open or lose",
        );
      }
    }

    const customer = {
      ...(patch.customerId !== undefined
        ? { customerId: new Types.ObjectId(patch.customerId) }
        : {}),
      ...(patch.customerContact !== undefined
        ? { customerContact: patch.customerContact }
        : {}),
    };
    const fields = {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description }
        : {}),
      ...customer,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.loseReason !== undefined
        ? { loseReason: patch.loseReason }
        : {}),
      ...(patch.closeReason !== undefined
        ? { closeReason: patch.closeReason }
        : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(patch.plannedStartDate !== undefined
        ? {
            plannedStartDate: patch.plannedStartDate,
            plannedFinishDate: patch.plannedFinishDate ?? null,
          }
        : {}),
    };
    const updated = await withTx(async () => {
      // Sub-projects always carry the main project's customer.
      if (Object.keys(customer).length > 0) {
        const subs = await ProjectRepo.model
          .find({ parentProjectId: existing._id })
          .select({ _id: 1 })
          .lean()
          .exec();
        for (const s of subs) {
          await ProjectRepo.findByIdAndUpdate(String(s._id), { $set: customer });
        }
      }
      return ProjectRepo.findByIdAndUpdate(id, { $set: fields });
    });
    if (!updated) throw new Error("Project not found");

    const detail = await this.getById(id);
    if (!detail) throw new Error("Project updated but not found");
    return detail;
  }

  async remove(id: string): Promise<void> {
    const project = await this.requireLean(id);
    if (project.kind && project.kind !== "main") {
      return removeSubProject({ ...project, kind: project.kind });
    }
    if (await ProjectRepo.model.exists({ parentProjectId: project._id })) {
      throw new Error("This project has samples or kerja tambah: it cannot be deleted");
    }
    const deleted = await ProjectRepo.deleteOne({ _id: id });
    if (!deleted) throw new Error("Project not found");
  }

  private async requireLean(id: string): Promise<LeanProject> {
    if (!Types.ObjectId.isValid(id)) throw new Error("Invalid project id");
    const doc = (await ProjectRepo.model
      .findById(id)
      .lean()
      .exec()) as LeanProject | null;
    if (!doc) throw new Error("Project not found");
    return doc;
  }

  /** Completing, closing or losing a main project leaves its sub-projects running: confirm first. */
  private async assertNoActiveSubProjects(
    project: LeanProject,
    patch: UpdateProjectDto,
  ): Promise<void> {
    if (patch.status === undefined || patch.acknowledgeActiveSubProjects) return;
    if (
      isActiveProjectStatus(patch.status) ||
      !isActiveProjectStatus(project.status)
    ) {
      return;
    }
    const subs = await ProjectRepo.model
      .find({ parentProjectId: project._id, status: { $in: ["open", "win"] } })
      .sort({ createdAt: 1 })
      .select({ projectNumber: 1, name: 1 })
      .lean()
      .exec();
    if (subs.length > 0) {
      throw new ActiveSubProjectsError(
        subs.map((s) => `${s.projectNumber} ${s.name}`),
      );
    }
  }
}

export const projectService = new ProjectService();
