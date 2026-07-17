import { createServer } from "node:http";
import express from "express";

import { authRouter } from "./routes/auth.js";
import { evidenceRouter } from "./routes/evidence.js";
import { attachIngressWebSocket } from "./ws.js";

const PORT = Number(process.env.PORT ?? 3002);

const app = express();

// The IP-pinning check in lib/license-check.ts relies on req.ip reflecting the real TCP peer of
// the FiveM server that called /auth — trusting X-Forwarded-For blindly (`trust proxy: true`)
// would let anyone spoof their way past that check by sending a fake header directly. In
// production this process only ever receives connections from Caddy inside the Docker Compose
// network defined by docker-compose.prod.yml, whose fixed subnet is 172.28.0.0/16 (see that
// file's `networks` block) — trusting X-Forwarded-For ONLY from that subnet means req.ip still
// resolves to the real external client IP (the FiveM server), never something a client outside
// the Docker network could forge. Local dev has no reverse proxy in front, so this is a no-op
// there (no request ever originates from that subnet locally).
const TRUSTED_PROXY_SUBNET = process.env.TRUSTED_PROXY_SUBNET;
if (TRUSTED_PROXY_SUBNET) {
  app.set("trust proxy", TRUSTED_PROXY_SUBNET);
}

app.use(express.json());

app.get("/healthz", (_req, res) => res.json({ ok: true }));

app.use(authRouter);
app.use(evidenceRouter);

const server = createServer(app);
attachIngressWebSocket(server);

server.listen(PORT, () => {
  console.log(`@wails/ingress-api listening on http://localhost:${PORT}`);
});
