import { describe, expect, it } from "vitest";
import { computeHeleketWebhookSign } from "./heleket.js";

describe("Heleket webhook signatures", () => {
  it("excludes sign and applies Heleket's slash escaping", () => {
    expect(computeHeleketWebhookSign({
      order_id: "order-1",
      status: "paid",
      txid: "a/b",
      sign: "provider-signature-is-not-part-of-the-hash",
    }, "secret")).toBe("f5e447e8dc7dcbbc5f6b180b9ce53e08");
  });
});
