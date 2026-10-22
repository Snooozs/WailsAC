import type { Metadata } from "next";

import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Documentation | Wails Anticheat",
  description:
    "Install, configure and operate the Wails FiveM anticheat: server.cfg setup, panel configuration, bypass groups and script integration.",
  path: "/docs",
});

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
