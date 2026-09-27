import { Router } from "express";
import { z } from "zod";
import { getLicenseForOwnerOrPlatformAdmin } from "../lib/license-access.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";
import { computeLicenseWatermark, isLicenseWatermarkConfigured } from "../lib/license-watermark.js";

export const consoleRouter = Router({ caseSensitive: true });

const executeSchema = z.object({ command: z.string().trim().min(1).max(500) });

/**
 * Remote console: pushes a command down to the FiveM server over the same downstream channel
 * built for WebRTC signaling (license:{id}:downstream -> apps/ingress-api -> the license's open
 * FiveM WebSocket, see apps/ingress-api/src/ws.ts) — that channel is generic, not WebRTC-specific,
 * so no ingress-api/ingress.js changes were needed to add this. See Wails/stuff/server/console.lua
 * for the FXServer-side ExecuteCommand handler. Arbitrary FXServer console access is an owner/
 * platform-admin operation, not a delegatable member permission: a command can stop Wails itself
 * or otherwise replace the server's trust boundary.
 */
consoleRouter.post("/licenses/:id/console/execute", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = executeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "console:execute",
      command: parsed.data.command,
    });
  } catch (error) {
    console.error(`Failed to dispatch console command for ${license.id}`, error);
    return res.status(503).json({ error: "server_unavailable" });
  }
  res.json({ ok: true });
});

/**
 * Code/data watermarking (owner-triggered, not automatic per session - the atomic Redis
 * ownership handshake this reuses lives entirely in publishDownstreamEventRequired above and is
 * not something a second process, e.g. ingress-api right after a connect, should reimplement).
 * Pushes an HMAC-SHA256(license.id) down the same channel as console:execute; server.lua writes
 * it to a local, non-integrity-checked file. Purely forensic - proves which license a leaked/
 * ripped resource folder came from, proves nothing else and gates nothing.
 */
consoleRouter.post("/licenses/:id/watermark/push", async (req, res) => {
  if (!isLicenseWatermarkConfigured()) return res.status(503).json({ error: "watermark_not_configured" });
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "license_watermark",
      value: computeLicenseWatermark(license.id),
    });
  } catch (error) {
    console.error(`Failed to dispatch watermark push for ${license.id}`, error);
    return res.status(503).json({ error: "server_unavailable" });
  }
  res.json({ ok: true });
});
