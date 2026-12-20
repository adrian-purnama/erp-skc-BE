import Decimal from "decimal.js";
import type { ProjectCombinedItemOutDto } from "../../dto/project.dto";
import type {
  ProjectCloseReason,
  ProjectKind,
  ProjectStatus,
} from "../../models/project.model";
import type {
  ProjectRabLabourExecutor,
  ProjectRabLabourRole,
} from "../../models/projectRab.model";
import { formatDecimal, parseQtyDecimal } from "../../utils/decimal";
import { isLabourLine, labourRole, rabLineKey } from "./projectRab.planner";

export type SubProjectKind = Exclude<ProjectKind, "main">;

/** For messages. */
export const SUB_PROJECT_LABELS: Record<SubProjectKind, string> = {
  sample: "sample",
  extra: "kerja tambah",
};

const NUMBER_PREFIX: Record<SubProjectKind, string> = { sample: "S", extra: "KT" };

/** A sub-project's own number: `{main number}-S1` for a sample, `-KT1` for kerja tambah. */
export function formatSubProjectNumber(
  parentNumber: string,
  kind: SubProjectKind,
  seq: number,
): string {
  if (!Number.isInteger(seq) || seq < 1) {
    throw new Error("sequence must be a positive integer");
  }
  return `${parentNumber}-${NUMBER_PREFIX[kind]}${seq}`;
}

/** Still being worked on (a released sample stays `open`). */
export function isActiveProjectStatus(status: ProjectStatus | undefined): boolean {
  return status === undefined || status === "open" || status === "win";
}

/**
 * Sub-projects go one level deep. A sample can start while the main project is
 * in tender or won; kerja tambah only once it is won (also after it is
 * completed). The caller also checks the won quotation itself.
 */
export function assertCanAddSubProject(
  parent: { kind?: ProjectKind; status?: ProjectStatus },
  kind: SubProjectKind,
): void {
  if ((parent.kind ?? "main") !== "main") {
    throw new Error("This already belongs to a main project: add it there instead");
  }
  if (kind === "extra") {
    if (parent.status !== "win" && parent.status !== "completed") {
      throw new Error("Kerja tambah can only be added once the project is won");
    }
    return;
  }
  if (!isActiveProjectStatus(parent.status)) {
    throw new Error("Samples can only be added while the project is open or won");
  }
}

/** Samples are never won or lost: there is no quotation to win. */
export function assertSampleStatus(status: ProjectStatus): void {
  if (status === "win" || status === "lose") {
    throw new Error("A sample can only be open, completed or closed");
  }
}

/** New work (release, SPK, SPP) needs a sub-project that is not finished or dropped. */
export function assertSubProjectOpenForWork(project: {
  kind: ProjectKind;
  status: ProjectStatus;
}): void {
  if (project.kind !== "main" && !isActiveProjectStatus(project.status)) {
    throw new Error(
      `This ${SUB_PROJECT_LABELS[project.kind]} is ${project.status === "lose" ? "lost" : "completed or closed"}: reopen it first`,
    );
  }
}

/**
 * How a sub-project counts on its main project:
 * - `won`: kerja tambah the customer accepted; `waiting`: not accepted yet;
 * - `sample`: our cost, with nothing billed for it;
 * - `dropped`: lost, or closed without being finished.
 */
export type SubProjectState = "won" | "waiting" | "sample" | "dropped";

export function subProjectState(
  sub: {
    kind: SubProjectKind;
    status?: ProjectStatus;
    closeReason?: ProjectCloseReason | null;
  },
  hasWonQuotation: boolean,
): SubProjectState {
  if (sub.status === "lose") return "dropped";
  if (sub.status === "close" && sub.closeReason !== "completed") return "dropped";
  if (sub.kind === "sample") return "sample";
  if (hasWonQuotation) return "won";
  return isActiveProjectStatus(sub.status) ? "waiting" : "dropped";
}

/** Qty per main project item on its sub-projects; dropped ones are left out. */
export function combineItemQtys(
  copies: Array<{ sourceItemId: string; qty: string | null; state: SubProjectState }>,
): ProjectCombinedItemOutDto[] {
  const byItem = new Map<string, Record<"won" | "waiting" | "sample", Decimal>>();
  for (const copy of copies) {
    if (copy.state === "dropped" || !copy.qty) continue;
    const row = byItem.get(copy.sourceItemId) ?? {
      won: new Decimal(0),
      waiting: new Decimal(0),
      sample: new Decimal(0),
    };
    row[copy.state] = row[copy.state].add(parseQtyDecimal(copy.qty));
    byItem.set(copy.sourceItemId, row);
  }
  return [...byItem].map(([itemId, row]) => ({
    itemId,
    extraWon: formatDecimal(row.won),
    extraWaiting: formatDecimal(row.waiting),
    sample: formatDecimal(row.sample),
  }));
}

/** One copied item: its ids and qtys on the main project and on the sub-project. */
export type CopiedItem = {
  sourceItemId: string;
  itemId: string;
  /** Null when the main item has no qty yet. */
  sourceQty: string | null;
  qty: string;
};

/** Labour for the new qty, rounded up to 4 decimals so it never becomes 0. */
export function scaleLabourQty(
  totalQty: string,
  sourceQty: string | null,
  qty: string,
): string {
  const from = sourceQty ? parseQtyDecimal(sourceQty) : new Decimal(0);
  if (from.lte(0)) return totalQty;
  return formatDecimal(
    parseQtyDecimal(totalQty)
      .mul(parseQtyDecimal(qty))
      .div(from)
      .toDecimalPlaces(4, Decimal.ROUND_UP),
  );
}

export type SubProjectRabLine = {
  key: string;
  materialItemId: string;
  itemUomId: string;
  totalQty: string;
  unitPrice?: string | null;
  tarifId?: string | null;
  origin?: string | null;
  shopDrawingItemId?: string | null;
  role?: ProjectRabLabourRole | null;
  executor?: ProjectRabLabourExecutor | null;
  sequence?: number | null;
  weightPercent?: number | null;
};

/**
 * Draft RAB lines a sub-project starts with, from the main project's:
 * - priced materials, as starting prices only (the draft RAB recounts the qty
 *   from the sub-project's BOQ and drops materials it does not use);
 * - the labour of every copied item, scaled to the new qty. A sample gets the
 *   making stages only: it is made, not installed.
 */
export function subProjectRabLines(
  kind: SubProjectKind,
  source: SubProjectRabLine[],
  items: CopiedItem[],
): SubProjectRabLine[] {
  const prices = source
    .filter((l) => !isLabourLine(l) && l.unitPrice)
    .map(
      (l): SubProjectRabLine => ({
        key: l.key,
        materialItemId: l.materialItemId,
        itemUomId: l.itemUomId,
        totalQty: l.totalQty,
        unitPrice: l.unitPrice,
        tarifId: l.tarifId ?? null,
      }),
    );
  const labour = items.flatMap((item) =>
    source
      .filter(
        (l) =>
          isLabourLine(l) &&
          l.shopDrawingItemId === item.sourceItemId &&
          (kind === "extra" || labourRole(l) === "making"),
      )
      .map(
        (l): SubProjectRabLine => ({
          ...l,
          key: `${item.itemId}:${rabLineKey(l.materialItemId, l.itemUomId)}`,
          shopDrawingItemId: item.itemId,
          totalQty: scaleLabourQty(l.totalQty, item.sourceQty, item.qty),
        }),
      ),
  );
  return [...prices, ...labour];
}
