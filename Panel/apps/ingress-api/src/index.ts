import { createServer } from "node:http";
import express from "express";

import { authRouter } from "./routes/auth.js";
import { evidenceRouter } from "./routes/evidence.js";
import { attachIngressWebSocket } from "./ws.js";
import { startIngressMaintenance } from "./maintenance.js";
import { startEvidenceOffload } from "./evidence-store/index.js";
import { ingressSecurityHeaders } from "./security-headers.js";
import { checkIngressReadiness } from "./readiness.js";

const PORT = Number(process.env.PORT ?? 3002);

const app = express();
app.disable("x-powered-by");
app.use(ingressSecurityHeaders);

// The IP-pinning check in lib/client-ip.ts resolves the real TCP peer of the FiveM server that
// called /auth — trusting X-Forwarded-For blindly (`trust proxy: true`)
// would let anyone spoof their way past that check by sending a fake header directly. In
// production this process only ever receives connections from Apache via the Docker Compose
// network's gateway IP, pinned to a single host (172.28.0.1/32, see docker-compose.prod.yml's
// `networks` block and .env.production.example's TRUSTED_PROXY_SUBNET comment) — NOT the whole
// 172.28.0.0/16 subnet. Every other container on that network (postgres, redis, coturn, server,
// web) shares the same subnet, so trusting the full /16 would let any of them forge
// X-Forwarded-For and impersonate any FiveM server's IP to this exact check - a real gap closed
// 2026-07-18, previously only requiring a compromise of any other container on the network to
// fully break the IP-pinning auth model. Trusting X-Forwarded-For only from the single proxy host
// means the resolver still returns the real external client IP (the FiveM server), never something
// forgeable by another container or an external caller. Local dev has no reverse proxy in front,
// so this is a no-op there (no request ever originates from that subnet locally).
const TRUSTED_PROXY_SUBNET = process.env.TRUSTED_PROXY_SUBNET;
if (TRUSTED_PROXY_SUBNET) {
  app.set("trust proxy", TRUSTED_PROXY_SUBNET);
}

app.get("/livez", (_req, res) => res.json({ ok: true }));
app.get("/readyz", async (_req, res) => {
  const ready = await checkIngressReadiness();
  res.status(ready ? 200 : 503).json({ ok: ready });
});
app.get("/healthz", async (_req, res) => {
  const ready = await checkIngressReadiness();
  res.status(ready ? 200 : 503).json({ ok: ready });
});

// Auth applies its shared Redis limiter before its own tightly-bounded JSON parser. Mounting the
// global parser first would spend memory/CPU on an unauthenticated oversized body before the
// limiter can reject it.
app.use(authRouter);
app.use(express.json({ limit: "512kb", strict: true }));
app.use(evidenceRouter);

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  if (
    error instanceof SyntaxError
    || (typeof error === "object" && error !== null && "type" in error
      && (error as { type?: unknown }).type === "entity.too.large")
  ) {
    return res.status(400).json({ error: "invalid_body" });
  }
  return res.status(500).json({ error: "internal_error" });
});

const server = createServer(app);
attachIngressWebSocket(server);
startIngressMaintenance();
startEvidenceOffload();

server.listen(PORT, () => {
  console.log(`@wails/ingress-api listening on http://localhost:${PORT}`);
});
