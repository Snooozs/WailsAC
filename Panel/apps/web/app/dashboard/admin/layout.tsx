"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useSession } from "@/lib/auth-client";

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { data: session, isPending } = useSession();

  useEffect(() => {
    if (!isPending && !session?.user?.isAdmin) router.replace("/dashboard");
  }, [isPending, session, router]);

  if (isPending || !session?.user?.isAdmin) return null;

  return <>{children}</>;
}
