import { Router } from "express";
import { z } from "zod";
import { getLicenseForPermission } from "../lib/license-access.js";
import { publishDownstreamEvent } from "../realtime/hub.js";

export const consoleRouter = Router();

const executeSchema = z.object({ command: z.string().trim().min(1).max(500) });

/**
 * Remote console: pushes a command down to the FiveM server over the same downstream channel
 * built for WebRTC signaling (license:{id}:downstream -> apps/ingress-api -> the license's open
 * FiveM WebSocket, see apps/ingress-api/src/ws.ts) — that channel is generic, not WebRTC-specific,
 * so no ingress-api/ingress.js changes were needed to add this. See Wails/stuff/server/console.lua
 * for the FXServer-side ExecuteCommand handler. Gated to RUN_COMMANDS (owner or an explicitly
 * granted member) - arbitrary FXServer console access is not something every invited member
 * should get by default.
 */
consoleRouter.post("/licenses/:id/console/execute", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "RUN_COMMANDS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = executeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  publishDownstreamEvent(license.id, { type: "console:execute", command: parsed.data.command });
  res.json({ ok: true });
});
