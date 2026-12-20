import { Types } from "mongoose";
import {
  deleteFileIfExists,
  findFile,
  readFileBuffer,
  uploadFile,
} from "../../core/gridfs";
import { withTx } from "../../core/audit/context";
import { env } from "../../core/env";
import type {
  PatchProjectQuotationLineInDto,
  ProjectQuotationOutDto,
  ProjectQuotationOverviewOutDto,
  ProjectQuotationSummaryOutDto,
  PublicQuotationDocOutDto,
  PublicQuotationOutDto,
  UpdateProjectQuotationInDto,
} from "../../dto/projectQuotation.dto";
import {
  ProjectQuotationRepo,
  type ProjectQuotationContactSnapshot,
  type ProjectQuotationInterface,
  type ProjectQuotationLine,
} from "../../models/projectQuotation.model";
import { type ProjectRabInterface } from "../../models/projectRab.model";
import {
  fileVersionsById,
  filterCountedBoqs,
  findOpenRabChange,
  getProjectRab,
  getProjectRef,
  getShopDrawingItemRefs,
  hasLiveKerjaTambah,
  latestRabRevision,
  listLiveShopDrawingItems,
  listShopDrawingBoqs,
  liveCurrentFiles,
  loadRabUomPlan,
  loadShopDrawingSpecs,
  markProjectWon,
  type ProjectRefDto,
  rabCostFactor,
  rabMoney,
  sumLineTotals,
} from "../project";
import { logger } from "../../core/logger";
import { getUserRef, userEmailsById, type UserRefLite } from "../auth";
import { addJakartaDays, jakartaYmdString } from "../../utils/time";
import { appConfigService } from "../appConfig";
import { parseQtyDecimal } from "../../utils/decimal";
import type { DocumentLogo } from "../../utils/document/logo";
import { toRoman } from "../../utils/document/text";
import {
  isVerifyTokenShape,
  newVerifyToken,
  verifyState,
} from "./quotation.access";
import {
  DEFAULT_QUOTATION_CHARGES,
  buildQuotationSections,
  buildSeedLines,
  computeTotals,
  kerjaTambahSubject,
  mainQuotationLines,
  quotationCharges,
  quotationRabRisk,
  lineTotal,
  quotationNumber,
  repriceLines,
  sellPriceFromCost,
  type PlannerLine,
  type SeedItem,
} from "./quotation.planner";
import { getCustomerRef } from "../customer";
import { getTermOfPayment } from "../termOfPayment";

const LOGO_BUCKET = "quotation";
const PUBLIC_BUCKET = "public";
const logSource = "modules/quotation/quotation.service.ts";

/** Client-page failures carry the HTTP status the controller should send. */
export class QuotationAccessError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 404 | 410 | 429,
  ) {
    super(message);
  }
}

/** Issuing needs a full name for the "Hormat kami" signature. */
export class QuotationFullNameRequiredError extends Error {
  constructor() {
    super(
      "Full name is required to issue. You can change it in your profile (top right).",
    );
  }
}

/**
 * Winning / re-issuing a quotation priced on an old RAB revision, or one that
 * loses money at today's RAB cost, needs an explicit OK (`acknowledgeRisk`).
 */
export class QuotationRabRiskError extends Error {
  constructor(readonly reasons: string[]) {
    super(`${reasons.join(" ")} Confirm to continue.`);
  }
}

/** New drafts start valid for this many days (editable before issuing). */
const DEFAULT_VALID_DAYS = 30;

const SAMPLE_NOT_QUOTED = "Samples have no quotation";

function wonLockedMessage(won: { revision: number }): string {
  return `Quotation R${won.revision} is won: quotations for this project are locked. Quote extra work as a new kerja tambah`;
}

function verifyUrlFor(token: string): string {
  return `${env.frontendUrl.replace(/\/$/, "")}/q/${token}`;
}

type LeanQuotation = ProjectQuotationInterface & { _id: Types.ObjectId };
type LeanRab = ProjectRabInterface & { _id: Types.ObjectId };
type LeanProject = ProjectRefDto;

/** Shop drawing item metadata shown on a quotation line. */
type LineItemMeta = {
  category: string | null;
  code: string;
  descriptions: string[];
  dimension: string;
};

const NO_ITEM_META: LineItemMeta = {
  category: null,
  code: "",
  descriptions: [],
  dimension: "",
};

type Snapshots = Pick<
  ProjectQuotationInterface,
  "company" | "customer" | "contact"
>;

function contactRecord(
  raw: Map<string, string> | Record<string, string> | undefined | null,
): Record<string, string> {
  if (!raw) return {};
  if (raw instanceof Map) return Object.fromEntries(raw.entries());
  return { ...raw };
}

/** Issued before logo capture: logoSourceId was never written (null means "no logo then"). */
function isLegacyIssued(doc: LeanQuotation): boolean {
  return doc.status !== "draft" && doc.company.logoSourceId === undefined;
}

function toPlannerLine(line: ProjectQuotationLine): PlannerLine {
  return {
    key: line.key,
    kind: line.kind,
    ...(line.shopDrawingItemId
      ? { shopDrawingItemId: String(line.shopDrawingItemId) }
      : {}),
    ...(line.shopDrawingFileId
      ? { shopDrawingFileId: String(line.shopDrawingFileId) }
      : {}),
    description: line.description,
    qty: line.qty,
    uom: line.uom,
    costUnitPrice: line.costUnitPrice,
    unitPrice: line.unitPrice,
    priceOverridden: line.priceOverridden === true,
    // Lines saved before hand-priced quotations were always RAB-costed.
    costKnown: line.costKnown !== false,
  };
}

