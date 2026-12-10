import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseQuotationLineKey } from "./projectQuotation";

describe("parseQuotationLineKey", () => {
  const id = "6b1a159076dfedec205ae2b9";

  it("accepts per-item keys, older per-drawing keys and the labour line", () => {
    assert.equal(parseQuotationLineKey(`item:${id}`), `item:${id}`);
    assert.equal(parseQuotationLineKey(`boq:${id}`), `boq:${id}`);
    assert.equal(parseQuotationLineKey("labour"), "labour");
  });

  it("rejects anything else", () => {
    assert.throws(() => parseQuotationLineKey(`item:${id}x`), /Invalid line key/);
    assert.throws(() => parseQuotationLineKey("x:abc"), /Invalid line key/);
    assert.throws(() => parseQuotationLineKey(undefined), /Invalid line key/);
  });
});
