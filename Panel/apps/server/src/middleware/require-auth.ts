import type { NextFunction, Request, Response } from "express";
import { db } from "@wails/database";
import { auth } from "../auth.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: { id: string; username: string; email: string; isAdmin: boolean };
  }
}

function toHeaders(req: Request): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  return headers;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const session = await auth.api.getSession({ headers: toHeaders(req) });
  if (!session?.user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  // Never trust role/ban flags cached in an existing session cookie. This DB read is the
  // authoritative security state, so demotion and bans take effect on the next request.
  const user = await db.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, username: true, email: true, isAdmin: true, isBanned: true },
  });
  if (!user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  if (user.isBanned) {
    res.status(403).json({ error: "account_banned" });
    return;
  }
  req.user = {
    id: user.id,
    username: user.username,
    email: user.email,
    isAdmin: user.isAdmin,
  };
  next();
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user?.isAdmin) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  next();
}
