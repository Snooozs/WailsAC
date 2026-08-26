import { createServer } from "node:http";

/**
 * One-time helper: turns a Drive OAuth client into the long-lived refresh token the ingress-api
 * needs (`npm run drive:oauth --workspace=@wails/ingress-api`).
 *
 * A service account is not an option here - since June 2023 they have a 0 GB Drive quota and can
 * only own files inside a Workspace shared drive, so every upload against a personal account
 * fails with storageQuotaExceeded. The token this prints belongs to a real account, scoped to
 * `drive.file`: it can only ever see files this application created itself.
 *
 * Setup in console.cloud.google.com, once:
 *   1. Enable the Google Drive API for the project.
 *   2. Create an OAuth client of type "Desktop app" (or a Web client with the redirect below).
 *   3. Run this with the client id/secret; it prints the URL you open, and the refresh token.
 */

const REDIRECT_PORT = 53682;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}`;
const SCOPE = "https://www.googleapis.com/auth/drive.file";

const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID ?? process.argv[2];
const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET ?? process.argv[3];

if (!clientId || !clientSecret) {
  console.error("usage: npm run drive:oauth --workspace=@wails/ingress-api -- <clientId> <clientSecret>");
  console.error("   or: set GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET in apps/ingress-api/.env");
  process.exit(1);
}

const authorizeUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authorizeUrl.searchParams.set("client_id", clientId);
authorizeUrl.searchParams.set("redirect_uri", REDIRECT_URI);
authorizeUrl.searchParams.set("response_type", "code");
authorizeUrl.searchParams.set("scope", SCOPE);
// offline + consent is what makes Google hand out a refresh token at all, and hand out a fresh
// one even if this client was already authorised on the account before.
authorizeUrl.searchParams.set("access_type", "offline");
authorizeUrl.searchParams.set("prompt", "consent");

async function exchange(code: string): Promise<void> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId!,
      client_secret: clientSecret!,
      redirect_uri: REDIRECT_URI,
      grant_type: "authorization_code",
    }).toString(),
  });
  const payload = await response.json() as { refresh_token?: string; error_description?: string; error?: string };
  if (!response.ok || !payload.refresh_token) {
    console.error("Token exchange failed:", payload.error_description ?? payload.error ?? response.status);
    process.exit(1);
  }
  console.log("\nAdd these to the ingress-api environment:\n");
  console.log(`GOOGLE_DRIVE_CLIENT_ID=${clientId}`);
  console.log(`GOOGLE_DRIVE_CLIENT_SECRET=${clientSecret}`);
  console.log(`GOOGLE_DRIVE_REFRESH_TOKEN=${payload.refresh_token}`);
  console.log(`EVIDENCE_BACKEND=drive\n`);
  console.log("Verify with: npm run drive:check --workspace=@wails/ingress-api");
}

let handled = false;

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", REDIRECT_URI);
  // The browser follows the redirect and then asks for /favicon.ico on the same origin. Treating
  // that second request as a failed callback used to kill the process mid-token-exchange.
  if (url.pathname !== "/" || handled) {
    response.writeHead(204).end();
    return;
  }
  handled = true;

  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");
  response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(code ? "Done - you can close this tab." : `Authorization failed: ${error ?? "no code"}`);
  // Stop accepting new connections but let the in-flight exchange finish before the process ends.
  server.close();
  if (!code) {
    console.error("Authorization failed:", error ?? "no code returned");
    process.exit(1);
  }
  void exchange(code);
});

server.listen(REDIRECT_PORT, "127.0.0.1", () => {
  console.log("Open this URL, pick the account that should hold the evidence, and approve:\n");
  console.log(authorizeUrl.toString());
  console.log(`\nWaiting for the redirect on ${REDIRECT_URI} ...`);
});
