import { createServer } from "node:http";
import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";

import { auth } from "./auth.js";
import { requireAdmin, requireAuth } from "./middleware/require-auth.js";
import { requireTrustedOrigin } from "./middleware/require-trusted-origin.js";
import { securityHeaders } from "./middleware/security-headers.js";
import { apiAuthMiddleware } from "./middleware/api-auth.middleware.js";
import { attachRealtimeHub } from "./realtime/hub.js";
import { discordAuditMiddleware } from "./lib/discord-webhooks.js";
import { getTrustedWebOrigins } from "./lib/trusted-origins.js";
import { startTicketCleanupJob } from "./lib/ticket-cleanup.js";
import { v1Router } from "./routes/v1/index.js";

import { licensesRouter } from "./routes/licenses.js";
import { statsRouter } from "./routes/stats.js";
import { playersRouter } from "./routes/players.js";
import { livePlayersRouter } from "./routes/live-players.js";
import { webrtcRouter } from "./routes/webrtc.js";
import { evidenceRouter } from "./routes/evidence.js";
import { consoleRouter } from "./routes/console.js";
import { bansRouter } from "./routes/bans.js";
import { logsRouter } from "./routes/logs.js";
import { membersRouter } from "./routes/members.js";
import { ticketsRouter } from "./routes/tickets.js";
import { chatRouter } from "./routes/chat.js";
import { apiKeysRouter } from "./routes/api-keys.js";
import { versionsRouter } from "./routes/versions.js";
import { adminRouter } from "./routes/admin.js";
import { devlogsRouter } from "./routes/devlogs.js";
import { redeemRouter } from "./routes/redeem.js";
import { paymentsRouter, handleHeleketWebhook } from "./routes/payments.js";
import { legacyAuthRouter } from "./routes/legacy-auth.js";

const PORT = Number(process.env.PORT ?? 3001);
const TRUSTED_PROXY_SUBNET = process.env.TRUSTED_PROXY_SUBNET;

const app = express();
app.disable("x-powered-by");
app.use(securityHeaders);

if (TRUSTED_PROXY_SUBNET) {
  app.set("trust proxy", TRUSTED_PROXY_SUBNET);
}

app.use(cors({ origin: getTrustedWebOrigins(), credentials: true, maxAge: 600 }));

// Keep JSON parsing scoped so the better-auth handler below still receives its raw body.
app.use("/api/auth/legacy-key", requireTrustedOrigin, express.json(), legacyAuthRouter);
app.use("/api/auth/account-key", requireTrustedOrigin, express.json(), legacyAuthRouter);

// better-auth needs the raw (un-parsed) request body — mount before express.json().
app.all("/api/auth/*splat", toNodeHandler(auth));

// Heleket signs the exact raw request body — same requirement as better-auth above, must be
// mounted before express.json() so the body never gets JSON-parsed/re-serialized first.
app.post("/api/payments/webhook/heleket", express.raw({ type: "*/*" }), handleHeleketWebhook);

app.use(express.json());

// Better Auth performs its own trusted-origin checks and the signed Heleket webhook was mounted
// above. Every remaining cookie-authenticated mutation under /api must come from the Panel.
app.use("/api", requireTrustedOrigin);

// Captures successful and failed state-changing Panel actions after downstream auth/routes have
// populated req.user and produced their final status. Dedicated ticket/chat webhooks are excluded
// inside the middleware so those events are not duplicated into the admin channel.
app.use("/api", discordAuditMiddleware);

app.use("/api", requireAuth, statsRouter);
app.use("/api", requireAuth, licensesRouter);
app.use("/api", requireAuth, playersRouter);
app.use("/api", requireAuth, livePlayersRouter);
app.use("/api", requireAuth, webrtcRouter);
app.use("/api", requireAuth, evidenceRouter);
app.use("/api", requireAuth, consoleRouter);
app.use("/api", requireAuth, bansRouter);
app.use("/api", requireAuth, logsRouter);
app.use("/api", requireAuth, membersRouter);
app.use("/api", requireAuth, ticketsRouter);
app.use("/api", requireAuth, chatRouter);
app.use("/api", requireAuth, apiKeysRouter);
app.use("/api", requireAuth, versionsRouter);
app.use("/api", requireAuth, redeemRouter);
app.use("/api", requireAuth, paymentsRouter);
app.use("/api", requireAuth, requireAdmin, adminRouter);
app.use("/api", requireAuth, devlogsRouter);

// Public customer API - key-authenticated (x-api-key/x-api-secret), not session-authenticated,
// so it's deliberately not under /api or requireAuth. See middleware/api-auth.middleware.ts.
app.use("/v1", apiAuthMiddleware, v1Router);

app.get("/healthz", (_req, res) => res.json({ ok: true }));

// Last-resort handler - without this, an unhandled error anywhere above (any route, any
// middleware) falls through to Express's default HTML error page with zero server-side logging,
// making a real production 500 nearly undiagnosable. Must be registered after every route.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("[unhandled]", err);
  if (res.headersSent) return;
  res.status(500).json({ error: "internal_error" });
});

const server = createServer(app);
attachRealtimeHub(server);
startTicketCleanupJob();

server.listen(PORT, () => {
  console.log(`@wails/server listening on http://localhost:${PORT}`);
});
