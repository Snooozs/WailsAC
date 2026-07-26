"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";

import { Skeleton } from "@/components/ui/skeleton";

/** Legacy URL kept for staff bookmarks; Devlogs no longer appear in customer server navigation. */
export default function LegacyServerDevLogsPage() {
  const { serverId } = useParams<{ serverId: string }>();
  const router = useRouter();

  useEffect(() => {
    router.replace(`/dashboard/admin/servers/${serverId}?tab=devlogs`);
  }, [router, serverId]);

  return <Skeleton className="m-6 h-64" />;
}
