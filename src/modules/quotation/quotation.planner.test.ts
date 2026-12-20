import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  quotationRabRisk,
  itemLineKey,
  buildQuotationSections,
  buildSeedLines,
  DEFAULT_QUOTATION_CHARGES,
  chargeLabel,
  computeTotals,
  kerjaTambahSubject,
  mainQuotationLines,
  quotationCharges,
  LABOUR_LINE_KEY,
  quotationNumber,
  repriceLines,
  sellPriceFromCost,
  type PlannerLine,
  type SeedItem,
} from "./quotation.planner";
import { toRoman } from "../../utils/document/text";
import { rabCostFactor, rabLineKey } from "../project";

function boq(
  fileId: string,
  itemId: string,
  name: string,
  makeQty: string,
  lines: Array<[string, string, string]>,
): SeedItem {
  return {
    shopDrawingItemId: itemId,
    shopDrawingFileId: fileId,
    itemName: name,
    makeQty,
    boq: {
      other: {
        lines: lines.map(([m, u, q]) => ({
          materialItemId: m,
          itemUomId: u,
          qtyPerUnit: q,
        })),
      },
    },
  };
}

/** An item with a qty but no BOQ (not costed by any RAB yet). */
function bare(itemId: string, name: string, makeQty: string, code?: string): SeedItem {
  return { shopDrawingItemId: itemId, itemName: name, makeQty, ...(code ? { itemCode: code } : {}) };
}

describe("kerja tambah quotation", () => {
  const mainLine = (itemId: string, unitPrice: string): PlannerLine => ({
    key: itemLineKey(itemId),
    kind: "item",
    shopDrawingItemId: itemId,
    shopDrawingFileId: `${itemId}-file`,
    description: `Agreed ${itemId}`,
    qty: "20",
    uom: "set",
    costUnitPrice: "700",
    unitPrice,
    priceOverridden: false,
    costKnown: true,
  });

  it("starts copied items at the main won price; new items stay unpriced", () => {
    const previous = mainQuotationLines(
      [
        { id: "kt1", sourceItemId: "m1" },
        { id: "kt2", sourceItemId: "gone" },
        { id: "kt3", sourceItemId: null },
      ],
      [mainLine("m1", "1500000"), mainLine("m2", "9")],
    );
    const items = [
      { shopDrawingItemId: "kt1", itemCode: "A1", itemName: "Cabinet", makeQty: "5" },
      { shopDrawingItemId: "kt3", itemCode: "A2", itemName: "New sign", makeQty: "1" },
    ];
    const lines = buildSeedLines({ items, rabLines: null, markupPercent: "0", previous });
    assert.deepEqual(
      lines.map((l) => [l.key, l.description, l.qty, l.uom, l.unitPrice, l.priceOverridden]),
      [
        ["item:kt1", "Agreed m1", "5", "set", "1500000", true],
        ["item:kt3", "New sign", "1", "unit", "0", false],
      ],
    );
    // The agreed price survives a resync and a markup change.
    const resynced = buildSeedLines({ items, rabLines: null, markupPercent: "30", previous: lines });
    assert.equal(repriceLines(resynced, "30")[0]!.unitPrice, "1500000");
  });

  it("names the subject after the number and the main project", () => {
    assert.equal(kerjaTambahSubject("PRJ/XII/2026/0004-KT2", "Klinik Sentosa"), "Kerja Tambah 2 - Klinik Sentosa");
  });
});

describe("quotationNumber", () => {
  it("formats project number and revision", () => {
    assert.equal(quotationNumber("PRJ-001", 2), "QUO/PRJ-001/R2");
  });
});

describe("sellPriceFromCost", () => {
  it("applies markup and rounds to whole rupiah", () => {
    assert.equal(sellPriceFromCost("1000", "25"), "1250");
    assert.equal(sellPriceFromCost("333.5", "0"), "334");
  });
});

