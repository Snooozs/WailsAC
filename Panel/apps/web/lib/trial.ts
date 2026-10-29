/** End of the free beta trial, the same moment as the panel's trial keys and the Discord bot (lib/trial.test.ts). */
export const TRIAL_ENDS_AT = Date.parse("2026-12-31T23:59:59+01:00");

export function trialActive(now = Date.now()) {
  return now <= TRIAL_ENDS_AT;
}
