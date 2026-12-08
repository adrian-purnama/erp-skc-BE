import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregateBoqLinesToRab,
  assertLabourProcess,
  computeLineTotal,
  evenShares,
  evenTrackShares,
  mergeRabPricing,
  rabLineKey,
  rabQtyWaste,
  stepFromDecimals,
  sumGrandTotal,
  type RabUomPlan,
  unitPriceFromLineTotal,
  rabRowsForPurchasing,
  rabCostFactor,
  rabMoney,
  rabTotalsWithCharges,
} from "./projectRab.planner";

describe("aggregateBoqLinesToRab", () => {
  it("sums same material and UOM across sources", () => {
    const rows = aggregateBoqLinesToRab([
      {
        materialItemId: "m1",
        itemUomId: "u1",
        qtyPerUnit: "2",
        makeQty: "3",
      },
      {
        materialItemId: "m1",
        itemUomId: "u1",
        qtyPerUnit: "1",
        makeQty: "4",
      },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.key, rabLineKey("m1", "u1"));
    assert.equal(rows[0]!.totalQty, "10");
  });

  it("keeps different UOMs as separate rows", () => {
    const rows = aggregateBoqLinesToRab([
      {
        materialItemId: "m1",
        itemUomId: "u1",
        qtyPerUnit: "1",
        makeQty: "1",
      },
      {
        materialItemId: "m1",
        itemUomId: "u2",
        qtyPerUnit: "2",
        makeQty: "1",
      },
    ]);
    assert.equal(rows.length, 2);
    const keys = new Set(rows.map((r) => r.key));
    assert.ok(keys.has(rabLineKey("m1", "u1")));
    assert.ok(keys.has(rabLineKey("m1", "u2")));
  });
});

describe("mergeRabPricing", () => {
  it("preserves price for matching keys and drops obsolete", () => {
    const merged = mergeRabPricing(
      [
        {
          key: "m1:u1",
          materialItemId: "m1",
          itemUomId: "u1",
          totalQty: "5",
          exactQty: "5",
        },
        {
          key: "m2:u1",
          materialItemId: "m2",
          itemUomId: "u1",
          totalQty: "1",
          exactQty: "1",
        },
      ],
      [
        { key: "m1:u1", unitPrice: "100", tarifId: "t1" },
        { key: "m9:u1", unitPrice: "9" },
      ],
    );
    assert.equal(merged.length, 2);
    assert.equal(merged[0]!.unitPrice, "100");
    assert.equal(merged[0]!.tarifId, "t1");
    assert.equal(merged[0]!.totalQty, "5");
    assert.equal(merged[1]!.unitPrice, undefined);
  });
});

describe("computeLineTotal / sumGrandTotal", () => {
  it("multiplies qty × price and sums", () => {
    assert.equal(computeLineTotal("2", "3"), "6");
    assert.equal(computeLineTotal("2", null), null);
    assert.equal(sumGrandTotal(["6", null, "4"]), "10");
    assert.equal(sumGrandTotal([null, null]), null);
  });
});

describe("aggregateBoqLinesToRab with UOM plan", () => {
  const sheet: RabUomPlan = new Map([
    [
      "ply:sheet",
      {
        targetItemUomId: "sheet",
        factor: "1",
        rounding: { step: "1", source: "item", mode: "up" },
      },
    ],
  ]);

  it("rounds the project total once, sharing leftovers across drawings", () => {
    // SD-A: 75 pcs at 1 sheet / 50 pcs = 1.5; SD-B: 0.3 → 1.8 → 2 sheets.
    const rows = aggregateBoqLinesToRab(
      [
        { materialItemId: "ply", itemUomId: "sheet", qtyPerUnit: "0.02", makeQty: "75" },
        { materialItemId: "ply", itemUomId: "sheet", qtyPerUnit: "0.3", makeQty: "1" },
      ],
      sheet,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.exactQty, "1.8");
    assert.equal(rows[0]!.totalQty, "2");
    assert.deepEqual(rows[0]!.rounding, { step: "1", source: "item", mode: "up" });
  });

  it("ignores 8-dp noise from yield division before rounding up", () => {
    // 2 sheets / 3 pcs = 0.66666667 → × 3 = 2.00000001, must stay 2.
    const rows = aggregateBoqLinesToRab(
      [{ materialItemId: "ply", itemUomId: "sheet", qtyPerUnit: "0.66666667", makeQty: "3" }],
      sheet,
    );
    assert.equal(rows[0]!.totalQty, "2");
  });

  it("rounds down or to nearest when the item asks for it", () => {
    // 1.25 plates, step 0.1: up 1.3, nearest 1.3, down 1.2. Step 1: up 2.
    const round = (step: string, mode: "up" | "nearest" | "down") =>
      aggregateBoqLinesToRab(
        [{ materialItemId: "plate", itemUomId: "pc", qtyPerUnit: "1.25", makeQty: "1" }],
        new Map([
          ["plate:pc", { targetItemUomId: "pc", factor: "1", rounding: { step, source: "unit", mode } }],
        ]),
      )[0]!.totalQty;
    assert.equal(round("0.1", "up"), "1.3");
    assert.equal(round("0.1", "nearest"), "1.3");
    assert.equal(round("0.1", "down"), "1.2");
    assert.equal(round("1", "up"), "2");
    assert.equal(round("1", "nearest"), "1");
    assert.equal(round("1", "down"), "1");
  });

  it("buys whole acrylic sheets for 50 pcs at 30 pcs per sheet", () => {
    const rows = aggregateBoqLinesToRab(
      [{ materialItemId: "acr", itemUomId: "sheet", qtyPerUnit: "0.03333333", makeQty: "50" }],
      new Map([
        ["acr:sheet", { targetItemUomId: "sheet", factor: "1", rounding: { step: "1", source: "item", mode: "up" } }],
      ]),
    );
    assert.equal(rows[0]!.totalQty, "2");
  });

  it("does not round up when the need is already whole", () => {
    const rows = aggregateBoqLinesToRab(
      [{ materialItemId: "paint", itemUomId: "l", qtyPerUnit: "2.5", makeQty: "4" }],
      new Map([
        ["paint:l", { targetItemUomId: "l", factor: "1", rounding: { step: "1", source: "item", mode: "up" } }],
      ]),
    );
    assert.equal(rows[0]!.totalQty, "10");
  });

  it("converts to the base UOM before summing", () => {
    // 1 sheet = 2.88 m²; base is m², 2 decimals fallback.
    const plan: RabUomPlan = new Map([
      ["ply:sheet", { targetItemUomId: "m2", factor: "2.88", rounding: { step: "0.01", source: "unit", mode: "up" } }],
      ["ply:m2", { targetItemUomId: "m2", factor: "1", rounding: { step: "0.01", source: "unit", mode: "up" } }],
    ]);
    const rows = aggregateBoqLinesToRab(
      [
        { materialItemId: "ply", itemUomId: "sheet", qtyPerUnit: "1", makeQty: "1" },
        { materialItemId: "ply", itemUomId: "m2", qtyPerUnit: "0.333", makeQty: "1" },
      ],
      plan,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.key, rabLineKey("ply", "m2"));
    assert.equal(rows[0]!.exactQty, "3.213");
    assert.equal(rows[0]!.totalQty, "3.22");
  });

  it("buys whole sheets when sheet has 0 decimals on an m² base", () => {
    // 0 decimals on sheet = 2.88 m² step: 3.213 m² → 2 sheets = 5.76 m².
    const plan: RabUomPlan = new Map([
      ["ply:m2", { targetItemUomId: "m2", factor: "1", rounding: { step: "2.88", source: "item", mode: "up" } }],
    ]);
    const rows = aggregateBoqLinesToRab(
      [{ materialItemId: "ply", itemUomId: "m2", qtyPerUnit: "3.213", makeQty: "1" }],
      plan,
    );
    assert.equal(rows[0]!.totalQty, "5.76");
  });

  it("leaves qty unrounded without a plan", () => {
    const rows = aggregateBoqLinesToRab([
      { materialItemId: "m", itemUomId: "u", qtyPerUnit: "0.02", makeQty: "75" },
    ]);
    assert.equal(rows[0]!.totalQty, "1.5");
    assert.equal(rows[0]!.exactQty, "1.5");
    assert.equal(rows[0]!.rounding, undefined);
  });
});

describe("stepFromDecimals", () => {
  it("turns UOM decimals into a step", () => {
    assert.equal(stepFromDecimals(0), "1");
    assert.equal(stepFromDecimals(2), "0.01");
    assert.equal(stepFromDecimals(8), "0.00000001");
  });
});

describe("rabQtyWaste", () => {
  it("is purchase minus need, negative when rounded down", () => {
    assert.equal(rabQtyWaste("1.8", "2"), "0.2");
    assert.equal(rabQtyWaste("18.75", "18"), "-0.75");
    assert.equal(rabQtyWaste(undefined, "3"), null);
  });
});

describe("unitPriceFromLineTotal", () => {
  it("divides the line total by the purchase qty", () => {
    assert.equal(unitPriceFromLineTotal("21", "16380000"), "780000");
    const price = unitPriceFromLineTotal("21", "1000000");
    assert.equal(computeLineTotal("21", price)?.split(".")[0], "1000000");
  });

  it("rejects a zero qty", () => {
    assert.throws(() => unitPriceFromLineTotal("0", "100"));
  });
});

describe("mergeRabPricing price mode", () => {
  it("keeps a line typed by total in total mode", () => {
    const merged = mergeRabPricing(
      [
        {
          key: "m1:u1",
          materialItemId: "m1",
          itemUomId: "u1",
          totalQty: "21",
          exactQty: "20.4",
        },
      ],
      [{ key: "m1:u1", unitPrice: "1000", priceByTotal: true }],
    );
    assert.equal(merged[0]!.priceByTotal, true);
  });
});

describe("rabRowsForPurchasing", () => {
  it("merges a labour item costed to several drawings into one material×UOM row", () => {
    const rows = rabRowsForPurchasing([
      { materialItemId: "jasa", itemUomId: "pcs", totalQty: "10", unitPrice: "100" },
      { materialItemId: "jasa", itemUomId: "pcs", totalQty: "30", unitPrice: "200" },
      { materialItemId: "plate", itemUomId: "sht", totalQty: "5", unitPrice: null },
    ]);
    assert.deepEqual(rows, [
      { key: "jasa:pcs", materialItemId: "jasa", itemUomId: "pcs", qty: "40", unitPrice: "175" },
      { key: "plate:sht", materialItemId: "plate", itemUomId: "sht", qty: "5", unitPrice: null },
    ]);
  });
});

describe("RAB charges", () => {
  const charges = [
    { category: "tax" as const, label: "PPN", kind: "percent" as const, rate: "11", amount: "0" },
    { category: "delivery" as const, label: "Ongkir", kind: "fixed" as const, rate: null, amount: "100" },
  ];

  it("prices percent rows on the subtotal and adds them to the grand total", () => {
    const out = rabTotalsWithCharges("1000", charges);
    assert.equal(out.chargesTotal, "210");
    assert.equal(out.charges[0]!.amount, "110");
    assert.equal(out.grandTotal, "1210");
    assert.equal(out.taxTotal, "110");
    assert.equal(out.cost, "1100");
  });

  it("keeps grand total null while nothing is priced", () => {
    assert.equal(rabTotalsWithCharges(null, charges).grandTotal, null);
  });

  it("spreads non-tax charges as a cost factor (PPN is not a cost)", () => {
    assert.equal(rabCostFactor("1000", charges), "1.1");
    assert.equal(rabCostFactor("1000", []), "1");
    assert.equal(rabCostFactor("0", charges), "1");
  });

  it("rounds each line to whole rupiah before summing", () => {
    const lines = [
      { totalQty: "3", unitPrice: "1000.333" },
      { totalQty: "7", unitPrice: "2500.5" },
    ];
    const out = rabMoney(lines, charges);
    // 3001 + 17504 (17503.5 half up)
    assert.equal(out.subtotal, "20505");
    assert.equal(out.grandTotal, "22861");
    assert.equal(out.cost, "20605");
  });
});

describe("assertLabourProcess", () => {
  const making = (key: string, sequence: number | null, weightPercent: number | null = 50) => ({
    key,
    role: "making" as const,
    executor: "inhouse" as const,
    sequence,
    weightPercent,
  });
  const install = {
    key: "i",
    role: "install" as const,
    executor: "vendor" as const,
    sequence: 1,
    weightPercent: 100,
  };

  it("accepts making 1..n in any row order plus install 1..n", () => {
    assertLabourProcess([making("b", 2), making("a", 1), install]);
  });

  it("rejects repeated or gapped sequence", () => {
    assert.throws(() => assertLabourProcess([making("a", 1), making("b", 1)]), /1 to 2/);
    assert.throws(() => assertLabourProcess([making("a", 1), making("b", 3)]), /1 to 2/);
  });

  it("rejects making without sequence or weight", () => {
    assert.throws(() => assertLabourProcess([making("a", null)]), /needs a sequence/);
    assert.throws(() => assertLabourProcess([making("a", 1, null)]), /needs a sequence/);
  });

  it("checks install as its own track", () => {
    assert.throws(
      () => assertLabourProcess([making("a", 1), { ...install, sequence: 2 }]),
      /Install labour sequence must run 1 to 1/,
    );
    assert.throws(
      () => assertLabourProcess([making("a", 1), { ...install, weightPercent: null }]),
      /needs a sequence and weight/,
    );
  });
});

describe("evenShares", () => {
  it("splits 100 into whole numbers, remainder first", () => {
    assert.deepEqual(evenShares(1), [100]);
    assert.deepEqual(evenShares(2), [50, 50]);
    assert.deepEqual(evenShares(3), [34, 33, 33]);
    assert.deepEqual(evenShares(0), []);
    for (const n of [1, 3, 6, 7, 11]) {
      assert.equal(evenShares(n).reduce((a, b) => a + b, 0), 100);
    }
  });
});

describe("evenTrackShares", () => {
  const line = (
    key: string,
    drawing: string,
    role: "making" | "install",
    sequence: number,
  ) => ({
    key,
    origin: "labour",
    role,
    sequence,
    shopDrawingItemId: drawing,
    weightPercent: 90 as number | undefined,
  });

  it("re-shares only the given drawing's track, in sequence order", () => {
    const out = evenTrackShares(
      [
        line("b", "d1", "making", 2),
        line("a", "d1", "making", 1),
        line("c", "d1", "making", 3),
        line("i", "d1", "install", 1),
        line("x", "d2", "making", 1),
        { key: "m", origin: "lock", weightPercent: undefined },
      ],
      "d1",
      "making",
    );
    const share = new Map(out.map((l) => [l.key, l.weightPercent]));
    assert.equal(share.get("a"), 34);
    assert.equal(share.get("b"), 33);
    assert.equal(share.get("c"), 33);
    assert.equal(share.get("i"), 90);
    assert.equal(share.get("x"), 90);
    assert.equal(share.get("m"), undefined);
  });
});
