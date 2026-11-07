import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { buildContentSecurityPolicy, createCspNonce } from "@/lib/content-security-policy";

// This app has no route.ts handlers and no Server Actions ("use server"); every page here is
// reachable with GET (HEAD falls out of the same code path). Anything else is either a probe or
// a misconfigured client, not a real request this app needs to answer.
const ALLOWED_METHODS = new Set(["GET", "HEAD"]);

function isDashboardPath(path: string): boolean {
  return path === "/dashboard" || path.startsWith("/dashboard/");
}

// One nonce per document response. Next reads the Content-Security-Policy request header to apply
// the nonce to its own inline scripts, so the policy has to be on the request as well as on the
// response. Static build assets are not documents and do not get a policy of their own.
export function proxy(request: NextRequest) {
  if (!ALLOWED_METHODS.has(request.method)) {
    return new NextResponse(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const path = request.nextUrl.pathname;

  // The session cookie lives on api.<domain> and is shared here via Domain=.<domain> (see
  // apps/server/src/auth.ts, crossSubDomainCookies) specifically so this check is possible. It is
  // deliberately only a presence check, not a verification: the dashboard layout still waits on
  // useSession() before rendering anything, and every actual data fetch is authorized again,
  // independently, by the API. This just stops an unauthenticated request from getting a 200 page
  // shell instead of being sent to /login before any dashboard markup is produced.
  if (isDashboardPath(path) && !getSessionCookie(request)) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  const nonce = createCspNonce();
  const policy = buildContentSecurityPolicy(nonce, process.env.NODE_ENV !== "production");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  requestHeaders.set("x-lang", path === "/de" || path.startsWith("/de/") ? "de" : "en");

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  // The dashboard layout is a client component and cannot carry page metadata, so its pages are
  // kept out of search results here.
  if (isDashboardPath(path)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return response;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico|icon.png).*)" }],
};