describe("buildSeedLines", () => {
  const rabLines = [
    { key: rabLineKey("m1", "u1"), totalQty: "10", unitPrice: "100" },
    { key: rabLineKey("m2", "u2"), totalQty: "4", unitPrice: "50" },
    { key: "l1:u", totalQty: "2", unitPrice: "300", origin: "labour" },
  ];

  it("prices one line per BOQ plus a labour lump sum", () => {
    const lines = buildSeedLines({
      items: [
        boq("f1", "i1", "Sign A", "2", [["m1", "u1", "3"], ["m2", "u2", "2"]]),
      ],
      rabLines,
      markupPercent: "10",
    });
    assert.equal(lines.length, 2);
    const item = lines[0]!;
    assert.equal(item.key, itemLineKey("i1"));
    assert.equal(item.costKnown, true);
    assert.equal(item.qty, "2");
    assert.equal(item.costUnitPrice, "400");
    assert.equal(item.unitPrice, "440");
    const labour = lines[1]!;
    assert.equal(labour.key, LABOUR_LINE_KEY);
    assert.equal(labour.costUnitPrice, "600");
    assert.equal(labour.unitPrice, "660");
  });

  it("spreads RAB charges over item and labour cost", () => {
    const lines = buildSeedLines({
      items: [
        boq("f1", "i1", "Sign A", "2", [["m1", "u1", "3"], ["m2", "u2", "2"]]),
      ],
      rabLines,
      markupPercent: "0",
      chargeFactor: "1.1",
    });
    assert.equal(lines[0]!.costUnitPrice, "440");
    assert.equal(lines[1]!.costUnitPrice, "660");
  });

  it("accepts a charge factor with more than 8 decimals", () => {
    // 10,670,000 subtotal + 200,000 ongkir (PPN 11% is not a cost) → 1.01874414245548…
    const chargeFactor = rabCostFactor("10670000", [
      { label: "PPN 11%", kind: "percent", rate: "11", amount: "0" },
      { label: "Ongkir", kind: "fixed", rate: null, amount: "200000" },
    ]);
    const lines = buildSeedLines({
      items: [
        boq("f1", "i1", "Sign A", "2", [["m1", "u1", "3"], ["m2", "u2", "2"]]),
      ],
      rabLines,
      markupPercent: "0",
      chargeFactor,
    });
    assert.equal(lines[0]!.costUnitPrice, "407.49765699");
    assert.equal(lines[0]!.unitPrice, "407");
    assert.equal(lines[1]!.unitPrice, "611");
  });

  it("spreads shop drawing labour over that drawing's units", () => {
    const lines = buildSeedLines({
      items: [
        boq("f1", "i1", "Sign A", "2", [["m1", "u1", "3"], ["m2", "u2", "2"]]),
      ],
      rabLines: [
        ...rabLines.slice(0, 2),
        {
          key: "i1:l1:u",
          totalQty: "2",
          unitPrice: "300",
          origin: "labour",
          shopDrawingItemId: "i1",
        },
        {
          key: "i9:l1:u",
          totalQty: "1",
          unitPrice: "50",
          origin: "labour",
          shopDrawingItemId: "i9",
        },
      ],
      markupPercent: "0",
    });
    assert.equal(lines.length, 2);
    // 400 materials + 600 labour / 2 units
    assert.equal(lines[0]!.costUnitPrice, "700");
    // Drawing i9 is not quoted, so its labour stays a lump sum.
    assert.equal(lines[1]!.key, LABOUR_LINE_KEY);
    assert.equal(lines[1]!.costUnitPrice, "50");
  });

  it("orders drawing lines by kode (SA2 before SA10), then name", () => {
    const lines = buildSeedLines({
      items: [
        { ...boq("f1", "i1", "Alpha", "1", [["m1", "u1", "1"]]), itemCode: "SA10" },
        { ...boq("f2", "i2", "Zulu", "1", [["m1", "u1", "1"]]), itemCode: "SA2" },
      ],
      rabLines,
      markupPercent: "0",
    });
    assert.deepEqual(
      lines.filter((l) => l.kind === "item").map((l) => l.description),
      ["Zulu", "Alpha"],
    );
  });

  it("quotes items before any RAB: item qty, no cost, price to be typed", () => {
    const lines = buildSeedLines({
      items: [bare("i2", "Pylon", "3", "SA2"), bare("i1", "Totem", "1", "SA1")],
      rabLines: null,
      markupPercent: "20",
    });
    assert.deepEqual(
      lines.map((l) => [l.key, l.kind, l.qty, l.costKnown, l.costUnitPrice, l.unitPrice]),
      [
        [itemLineKey("i1"), "item", "1", false, "0", "0"],
        [itemLineKey("i2"), "item", "3", false, "0", "0"],
      ],
    );
  });

  it("skips items without a positive qty", () => {
    const lines = buildSeedLines({
      items: [bare("i1", "Totem", "0"), bare("i2", "Pylon", "2")],
      rabLines: null,
      markupPercent: "0",
    });
    assert.deepEqual(lines.map((l) => l.key), [itemLineKey("i2")]);
  });

  it("with a RAB, an item it does not cost stays unpriced next to costed ones", () => {
    const lines = buildSeedLines({
      items: [
        boq("f1", "i1", "Sign A", "2", [["m1", "u1", "3"], ["m2", "u2", "2"]]),
        bare("i2", "Extra", "5"),
      ],
      rabLines: rabLines.slice(0, 2),
      markupPercent: "10",
    });
    assert.equal(lines.length, 2);
    const costed = lines.find((l) => l.key === itemLineKey("i1"))!;
    const unpriced = lines.find((l) => l.key === itemLineKey("i2"))!;
    assert.equal(costed.costKnown, true);
    assert.equal(costed.unitPrice, "440");
    assert.equal(unpriced.costKnown, false);
    assert.equal(unpriced.qty, "5");
    assert.equal(unpriced.unitPrice, "0");
  });

  it("costs an item without a BOQ by its own labour (outsource)", () => {
    const lines = buildSeedLines({
      items: [bare("i1", "Vendor sign", "4")],
      rabLines: [
        { key: "i1:l1:u", totalQty: "1", unitPrice: "800", origin: "labour", shopDrawingItemId: "i1" },
      ],
      markupPercent: "0",
    });
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.costKnown, true);
    assert.equal(lines[0]!.costUnitPrice, "200");
  });

  it("keeps a price typed before the RAB and shows the RAB cost beside it", () => {
    const before = buildSeedLines({
      items: [bare("i1", "Sign A", "1")],
      rabLines: null,
      markupPercent: "0",
    });
    const typed = [{ ...before[0]!, unitPrice: "750", priceOverridden: true }];
    const after = buildSeedLines({
      items: [boq("f1", "i1", "Sign A", "1", [["m1", "u1", "1"]])],
      rabLines: rabLines.slice(0, 1),
      markupPercent: "50",
      previous: typed,
    });
    assert.equal(after[0]!.unitPrice, "750");
    assert.equal(after[0]!.priceOverridden, true);
    assert.equal(after[0]!.costKnown, true);
    assert.equal(after[0]!.costUnitPrice, "100");
  });

  it("carries edits from an old per-drawing line of the same item", () => {
    const legacy = [
      {
        key: "boq:f1",
        kind: "item" as const,
        shopDrawingItemId: "i1",
        shopDrawingFileId: "f1",
        description: "Pylon sign",
        qty: "1",
        uom: "pcs",
        costUnitPrice: "100",
        unitPrice: "999",
        priceOverridden: true,
        costKnown: true,
      },
    ];
    const next = buildSeedLines({
      items: [boq("f2", "i1", "Sign A", "1", [["m1", "u1", "1"]])],
      rabLines: rabLines.slice(0, 1),
      markupPercent: "0",
      previous: legacy,
    });
    assert.equal(next[0]!.key, itemLineKey("i1"));
    assert.equal(next[0]!.description, "Pylon sign");
    assert.equal(next[0]!.uom, "pcs");
    assert.equal(next[0]!.unitPrice, "999");
  });

  it("keeps edited description and overridden price from previous lines", () => {
    const first = buildSeedLines({
      items: [boq("f1", "i1", "Sign A", "1", [["m1", "u1", "1"]])],
      rabLines: rabLines.slice(0, 1),
      markupPercent: "0",
    });
    const edited = [
      { ...first[0]!, description: "Pylon sign", unitPrice: "999", priceOverridden: true },
    ];
    const next = buildSeedLines({
      items: [boq("f1", "i1", "Sign A", "1", [["m1", "u1", "2"]])],
      rabLines: rabLines.slice(0, 1),
      markupPercent: "0",
      previous: edited,
    });
    assert.equal(next[0]!.description, "Pylon sign");
    assert.equal(next[0]!.unitPrice, "999");
    assert.equal(next[0]!.costUnitPrice, "200");
  });

  it("throws when a BOQ material has no RAB price", () => {
    assert.throws(() =>
      buildSeedLines({
        items: [boq("f1", "i1", "Sign A", "1", [["mX", "uX", "1"]])],
        rabLines,
        markupPercent: "0",
      }),
    );
  });
});

