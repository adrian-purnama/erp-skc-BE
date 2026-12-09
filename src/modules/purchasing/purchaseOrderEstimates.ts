import type { PurchaseChargeAmountsDto } from "../../dto/charge.dto";
import type { PurchaseCharge } from "../../models/charge.schema";
import type { PurchaseOrderInterface } from "../../models/purchaseOrder.model";
import { priceStoredCharges, type ChargeCategory } from "../../utils/charges";

type EstimatedOrder = Pick<PurchaseOrderInterface, "total" | "estimatedCharges" | "estimates">;

/** Stored estimate rows; the short-lived per-category amounts read as fixed rows. */
function storedEstimates(doc: EstimatedOrder): PurchaseCharge[] {
  if ((doc.estimatedCharges ?? []).length > 0) return doc.estimatedCharges!;
  const legacy = doc.estimates;
  if (!legacy) return [];
  return (
    [
      ["tax", "Pajak", legacy.tax],
      ["delivery", "Pengiriman", legacy.delivery],
      ["other", "Lainnya", legacy.other],
    ] as const
  ).flatMap(([category, label, amount]) =>
    amount ? [{ category, label, kind: "fixed" as const, rate: null, amount }] : [],
  );
}

/** The PO estimates tax (PPN), even at 0%. */
export function hasTaxEstimate(doc: EstimatedOrder): boolean {
  return storedEstimates(doc).some((c) => c.category === "tax");
}

/** Estimate rows priced on the current goods total, per category and in total. */
export function estimatesOf(doc: EstimatedOrder) {
  const priced = priceStoredCharges(doc.total, storedEstimates(doc));
  const has = (c: ChargeCategory) => priced.charges.some((x) => x.category === c);
  const amounts: PurchaseChargeAmountsDto = {
    tax: has("tax") ? priced.byCategory.tax : null,
    delivery: has("delivery") ? priced.byCategory.delivery : null,
    other: has("other") ? priced.byCategory.other : null,
  };
  return { charges: priced.charges, amounts, total: priced.total };
}