function fromPlannerLine(line: PlannerLine): ProjectQuotationLine {
  return {
    key: line.key,
    kind: line.kind,
    ...(line.shopDrawingItemId
      ? { shopDrawingItemId: new Types.ObjectId(line.shopDrawingItemId) }
      : {}),
    ...(line.shopDrawingFileId
      ? { shopDrawingFileId: new Types.ObjectId(line.shopDrawingFileId) }
      : {}),
    description: line.description,
    qty: line.qty,
    uom: line.uom,
    costUnitPrice: line.costUnitPrice,
    unitPrice: line.unitPrice,
    priceOverridden: line.priceOverridden,
    costKnown: line.costKnown,
  };
}

export class QuotationService {
  async overview(projectId: string): Promise<ProjectQuotationOverviewOutDto> {
    const project = await this.requireProject(projectId);
    const gate = await this.rabGate(projectId);
    const docs = (await ProjectQuotationRepo.model
      .find({ projectId: new Types.ObjectId(projectId) })
      .sort({ revision: -1 })
      .lean()
      .exec()) as LeanQuotation[];

    const names = await this.userNames(docs);
    const hasDraft = docs.some((d) => d.status === "draft");
    const won = docs.find((d) => d.status === "won");
    return {
      projectId,
      rabStatus: gate.rabStatus,
      rabChangeDraftOpen: gate.changeDraftOpen,
      currentRabRevision: gate.revision,
      createBlockedReason:
        project.kind === "sample"
          ? SAMPLE_NOT_QUOTED
          : won
            ? wonLockedMessage(won)
            : hasDraft
              ? "A draft revision is already open"
              : gate.blockedReason,
      revisions: docs.map((d) => this.toSummary(d, names)),
    };
  }

  async getById(id: string): Promise<ProjectQuotationOutDto | null> {
    const doc = await this.findById(id);
    if (!doc) return null;
    return this.toOut(await this.ensureVerifyToken(doc));
  }

  /**
   * Every issued (or superseded) quotation has a client link, including ones
   * issued before links existed. The access code is still created on demand.
   */
  private async ensureVerifyToken(doc: LeanQuotation): Promise<LeanQuotation> {
    if (doc.status === "draft" || doc.verifyToken) return doc;
    const updated = (await ProjectQuotationRepo.findOneAndUpdate(
      { _id: doc._id, verifyToken: { $exists: false } },
      { $set: { verifyToken: newVerifyToken() } },
    )) as LeanQuotation | null;
    return updated ?? ((await this.findById(String(doc._id))) as LeanQuotation);
  }

  /**
   * Open a new draft revision: one line per item with a qty. Costed from the
   * locked RAB when there is one; before that, prices are typed by hand.
   */
  async createDraft(
    projectId: string,
    userId: string,
  ): Promise<ProjectQuotationOutDto> {
    const project = await this.requireProject(projectId);
    if (!Types.ObjectId.isValid(userId)) throw new Error("Invalid user id");
    const gate = await this.rabGate(projectId);
    if (gate.blockedReason) throw new Error(gate.blockedReason);
    if (project.kind === "sample") throw new Error(SAMPLE_NOT_QUOTED);

    await this.assertNotWon(projectId);
    const projectOid = new Types.ObjectId(projectId);
    const existingDraft = await ProjectQuotationRepo.model
      .findOne({ projectId: projectOid, status: "draft" })
      .lean()
      .exec();
    if (existingDraft) {
      throw new Error("A draft revision is already open");
    }

    const latest = (await ProjectQuotationRepo.model
      .findOne({ projectId: projectOid })
      .sort({ revision: -1 })
      .lean()
      .exec()) as LeanQuotation | null;
    const base = latest?.status === "issued" ? latest : null;
    const revision = (latest?.revision ?? 0) + 1;
    const main = await this.mainContract(project);

    const markupPercent = base?.markupPercent ?? "0";
    const lines = await this.seedLines(
      projectId,
      gate.rab,
      markupPercent,
      base?.lines.map(toPlannerLine) ??
        (main
          ? mainQuotationLines(
              await listLiveShopDrawingItems(projectId, { sorted: false }),
              main.won.lines.map(toPlannerLine),
            )
          : undefined),
    );
    if (lines.length === 0) {
      throw new Error("No shop drawing item has a quantity yet: set quantities on the shop drawing list first");
    }

    const snapshots = await this.loadSnapshots(project);
    const created = (await ProjectQuotationRepo.create({
      projectId: projectOid,
      revision,
      quotationNumber: quotationNumber(project.projectNumber, revision),
      status: "draft",
      rabRevision: gate.revision,
      subject:
        base?.subject ??
        (main ? kerjaTambahSubject(project.projectNumber, main.projectName) : ""),
      mainQuotation: main
        ? {
            quotationNumber: main.won.quotationNumber,
            discountType: main.won.discountType,
            discountValue: main.won.discountValue,
          }
        : null,
      markupPercent,
      discountType: base?.discountType ?? "percent",
      discountValue: base?.discountValue ?? "0",
      charges: base ? quotationCharges(base) : DEFAULT_QUOTATION_CHARGES.map((c) => ({ ...c })),
      validUntil: addJakartaDays(jakartaYmdString(), DEFAULT_VALID_DAYS),
      notes: base?.notes ?? "",
      termOfPaymentId: base?.termOfPaymentId ?? null,
      termOfPaymentText: base?.termOfPaymentText ?? "",
      ...snapshots,
      lines: lines.map(fromPlannerLine),
      createdBy: new Types.ObjectId(userId),
    })) as unknown as LeanQuotation;
    return this.toOut(created);
  }

