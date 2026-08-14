import { createHash } from "node:crypto";
import { constantTimeEqual } from "@wails/crypto";

/**
 * Heleket (crypto-only payment gateway) API contract — ported from the old project's proven
 * integration (`WailsAC/Panel/apps/server/src/routers/payments/heleket.ts` +
 * `.../routes/payments/webhook-heleket.ts`), not redesigned: signing scheme, currency/network
 * IDs, and the allowlisted webhook source IP are all externally fixed by Heleket, so changing
 * how we compute them would just break compatibility for no benefit.
 */

const HELEKET_MERCHANT_UUID = process.env.HELEKET_MERCHANT_UUID;
const HELEKET_API_KEY = process.env.HELEKET_API_KEY;
const HELEKET_WEBHOOK_URL = process.env.HELEKET_WEBHOOK_URL ?? "http://localhost:3001/api/payments/webhook/heleket";

// Heleket rejects fiat-denominated invoices below EUR 1.00 before it considers the selected
// cryptocurrency. Keep this rule close to the provider integration so discounted checkouts can
// be rejected locally with a useful message instead of creating a failed payment row first.
export const HELEKET_MIN_INVOICE_AMOUNT_EUR = 1;

// Fixed source IP Heleket sends webhook callbacks from — same constant the old project used.
export const HELEKET_ALLOWED_IP = "31.133.220.8";

export function isHeleketConfigured(): boolean {
  return Boolean(HELEKET_MERCHANT_UUID && HELEKET_API_KEY);
}

export function computeHeleketSign(body: string, apiKey: string): string {
  return createHash("md5").update(Buffer.from(body).toString("base64") + apiKey).digest("hex");
}

/** Heleket removes the `sign` property, JSON-encodes the remaining object in received key order,
 * and slash-escapes that JSON before base64+MD5. */
export function computeHeleketWebhookSign(
  payload: Record<string, unknown>,
  apiKey: string
): string {
  const unsigned = { ...payload };
  delete unsigned.sign;
  const normalized = JSON.stringify(unsigned).replace(/\//g, "\\/");
  return createHash("md5")
    .update(Buffer.from(normalized).toString("base64") + apiKey)
    .digest("hex");
}

export function verifyHeleketSignature(payload: Record<string, unknown>, receivedSign: string): boolean {
  if (!HELEKET_API_KEY) return false;
  const computedSign = computeHeleketWebhookSign(payload, HELEKET_API_KEY);
  return constantTimeEqual(computedSign, receivedSign);
}

export type HeleketInvoice = {
  uuid: string;
  address: string;
  addressQrCode: string | null;
  payerAmount: string;
  payerCurrency: string;
  expiredAt: string;
};

type HeleketResponse = {
  state?: number;
  message?: string;
  errors?: Record<string, unknown>;
  result?: Record<string, unknown>;
};

export class HeleketApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly providerMessage: string | null
  ) {
    super(providerMessage
      ? `heleket_http_${status}: ${providerMessage}`
      : `heleket_http_${status}`);
    this.name = "HeleketApiError";
  }
}

export function getHeleketProviderErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const message = (payload as HeleketResponse).message;
  if (typeof message !== "string") return null;
  const normalized = message.trim();
  return normalized.length > 0 ? normalized.slice(0, 300) : null;
}

export async function createHeleketInvoice(params: {
  amount: string;
  orderId: string;
  toCurrency: string;
  network: string;
}): Promise<HeleketInvoice> {
  if (!HELEKET_MERCHANT_UUID || !HELEKET_API_KEY) {
    throw new Error("heleket_not_configured");
  }

  const body = JSON.stringify({
    amount: params.amount,
    currency: "EUR",
    order_id: params.orderId,
    url_callback: HELEKET_WEBHOOK_URL,
    is_payment_multiple: false,
    lifetime: 3600,
    to_currency: params.toCurrency,
    network: params.network,
  });

  const sign = computeHeleketSign(body, HELEKET_API_KEY);

  const response = await fetch("https://api.heleket.com/v1/payment", {
    method: "POST",
    headers: { merchant: HELEKET_MERCHANT_UUID, sign, "Content-Type": "application/json" },
    body,
  });

  const data = await response.json().catch(() => null) as HeleketResponse | null;

  if (!response.ok) {
    throw new HeleketApiError(response.status, getHeleketProviderErrorMessage(data));
  }

  if (data?.state !== 0 || !data.result) {
    throw new Error(getHeleketProviderErrorMessage(data) ?? "heleket_invoice_failed");
  }

  const result = data.result;
  return {
    uuid: result.uuid as string,
    address: result.address as string,
    addressQrCode: (result.address_qr_code as string | null) ?? null,
    payerAmount: result.payer_amount as string,
    payerCurrency: result.payer_currency as string,
    expiredAt: result.expired_at as string,
  };
}

