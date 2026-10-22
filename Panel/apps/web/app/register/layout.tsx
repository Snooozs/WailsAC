import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign up | Wails Anticheat",
  robots: { index: false, follow: false },
};

export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return children;
}
