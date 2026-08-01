import type { NextFunction, Request, Response } from "express";
import { isTrustedWebOrigin } from "../lib/trusted-origins.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Cookie-authenticated state changes need a CSRF decision of their own. CORS only controls
 * whether a hostile page can read a response; it does not prevent that page from sending it. */
export function requireTrustedOrigin(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }
  if (!isTrustedWebOrigin(req.get("origin"))) {
    res.status(403).json({ error: "untrusted_origin" });
    return;
  }
  next();
}
