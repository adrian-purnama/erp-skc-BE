import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { productionPort, provideProjectPorts, quotationPort } from "./project.ports";

describe("project ports", () => {
  it("fail loudly when used before wiring, and return what was provided", () => {
    assert.throws(() => productionPort(), /project ports are not wired/);
    const fake = {
      production: {} as never,
      quotation: {
        hasWonQuotation: async () => true,
        contractQuotations: async () => [],
        deleteDraftQuotations: async () => {},
      },
      purchasing: {} as never,
    };
    provideProjectPorts(fake);
    assert.equal(quotationPort(), fake.quotation);
  });
});