  async update(
    id: string,
    input: UpdateProjectQuotationInDto,
  ): Promise<ProjectQuotationOutDto> {
    const doc = await this.requireDraft(id);
    const set: Partial<ProjectQuotationInterface> = {};

    if (input.subject !== undefined) set.subject = input.subject;
    if (input.discountType !== undefined) set.discountType = input.discountType;
    if (input.discountValue !== undefined) set.discountValue = input.discountValue;
    if (input.charges !== undefined) set.charges = input.charges;
    if (input.validUntil !== undefined) set.validUntil = input.validUntil;
    if (input.notes !== undefined) set.notes = input.notes;
    if (input.markupPercent !== undefined) {
      set.markupPercent = input.markupPercent;
      set.lines = repriceLines(
        doc.lines.map(toPlannerLine),
        input.markupPercent,
      ).map(fromPlannerLine);
    }
    if (input.termOfPaymentId !== undefined) {
      if (input.termOfPaymentId === null) {
        set.termOfPaymentId = null;
        set.termOfPaymentText = "";
      } else {
        const top = await getTermOfPayment(input.termOfPaymentId);
        if (!top || !top.isActive) {
          throw new Error("Term of payment must be an active master entry");
        }
        set.termOfPaymentId = new Types.ObjectId(top.id);
        set.termOfPaymentText = top.label;
      }
    }

    return this.save(doc, set);
  }

  async patchLine(
    id: string,
    lineKey: string,
    input: PatchProjectQuotationLineInDto,
  ): Promise<ProjectQuotationOutDto> {
    const doc = await this.requireDraft(id);
    const idx = doc.lines.findIndex((l) => l.key === lineKey);
    if (idx < 0) throw new Error("Quotation line not found");

    const lines = doc.lines.map(toPlannerLine);
    const line = { ...lines[idx]! };
    if (input.description !== undefined) line.description = input.description;
    if (input.uom !== undefined) line.uom = input.uom;
    if (input.unitPrice !== undefined) {
      if (input.unitPrice === null) {
        line.unitPrice = sellPriceFromCost(line.costUnitPrice, doc.markupPercent);
        line.priceOverridden = false;
      } else {
        line.unitPrice = input.unitPrice;
        line.priceOverridden = true;
      }
    }
    lines[idx] = line;
    return this.save(doc, { lines: lines.map(fromPlannerLine) });
  }

  /**
   * Re-seed lines from today's items (and the locked RAB when there is one),
   * keeping descriptions, UOM and typed prices.
   */
  async resync(id: string): Promise<ProjectQuotationOutDto> {
    const doc = await this.requireDraft(id);
    const projectId = String(doc.projectId);
    const project = await this.requireProject(projectId);
    const gate = await this.rabGate(projectId);
    if (gate.blockedReason) throw new Error(gate.blockedReason);
    const lines = await this.seedLines(
      projectId,
      gate.rab,
      doc.markupPercent,
      doc.lines.map(toPlannerLine),
    );
    if (lines.length === 0) {
      throw new Error("No shop drawing item has a quantity yet");
    }
    return this.save(doc, {
      rabRevision: gate.revision,
      lines: lines.map(fromPlannerLine),
      ...(await this.loadSnapshots(project)),
    });
  }

  /** Freeze the draft: refresh letterhead/customer snapshots, supersede the previous issue. */
  async issue(id: string, userId: string): Promise<ProjectQuotationOutDto> {
    const doc = await this.requireDraft(id);
    if (!Types.ObjectId.isValid(userId)) throw new Error("Invalid user id");
    const projectId = String(doc.projectId);
    const project = await this.requireProject(projectId);
    await this.assertNotWon(projectId);
    const gate = await this.rabGate(projectId);
    if (gate.blockedReason) throw new Error(gate.blockedReason);
    const quotedRevision = doc.rabRevision ?? null;
    if (gate.revision !== quotedRevision) {
      throw new Error(
        quotedRevision === null
          ? "The RAB was locked after this draft was made: resync to see its costs before issuing"
          : gate.revision === null
            ? "This draft was priced from a RAB that is no longer locked: resync before issuing"
            : `RAB changed since this draft (rev ${quotedRevision} → ${gate.revision}); resync before issuing`,
      );
    }
    if (doc.lines.length === 0) throw new Error("Quotation has no lines");
    if (doc.lines.some((l) => !l.description.trim())) {
      throw new Error("Every line needs a description");
    }
    const unpriced = doc.lines.filter((l) => parseQtyDecimal(l.unitPrice).lte(0));
    if (unpriced.length > 0) {
      throw new Error(
        `Type a price for: ${unpriced.map((l) => l.description).join(", ")}`,
      );
    }
    if (!doc.validUntil) {
      throw new Error("Set “Valid until” before issuing: the client link expires on that date");
    }
    if (doc.validUntil < jakartaYmdString()) {
      throw new Error("“Valid until” is in the past");
    }

    const issuedByName = await this.issuerFullName(userId);

    const metas = await this.lineItemMeta(doc);
    const lines = doc.lines.map((l, i) => ({ ...l, ...metas[i] }));

    const snapshots = await this.loadSnapshots(project);
    if (!snapshots.company.name) {
      throw new Error("Set the company name in Admin › Config before issuing");
    }
    const logo = await this.captureLogo();
    snapshots.company.logoFileId = logo?.fileId ?? null;
    snapshots.company.logoSourceId = logo?.sourceId ?? null;

    const verifyToken = newVerifyToken();

    const previous = await ProjectQuotationRepo.model
      .find({ projectId: doc.projectId, status: "issued" })
      .select({ _id: 1 })
      .lean()
      .exec();
    let issued: LeanQuotation | null;
    try {
      issued = await withTx(async () => {
      for (const row of previous) {
        await ProjectQuotationRepo.findOneAndUpdate(
          { _id: row._id, status: "issued" },
          { $set: { status: "superseded" } },
        );
      }
      return (await ProjectQuotationRepo.findOneAndUpdate(
        { _id: doc._id, status: "draft" },
        {
          $set: {
            status: "issued",
            issuedAt: new Date(),
            issuedBy: new Types.ObjectId(userId),
            issuedByName,
            lines,
            ...snapshots,
            verifyToken,
          },
        },
      )) as LeanQuotation | null;
      });
    } catch (error) {
      if (logo?.created) await deleteFileIfExists(LOGO_BUCKET, logo.fileId);
      throw error;
    }
    if (!issued) {
      if (logo?.created) await deleteFileIfExists(LOGO_BUCKET, logo.fileId);
      throw new Error("Failed to issue quotation");
    }
    return this.toOut(issued);
  }

