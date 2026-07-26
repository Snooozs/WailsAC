import { redirect } from "next/navigation";

/** Legacy URL kept for existing bookmarks; key management now lives in Admin > Servers. */
export default function AdminRedemptionKeysPage() {
  redirect("/dashboard/admin/servers");
}
