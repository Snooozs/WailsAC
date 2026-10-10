"use client";

import { RouteProgress } from "@/components/route-progress";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";

// The query cache and tooltips are dashboard-only, see AppProviders. The toaster stays global so
// a toast raised right before a navigation (login -> dashboard) survives the layout change.
export function Providers({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  return (
    <ThemeProvider
      nonce={nonce}
      attribute="class"
      defaultTheme="dark"
      forcedTheme="dark"
      enableSystem={false}
      disableTransitionOnChange
    >
      <RouteProgress />
      {children}
      <Toaster richColors position="bottom-right" />
    </ThemeProvider>
  );
}