describe("buildSeedLines rounding waste", () => {
  it("spreads rounded-up purchase cost over drawings by need", () => {
    // 1.8 sheets needed, 2 bought at 900 → 1000 per needed sheet.
    const lines = buildSeedLines({
      items: [boq("f1", "i1", "Sign A", "75", [["ply", "sheet", "0.02"]])],
      rabLines: [
        { key: rabLineKey("ply", "sheet"), totalQty: "2", exactQty: "1.8", unitPrice: "900" },
      ],
      markupPercent: "0",
    });
    assert.equal(lines[0]!.costUnitPrice, "20");
  });

  it("prices a non-base BOQ UOM through the plan factor", () => {
    const lines = buildSeedLines({
      items: [boq("f1", "i1", "Sign A", "1", [["ply", "sheet", "1"]])],
      rabLines: [{ key: rabLineKey("ply", "m2"), totalQty: "2.88", unitPrice: "100" }],
      markupPercent: "0",
      plan: new Map([["ply:sheet", { targetItemUomId: "m2", factor: "2.88" }]]),
    });
    assert.equal(lines[0]!.costUnitPrice, "288");
  });
});

describe("repriceLines", () => {
  it("leaves overridden prices alone", () => {
    const out = repriceLines(
      [
        { key: "a", kind: "item", description: "", qty: "1", uom: "unit", costUnitPrice: "100", unitPrice: "100", priceOverridden: false, costKnown: true },
        { key: "b", kind: "item", description: "", qty: "1", uom: "unit", costUnitPrice: "100", unitPrice: "500", priceOverridden: true, costKnown: true },
      ],
      "20",
    );
    assert.equal(out[0]!.unitPrice, "120");
    assert.equal(out[1]!.unitPrice, "500");
  });
});

