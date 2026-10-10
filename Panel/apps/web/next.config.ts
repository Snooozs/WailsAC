import type { NextConfig } from "next";
import path from "node:path";

// The Content-Security-Policy is no longer set here. A static policy cannot carry a per-request
// nonce, so proxy.ts sets it on every document response (see lib/content-security-policy.ts).
const securityHeaders = [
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
