import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  allocateRealizationCost,
  buildProjectRollup,
  buildProjectSummary,
  pickContractQuotation,
  nextMilestone,
  pickDeadline,
  projectDeadline,
  type SummaryInput,
  type SummaryQuotation,
} from "./projectSummary.planner";

const quotation = (
  status: string,
  revision: number,
  unitPrice: string,
): SummaryQuotation => {
  // As quotation prices it: 2 × unitPrice, no discount, PPN 11% on top.
  const taxBase = 2 * Number(unitPrice);
  return {
    status,
    revision,
    taxBase: String(taxBase),
    grandTotal: String(Math.round(taxBase * 1.11)),
  };
};

const base: SummaryInput = {
  quotations: [],
  rab: null,
  realizationTotals: [],
  shopDrawingCount: 0,
  orders: [],
  reportQtys: [],
  deadlines: [],
  status: "win",
  now: new Date("2026-10-30T00:00:00Z"),
};

describe("project summary", () => {
  it("prefers the won quotation over a later issued one", () => {
    const picked = pickContractQuotation([
      quotation("issued", 3, "1"),
      quotation("won", 1, "2"),
    ]);
    assert.equal(picked?.revision, 1);
  });

  it("falls back to the highest issued revision", () => {
    const picked = pickContractQuotation([
      quotation("issued", 1, "1"),
      quotation("issued", 2, "1"),
    ]);
    assert.equal(picked?.revision, 2);
  });

  it("picks the next upcoming deadline, else the latest past one", () => {
    const now = new Date("2026-10-30T00:00:00Z");
    const past = { at: new Date("2026-09-01T00:00:00Z"), title: "past" };
    const soon = { at: new Date("2026-11-01T00:00:00Z"), title: "soon" };
    const later = { at: new Date("2026-12-01T00:00:00Z"), title: "later" };
    assert.equal(pickDeadline([later, past, soon], now)?.title, "soon");
    assert.equal(pickDeadline([past], now)?.title, "past");
    assert.equal(pickDeadline([], now), null);
  });

  it("holds a tender to its calendar deadlines, a won project to its planned finish", () => {
    const now = new Date("2026-10-30T00:00:00Z");
    const pastTender = { at: new Date("2026-10-20T00:00:00Z"), title: "Deadline SPH" };
    const soon = { at: new Date("2026-11-05T00:00:00Z"), title: "Site visit" };
    const orders = [{ plannedFinish: "2026-12-01" }];
    // Tender: the last past milestone still counts (it is overdue).
    assert.equal(
      projectDeadline({ status: "open", deadlines: [pastTender], orders: [], now })?.title,
      "Deadline SPH",
    );
    // Won: past tender milestones stop counting; planned finish wins over SPK dates.
    assert.equal(
      projectDeadline({ status: "win", deadlines: [pastTender], orders, now, plannedFinishDate: "2026-12-06" })?.title,
      "Planned finish",
    );
    assert.equal(
      projectDeadline({ status: "win", deadlines: [pastTender], orders, now })?.title,
      "SPK planned finish",
    );
    assert.equal(projectDeadline({ status: "win", deadlines: [pastTender], orders: [], now }), null);
    // A sample stays open but has no tender: planned finish from the start.
    assert.equal(
      projectDeadline({ status: "open", kind: "sample", deadlines: [], orders, now, plannedFinishDate: "2026-12-06" })?.title,
      "Planned finish",
    );
    assert.equal(nextMilestone([pastTender, soon], now)?.title, "Site visit");
    assert.equal(nextMilestone([pastTender], now), null);
  });

  it("rolls up money and production", () => {
    const summary = buildProjectSummary({
      ...base,
      quotations: [quotation("won", 1, "1000")],
      rab: {
        status: "locked",
        lines: [
          { totalQty: "3", unitPrice: "400" },
          { totalQty: "1", unitPrice: null },
        ],
      },
      realizationTotals: ["500", "250"],
      orders: [{ qty: "4", plannedFinish: "2026-12-01" }],
      reportQtys: ["1"],
    });
    assert.equal(summary.contractValue, "2220");
    assert.equal(summary.contractStatus, "won");
    assert.equal(summary.rabTotal, "1200");
    assert.equal(summary.plannedMargin, "800");
    assert.equal(summary.actualCost, "750");
    assert.equal(summary.productionPercent, 25);
    assert.equal(summary.deadlineTitle, "SPK planned finish");
  });

  it("counts non-tax RAB charges in the budget and margin", () => {
    const summary = buildProjectSummary({
      ...base,
      quotations: [quotation("won", 1, "1000")],
      rab: {
        status: "locked",
        lines: [{ totalQty: "3", unitPrice: "400" }],
        charges: [
          { category: "tax", label: "PPN", kind: "percent", rate: "11", amount: "132" },
          { category: "delivery", label: "Delivery", kind: "fixed", rate: null, amount: "100" },
          { category: "other", label: "Others", kind: "percent", rate: "10", amount: "0" },
        ],
      },
      productionPercent: 60,
    });
    assert.equal(summary.rabTotal, "1420");
    assert.equal(summary.plannedMargin, "580");
    assert.equal(summary.productionPercent, 60);
  });

  it("splits non-tax realization charges by line value per project", () => {
    const out = allocateRealizationCost({
      lines: [
        { projectId: "a", qty: "1", unitPrice: "300" },
        { projectId: "b", qty: "1", unitPrice: "100" },
        { projectId: null, qty: "1", unitPrice: "100" },
      ],
      subtotal: "500",
      charges: [
        { category: "delivery", label: "Ongkir", amount: "50" },
        { category: "tax", label: "PPN", amount: "55" },
      ],
    });
    assert.deepEqual(out, [
      { projectId: "a", amount: "330" },
      { projectId: "b", amount: "110" },
    ]);
  });

  it("leaves money null when nothing is quoted or priced", () => {
    const summary = buildProjectSummary(base);
    assert.equal(summary.contractValue, null);
    assert.equal(summary.rabTotal, null);
    assert.equal(summary.plannedMargin, null);
    assert.equal(summary.actualCost, "0");
    assert.equal(summary.deadline, null);
  });
});

