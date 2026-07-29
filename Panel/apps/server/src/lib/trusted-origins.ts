export function getTrustedWebOrigins(
  configured = process.env.WEB_ORIGIN ?? "http://localhost:3000"
): string[] {
  return configured
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      try {
        return new URL(origin).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

export function isTrustedWebOrigin(
  origin: string | undefined,
  configured = process.env.WEB_ORIGIN ?? "http://localhost:3000"
): boolean {
  if (!origin || origin === "null") return false;
  let normalized: string;
  try {
    normalized = new URL(origin).origin;
  } catch {
    return false;
  }
  return getTrustedWebOrigins(configured).includes(normalized);
}