  /**
   * Bring back a superseded revision as the issued one (e.g. the client
   * accepted an earlier offer). Its printed content and client link stay as
   * they were; only issue date, issuer and Valid until are refreshed.
   */
  async reissue(
    id: string,
    userId: string,
    validUntil: string,
    acknowledgeRisk = false,
  ): Promise<ProjectQuotationOutDto> {
    const doc = await this.findById(id);
    if (!doc) throw new Error("Quotation not found");
    if (doc.status !== "superseded") {
      throw new Error("Only a superseded revision can be re-issued");
    }
    await this.assertNotWon(String(doc.projectId));
    await this.assertRabRiskAcknowledged(doc, acknowledgeRisk);
    if (!Types.ObjectId.isValid(userId)) throw new Error("Invalid user id");
    if (validUntil < jakartaYmdString()) {
      throw new Error("“Valid until” is in the past");
    }
    const issuedByName = await this.issuerFullName(userId);

    const previous = await ProjectQuotationRepo.model
      .find({ projectId: doc.projectId, status: "issued" })
      .select({ _id: 1 })
      .lean()
      .exec();
    const reissued = await withTx(async () => {
      for (const row of previous) {
        await ProjectQuotationRepo.findOneAndUpdate(
          { _id: row._id, status: "issued" },
          { $set: { status: "superseded" } },
        );
      }
      return (await ProjectQuotationRepo.findOneAndUpdate(
        { _id: doc._id, status: "superseded" },
        {
          $set: {
            status: "issued",
            issuedAt: new Date(),
            issuedBy: new Types.ObjectId(userId),
            issuedByName,
            validUntil,
            ...(doc.verifyToken ? {} : { verifyToken: newVerifyToken() }),
          },
        },
      )) as LeanQuotation | null;
    });
    if (!reissued) throw new Error("Failed to re-issue quotation");
    return this.toOut(reissued);
  }

  /**
   * The client accepted this issued revision. Quotations for the project are
   * locked from here on (no new revision, no re-issue) and the project is a win.
   */
  async markWon(
    id: string,
    userId: string,
    acknowledgeRisk = false,
  ): Promise<ProjectQuotationOutDto> {
    const doc = await this.findById(id);
    if (!doc) throw new Error("Quotation not found");
    if (doc.status !== "issued") {
      throw new Error("Only the issued revision can be marked as won");
    }
    if (!Types.ObjectId.isValid(userId)) throw new Error("Invalid user id");
    await this.assertNotWon(String(doc.projectId));
    await this.assertRabRiskAcknowledged(doc, acknowledgeRisk);

    const won = await withTx(async () => {
      const updated = (await ProjectQuotationRepo.findOneAndUpdate(
        { _id: doc._id, status: "issued" },
        {
          $set: {
            status: "won",
            wonAt: new Date(),
            wonBy: new Types.ObjectId(userId),
          },
        },
      )) as LeanQuotation | null;
      if (!updated) throw new Error("Failed to mark quotation as won");
      await markProjectWon(String(doc.projectId));
      return updated;
    });
    return this.toOut(won);
  }

  /** Undo "won" (back to issued) while the project is not yet in production. */
  async unmarkWon(id: string): Promise<ProjectQuotationOutDto> {
    const doc = await this.findById(id);
    if (!doc) throw new Error("Quotation not found");
    if (doc.status !== "won") throw new Error("Quotation is not marked as won");
    const project = await getProjectRef(doc.projectId);
    if (project?.productionReleasedAt) {
      throw new Error(
        "Project is released to production: the won quotation cannot be undone",
      );
    }
    if (await hasLiveKerjaTambah(String(doc.projectId))) {
      throw new Error(
        "Kerja tambah was added on top of this quotation: close it before undoing the win",
      );
    }
    const reverted = (await ProjectQuotationRepo.findOneAndUpdate(
      { _id: doc._id, status: "won" },
      { $set: { status: "issued" }, $unset: { wonAt: 1, wonBy: 1 } },
    )) as LeanQuotation | null;
    if (!reverted) throw new Error("Failed to undo won");
    return this.toOut(reverted);
  }

