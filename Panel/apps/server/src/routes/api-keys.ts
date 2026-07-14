import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { generateApiKeyPair, hashSecret } from "@wails/crypto";
import { serializeApiKey } from "../serialize.js";
import { getOwnedLicense } from "../lib/license-access.js";

export const apiKeysRouter = Router();

const licenseInclude = { license: { select: { expiresAt: true, createdAt: true } } } as const;

apiKeysRouter.get("/api-keys", async (req, res) => {
  const keys = await db.aPIKey.findMany({
    where: { userId: req.user!.id },
    orderBy: { createdAt: "desc" },
    include: licenseInclude,
  });
  res.json(keys.map(serializeApiKey));
});

const createSchema = z.object({ name: z.string().min(1).max(100), licenseId: z.string().min(1) });

apiKeysRouter.post("/api-keys", async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const license = await getOwnedLicense(parsed.data.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "license_not_found" });

  const { accessKey, secretKey } = generateApiKeyPair();
  const key = await db.aPIKey.create({
    data: {
      userId: req.user!.id,
      licenseId: license.id,
      name: parsed.data.name,
      accessKey,
      secretKeyHash: await hashSecret(secretKey),
    },
    include: licenseInclude,
  });

  // secretKey is only ever shown once, right after creation — never again.
  res.status(201).json({ ...serializeApiKey(key), secretKeyMasked: secretKey });
});

apiKeysRouter.delete("/api-keys/:id", async (req, res) => {
  const key = await db.aPIKey.findUnique({ where: { id: req.params.id } });
  if (!key) return res.status(404).json({ error: "not_found" });
  if (!req.user!.isAdmin && key.userId !== req.user!.id) return res.status(404).json({ error: "not_found" });
  await db.aPIKey.delete({ where: { id: key.id } });
  res.status(204).end();
});
