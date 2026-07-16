import { createServer } from "node:http";
import express from "express";

import { authRouter } from "./routes/auth.js";
import { evidenceRouter } from "./routes/evidence.js";
import { attachIngressWebSocket } from "./ws.js";

const PORT = Number(process.env.PORT ?? 3002);

const app = express();

// Deliberately NOT calling app.set("trust proxy", ...) — the IP-pinning check in
// lib/license-check.ts relies on req.ip / req.socket.remoteAddress reflecting the real TCP
// peer. Trusting X-Forwarded-For blindly would let anyone spoof their way past that check. If
// this ever runs behind a reverse proxy, set trust proxy to that proxy's specific IP/subnet,
// never `true`.

app.use(express.json());

app.get("/healthz", (_req, res) => res.json({ ok: true }));

app.use(authRouter);
app.use(evidenceRouter);

const server = createServer(app);
attachIngressWebSocket(server);

server.listen(PORT, () => {
  console.log(`@wails/ingress-api listening on http://localhost:${PORT}`);
});
