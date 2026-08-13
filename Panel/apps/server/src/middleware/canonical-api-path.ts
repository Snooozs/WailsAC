import type { NextFunction, Request, Response } from "express";

const PROTECTED_PREFIX = /^\/(?:api|v1)(?:\/|$)/i;
const CANONICAL_PREFIX = /^\/(?:api|v1)(?:\/|$)/;

/**
 * Express routes are case-insensitive by default. That does not bypass the Express auth
 * middleware by itself, but it can bypass a case-sensitive reverse-proxy/WAF rule in front of
 * the process. Reject non-canonical protected prefixes and encoded route spellings at the
 * application boundary. The app and its routers separately use case-sensitive routing so fixed
 * route segments are lowercase without rejecting case-sensitive IDs or version parameters.
 */
export function requireCanonicalApiPath(req: Request, res: Response, next: NextFunction) {
  const rawPath = req.originalUrl.split(/[?#]/, 1)[0] ?? req.path;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return res.status(400).json({ error: "invalid_path" });
  }

  if (!PROTECTED_PREFIX.test(decodedPath)) return next();
  const isBetterAuthPath = /^\/api\/auth(?:\/|$)/.test(rawPath);
  if (
    !CANONICAL_PREFIX.test(rawPath)
    || rawPath.includes("%")
    || (isBetterAuthPath && /[A-Z]/.test(decodedPath))
  ) {
    return res.status(404).json({ error: "not_found" });
  }
  next();
}
