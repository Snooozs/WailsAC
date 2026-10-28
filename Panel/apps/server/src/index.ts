import { createServer } from "node:http";
import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";

import { auth } from "./auth.js";
import { requireAdmin, requireAuth } from "./middleware/require-auth.js";
import { requireTrustedOrigin } from "./middleware/require-trusted-origin.js";
import { securityHeaders } from "./middleware/security-headers.js";
import { requireCanonicalApiPath } from "./middleware/canonical-api-path.js";
import {
  parseTrustedProxySubnets,
  stripUntrustedForwardingHeaders,
} from "./middleware/trusted-proxy.js";
import { apiAuthMiddleware } from "./middleware/api-auth.middleware.js";
import { attachRealtimeHub } from "./realtime/hub.js";
import { startIngameTurnPublisher } from "./lib/ingame-turn.js";
import { discordAuditMiddleware } from "./lib/discord-webhooks.js";
import { getTrustedWebOrigins } from "./lib/trusted-origins.js";
import { v1Router } from "./routes/v1/index.js";

import { licensesRouter } from "./routes/licenses.js";
import { statsRouter } from "./routes/stats.js";
import { playersRouter } from "./routes/players.js";
import { livePlayersRouter } from "./routes/live-players.js";
import { screenshotsRouter } from "./routes/screenshots.js";
import { globeRouter } from "./routes/globe.js";
import { webrtcRouter } from "./routes/webrtc.js";
import { evidenceRouter } from "./routes/evidence.js";
import { consoleRouter } from "./routes/console.js";
import { bansRouter } from "./routes/bans.js";
import { logsRouter } from "./routes/logs.js";
import { membersRouter } from "./routes/members.js";
import { apiKeysRouter } from "./routes/api-keys.js";
import { versionsRouter } from "./routes/versions.js";
import { adminRouter } from "./routes/admin.js";
import { adminAccessRouter } from "./routes/admin-access.js";
import { adminCustomersRouter } from "./routes/admin-customers.js";
import { devlogsRouter } from "./routes/devlogs.js";
import { redeemRouter } from "./routes/redeem.js";
import { paymentsRouter, handleHeleketWebhook } from "./routes/payments.js";
import { trialKeysRouter } from "./routes/trial-keys.js";
import { customerDiscordIdsRouter } from "./routes/customer-discord-ids.js";
import { adminMailRouter } from "./routes/admin-mail.js";
import { emailPreferencesRouter } from "./routes/email-preferences.js";
import { emailUnsubscribeRouter } from "./routes/email-unsubscribe.js";
import { startMail } from "./lib/mail/index.js";

const PORT = Number(process.env.PORT ?? 3001);
const trustedProxySubnets = parseTrustedProxySubnets(process.env.TRUSTED_PROXY_SUBNET);

const app = express();
app.disable("x-powered-by");
app.set("case sensitive routing", true);
app.use(securityHeaders);
app.set("trust proxy", trustedProxySubnets.length > 0 ? trustedProxySubnets : false);

app.use(cors({ origin: getTrustedWebOrigins(), credentials: true, maxAge: 600 }));
app.use(stripUntrustedForwardingHeaders(app.get("trust proxy fn") as ((address: string, hop: number) => boolean) | undefined));
app.use(requireCanonicalApiPath);

// better-auth needs the raw (un-parsed) request body — mount before express.json().
app.all("/api/auth/*splat", toNodeHandler(auth));

// Heleket signs the exact raw request body — same requirement as better-auth above, must be
// mounted before express.json() so the body never gets JSON-parsed/re-serialized first.
app.post("/api/payments/webhook/heleket", express.raw({ type: "*/*" }), handleHeleketWebhook);

// Linked from mails and called by mail clients (RFC 8058); authenticated by its signed token, so it
// sits outside /api and its session and origin checks.
app.use(emailUnsubscribeRouter);

app.use(express.json());

// Better Auth performs its own trusted-origin checks and the signed Heleket webhook was mounted
// above. Every remaining cookie-authenticated mutation under /api must come from the Panel.
app.use("/api", requireTrustedOrigin);

// Captures successful and failed state-changing Panel actions after downstream auth/routes have
// populated req.user and produced their final status.
app.use("/api", discordAuditMiddleware);

app.use("/api", requireAuth);
app.use("/api", statsRouter);
app.use("/api", licensesRouter);
app.use("/api", playersRouter);
app.use("/api", livePlayersRouter);
app.use("/api", screenshotsRouter);
app.use("/api", globeRouter);
app.use("/api", webrtcRouter);
app.use("/api", evidenceRouter);
app.use("/api", consoleRouter);
app.use("/api", bansRouter);
app.use("/api", logsRouter);
app.use("/api", membersRouter);
app.use("/api", apiKeysRouter);
app.use("/api", versionsRouter);
app.use("/api", redeemRouter);
app.use("/api", paymentsRouter);
app.use("/api", emailPreferencesRouter);
app.use("/api", requireAdmin, adminAccessRouter);
app.use("/api", requireAdmin, adminCustomersRouter);
app.use("/api", requireAdmin, adminMailRouter);
app.use("/api", requireAdmin, adminRouter);
app.use("/api", devlogsRouter);

// Public customer API - key-authenticated (x-api-key/x-api-secret), not session-authenticated,
// so it's deliberately not under /api or requireAuth. See middleware/api-auth.middleware.ts.
app.use("/v1", apiAuthMiddleware, v1Router);

// Discord bot only, authenticated by a shared secret inside the router. See routes/trial-keys.ts.
app.use("/internal", trialKeysRouter);
app.use("/internal", customerDiscordIdsRouter);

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
startIngameTurnPublisher();
startMail();

server.listen(PORT, () => {
  console.log(`@wails/server listening on http://localhost:${PORT}`);
});
