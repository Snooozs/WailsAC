import { redirect } from "next/navigation";

/** Devlogs are intentionally server-scoped; this legacy global route has no separate UI anymore. */
export default function AdminDevLogsPage() {
  redirect("/dashboard/admin/servers");
}
