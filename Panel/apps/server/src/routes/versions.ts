import { Router } from "express";
import { db } from "@wails/database";
import { serializeVersion } from "../serialize.js";

export const versionsRouter = Router();

versionsRouter.get("/versions", async (_req, res) => {
  const versions = await db.version.findMany({ orderBy: { updatedAt: "desc" } });
  res.json(versions.map(serializeVersion));
});
