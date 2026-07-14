export const LICENSE_PLANS = {
  monthly: { label: "1 Monat", priceEur: 15, durationDays: 30 },
  quarterly: { label: "3 Monate", priceEur: 30, durationDays: 90 },
  lifetime: { label: "Lifetime", priceEur: 80, durationDays: null },
} as const;

export type LicensePlanId = keyof typeof LICENSE_PLANS;

export function isLicensePlanId(value: string): value is LicensePlanId {
  return value in LICENSE_PLANS;
}

export const API_PLANS = {
  api_tier1: { label: "50 Requests/Stunde", priceEur: 5, hourlyLimit: 50 },
  api_tier2: { label: "150 Requests/Stunde", priceEur: 10, hourlyLimit: 150 },
  api_tier3: { label: "1000 Requests/Stunde", priceEur: 20, hourlyLimit: 1000 },
} as const;

export type ApiPlanId = keyof typeof API_PLANS;

export function isApiPlanId(value: string): value is ApiPlanId {
  return value in API_PLANS;
}

export type PlanId = LicensePlanId | ApiPlanId;

export function isPlanId(value: string): value is PlanId {
  return isLicensePlanId(value) || isApiPlanId(value);
}

// API-plan purchases raise a specific API key's hourly quota for 30 days — crypto payments
// don't auto-renew, so the user has to buy again after this window lapses.
export const API_PLAN_DURATION_DAYS = 30;
