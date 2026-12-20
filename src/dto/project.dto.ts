import type {
  ProjectCloseReason,
  ProjectGender,
  ProjectKind,
  ProjectLoseReason,
  ProjectStatus,
} from "../models/project.model";

export type ProjectCustomerContactDto = {
  name: string;
  gender: ProjectGender;
  contact: Record<string, string>;
};

export type CreateProjectDto = {
  name: string;
  description?: string;
  customerId: string;
  customerContact: ProjectCustomerContactDto;
  status?: ProjectStatus;
  loseReason?: ProjectLoseReason | null;
  closeReason?: ProjectCloseReason | null;
  plannedStartDate?: string | null;
  plannedFinishDate?: string | null;
};

export type UpdateProjectDto = {
  name?: string;
  description?: string;
  customerId?: string;
  customerContact?: ProjectCustomerContactDto;
  status?: ProjectStatus;
  loseReason?: ProjectLoseReason | null;
  closeReason?: ProjectCloseReason | null;
  isActive?: boolean;
  /** Sent together; null clears. */
  plannedStartDate?: string | null;
  plannedFinishDate?: string | null;
  /** Finish or drop a main project although sub-projects of it are still active. */
  acknowledgeActiveSubProjects?: boolean;
};

/** A new sample or kerja tambah: the main project's items to copy into it, each with its qty. */
export type CreateSubProjectDto = {
  kind: Exclude<ProjectKind, "main">;
  name: string;
  plannedStartDate: string | null;
  plannedFinishDate: string | null;
  items: Array<{ itemId: string; qty: string }>;
};

/** The main project of a sub-project. */
export type ProjectParentOutDto = {
  id: string;
  projectNumber: string;
  name: string;
};

export type ProjectListItemOutDto = {
  id: string;
  name: string;
  description: string;
  customerId: string;
  customerName: string | null;
  projectNumber: string;
  kind: ProjectKind;
  /** Set on sub-projects. */
  parent: ProjectParentOutDto | null;
  status: ProjectStatus;
  loseReason: ProjectLoseReason | null;
  closeReason: ProjectCloseReason | null;
  isActive: boolean;
  /** ISO time the project was released to production, or null. */
  productionReleasedAt: string | null;
  /** Planned project dates (YYYY-MM-DD), or null. */
  plannedStartDate: string | null;
  plannedFinishDate: string | null;
};

/** One row of a main project's money: itself, its kerja tambah, its samples or all of them. */
export type ProjectMoneyOutDto = {
  /** Quotation grand total(s), PPN included. */
  contractValue: string | null;
  /** RAB cost. */
  budget: string | null;
  /** Contract before tax minus RAB cost; null while a part of it is unknown. */
  plannedMargin: string | null;
  actualCost: string;
};

/**
 * A main project together with its won kerja tambah and its samples (locked
 * RAB). A lost or cancelled one counts only what was bought for it.
 */
export type ProjectRollupOutDto = {
  total: ProjectMoneyOutDto;
  main: ProjectMoneyOutDto;
  /** Null when no kerja tambah counts yet. */
  extra: ProjectMoneyOutDto | null;
  /** Null when no sample counts yet. */
  sample: ProjectMoneyOutDto | null;
  /** Issued kerja tambah quotations not won yet; never part of the total. */
  waitingValue: string | null;
  waitingCount: number;
  /** Project numbers without a priced RAB: they keep the total margin unknown. */
  marginMissing: string[];
};

/** Per main project item: qty copied to its sub-projects. Decimal strings. */
export type ProjectCombinedItemOutDto = {
  itemId: string;
  /** On won kerja tambah: made on top of the main qty. */
  extraWon: string;
  /** On kerja tambah the customer has not accepted yet. */
  extraWaiting: string;
  sample: string;
};

/**
 * Money/progress roll-up shown on the project list. Money is IDR digits. All
 * figures are this project alone, except `rollup`.
 */
export type ProjectSummaryOutDto = {
  /** Set on a main project with kerja tambah or samples that change its money. */
  rollup: ProjectRollupOutDto | null;
  /** Won quotation grand total, else latest issued one; null if none. */
  contractValue: string | null;
  contractStatus: "won" | "issued" | null;
  /** Contract before tax minus RAB total; null when either is missing. */
  plannedMargin: string | null;
  /** RAB grand total (priced lines only); null when nothing is priced. */
  rabTotal: string | null;
  rabStatus: "draft" | "locked" | null;
  /** Posted purchase realizations on the project's POs. */
  actualCost: string;
  shopDrawingCount: number;
  /** Non-cancelled SPK qty vs non-voided reported qty. */
  productionOrderedQty: string;
  productionDoneQty: string;
  productionPercent: number;
  /**
   * The deadline the project is held to. Tender: calendar deadlines (next,
   * else the last past one). Won: planned finish, else latest SPK planned finish.
   */
  deadline: string | null;
  deadlineTitle: string | null;
  /** Next upcoming calendar deadline, or null. */
  nextMilestone: string | null;
  nextMilestoneTitle: string | null;
  /** Today's S-curve reading; null when the project has no schedule. */
  schedule: { plannedPct: number; actualPct: number; deviationPct: number } | null;
};

export type ProjectListRowOutDto = ProjectListItemOutDto & {
  createdAt: string | null;
  summary: ProjectSummaryOutDto;
};

export type ProjectDetailOutDto = ProjectListItemOutDto & {
  customerContact: ProjectCustomerContactDto;
};
