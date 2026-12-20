import Decimal from "decimal.js";
import { formatDecimal, parseQtyDecimal } from "../../utils/decimal";
import {
  type BoqLike,
  collectSourceLines,
  type RabUomPlan,
  resolveRabTarget,
} from "../project";

export const LABOUR_LINE_KEY = "labour";
export const DEFAULT_LABOUR_DESCRIPTION = "Installation & labour";
export const DEFAULT_ITEM_UOM = "unit";
export const DEFAULT_LABOUR_UOM = "lot";

export type QuotationDiscountType = "percent" | "amount";

export type PlannerLine = {
  key: string;
  kind: "item" | "labour";
  shopDrawingItemId?: string;
  shopDrawingFileId?: string;
  description: string;
  qty: string;
  uom: string;
  costUnitPrice: string;
  unitPrice: string;
  priceOverridden: boolean;
  /** False while no locked RAB costs this line: costUnitPrice is 0 and the price is typed. */
  costKnown: boolean;
};

/** A live shop drawing item to quote: its qty, and the BOQ a locked RAB costs it by. */
export type SeedItem = {
  shopDrawingItemId: string;
  /** The item's current drawing file, when one is uploaded. */
  shopDrawingFileId?: string;
  /** Kode; lines are ordered by it, then by name. */
  itemCode?: string;
  itemName: string;
  makeQty: string;
  /** The item's counted BOQ (current drawing), when it has one. */
  boq?: Omit<BoqLike, "makeQty">;
};

export type SeedRabLine = {
  key: string;
  totalQty: string;
  /** Need before rounding; rounding waste is spread over drawings by it. */
  exactQty?: string | null;
  unitPrice?: string | null;
  origin?: string | null;
  /** Labour costed to one shop drawing item; absent = project-wide labour. */
  shopDrawingItemId?: string | null;
};

export type QuotationCharge = {
  key: string;
  label: string;
  /** Added to or deducted from the total; absent = add. */
  sign?: "add" | "deduct";
  /** Printed reason, e.g. "pembayaran tunai". */
  note?: string;
  kind: "percent" | "fixed";
  value: string;
  enabled: boolean;
};

/** A charge with sign and reason filled in. */
export type ResolvedQuotationCharge = QuotationCharge & { sign: "add" | "deduct"; note: string };

/** A charge with its signed rupiah amount (negative when deducted, 0 when disabled). */
export type QuotationChargeTotal = ResolvedQuotationCharge & { amount: string };

export type QuotationTotals = {
  /** Σ known line costs; see costComplete. */
  costTotal: string;
  /** Every line has a RAB cost, so costTotal and margin mean something. */
  costComplete: boolean;
  subtotal: string;
  discountAmount: string;
  taxBase: string;
  charges: QuotationChargeTotal[];
  /** Σ enabled charges, deductions negative. */
  chargesTotal: string;
  grandTotal: string;
  margin: string;
};

/** New quotations start with PPN 11% (it can be switched off, renamed or retuned). */
export const DEFAULT_QUOTATION_CHARGES: readonly QuotationCharge[] = [
  { key: "ppn", label: "PPN", sign: "add", note: "", kind: "percent", value: "11", enabled: true },
];

/** The quotation's charges; old revisions only had a PPN percent. */
export function quotationCharges(doc: {
  charges?: QuotationCharge[] | null;
  taxPercent?: string | null;
}): ResolvedQuotationCharge[] {
  if (doc.charges) {
    return doc.charges.map((c) => ({ ...c, sign: c.sign ?? "add", note: c.note ?? "" }));
  }
  const tax = doc.taxPercent ?? "11";
  return [
    {
      key: "ppn",
      label: "PPN",
      sign: "add",
      note: "",
      kind: "percent",
      value: tax,
      enabled: parseQtyDecimal(tax).gt(0),
    },
  ];
}