describe("computeTotals", () => {
  const lines = [
    { qty: "2", unitPrice: "1000", costUnitPrice: "700" },
    { qty: "1", unitPrice: "500", costUnitPrice: "400" },
  ];

  it("applies percent discount then tax", () => {
    const t = computeTotals({
      lines,
      discountType: "percent",
      discountValue: "10",
      charges: [...DEFAULT_QUOTATION_CHARGES],
    });
    assert.equal(t.subtotal, "2500");
    assert.equal(t.discountAmount, "250");
    assert.equal(t.taxBase, "2250");
    assert.equal(t.charges[0]!.amount, "248");
    assert.equal(t.chargesTotal, "248");
    assert.equal(t.grandTotal, "2498");
    assert.equal(t.costTotal, "1800");
    assert.equal(t.margin, "450");
  });

  it("knows the cost only when every line has a RAB cost", () => {
    const complete = computeTotals({ lines, discountType: "percent", discountValue: "0", charges: [] });
    assert.equal(complete.costComplete, true);
    const partial = computeTotals({
      lines: [...lines, { qty: "1", unitPrice: "300", costUnitPrice: "0", costKnown: false }],
      discountType: "percent",
      discountValue: "0",
      charges: [],
    });
    assert.equal(partial.costComplete, false);
    assert.equal(partial.costTotal, "1800");
  });

  it("caps amount discount at subtotal", () => {
    const t = computeTotals({
      lines,
      discountType: "amount",
      discountValue: "99999",
      charges: [],
    });
    assert.equal(t.discountAmount, "2500");
    assert.equal(t.grandTotal, "0");
  });

  it("adds enabled percent (on DPP) and fixed charges, skips disabled ones", () => {
    const t = computeTotals({
      lines,
      discountType: "amount",
      discountValue: "500",
      charges: [
        { key: "ppn", label: "PPN", kind: "percent", value: "11", enabled: true },
        { key: "kirim", label: "Ongkir", kind: "fixed", value: "100", enabled: true },
        { key: "pph", label: "PPh", kind: "percent", value: "2", enabled: false },
      ],
    });
    // DPP 2000: PPN 220 + ongkir 100; PPh off.
    assert.equal(t.taxBase, "2000");
    assert.deepEqual(t.charges.map((c) => c.amount), ["220", "100", "0"]);
    assert.equal(t.chargesTotal, "320");
    assert.equal(t.grandTotal, "2320");
  });
});

describe("deducted charges", () => {
  const lines = [{ qty: "1", unitPrice: "1000", costUnitPrice: "500" }];

  it("subtracts a deducted percent or fixed line", () => {
    const t = computeTotals({
      lines,
      discountType: "amount",
      discountValue: "0",
      charges: [
        { key: "ppn", label: "PPN", kind: "percent", value: "11", enabled: true },
        { key: "tunai", label: "Potongan", sign: "deduct", kind: "percent", value: "5", enabled: true },
        { key: "dp", label: "DP", sign: "deduct", kind: "fixed", value: "100", enabled: true },
      ],
    });
    assert.deepEqual(t.charges.map((c) => c.amount), ["110", "-50", "-100"]);
    assert.equal(t.grandTotal, "960");
  });

  it("never takes the total below zero", () => {
    const t = computeTotals({
      lines,
      discountType: "amount",
      discountValue: "0",
      charges: [{ key: "x", label: "X", sign: "deduct", kind: "fixed", value: "5000", enabled: true }],
    });
    assert.equal(t.grandTotal, "0");
    assert.equal(t.chargesTotal, "-1000");
  });

  it("prints the reason after the label", () => {
    assert.equal(
      chargeLabel({ label: "Potongan", kind: "percent", value: "5", note: "pembayaran tunai" }),
      "Potongan 5% (pembayaran tunai)",
    );
  });
});

