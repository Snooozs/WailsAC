import { describe, expect, it } from "vitest";
import {
  computeHeleketWebhookSign,
  getHeleketProviderErrorMessage,
  HeleketApiError,
  HELEKET_MIN_INVOICE_AMOUNT_EUR,
} from "./heleket.js";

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

describe("Heleket checkout errors", () => {
  it("keeps the provider reason on HTTP errors without exposing request credentials", () => {
    const error = new HeleketApiError(422, "Minimum amount 1.00 EUR");

    expect(error.message).toBe("heleket_http_422: Minimum amount 1.00 EUR");
    expect(error.providerMessage).toBe("Minimum amount 1.00 EUR");
  });

  it("extracts and bounds a provider message", () => {
    expect(getHeleketProviderErrorMessage({ state: 1, message: "  Minimum amount 1.00 EUR  " }))
      .toBe("Minimum amount 1.00 EUR");
    expect(getHeleketProviderErrorMessage({ state: 1, errors: {} })).toBeNull();
  });

  it("matches Heleket's minimum fiat invoice amount", () => {
    expect(HELEKET_MIN_INVOICE_AMOUNT_EUR).toBe(1);
  });
});