/**
 * Printed label: "PPN 11%" for a percent charge, the label alone when fixed,
 * then the reason in brackets: "Potongan 5% (pembayaran tunai)".
 */
export function chargeLabel(
  c: Pick<QuotationCharge, "label" | "kind" | "value" | "note">,
): string {
  const base = c.kind === "percent" ? `${c.label} ${c.value}%` : c.label;
  const note = c.note?.trim();
  return note ? `${base} (${note})` : base;
}

export function quotationNumber(projectNumber: string, revision: number): string {
  return `QUO/${projectNumber}/R${revision}`;
}

/** Default subject of kerja tambah: "Kerja Tambah 1 - {main project}". */
export function kerjaTambahSubject(projectNumber: string, mainProjectName: string): string {
  const seq = /-KT(\d+)$/.exec(projectNumber)?.[1];
  return `Kerja Tambah${seq ? ` ${seq}` : ""} - ${mainProjectName}`;
}

/**
 * Kerja tambah items start at the price, description and UOM the customer
 * already agreed to: each copied item takes the main won quotation's line of
 * the item it was copied from. Marked as typed, so cost × markup does not
 * replace the price. Items that are new, or were not quoted, are left out.
 */
export function mainQuotationLines(
  items: Array<{ id: string; sourceItemId: string | null }>,
  mainLines: PlannerLine[],
): PlannerLine[] {
  const bySource = new Map(
    mainLines.flatMap((l) =>
      l.kind === "item" && l.shopDrawingItemId ? [[l.shopDrawingItemId, l] as const] : [],
    ),
  );
  return items.flatMap((item) => {
    const line = item.sourceItemId ? bySource.get(item.sourceItemId) : undefined;
    return line
      ? [{ ...line, key: itemLineKey(item.id), shopDrawingItemId: item.id, priceOverridden: true }]
      : [];
  });
}

/** One quotation line per shop drawing item. Lines saved before were `boq:<fileId>`. */
export function itemLineKey(shopDrawingItemId: string): string {
  return `item:${shopDrawingItemId}`;
}

function rupiah(d: Decimal): string {
  return d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0);
}

/** cost × (1 + markup%), rounded to whole rupiah. */
export function sellPriceFromCost(costUnitPrice: string, markupPercent: string): string {
  const cost = parseQtyDecimal(costUnitPrice);
  const factor = new Decimal(1).add(parseQtyDecimal(markupPercent).div(100));
  return rupiah(cost.mul(factor));
}

/**
 * Cost of one unit of a drawing = Σ qtyPerUnit (in RAB UOM) × RAB cost per
 * needed unit. `priceByKey` already carries the rounding-waste share.
 */
export function boqUnitCost(
  boq: Omit<BoqLike, "makeQty">,
  priceByKey: Map<string, string>,
  plan?: RabUomPlan,
): string {
  let sum = new Decimal(0);
  for (const row of collectSourceLines([{ ...boq, makeQty: "1" }])) {
    const target = resolveRabTarget(row.materialItemId, row.itemUomId, plan);
    const price = priceByKey.get(target.key);
    if (price === undefined) {
      throw new Error(`RAB has no price for material line ${target.key}`);
    }
    sum = sum.add(
      parseQtyDecimal(row.qtyPerUnit)
        .mul(target.factor)
        .mul(parseQtyDecimal(price)),
    );
  }
  return formatDecimal(sum);
}

/** unitPrice × totalQty / exactQty: purchase cost spread over the real need. */
function costPerNeededUnit(line: SeedRabLine, unitPrice: string): string {
  if (!line.exactQty) return unitPrice;
  const exact = parseQtyDecimal(line.exactQty);
  if (exact.isZero()) return unitPrice;
  return formatDecimal(
    parseQtyDecimal(unitPrice)
      .mul(parseQtyDecimal(line.totalQty))
      .div(exact),
  );
}

