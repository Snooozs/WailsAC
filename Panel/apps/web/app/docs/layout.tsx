import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Documentation | Wails Anticheat",
  description: "Install, configure and operate Wails Anticheat on a FiveM server.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
