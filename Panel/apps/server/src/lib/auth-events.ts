/** Hooks out of auth.ts without importing their implementation. The web app type-checks auth.ts
 * (package export "./auth-type"), so everything auth.ts imports gets compiled there too. */

type TwoFactorListener = (userId: string, enabled: boolean) => void;

let twoFactorListener: TwoFactorListener | null = null;

export function onTwoFactorChange(listener: TwoFactorListener): void {
  twoFactorListener = listener;
}

export function emitTwoFactorChange(userId: string, enabled: boolean): void {
  try {
    twoFactorListener?.(userId, enabled);
  } catch (error) {
    console.error("[auth] two-factor listener failed", error);
  }
}