export const HELEKET_CURRENCIES = [
  // USDT
  { id: "USDT_tron", label: "USDT", networkLabel: "TRC20", toCurrency: "USDT", network: "tron" },
  { id: "USDT_bsc", label: "USDT", networkLabel: "BEP20", toCurrency: "USDT", network: "bsc" },
  { id: "USDT_eth", label: "USDT", networkLabel: "ERC20", toCurrency: "USDT", network: "eth" },
  { id: "USDT_sol", label: "USDT", networkLabel: "Solana", toCurrency: "USDT", network: "sol" },
  { id: "USDT_ton", label: "USDT", networkLabel: "TON", toCurrency: "USDT", network: "ton" },
  { id: "USDT_polygon", label: "USDT", networkLabel: "Polygon", toCurrency: "USDT", network: "polygon" },
  { id: "USDT_arbitrum", label: "USDT", networkLabel: "Arbitrum", toCurrency: "USDT", network: "arbitrum" },
  // USDC
  { id: "USDC_eth", label: "USDC", networkLabel: "ERC20", toCurrency: "USDC", network: "eth" },
  { id: "USDC_bsc", label: "USDC", networkLabel: "BEP20", toCurrency: "USDC", network: "bsc" },
  { id: "USDC_sol", label: "USDC", networkLabel: "Solana", toCurrency: "USDC", network: "sol" },
  { id: "USDC_avalanche", label: "USDC", networkLabel: "Avalanche", toCurrency: "USDC", network: "avalanche" },
  // Major coins
  { id: "BTC", label: "BTC", networkLabel: "Bitcoin", toCurrency: "BTC", network: "btc" },
  { id: "ETH_eth", label: "ETH", networkLabel: "ERC20", toCurrency: "ETH", network: "eth" },
  { id: "ETH_arbitrum", label: "ETH", networkLabel: "Arbitrum", toCurrency: "ETH", network: "arbitrum" },
  { id: "SOL", label: "SOL", networkLabel: "Solana", toCurrency: "SOL", network: "sol" },
  { id: "BNB", label: "BNB", networkLabel: "BEP20", toCurrency: "BNB", network: "bsc" },
  { id: "TRX", label: "TRX", networkLabel: "Tron", toCurrency: "TRX", network: "tron" },
  { id: "TON", label: "TON", networkLabel: "TON", toCurrency: "TON", network: "ton" },
  { id: "LTC", label: "LTC", networkLabel: "Litecoin", toCurrency: "LTC", network: "ltc" },
  { id: "AVAX", label: "AVAX", networkLabel: "Avalanche", toCurrency: "AVAX", network: "avalanche" },
  { id: "DOGE", label: "DOGE", networkLabel: "Dogecoin", toCurrency: "DOGE", network: "doge" },
  { id: "BCH", label: "BCH", networkLabel: "Bitcoin Cash", toCurrency: "BCH", network: "bch" },
  { id: "POL", label: "POL", networkLabel: "Polygon", toCurrency: "POL", network: "polygon" },
  { id: "DAI_bsc", label: "DAI", networkLabel: "BEP20", toCurrency: "DAI", network: "bsc" },
  { id: "DASH", label: "DASH", networkLabel: "Dash", toCurrency: "DASH", network: "dash" },
  { id: "XMR", label: "XMR", networkLabel: "Monero", toCurrency: "XMR", network: "xmr" },
] as const;

export type HeleketCurrencyId = (typeof HELEKET_CURRENCIES)[number]["id"];
