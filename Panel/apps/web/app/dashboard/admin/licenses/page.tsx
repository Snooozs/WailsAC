import { redirect } from "next/navigation";

/** Legacy URL kept for old bookmarks; license management now lives in Admin > Servers. */
export default function AdminLicensesPage() {
  redirect("/dashboard/admin/servers");
}
