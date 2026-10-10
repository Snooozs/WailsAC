/** Bytes one license may persist per hour through evidence uploads. Without a budget, a license that
 * keeps uploading fills the evidence disk and the ffmpeg queue that every other license shares. The
 * default allows about 256 full-size clips an hour; EVIDENCE_UPLOAD_BUDGET_BYTES_PER_HOUR overrides it.
 * In memory on purpose: a restart resets the budgets, which only matters during an attack. */
export const EVIDENCE_UPLOAD_BUDGET_WINDOW_MS = 60 * 60 * 1000;
export const EVIDENCE_UPLOAD_BUDGET_BYTES = (() => {
  const configured = Number(process.env.EVIDENCE_UPLOAD_BUDGET_BYTES_PER_HOUR);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 1024 * 1024 * 1024;
})();

const budgets = new Map<string, { windowStart: number; bytes: number }>();

/** Reserves `bytes` from the license's hourly budget. Refused when the clip alone is larger than the
 * whole budget, or when this clip would exceed what is left in the current window. */
export function reserveEvidenceUploadBudget(
  licenseId: string,
  bytes: number,
  now = Date.now(),
  budgetBytes = EVIDENCE_UPLOAD_BUDGET_BYTES,
): boolean {
  const current = budgets.get(licenseId);
  if (!current || now - current.windowStart >= EVIDENCE_UPLOAD_BUDGET_WINDOW_MS) {
    if (bytes > budgetBytes) return false;
    budgets.set(licenseId, { windowStart: now, bytes });
    return true;
  }
  if (current.bytes + bytes > budgetBytes) return false;
  current.bytes += bytes;
  return true;
}

/** Test seam: forget every license's window. */
export function resetEvidenceUploadBudgets(): void {
  budgets.clear();
}
