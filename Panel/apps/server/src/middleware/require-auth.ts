import type { NextFunction, Request, Response } from "express";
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
  const user = session.user as typeof session.user & { username: string; isAdmin: boolean };
  req.user = {
    id: user.id,
    username: user.username,
    email: user.email,
    isAdmin: user.isAdmin ?? false,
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