describe("project roll-up", () => {
  type Sub = Parameters<typeof buildProjectRollup>[1][number];
  const main = {
    projectNumber: "P1",
    contractValue: "222000000",
    contractStatus: "won" as const,
    plannedMargin: "60000000",
    rabTotal: "140000000",
    rabStatus: "locked" as const,
    actualCost: "10000000",
  };
  const kt: Sub = {
    projectNumber: "P1-KT1",
    kind: "extra",
    state: "won",
    contractValue: "55500000",
    contractStatus: "won",
    plannedMargin: "15000000",
    rabTotal: "35000000",
    rabStatus: "locked",
    actualCost: "2000000",
  };
  const sample: Sub = {
    projectNumber: "P1-S1",
    kind: "sample",
    state: "sample",
    contractValue: null,
    contractStatus: null,
    plannedMargin: null,
    rabTotal: "4000000",
    rabStatus: "locked",
    actualCost: "500000",
  };

  it("adds won kerja tambah and takes the sample cost off the margin", () => {
    const r = buildProjectRollup(main, [kt, sample])!;
    assert.deepEqual(r.total, {
      contractValue: "277500000",
      budget: "179000000",
      plannedMargin: "71000000",
      actualCost: "12500000",
    });
    assert.equal(r.main.contractValue, "222000000");
    assert.equal(r.extra?.plannedMargin, "15000000");
    assert.equal(r.sample?.plannedMargin, "-4000000");
    assert.deepEqual(r.marginMissing, []);
  });

  it("keeps waiting kerja tambah out of the total", () => {
    const waiting: Sub = { ...kt, state: "waiting", contractStatus: "issued", actualCost: "0" };
    const r = buildProjectRollup(main, [waiting, { ...waiting, contractValue: null, contractStatus: null }])!;
    assert.equal(r.total.contractValue, main.contractValue);
    assert.equal(r.total.budget, main.rabTotal);
    assert.equal(r.waitingValue, "55500000");
    assert.equal(r.waitingCount, 1);
    assert.equal(r.extra, null);
  });

  it("names the project that keeps the margin unknown, never treats it as zero", () => {
    const r = buildProjectRollup(main, [{ ...kt, plannedMargin: null, rabTotal: null, rabStatus: null }])!;
    assert.equal(r.total.plannedMargin, null);
    assert.deepEqual(r.marginMissing, ["P1-KT1"]);
    assert.equal(r.total.contractValue, "277500000");
    assert.equal(r.total.budget, "140000000");
  });

  it("counts only the purchases of a dropped one", () => {
    const r = buildProjectRollup(main, [
      { ...sample, state: "dropped" },
      { ...kt, state: "dropped" },
    ])!;
    assert.equal(r.total.contractValue, main.contractValue);
    assert.equal(r.total.budget, "142500000");
    assert.equal(r.total.plannedMargin, "57500000");
    assert.equal(r.total.actualCost, "12500000");
  });

  it("counts every purchase in the actual cost", () => {
    const r = buildProjectRollup(main, [
      { ...sample, rabStatus: "draft" },
      { ...kt, state: "waiting", contractStatus: "issued" },
    ])!;
    assert.equal(r.total.actualCost, "12500000");
    assert.equal(r.total.contractValue, main.contractValue);
    assert.equal(r.total.plannedMargin, "59500000");
    assert.equal(r.waitingValue, "55500000");
  });

  it("has no margin before the main project is quoted", () => {
    const tender = { ...main, contractValue: null, contractStatus: null, plannedMargin: null, rabTotal: null, rabStatus: null, actualCost: "0" };
    const r = buildProjectRollup(tender, [sample])!;
    assert.equal(r.total.plannedMargin, null);
    assert.deepEqual(r.marginMissing, []);
    assert.equal(r.total.budget, "4000000");
  });

  it("is null while nothing counts", () => {
    assert.equal(buildProjectRollup(main, []), null);
    assert.equal(buildProjectRollup(main, [{ ...sample, rabStatus: "draft", actualCost: "0" }]), null);
    assert.equal(buildProjectRollup(main, [{ ...sample, state: "dropped", actualCost: "0" }]), null);
  });
});
