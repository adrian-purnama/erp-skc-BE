import Decimal from "decimal.js";
import { formatDecimal, parseQtyDecimal, percentOf } from "../../utils/decimal";
import type { PurchaseCharge } from "../../models/charge.schema";
import { rabMoney } from "./projectRab.planner";
import { chargesByCategory, type ChargeCategory } from "../../utils/charges";
import type { ProjectKind } from "../../models/project.model";
import type {
  ProjectMoneyOutDto,
  ProjectRollupOutDto,
  ProjectSummaryOutDto,
} from "../../dto/project.dto";
import type { SubProjectState } from "./projectSub.planner";

/** A won / issued quotation with its money computed by the quotation module. */
export type SummaryQuotation = {
  status: string;
  revision: number;
  /** Total before tax (after discount and non-tax charges). */
  taxBase: string;
  grandTotal: string;
};

export type SummaryRab = {
  status: "draft" | "locked";
  lines: Array<{ totalQty: string; unitPrice?: string | null }>;
  /** RAB additional costs (tax, delivery, others). */
  charges?: PurchaseCharge[] | null;
};

export type SummaryDeadline = { at: Date; title: string };

/** Today's S-curve reading of a project with a schedule. */
export type SummarySchedule = {
  plannedPct: number;
  actualPct: number;
  deviationPct: number;
};

export type SummaryInput = {
  quotations: SummaryQuotation[];
  rab: SummaryRab | null;
  realizationTotals: string[];
  shopDrawingCount: number;
  orders: Array<{ qty: string; plannedFinish?: string | null }>;
  reportQtys: string[];
  /**
   * Weighted production % from the item processes (the Production page's
   * total); without it the summary falls back to done ÷ SPK qty.
   */
  productionPercent?: number | null;
  deadlines: SummaryDeadline[];
  /** Project status: tender (`open`) deadlines come from the calendar. */
  status: string;
  /** A sub-project has no tender: it is held to its planned finish from the start. */
  kind?: ProjectKind;
  /** Project planned finish (YYYY-MM-DD), the deadline once won. */
  plannedFinishDate?: string | null;
  schedule?: SummarySchedule | null;
  now: Date;
};

function sum(values: string[]): Decimal {
  return values.reduce(
    (acc, v) => acc.add(parseQtyDecimal(v || "0")),
    new Decimal(0),
  );
}

/**
 * Splits a posted realization's cost across projects by line value, so
 * charges (shipping, others) follow the lines they were paid with. The cost
 * is the subtotal plus non-tax charges: PPN is not a project cost, the same
 * rule as the RAB cost (`rabMoney`).
 */
export function allocateRealizationCost(input: {
  lines: Array<{ projectId: string | null; qty: string; unitPrice: string }>;
  subtotal: string;
  charges: Array<{ category?: ChargeCategory | null; label: string; amount: string }>;
}): Array<{ projectId: string; amount: string }> {
  const subtotal = parseQtyDecimal(input.subtotal || "0");
  const byCategory = chargesByCategory(input.charges);
  const total = subtotal.add(byCategory.delivery).add(byCategory.other);
  const byProject = new Map<string, Decimal>();
  for (const line of input.lines) {
    if (!line.projectId) continue;
    const value = parseQtyDecimal(line.qty).mul(parseQtyDecimal(line.unitPrice));
    byProject.set(
      line.projectId,
      (byProject.get(line.projectId) ?? new Decimal(0)).add(value),
    );
  }
  return [...byProject.entries()].map(([projectId, value]) => ({
    projectId,
    amount: formatDecimal(
      subtotal.gt(0) ? value.mul(total).div(subtotal).round() : value.round(),
    ),
  }));
}

/** Won quotation wins; otherwise the highest-revision issued one. */
export function pickContractQuotation(
  quotations: SummaryQuotation[],
): SummaryQuotation | null {
  const won = quotations.find((q) => q.status === "won");
  if (won) return won;
  const issued = quotations
    .filter((q) => q.status === "issued")
    .sort((a, b) => b.revision - a.revision);
  return issued[0] ?? null;
}

/** Next upcoming deadline, else the most recent past one. */
export function pickDeadline(
  deadlines: SummaryDeadline[],
  now: Date,
): SummaryDeadline | null {
  const sorted = [...deadlines].sort((a, b) => a.at.getTime() - b.at.getTime());
  const upcoming = sorted.find((d) => d.at.getTime() >= now.getTime());
  return upcoming ?? sorted[sorted.length - 1] ?? null;
}

/** Next upcoming calendar deadline only (past milestones are not tracked). */
export function nextMilestone(
  deadlines: SummaryDeadline[],
  now: Date,
): SummaryDeadline | null {
  return (
    [...deadlines]
      .filter((d) => d.at.getTime() >= now.getTime())
      .sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null
  );
}

/**
 * The deadline a project is held to:
 * - tender (an `open` main project): its calendar deadlines (next upcoming, else the last past one);
 * - after that: the project's planned finish, else the latest SPK planned finish.
 * Past tender milestones stop counting once the project is won.
 */
export function projectDeadline(input: {
  status: string;
  kind?: ProjectKind;
  deadlines: SummaryDeadline[];
  plannedFinishDate?: string | null;
  orders: Array<{ plannedFinish?: string | null }>;
  now: Date;
}): SummaryDeadline | null {
  if (input.status === "open" && (input.kind ?? "main") === "main") return pickDeadline(input.deadlines, input.now);
  if (input.plannedFinishDate) {
    return {
      at: new Date(`${input.plannedFinishDate}T23:59:59+07:00`),
      title: "Planned finish",
    };
  }
  const spkFinish = input.orders
    .map((o) => o.plannedFinish ?? "")
    .filter((d) => d !== "")
    .sort()
    .pop();
  return spkFinish
    ? { at: new Date(`${spkFinish}T23:59:59+07:00`), title: "SPK planned finish" }
    : null;
}

