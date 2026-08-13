import { Router } from "express";
import { z } from "zod";
import { getLicenseForOwnerOrPlatformAdmin } from "../lib/license-access.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";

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
