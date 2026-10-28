import { db } from "@wails/database";
import { EMAIL_LOCALES, type EmailLocale } from "@wails/types";
import { isDeliverableUserEmail, normalizeAddress } from "./addresses.js";
import { mailConfig, supportMailbox } from "./config.js";
import { queueMail } from "./queue.js";
import { renderTemplate, TEMPLATE_CATEGORY, type TemplateData, type TemplateId } from "./templates.js";
import { unsubscribeUrl } from "./unsubscribe.js";

/** Automatic mail to one panel account. Every reason not to send is a quiet "skipped": a missing
 * mailbox, a Discord account without an address, an opt-out, a bounced address. */

const DISCORD_URL = "https://discord.gg/wails";

export type NoticeResult = "queued" | "duplicate" | "skipped";

export function asLocale(value: unknown): EmailLocale {
  return typeof value === "string" && (EMAIL_LOCALES as readonly string[]).includes(value) ? (value as EmailLocale) : "en";
}

export async function queueUserMail<K extends TemplateId>(params: {
  userId: string;
  template: K;
  data: TemplateData[K];
  dedupeKey: string;
  licenseId?: string | null;
}): Promise<NoticeResult> {
  const config = mailConfig();
  if (!config.automatic || !config.mailboxes.noreply) return "skipped";
  const category = TEMPLATE_CATEGORY[params.template];
  // An optional mail without a working unsubscribe link is not sent at all.
  if (category && !config.unsubscribeSecret) return "skipped";

  const user = await db.user.findUnique({
    where: { id: params.userId },
    select: { id: true, email: true, emailVerified: true, isBanned: true, emailPreference: true },
  });
  if (!user || user.isBanned || !isDeliverableUserEmail(user.email, user.emailVerified)) return "skipped";
  const preference = user.emailPreference;
  if (category && preference) {
    if (category === "licenseReminders" && !preference.licenseReminders) return "skipped";
    if (category === "serverAlerts" && !preference.serverAlerts) return "skipped";
    if (category === "weeklyDigest" && !preference.weeklyDigest) return "skipped";
  }
  // The digest is opt-in: without a stored preference it stays off.
  if (category === "weeklyDigest" && !preference) return "skipped";

  const address = normalizeAddress(user.email)!;
  const suppressed = await db.mailSuppression.findUnique({ where: { address } });
  if (suppressed) return "skipped";

  const locale = asLocale(preference?.locale);
  const unsubscribe = category && config.unsubscribeSecret
    ? unsubscribeUrl(config.apiUrl, config.unsubscribeSecret, user.id, category)
    : undefined;
  const rendered = renderTemplate(
    params.template,
    params.data,
    locale,
    { web: config.webUrl, discord: DISCORD_URL },
    { settingsUrl: `${config.webUrl}/dashboard/account`, ...(unsubscribe ? { unsubscribeUrl: unsubscribe } : {}) },
  );
  const headers: Record<string, string> = { "Auto-Submitted": "auto-generated", "X-Wails-Template": params.template };
  if (unsubscribe) {
    headers["List-Unsubscribe"] = `<${unsubscribe}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  const queued = await queueMail({
    kind: "SYSTEM",
    from: "noreply",
    to: [address],
    replyTo: supportMailbox(config)?.address ?? null,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    category: params.template,
    userId: user.id,
    licenseId: params.licenseId ?? null,
    dedupeKey: params.dedupeKey,
    headers,
  });
  return queued ? "queued" : "duplicate";
}

/** For calls from request handlers: a notice must never fail or slow down the action itself. */
export function notifyInBackground<K extends TemplateId>(params: Parameters<typeof queueUserMail<K>>[0]): void {
  void queueUserMail(params).catch((error) => console.error(`[mail] could not queue ${params.template}`, error));
}

const minuteKey = (date: Date) => date.toISOString().slice(0, 16);

export function noticeLicenseRedeemed(license: { id: string; licenseType: string; expiresAt: Date | null; ownerId: string }): void {
  notifyInBackground({
    userId: license.ownerId,
    template: "license_redeemed",
    data: { licenseId: license.id, licenseType: license.licenseType, expiresAt: license.expiresAt?.toISOString() ?? null },
    dedupeKey: `license-redeemed:${license.id}`,
    licenseId: license.id,
  });
}

type MemberChange = {
  license: { id: string; serverName: string; ownerId: string };
  member: { id: string; userId: string | null; displayName: string; permissions: string[] };
  actor: { id: string; username: string };
  change: "added" | "updated" | "removed";
};

/** The affected member hears about every change to their access. The owner hears about it only
 * when someone else made it: platform staff with explicit access can manage a team too. */
export function noticeMemberChange({ license, member, actor, change }: MemberChange): void {
  const at = new Date();
  if (member.userId && member.userId !== actor.id) {
    const key = `member-${change}:${member.id}:${minuteKey(at)}`;
    if (change === "removed") {
      notifyInBackground({
        userId: member.userId,
        template: "member_removed",
        data: { serverName: license.serverName, actorName: actor.username },
        dedupeKey: key,
        licenseId: license.id,
      });
    } else {
      notifyInBackground({
        userId: member.userId,
        template: change === "added" ? "member_added" : "member_updated",
        data: { serverName: license.serverName, actorName: actor.username, permissions: member.permissions },
        dedupeKey: `${key}:${[...member.permissions].sort().join(",")}`,
        licenseId: license.id,
      });
    }
  }
  if (license.ownerId !== actor.id) {
    notifyInBackground({
      userId: license.ownerId,
      template: "team_changed",
      data: { serverName: license.serverName, licenseId: license.id, actorName: actor.username, memberName: member.displayName, change },
      dedupeKey: `team-${change}:${member.id}:${minuteKey(at)}`,
      licenseId: license.id,
    });
  }
}

export function noticeApiKeyCreated(key: { id: string; name: string; userId: string; licenseId: string; createdAt: Date }, serverName: string): void {
  notifyInBackground({
    userId: key.userId,
    template: "api_key_created",
    data: { name: key.name, serverName, at: key.createdAt.toISOString() },
    dedupeKey: `api-key-created:${key.id}`,
    licenseId: key.licenseId,
  });
}

const TWO_FACTOR_SETTLE_MS = 5_000;

/** Better Auth writes twoFactorEnabled in its own handlers. The mail goes out once the value has
 * settled, so an aborted setup that flips it twice within a few seconds sends nothing. */
export function noticeTwoFactorChange(userId: string, enabled: boolean): void {
  const at = new Date();
  setTimeout(() => {
    void (async () => {
      const user = await db.user.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } });
      if (!user || user.twoFactorEnabled !== enabled) return;
      await queueUserMail({
        userId,
        template: "two_factor_changed",
        data: { enabled, at: at.toISOString() },
        dedupeKey: `two-factor:${userId}:${enabled ? "on" : "off"}:${minuteKey(at)}`,
      });
    })().catch((error) => console.error("[mail] could not queue the 2FA notice", error));
  }, TWO_FACTOR_SETTLE_MS).unref();
}
