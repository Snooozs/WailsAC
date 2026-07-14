import { Router } from "express";
import { db } from "@wails/database";
import { serializeBan } from "../serialize.js";

export const publicRouter = Router();

publicRouter.get("/public/bans", async (_req, res) => {
  const bans = await db.ban.findMany({
    include: { player: { include: { identifiers: true } } },
    orderBy: { bannedAt: "desc" },
    take: 60,
  });
  res.json(bans.map(serializeBan));
});