/**
 * One line per live item with a qty (item qty, the same qty its BOQ uses).
 * With no locked RAB (`rabLines` null) nothing is costed and prices are typed.
 * With one, an item is costed by its BOQ materials plus its own labour spread
 * over its units; an item with neither stays unpriced. Descriptions, UOM and
 * typed prices carry over from `previous` by key, else by item (older
 * revisions keyed lines by drawing file). Project-wide labour, or labour on an
 * item that is not quoted, becomes one labour line.
 */
export function buildSeedLines(input: {
  items: SeedItem[];
  rabLines: SeedRabLine[] | null;
  markupPercent: string;
  previous?: PlannerLine[];
  plan?: RabUomPlan;
  /** RAB charges spread over every cost: (subtotal + charges) / subtotal. */
  chargeFactor?: string;
}): PlannerLine[] {
  // A ratio, not a qty: (subtotal + charges) / subtotal often has far more
  // than the 8 decimals parseQtyDecimal allows.
  const factor = new Decimal(input.chargeFactor ?? "1");
  const priceByKey = new Map<string, string>();
  const labourByItem = new Map<string, Decimal>();
  for (const line of input.rabLines ?? []) {
    if (!line.unitPrice) continue;
    if (line.origin === "labour") {
      const itemId = line.shopDrawingItemId ?? "";
      labourByItem.set(
        itemId,
        (labourByItem.get(itemId) ?? new Decimal(0)).add(
          parseQtyDecimal(line.totalQty)
            .mul(parseQtyDecimal(line.unitPrice))
            .mul(factor),
        ),
      );
      continue;
    }
    priceByKey.set(
      line.key,
      formatDecimal(
        parseQtyDecimal(costPerNeededUnit(line, line.unitPrice)).mul(factor),
      ),
    );
  }

  const quoted = input.items.filter((i) => parseQtyDecimal(i.makeQty).gt(0));
  const quotedIds = new Set(quoted.map((i) => i.shopDrawingItemId));

  let labourCost = new Decimal(0);
  let hasLabour = false;
  for (const [itemId, cost] of labourByItem) {
    if (itemId && quotedIds.has(itemId)) continue;
    hasLabour = true;
    labourCost = labourCost.add(cost);
  }

  const prevByKey = new Map((input.previous ?? []).map((l) => [l.key, l]));
  const prevByItem = new Map<string, PlannerLine>();
  for (const l of input.previous ?? []) {
    if (l.kind === "item" && l.shopDrawingItemId && !prevByItem.has(l.shopDrawingItemId)) {
      prevByItem.set(l.shopDrawingItemId, l);
    }
  }
  const carry = (line: PlannerLine): PlannerLine => {
    const prev =
      prevByKey.get(line.key) ??
      (line.shopDrawingItemId ? prevByItem.get(line.shopDrawingItemId) : undefined);
    if (!prev) return line;
    return {
      ...line,
      description: prev.description,
      uom: prev.uom,
      ...(prev.priceOverridden
        ? { unitPrice: prev.unitPrice, priceOverridden: true }
        : {}),
    };
  };

  const sorted = [...quoted].sort((a, b) => {
    const byCode = (a.itemCode ?? "").localeCompare(b.itemCode ?? "", undefined, {
      numeric: true,
    });
    if (byCode !== 0) return byCode;
    return a.itemName.localeCompare(b.itemName);
  });

  const out: PlannerLine[] = [];
  for (const item of sorted) {
    const units = parseQtyDecimal(item.makeQty);
    const labour = labourByItem.get(item.shopDrawingItemId);
    const costKnown = input.rabLines !== null && (Boolean(item.boq) || Boolean(labour));
    let costUnitPrice = "0";
    if (costKnown) {
      const materials = item.boq
        ? parseQtyDecimal(boqUnitCost(item.boq, priceByKey, input.plan))
        : new Decimal(0);
      costUnitPrice = formatDecimal(
        materials.add(labour ? labour.div(units) : new Decimal(0)),
      );
    }
    out.push(
      carry({
        key: itemLineKey(item.shopDrawingItemId),
        kind: "item",
        shopDrawingItemId: item.shopDrawingItemId,
        ...(item.shopDrawingFileId ? { shopDrawingFileId: item.shopDrawingFileId } : {}),
        description: item.itemName,
        qty: formatDecimal(units),
        uom: DEFAULT_ITEM_UOM,
        costUnitPrice,
        unitPrice: costKnown ? sellPriceFromCost(costUnitPrice, input.markupPercent) : "0",
        priceOverridden: false,
        costKnown,
      }),
    );
  }

  if (hasLabour) {
    const costUnitPrice = formatDecimal(labourCost);
    out.push(
      carry({
        key: LABOUR_LINE_KEY,
        kind: "labour",
        description: DEFAULT_LABOUR_DESCRIPTION,
        qty: "1",
        uom: DEFAULT_LABOUR_UOM,
        costUnitPrice,
        unitPrice: sellPriceFromCost(costUnitPrice, input.markupPercent),
        priceOverridden: false,
        costKnown: true,
      }),
    );
  }

  return out;
}

