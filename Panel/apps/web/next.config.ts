import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Pin the workspace root to the Panel monorepo. The repo root (Wails_New/) has its OWN
  // package.json + package-lock.json for the FiveM resource build pipeline (scripts/build-resource.mjs
  // → dist/). Without this pin, Next/Turbopack sees that outer lockfile, treats all of Wails_New/ as
  // the workspace root, and scans/watches the entire repo — dist/ (the obfuscated bundle), the root
  // node_modules, and Wails/ — which balloons compile times into minutes and OOMs Turbopack
  // ("Zone Allocation failed - process out of memory"). Scoping to Panel/ fixes both.
  turbopack: {
    root: path.resolve(__dirname, "../.."),
  },
};

export default nextConfig;
