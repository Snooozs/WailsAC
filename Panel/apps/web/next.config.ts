import type { NextConfig } from "next";
import path from "node:path";

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const apiOrigin = new URL(apiUrl).origin;
const wsOrigin = apiOrigin.replace(/^http/, "ws");
const scriptSources = ["'self'", "'unsafe-inline'"];
if (process.env.NODE_ENV !== "production") scriptSources.push("'unsafe-eval'");

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  `script-src ${scriptSources.join(" ")}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://cdn.discordapp.com ${apiOrigin}`,
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin} ${wsOrigin}`,
  `media-src 'self' blob: ${apiOrigin}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Pin the workspace root to the Panel monorepo. The repo root (Wails_New/) has its OWN
  // package.json + package-lock.json for the FiveM resource build pipeline (scripts/build-resource.mjs
  // → dist/). Without this pin, Next/Turbopack sees that outer lockfile, treats all of Wails_New/ as
  // the workspace root, and scans/watches the entire repo — dist/ (the obfuscated bundle), the root
  // node_modules, and Wails/ — which balloons compile times into minutes and OOMs Turbopack
  // ("Zone Allocation failed - process out of memory"). Scoping to Panel/ fixes both.
  turbopack: {
    root: path.resolve(__dirname, "../.."),
  },
  // 85 keeps the small UI text in the landing screenshots sharp; everything else uses the default.
  images: {
    qualities: [75, 85],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