/** Recompute non-overridden sell prices after a markup change. */
export function repriceLines(
  lines: PlannerLine[],
  markupPercent: string,
): PlannerLine[] {
  return lines.map((l) =>
    l.priceOverridden || !l.costKnown
      ? l
      : { ...l, unitPrice: sellPriceFromCost(l.costUnitPrice, markupPercent) },
  );
}

export function lineTotal(line: { qty: string; unitPrice: string }): string {
  return rupiah(parseQtyDecimal(line.qty).mul(parseQtyDecimal(line.unitPrice)));
}

export function computeTotals(input: {
  lines: Array<{ qty: string; unitPrice: string; costUnitPrice: string; costKnown?: boolean }>;
  discountType: QuotationDiscountType;
  discountValue: string;
  charges: QuotationCharge[];
}): QuotationTotals {
  let subtotal = new Decimal(0);
  let cost = new Decimal(0);
  let costComplete = true;
  for (const line of input.lines) {
    subtotal = subtotal.add(lineTotal(line));
    if (line.costKnown === false) {
      costComplete = false;
      continue;
    }
    cost = cost.add(
      parseQtyDecimal(line.qty).mul(parseQtyDecimal(line.costUnitPrice)),
    );
  }

  const value = parseQtyDecimal(input.discountValue);
  let discount =
    input.discountType === "percent"
      ? new Decimal(rupiah(subtotal.mul(value).div(100)))
      : new Decimal(rupiah(value));
  if (discount.gt(subtotal)) discount = subtotal;

  const taxBase = subtotal.sub(discount);
  // Every percent line is on the DPP, so lines never compound on each other.
  let chargesTotal = new Decimal(0);
  const charges = input.charges.map((raw): QuotationChargeTotal => {
    const c = { ...raw, sign: raw.sign ?? "add", note: raw.note ?? "" };
    if (!c.enabled) return { ...c, amount: "0" };
    const size = new Decimal(
      c.kind === "percent"
        ? rupiah(taxBase.mul(parseQtyDecimal(c.value)).div(100))
        : rupiah(parseQtyDecimal(c.value)),
    );
    const amount = c.sign === "deduct" ? size.neg() : size;
    chargesTotal = chargesTotal.add(amount);
    return { ...c, amount: rupiah(amount) };
  });
  // Deductions can at most bring the total to zero.
  const grand = Decimal.max(taxBase.add(chargesTotal), 0);

  return {
    costTotal: rupiah(cost),
    costComplete,
    subtotal: rupiah(subtotal),
    discountAmount: rupiah(discount),
    taxBase: rupiah(taxBase),
    charges,
    chargesTotal: rupiah(grand.sub(taxBase)),
    grandTotal: rupiah(grand),
    margin: rupiah(taxBase.sub(cost)),
  };
}