/**
 * RAB budget compared with the contract before tax: the RAB cost (lines plus
 * non-tax charges, see `rabMoney`). Null when no line is priced.
 */
export function rabBudget(rab: SummaryRab): string | null {
  return rabMoney(rab.lines, rab.charges ?? []).cost;
}

export function buildProjectSummary(input: SummaryInput): ProjectSummaryOutDto {
  const quotation = pickContractQuotation(input.quotations);
  const totals = quotation
    ? { taxBase: quotation.taxBase, grandTotal: quotation.grandTotal }
    : null;

  const rabTotal = input.rab ? rabBudget(input.rab) : null;

  const plannedMargin =
    totals && rabTotal !== null
      ? formatDecimal(parseQtyDecimal(totals.taxBase).sub(parseQtyDecimal(rabTotal)))
      : null;

  const ordered = formatDecimal(sum(input.orders.map((o) => o.qty)));
  const done = formatDecimal(sum(input.reportQtys));

  const deadline = projectDeadline(input);
  const milestone = nextMilestone(input.deadlines, input.now);

  return {
    rollup: null,
    contractValue: totals ? totals.grandTotal : null,
    contractStatus: quotation
      ? quotation.status === "won"
        ? "won"
        : "issued"
      : null,
    plannedMargin,
    rabTotal,
    rabStatus: input.rab ? input.rab.status : null,
    actualCost: formatDecimal(sum(input.realizationTotals)),
    shopDrawingCount: input.shopDrawingCount,
    productionOrderedQty: ordered,
    productionDoneQty: done,
    productionPercent: input.productionPercent ?? percentOf(done, ordered),
    deadline: deadline ? deadline.at.toISOString() : null,
    deadlineTitle: deadline ? deadline.title : null,
    nextMilestone: milestone ? milestone.at.toISOString() : null,
    nextMilestoneTitle: milestone ? milestone.title : null,
    schedule: input.schedule ?? null,
  };
}

/**
 * Adds figures; null counts as "nothing", and stays null when all are.
 * Plain Decimal: margins can be negative, which `parseQtyDecimal` refuses.
 */
function addMoney(values: Array<string | null>): string | null {
  const known = values.filter((v): v is string => v !== null);
  return known.length > 0
    ? formatDecimal(known.reduce((acc, v) => acc.add(v), new Decimal(0)))
    : null;
}

type OwnMoney = Pick<
  ProjectSummaryOutDto,
  "contractValue" | "contractStatus" | "plannedMargin" | "rabTotal" | "rabStatus" | "actualCost"
>;

/**
 * A main project's money with its sub-projects. Won kerja tambah adds its
 * contract, RAB cost and margin; a sample adds its locked RAB cost; a dropped
 * one (or a sample without a locked RAB) only what was bought for it. Kerja tambah still waiting for the customer
 * is reported apart. Null when no sub-project changes anything yet.
 */
export function buildProjectRollup(
  main: OwnMoney & { projectNumber: string },
  subs: Array<OwnMoney & { projectNumber: string; kind: "sample" | "extra"; state: SubProjectState }>,
): ProjectRollupOutDto | null {
  const missing =
    main.contractValue !== null && main.plannedMargin === null ? [main.projectNumber] : [];
  const rows: Record<"sample" | "extra", ProjectMoneyOutDto[]> = { sample: [], extra: [] };
  const waiting: string[] = [];

  for (const sub of subs) {
    const bought = parseQtyDecimal(sub.actualCost).gt(0) ? sub.actualCost : null;
    if (sub.state === "waiting") {
      if (sub.contractValue !== null) waiting.push(sub.contractValue);
      // Bought before its win was undone: money spent all the same.
      if (bought !== null) {
        rows.extra.push({ contractValue: null, budget: null, plannedMargin: "0", actualCost: bought });
      }
    } else if (sub.state === "won") {
      if (sub.plannedMargin === null) missing.push(sub.projectNumber);
      rows.extra.push({
        contractValue: sub.contractValue,
        budget: sub.rabTotal,
        plannedMargin: sub.plannedMargin,
        actualCost: sub.actualCost,
      });
    } else {
      const planned =
        sub.state === "sample" && sub.rabStatus === "locked" ? sub.rabTotal : null;
      const cost = planned ?? bought;
      if (cost === null) continue;
      rows[sub.kind].push({
        contractValue: null,
        budget: cost,
        plannedMargin: formatDecimal(new Decimal(cost).neg()),
        actualCost: sub.actualCost,
      });
    }
  }
  if (rows.sample.length + rows.extra.length + waiting.length === 0) return null;

  const merge = (list: ProjectMoneyOutDto[]): ProjectMoneyOutDto => ({
    contractValue: addMoney(list.map((r) => r.contractValue)),
    budget: addMoney(list.map((r) => r.budget)),
    plannedMargin: list.some((r) => r.plannedMargin === null)
      ? null
      : addMoney(list.map((r) => r.plannedMargin)),
    actualCost: formatDecimal(sum(list.map((r) => r.actualCost))),
  });
  const own: ProjectMoneyOutDto = {
    contractValue: main.contractValue,
    budget: main.rabTotal,
    plannedMargin: main.plannedMargin,
    actualCost: main.actualCost,
  };
  return {
    total: merge([own, ...rows.extra, ...rows.sample]),
    main: own,
    extra: rows.extra.length > 0 ? merge(rows.extra) : null,
    sample: rows.sample.length > 0 ? merge(rows.sample) : null,
    waitingValue: addMoney(waiting),
    waitingCount: waiting.length,
    marginMissing: missing,
  };
}