  /** This quotation against today's RAB (revision and cost excl. PPN). */
  private async rabRisk(doc: LeanQuotation) {
    const projectId = String(doc.projectId);
    const [rab, committedRevision] = await Promise.all([
      getProjectRab(projectId),
      latestRabRevision(projectId),
    ]);
    const locked = rab?.status === "locked";
    const totals = computeTotals({
      lines: doc.lines,
      discountType: doc.discountType,
      discountValue: doc.discountValue,
      charges: quotationCharges(doc),
    });
    return quotationRabRisk({
      quotedRabRevision: doc.rabRevision ?? null,
      currentRabRevision: locked ? committedRevision : null,
      taxBase: totals.taxBase,
      costNow: locked ? rabMoney(rab.lines, rab.charges ?? []).cost : null,
    });
  }

  private async assertRabRiskAcknowledged(
    doc: LeanQuotation,
    acknowledged: boolean,
  ): Promise<void> {
    if (acknowledged) return;
    const { reasons } = await this.rabRisk(doc);
    if (reasons.length > 0) throw new QuotationRabRiskError(reasons);
  }

  private async findWon(projectId: string): Promise<LeanQuotation | null> {
    return (await ProjectQuotationRepo.model
      .findOne({ projectId: new Types.ObjectId(projectId), status: "won" })
      .lean()
      .exec()) as LeanQuotation | null;
  }

  private async assertNotWon(projectId: string): Promise<void> {
    const won = await this.findWon(projectId);
    if (won) throw new Error(wonLockedMessage(won));
  }

  /** Kerja tambah: the main project's name and the won quotation it adds to. */
  private async mainContract(
    project: LeanProject,
  ): Promise<{ projectName: string; won: LeanQuotation } | null> {
    if (project.kind !== "extra" || !project.parentProjectId) return null;
    const [main, won] = await Promise.all([
      this.requireProject(project.parentProjectId),
      this.findWon(project.parentProjectId),
    ]);
    if (!won) throw new Error("The main project has no won quotation");
    return { projectName: main.name, won };
  }

  private async issuerFullName(userId: string): Promise<string> {
    const name = (await getUserRef(userId))?.fullName ?? "";
    if (!name) throw new QuotationFullNameRequiredError();
    return name;
  }

  /**
   * The client link: the unguessable token is the only credential. Shows the
   * quotation while it is the current issued revision and not past Valid until;
   * otherwise only why it cannot be shown (no prices).
   */
  async publicLookup(token: string): Promise<PublicQuotationOutDto> {
    const doc = await this.findByToken(token);
    if (!doc) {
      return {
        state: "unavailable",
        quotationNumber: null,
        companyName: null,
        validUntil: null,
        quotation: null,
      };
    }
    const state = verifyState({
      status: doc.status,
      validUntil: doc.validUntil,
      todayYmd: jakartaYmdString(),
    });
    return {
      state,
      quotationNumber: doc.quotationNumber,
      companyName: doc.company.name || null,
      validUntil: doc.validUntil ?? null,
      quotation: state === "valid" ? await this.toPublicDoc(doc) : null,
    };
  }

  /** The issued quotation behind a client link, only while it may be shown. */
  async requireValidByToken(token: string): Promise<LeanQuotation> {
    const doc = await this.findByToken(token);
    if (!doc) throw new QuotationAccessError("This link is not valid", 404);
    const state = verifyState({
      status: doc.status,
      validUntil: doc.validUntil,
      todayYmd: jakartaYmdString(),
    });
    if (state === "superseded") {
      throw new QuotationAccessError(
        "This quotation has been replaced by a newer revision. Please contact us for the latest one.",
        410,
      );
    }
    if (state !== "valid") {
      throw new QuotationAccessError(
        "This quotation has expired and can no longer be viewed. Please contact us for an updated quotation.",
        410,
      );
    }
    return doc;
  }

  private async toPublicDoc(doc: LeanQuotation): Promise<PublicQuotationDocOutDto> {
    const out = await this.toOut(doc);
    return {
        quotationNumber: out.quotationNumber,
        mainQuotationNumber: out.mainQuotation?.quotationNumber ?? null,
        revision: out.revision,
        issuedAt: out.issuedAt,
        validUntil: out.validUntil,
        subject: out.subject,
        company: {
          name: out.company.name,
          npwp: out.company.npwp,
          address: out.company.address,
          phone: out.company.phone,
          email: out.company.email,
          website: out.company.website,
          branchOfficeAddresses: out.company.branchOfficeAddresses,
          hasLogo: out.company.hasLogo,
        },
        customer: { name: out.customer.name, address: out.customer.address },
        attention:
          `${out.contact.gender === "female" ? "Ibu" : "Bapak"} ${out.contact.name}`.trim(),
        lines: out.lines.map((l) => ({
          code: l.code,
          description: l.description,
          descriptions: l.descriptions,
          dimension: l.dimension,
          qty: l.qty,
          uom: l.uom,
          unitPrice: l.unitPrice,
          lineTotal: l.lineTotal,
        })),
        sections: out.sections,
        issuedByName: out.issuedByName,
        discountType: out.discountType,
        discountValue: out.discountValue,
        totals: {
          subtotal: out.totals.subtotal,
          discountAmount: out.totals.discountAmount,
          taxBase: out.totals.taxBase,
          charges: out.totals.charges
            .filter((c) => c.enabled)
            .map((c) => ({
              label: c.label,
              note: c.note ?? "",
              kind: c.kind,
              value: c.value,
              amount: c.amount,
            })),
          grandTotal: out.totals.grandTotal,
        },
        termOfPaymentText: out.termOfPaymentText,
        notes: out.notes,
    };
  }