describe("quotationCharges", () => {
  it("reads old revisions' PPN percent as one charge", () => {
    assert.deepEqual(quotationCharges({ taxPercent: "11" }), [
      { key: "ppn", label: "PPN", sign: "add", note: "", kind: "percent", value: "11", enabled: true },
    ]);
    assert.equal(quotationCharges({ taxPercent: "0" })[0]!.enabled, false);
    assert.equal(chargeLabel({ label: "PPN", kind: "percent", value: "11" }), "PPN 11%");
    assert.equal(chargeLabel({ label: "Ongkir", kind: "fixed", value: "100" }), "Ongkir");
  });
});

describe("buildQuotationSections", () => {
  const line = (
    kind: "item" | "labour",
    category: string | null,
    unitPrice: string,
  ) => ({ kind, category, qty: "2", unitPrice });

  it("is empty when no item has a category", () => {
    assert.deepEqual(
      buildQuotationSections([line("item", null, "10"), line("labour", null, "5")]),
      [],
    );
  });

  it("orders categories A-Z, then LAIN-LAIN, then JASA, with subtotals", () => {
    const sections = buildQuotationSections([
      line("item", "SAFETY", "10"),
      line("item", null, "1"),
      line("labour", null, "5"),
      line("item", "OUTDOOR", "3"),
      line("item", "SAFETY", "4"),
    ]);
    assert.deepEqual(
      sections.map((s) => [s.title, s.lineIndexes, s.subtotal]),
      [
        ["OUTDOOR", [3], "6"],
        ["SAFETY", [0, 4], "28"],
        ["LAIN-LAIN", [1], "2"],
        ["JASA", [2], "10"],
      ],
    );
  });

  it("writes roman numerals", () => {
    assert.deepEqual([1, 4, 9, 14, 40].map(toRoman), ["I", "IV", "IX", "XIV", "XL"]);
  });
});

describe("quotationRabRisk", () => {
  it("has nothing to confirm on the current RAB with a positive margin", () => {
    const risk = quotationRabRisk({ quotedRabRevision: 2, currentRabRevision: 2, taxBase: "1000", costNow: "800" });
    assert.equal(risk.marginNow, "200");
    assert.deepEqual(risk.reasons, []);
  });

  it("flags a quotation priced on an older RAB revision", () => {
    const risk = quotationRabRisk({ quotedRabRevision: 0, currentRabRevision: 2, taxBase: "1000", costNow: "800" });
    assert.equal(risk.outdated, true);
    assert.equal(risk.reasons.length, 1);
    assert.match(risk.reasons[0]!, /rev 0.*rev 2/);
  });

  it("flags a price below today's RAB cost (IAN GILA)", () => {
    const risk = quotationRabRisk({
      quotedRabRevision: 0,
      currentRabRevision: 2,
      taxBase: "278000000",
      costNow: "283900000",
    });
    assert.equal(risk.marginNow, "-5900000");
    assert.equal(risk.reasons.length, 2);
    assert.match(risk.reasons[1]!, /loses Rp 5\.900\.000/);
  });

  it("has no margin while the RAB has no priced line", () => {
    const risk = quotationRabRisk({ quotedRabRevision: 1, currentRabRevision: 1, taxBase: "1000", costNow: null });
    assert.equal(risk.marginNow, null);
    assert.deepEqual(risk.reasons, []);
  });

  it("flags a hand-priced quotation once a RAB is locked", () => {
    const risk = quotationRabRisk({ quotedRabRevision: null, currentRabRevision: 0, taxBase: "1000", costNow: "1200" });
    assert.equal(risk.outdated, true);
    assert.equal(risk.reasons.length, 2);
    assert.match(risk.reasons[0]!, /before the RAB was locked/);
  });

  it("has nothing to confirm on a hand-priced quotation while no RAB is locked", () => {
    const risk = quotationRabRisk({ quotedRabRevision: null, currentRabRevision: null, taxBase: "1000", costNow: null });
    assert.equal(risk.outdated, false);
    assert.deepEqual(risk.reasons, []);
  });
});
