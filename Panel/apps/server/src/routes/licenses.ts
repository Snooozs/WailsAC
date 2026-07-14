import { Router } from "express";
import { z } from "zod";
import { db, Prisma } from "@wails/database";
import { getOwnedLicense } from "../lib/license-access.js";
import { serializeLicense, serializeServerInfo, serializeServerMetric } from "../serialize.js";

export const licensesRouter = Router();

licensesRouter.get("/licenses", async (req, res) => {
  const licenses = req.user!.isAdmin
    ? await db.license.findMany({ orderBy: { createdAt: "desc" } })
    : await db.license.findMany({ where: { ownerId: req.user!.id }, orderBy: { createdAt: "desc" } });
  res.json(licenses.map(serializeLicense));
});

licensesRouter.get("/licenses/:id", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(serializeLicense(license));
});

licensesRouter.get("/licenses/:id/info", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const info = await db.serverInfo.findUnique({ where: { licenseId: license.id } });
  if (!info) return res.status(404).json({ error: "not_found" });
  res.json(serializeServerInfo(info));
});

licensesRouter.get("/licenses/:id/metrics", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const metrics = await db.serverMetrics.findMany({
    where: { licenseId: license.id },
    orderBy: { timestamp: "asc" },
    take: 30,
  });
  res.json(metrics.map(serializeServerMetric));
});

// Plain IPv4/IPv6 address, no port — this is the source IP the ingress-api sees on incoming
// requests from the FiveM server, not a game-port-qualified address.
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

function isValidIp(value: string): boolean {
  if (IPV4_RE.test(value)) return value.split(".").every((octet) => Number(octet) <= 255);
  return value.includes(":") && IPV6_RE.test(value);
}

const settingsSchema = z.object({
  serverName: z.string().min(1).max(64).optional(),
  serverIp: z
    .string()
    .refine((v) => v === "" || isValidIp(v), { message: "invalid_ip" })
    .optional(),
});

licensesRouter.patch("/licenses/:id", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });

  try {
    const updated = await db.license.update({
      where: { id: license.id },
      data: {
        ...(parsed.data.serverName !== undefined ? { serverName: parsed.data.serverName } : {}),
        ...(parsed.data.serverIp !== undefined ? { serverIp: parsed.data.serverIp || null } : {}),
      },
    });
    res.json(serializeLicense(updated));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return res.status(409).json({ error: "ip_already_in_use" });
    }
    throw err;
  }
});

licensesRouter.get("/licenses/:id/configuration", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(license.configuration);
});

const configurationSchema = z.record(z.string(), z.boolean());

licensesRouter.patch("/licenses/:id/configuration", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = configurationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const updated = await db.license.update({
    where: { id: license.id },
    data: { configuration: parsed.data },
  });
  res.json(updated.configuration);
});
