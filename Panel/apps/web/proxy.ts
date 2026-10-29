import { NextResponse, type NextRequest } from "next/server";
import { buildContentSecurityPolicy, createCspNonce } from "@/lib/content-security-policy";

// One nonce per document response. Next reads the Content-Security-Policy request header to apply
// the nonce to its own inline scripts, so the policy has to be on the request as well as on the
// response. Static build assets are not documents and do not get a policy of their own.
export function proxy(request: NextRequest) {
  const nonce = createCspNonce();
  const policy = buildContentSecurityPolicy(nonce, process.env.NODE_ENV !== "production");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  const path = request.nextUrl.pathname;
  requestHeaders.set("x-lang", path === "/de" || path.startsWith("/de/") ? "de" : "en");

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  // The dashboard layout is a client component and cannot carry page metadata, so its pages are
  // kept out of search results here.
  if (request.nextUrl.pathname === "/dashboard" || request.nextUrl.pathname.startsWith("/dashboard/")) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return response;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico|icon.png).*)" }],
};
