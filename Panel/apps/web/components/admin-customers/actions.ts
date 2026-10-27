import type { DurationUnit } from "@/lib/api/client";

export type CustomerDialog =
  | { type: "suspend-account" }
  | { type: "delete-user" }
  | { type: "suspend-server" | "add-time" | "remove-time" | "reset-ip" | "delete-server"; serverId: string }
  | null;

export const DURATIONS: { key: DurationUnit; label: string }[] = [
  { key: "day", label: "1 day" },
  { key: "week", label: "1 week" },
  { key: "month", label: "1 month" },
  { key: "3months", label: "3 months" },
  { key: "lifetime", label: "Lifetime" },
];

/** The reason the license server stores for a suspended server needs at least this many characters. */
export const MIN_SUSPEND_REASON_LENGTH = 3;

const ERROR_TEXT: Record<string, string> = {
  cannot_ban_self: "You cannot suspend your own account.",
  cannot_delete_self: "You cannot delete your own account.",
  user_has_licenses: "This customer still owns servers. Delete or move them first.",
  server_has_history: "This server has players or bans on record and cannot be deleted. Suspend it instead.",
  ban_reason_required: "A reason is required to suspend a server.",
  cannot_remove_lifetime: "A lifetime license has no time to remove.",
  license_is_lifetime: "This is a lifetime license, there is no expiry to change.",
  not_found: "This record no longer exists.",
};

export function actionErrorText(error: unknown, fallback: string): string {
  const code = error instanceof Error ? error.message : "";
  return ERROR_TEXT[code] ?? fallback;
}