  private async findByToken(token: string): Promise<LeanQuotation | null> {
    if (!isVerifyTokenShape(token)) return null;
    return (await ProjectQuotationRepo.model
      .findOne({ verifyToken: token })
      .lean()
      .exec()) as LeanQuotation | null;
  }

  async discardDraft(id: string): Promise<void> {
    const doc = await this.requireDraft(id);
    await ProjectQuotationRepo.deleteOne({ _id: doc._id, status: "draft" });
  }

  /** Issued: the captured copy. Draft: the live AppConfig company profile. */
  async loadLogo(doc: LeanQuotation): Promise<DocumentLogo | null> {
    if (isLegacyIssued(doc)) {
      doc = await this.backfillLogo(doc);
    }
    const issuedCopy = doc.company.logoFileId ?? null;
    const bucket = issuedCopy ? LOGO_BUCKET : PUBLIC_BUCKET;
    const id =
      issuedCopy ??
      (doc.status === "draft" ? appConfigService.companyProfile : null);
    if (!id) return null;
    try {
      const file = await findFile(bucket, id);
      if (!file) return null;
      const contentType =
        typeof file.metadata?.contentType === "string"
          ? file.metadata.contentType
          : "application/octet-stream";
      return { buffer: await readFileBuffer(bucket, id), contentType };
    } catch (error) {
      logger.warn(
        error instanceof Error ? error.message : String(error),
        logSource,
        "loadLogo",
      );
      return null;
    }
  }

  /**
   * Issued before logo capture existed: take the current company profile logo
   * once and store it on the quotation so later exports stay stable.
   */
  private async backfillLogo(doc: LeanQuotation): Promise<LeanQuotation> {
    const logo = await this.captureLogo();
    try {
      const updated = (await ProjectQuotationRepo.findOneAndUpdate(
        { _id: doc._id, "company.logoSourceId": { $exists: false } },
        {
          $set: {
            "company.logoFileId": logo?.fileId ?? null,
            "company.logoSourceId": logo?.sourceId ?? null,
          },
        },
      )) as LeanQuotation | null;
      if (!updated && logo?.created) {
        await deleteFileIfExists(LOGO_BUCKET, logo.fileId);
      }
      return (
        updated ?? ((await this.findById(String(doc._id))) as LeanQuotation)
      );
    } catch (error) {
      if (logo?.created) await deleteFileIfExists(LOGO_BUCKET, logo.fileId);
      throw error;
    }
  }

  /**
   * Copy the current company profile logo into the quotation bucket so later
   * AppConfig logo replacements (which delete the old file) keep old quotes intact.
   */
  private async captureLogo(): Promise<{
    fileId: Types.ObjectId;
    sourceId: Types.ObjectId;
    created: boolean;
  } | null> {
    const sourceId = appConfigService.companyProfile;
    if (!sourceId) return null;

    const existing = (await ProjectQuotationRepo.model
      .findOne({
        "company.logoSourceId": sourceId,
        "company.logoFileId": { $ne: null },
      })
      .select({ "company.logoFileId": 1 })
      .lean()
      .exec()) as { company?: { logoFileId?: Types.ObjectId | null } } | null;
    const reuse = existing?.company?.logoFileId;
    if (reuse && (await findFile(LOGO_BUCKET, reuse))) {
      return { fileId: reuse, sourceId, created: false };
    }

    const source = await findFile(PUBLIC_BUCKET, sourceId);
    if (!source) return null;
    const contentType =
      typeof source.metadata?.contentType === "string"
        ? source.metadata.contentType
        : "application/octet-stream";
    const uploaded = await uploadFile(LOGO_BUCKET, {
      buffer: await readFileBuffer(PUBLIC_BUCKET, sourceId),
      filename: source.filename,
      contentType,
      metadata: { kind: "companyLogo", sourceId },
    });
    return { fileId: uploaded.id, sourceId, created: true };
  }

