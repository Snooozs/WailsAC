"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

import { AppProviders } from "@/components/app-providers";
import { AppSidebar } from "@/components/app-sidebar";
import { ParticleField } from "@/components/landing/particle-field";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { useSession } from "@/lib/auth-client";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { data: session, isPending } = useSession();
  const showParticles = !/\/multistream(\/|$)/.test(pathname);

  useEffect(() => {
    if (!isPending && !session) router.replace("/login");
  }, [isPending, session, router]);

  if (isPending || !session) return null;

  return (
    <AppProviders>
      {showParticles && <ParticleField className="panel-fx" />}
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset className="min-h-svh min-w-0 bg-transparent">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="h-4" />
          </header>
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </AppProviders>
  );
}