export const UNCATEGORIZED_SECTION = "LAIN-LAIN";
export const LABOUR_SECTION = "JASA";

export type QuotationSection = {
  title: string;
  /** Indexes into the quotation's `lines`, in printed order. */
  lineIndexes: number[];
  subtotal: string;
};

/**
 * Category sections for printing. Empty when no item line has a category
 * (the quotation prints flat as before). Otherwise: categories A→Z, then
 * uncategorized items as LAIN-LAIN, then labour lines as JASA.
 */
export function buildQuotationSections(
  lines: Array<{
    kind: "item" | "labour";
    category: string | null;
    qty: string;
    unitPrice: string;
  }>,
): QuotationSection[] {
  if (!lines.some((l) => l.kind === "item" && l.category)) return [];

  const byTitle = new Map<string, number[]>();
  lines.forEach((line, idx) => {
    const title =
      line.kind === "labour"
        ? LABOUR_SECTION
        : (line.category ?? UNCATEGORIZED_SECTION);
    const list = byTitle.get(title) ?? [];
    list.push(idx);
    byTitle.set(title, list);
  });

  const rank = (title: string) =>
    title === LABOUR_SECTION ? 2 : title === UNCATEGORIZED_SECTION ? 1 : 0;
  return [...byTitle.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([title, lineIndexes]) => ({
      title,
      lineIndexes,
      subtotal: rupiah(
        lineIndexes.reduce(
          (sum, i) => sum.plus(lineTotal(lines[i]!)),
          new Decimal(0),
        ),
      ),
    }));
}

/** "5900000" → "5.900.000" for messages. */
function idr(amount: string): string {
  return amount.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Why winning / re-issuing this quotation needs an explicit OK. */
export type QuotationRabRisk = {
  /** Null while the project has no locked RAB. */
  currentRabRevision: number | null;
  /** Priced from an older RAB revision than the current one, or by hand before the lock. */
  outdated: boolean;
  /** Current RAB cost (excl. PPN); null when the RAB has no priced line. */
  costNow: string | null;
  /** Quotation price before PPN − current RAB cost. */
  marginNow: string | null;
  /** Plain sentences; empty when there is nothing to confirm. */
  reasons: string[];
};

/**
 * Compare an issued quotation with today's RAB: a quotation priced on an old
 * revision, or one that now loses money, must not be won or re-issued silently.
 */
export function quotationRabRisk(input: {
  /** Null: priced by hand before the RAB was locked. */
  quotedRabRevision: number | null;
  /** Null: no locked RAB yet. */
  currentRabRevision: number | null;
  taxBase: string;
  costNow: string | null;
}): QuotationRabRisk {
  const outdated =
    input.currentRabRevision !== null &&
    input.quotedRabRevision !== input.currentRabRevision;
  const marginNow =
    input.costNow === null
      ? null
      : rupiah(parseQtyDecimal(input.taxBase).sub(new Decimal(input.costNow)));
  const reasons: string[] = [];
  if (outdated && input.quotedRabRevision === null) {
    reasons.push(
      `Priced by hand before the RAB was locked; the RAB is now at rev ${input.currentRabRevision}.`,
    );
  } else if (outdated) {
    reasons.push(
      `Priced from RAB rev ${input.quotedRabRevision}; the RAB is now at rev ${input.currentRabRevision}.`,
    );
  }
  if (marginNow !== null && new Decimal(marginNow).lt(0)) {
    reasons.push(
      `At today's RAB cost (Rp ${idr(input.costNow!)}) this price loses Rp ${idr(new Decimal(marginNow).neg().toFixed(0))} before PPN.`,
    );
  }
  return {
    currentRabRevision: input.currentRabRevision,
    outdated,
    costNow: input.costNow,
    marginNow,
    reasons,
  };
}