  async findById(id: string): Promise<LeanQuotation | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    return (await ProjectQuotationRepo.model
      .findById(id)
      .lean()
      .exec()) as LeanQuotation | null;
  }

  private async requireDraft(id: string): Promise<LeanQuotation> {
    const doc = await this.findById(id);
    if (!doc) throw new Error("Quotation not found");
    if (doc.status !== "draft") {
      throw new Error("Only a draft revision can be changed");
    }
    return doc;
  }

  private async save(
    doc: LeanQuotation,
    set: Partial<ProjectQuotationInterface>,
  ): Promise<ProjectQuotationOutDto> {
    const updated = (await ProjectQuotationRepo.findOneAndUpdate(
      { _id: doc._id, status: "draft" },
      { $set: set },
    )) as LeanQuotation | null;
    if (!updated) throw new Error("Failed to update quotation");
    return this.toOut(updated);
  }

  private async requireProject(projectId: string): Promise<LeanProject> {
    if (!Types.ObjectId.isValid(projectId)) throw new Error("Invalid project id");
    const project = await getProjectRef(projectId);
    if (!project) throw new Error("Project not found");
    return project;
  }

  /**
   * Which RAB prices a quotation: the locked one (`rab`, `revision`), or none
   * yet (both null: prices are typed). An open RAB change blocks quoting.
   */
  private async rabGate(projectId: string): Promise<{
    rab: LeanRab | null;
    rabStatus: LeanRab["status"] | "none";
    changeDraftOpen: boolean;
    revision: number | null;
    blockedReason: string | null;
  }> {
    const rab: LeanRab | null = await getProjectRab(projectId);
    const locked = rab?.status === "locked";
    const change = locked
      ? await findOpenRabChange(projectId)
      : null;
    const revision = locked
      ? await latestRabRevision(projectId)
      : null;
    return {
      rab: locked ? rab : null,
      rabStatus: rab ? rab.status : "none",
      changeDraftOpen: Boolean(change),
      revision,
      blockedReason: change ? "Commit or discard the open RAB change first" : null,
    };
  }

  /** Lines for every live item with a qty, costed by `rab` when given. */
  private async seedLines(
    projectId: string,
    rab: LeanRab | null,
    markupPercent: string,
    previous: PlannerLine[] | undefined,
  ): Promise<PlannerLine[]> {
    const items = await this.loadSeedItems(projectId);
    const boqs = items.flatMap((i) => (i.boq ? [{ ...i.boq, makeQty: i.makeQty }] : []));
    return buildSeedLines({
      items,
      rabLines: rab
        ? rab.lines.map((l) => ({
            key: l.key,
            totalQty: l.totalQty,
            exactQty: l.exactQty ?? null,
            unitPrice: l.unitPrice ?? null,
            origin: l.origin ?? null,
            shopDrawingItemId: l.shopDrawingItemId
              ? String(l.shopDrawingItemId)
              : null,
          }))
        : null,
      markupPercent,
      previous,
      ...(rab
        ? {
            plan: await loadRabUomPlan(boqs),
            chargeFactor: rabCostFactor(sumLineTotals(rab.lines), rab.charges ?? []),
          }
        : {}),
    });
  }

  /**
   * Every live item with its qty and, when it has one, the BOQ of its current
   * drawing (same rule as the RAB). Items made before qty moved to the item
   * fall back to that BOQ's qty.
   */
  private async loadSeedItems(projectId: string): Promise<SeedItem[]> {
    const [items, current, allBoqs] = await Promise.all([
      listLiveShopDrawingItems(projectId, { sorted: false }),
      liveCurrentFiles(projectId),
      listShopDrawingBoqs(projectId),
    ]);
    const fileByItem = new Map(
      current.map((c) => [String(c.shopDrawingItemId), String(c.shopDrawingFileId)]),
    );
    const boqByItem = new Map(
      filterCountedBoqs(allBoqs, current).map((b) => [String(b.shopDrawingItemId), b]),
    );
    return items.map((item): SeedItem => {
      const boq = boqByItem.get(item.id);
      const fileId = fileByItem.get(item.id);
      return {
        shopDrawingItemId: item.id,
        ...(fileId ? { shopDrawingFileId: fileId } : {}),
        itemCode: item.code,
        itemName: item.name,
        makeQty: item.makeQty ?? boq?.makeQty ?? "0",
        ...(boq ? { boq } : {}),
      };
    });
  }

  private async loadSnapshots(project: LeanProject): Promise<Snapshots> {
    const config = appConfigService.getAppConfig();
    const customer = await getCustomerRef(project.customerId);
    if (!customer) throw new Error("Project customer not found");

    const raw: Partial<NonNullable<LeanProject["customerContact"]>> = project.customerContact ?? {};
    const contact: ProjectQuotationContactSnapshot = {
      name: raw.name ?? "",
      gender: raw.gender === "female" ? "female" : "male",
      contact: contactRecord(raw.contact),
    };
    return {
      company: {
        name: config.companyName,
        npwp: config.npwp,
        address: config.address,
        phone: config.phone,
        email: config.email,
        website: config.website,
        branchOfficeAddresses: [...config.branchOfficeAddresses],
      },
      customer: {
        customerId: new Types.ObjectId(customer.id),
        name: customer.name,
        address: customer.address,
        npwp: customer.npwp,
      },
      contact,
    };
  }

  private async userNames(docs: LeanQuotation[]): Promise<Map<string, string>> {
    return userEmailsById(
      docs.flatMap((d) =>
        [d.createdBy, d.issuedBy, d.wonBy].filter(Boolean),
      ) as Types.ObjectId[],
    );
  }

  private toSummary(
    doc: LeanQuotation,
    names: Map<string, string>,
  ): ProjectQuotationSummaryOutDto {
    const userRef = (
      id: Types.ObjectId | undefined,
    ): UserRefLite | null =>
      id ? { id: String(id), name: names.get(String(id)) ?? String(id) } : null;
    const totals = computeTotals({
      lines: doc.lines,
      discountType: doc.discountType,
      discountValue: doc.discountValue,
      charges: quotationCharges(doc),
    });
    return {
      id: String(doc._id),
      projectId: String(doc.projectId),
      revision: doc.revision,
      quotationNumber: doc.quotationNumber,
      status: doc.status,
      rabRevision: doc.rabRevision ?? null,
      grandTotal: totals.grandTotal,
      createdAt: doc.createdAt ? doc.createdAt.toISOString() : null,
      createdBy: userRef(doc.createdBy),
      issuedAt: doc.issuedAt ? doc.issuedAt.toISOString() : null,
      issuedBy: userRef(doc.issuedBy),
      wonAt: doc.wonAt ? doc.wonAt.toISOString() : null,
      wonBy: userRef(doc.wonBy),
    };
  }

  /**
   * Issued: the snapshot on each line. Draft: each shop drawing item's current
   * category, kode and ukuran, with keterangan built from its current BOQ.
   */
  private async lineItemMeta(doc: LeanQuotation): Promise<LineItemMeta[]> {
    if (doc.status !== "draft") {
      return doc.lines.map((l) => ({
        category: l.category ?? null,
        code: l.code ?? "",
        descriptions: l.descriptions ?? [],
        dimension: l.dimension ?? "",
      }));
    }
    const itemIds = doc.lines
      .map((l) => l.shopDrawingItemId)
      .filter((id): id is Types.ObjectId => Boolean(id));
    if (itemIds.length === 0) return doc.lines.map(() => NO_ITEM_META);
    const [items, specs] = await Promise.all([
      getShopDrawingItemRefs(itemIds),
      loadShopDrawingSpecs(itemIds),
    ]);
    const byId = new Map(
      [...items.values()].map((i): [string, LineItemMeta] => [
        i.id,
        {
          category: i.category,
          code: i.code,
          descriptions: specs.get(i.id) ?? [],
          dimension: i.dimension,
        },
      ]),
    );
    return doc.lines.map((l) =>
      l.shopDrawingItemId
        ? (byId.get(String(l.shopDrawingItemId)) ?? NO_ITEM_META)
        : NO_ITEM_META,
    );
  }

  private async toOut(doc: LeanQuotation): Promise<ProjectQuotationOutDto> {
    const names = await this.userNames([doc]);
    const metas = await this.lineItemMeta(doc);
    const rabOutdated =
      doc.status === "draft" &&
      (await this.rabGate(String(doc.projectId))).revision !==
        (doc.rabRevision ?? null);

    return {
      ...this.toSummary(doc, names),
      rabRisk: doc.status === "draft" ? null : await this.rabRisk(doc),
      mainQuotation: doc.mainQuotation
        ? {
            quotationNumber: doc.mainQuotation.quotationNumber,
            discountType: doc.mainQuotation.discountType,
            discountValue: doc.mainQuotation.discountValue,
          }
        : null,
      subject: doc.subject ?? "",
      markupPercent: doc.markupPercent,
      discountType: doc.discountType,
      discountValue: doc.discountValue,
      charges: quotationCharges(doc),
      validUntil: doc.validUntil ?? null,
      notes: doc.notes ?? "",
      termOfPaymentId: doc.termOfPaymentId ? String(doc.termOfPaymentId) : null,
      termOfPaymentText: doc.termOfPaymentText ?? "",
      company: {
        name: doc.company.name,
        npwp: doc.company.npwp,
        address: doc.company.address,
        phone: doc.company.phone,
        email: doc.company.email,
        website: doc.company.website,
        branchOfficeAddresses: doc.company.branchOfficeAddresses ?? [],
        hasLogo:
          doc.status === "draft" || isLegacyIssued(doc)
            ? Boolean(appConfigService.companyProfile)
            : Boolean(doc.company.logoFileId),
      },
      customer: {
        customerId: String(doc.customer.customerId),
        name: doc.customer.name,
        address: doc.customer.address ?? "",
        npwp: doc.customer.npwp ?? "",
      },
      contact: {
        name: doc.contact.name,
        gender: doc.contact.gender,
        contact: contactRecord(doc.contact.contact),
      },
      lines: doc.lines.map((l, i) => ({
        key: l.key,
        kind: l.kind,
        shopDrawingItemId: l.shopDrawingItemId ? String(l.shopDrawingItemId) : null,
        shopDrawingFileId: l.shopDrawingFileId ? String(l.shopDrawingFileId) : null,
        description: l.description,
        qty: l.qty,
        uom: l.uom,
        costUnitPrice: l.costUnitPrice,
        unitPrice: l.unitPrice,
        priceOverridden: l.priceOverridden === true,
        costKnown: l.costKnown !== false,
        lineTotal: lineTotal(l),
        ...(metas[i] ?? NO_ITEM_META),
      })),
      sections: buildQuotationSections(
        doc.lines.map((l, i) => ({ ...l, category: metas[i]?.category ?? null })),
      ).map((s, i) => ({ ...s, numeral: toRoman(i + 1) })),
      issuedByName:
        doc.status === "draft" ? null : doc.issuedByName?.trim() || null,
      totals: computeTotals({
        lines: doc.lines,
        discountType: doc.discountType,
        discountValue: doc.discountValue,
        charges: quotationCharges(doc),
      }),
      rabOutdated,
      verifyUrl:
        doc.verifyToken && doc.status !== "draft"
          ? verifyUrlFor(doc.verifyToken)
          : null,
      verifyState: doc.verifyToken
        ? verifyState({
            status: doc.status,
            validUntil: doc.validUntil,
            todayYmd: jakartaYmdString(),
          })
        : "unavailable",
    };
  }
}

export const quotationService = new QuotationService();
