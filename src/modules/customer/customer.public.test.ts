import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { Types } from "mongoose";
import { CustomerRepo } from "../../models/customer.model";
import { getCustomerNames, getCustomerRef } from "./customer.public";

function query<T>(value: T) {
  const q = { select: () => q, sort: () => q, lean: () => q, exec: async () => value };
  return q;
}

const C = "6ae9bd7a2e3bbc05e9139592";

describe("customer public API", () => {
  afterEach(() => mock.restoreAll());

  it("maps a customer and its name", async () => {
    mock.method(CustomerRepo.model, "find", () =>
      query([{ _id: new Types.ObjectId(C), name: "PT Maju", address: "Jl. B", npwp: "01" }]),
    );
    assert.deepEqual(await getCustomerRef(C), {
      id: C,
      name: "PT Maju",
      address: "Jl. B",
      npwp: "01",
      isActive: true,
    });
    assert.equal((await getCustomerNames([C])).get(C), "PT Maju");
  });
});
