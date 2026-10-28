/** Which mailboxes on the own mail server (mail.wailsac.eu) the panel may use. A mailbox without a
 * password is simply not used: no password for noreply@ means no automatic mail, none for
 * support@ means the admin mailbox can read but not send. */

export type MailboxRole = "noreply" | "support" | "postmaster";

export type MailboxConfig = { role: MailboxRole; address: string; password: string };

export type MailConfig = {
  host: string;
  smtpPort: number;
  imapPort: number;
  domain: string;
  brandName: string;
  mailboxes: Partial<Record<MailboxRole, MailboxConfig>>;
  /** Automatic mails (reminders, alerts, digests) can be switched off without touching manual mail. */
  automatic: boolean;
  webUrl: string;
  apiUrl: string;
  unsubscribeSecret: string | null;
};

const ROLES: MailboxRole[] = ["noreply", "support", "postmaster"];

function port(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
}

function trimUrl(value: string | undefined, fallback: string): string {
  return (value?.trim() || fallback).replace(/\/+$/, "");
}

export function readMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const domain = env.MAIL_DOMAIN?.trim().toLowerCase() || "wailsac.eu";
  const mailboxes: MailConfig["mailboxes"] = {};
  for (const role of ROLES) {
    const password = env[`MAIL_${role.toUpperCase()}_PASSWORD`];
    if (!password) continue;
    mailboxes[role] = { role, address: `${role}@${domain}`, password };
  }
  const secret = env.EMAIL_UNSUBSCRIBE_SECRET?.trim();
  return {
    host: env.MAIL_HOST?.trim() || `mail.${domain}`,
    smtpPort: port(env.MAIL_SMTP_PORT, 465),
    imapPort: port(env.MAIL_IMAP_PORT, 993),
    domain,
    brandName: "Wails Anticheat",
    mailboxes,
    automatic: env.MAIL_AUTOMATIC?.trim().toLowerCase() !== "off",
    webUrl: trimUrl(env.WEB_URL, "https://wailsac.eu"),
    apiUrl: trimUrl(env.BETTER_AUTH_URL ?? env.API_URL, "https://api.wailsac.eu"),
    // A short secret would make the unsubscribe links guessable; treat it as missing.
    unsubscribeSecret: secret && secret.length >= 32 ? secret : null,
  };
}

let cached: MailConfig | null = null;

export function mailConfig(): MailConfig {
  cached ??= readMailConfig();
  return cached;
}

/** Tests only. */
export function resetMailConfigForTests(config: MailConfig | null = null): void {
  cached = config;
}

/** Mailboxes the IMAP copy reads. noreply@ is among them because bounces of automatic mail land there. */
export function syncedMailboxes(config: MailConfig = mailConfig()): MailboxConfig[] {
  return ROLES.flatMap((role) => (config.mailboxes[role] ? [config.mailboxes[role]!] : []));
}

/** Address manual mail goes out from, and the Reply-To of automatic mail. */
export function supportMailbox(config: MailConfig = mailConfig()): MailboxConfig | null {
  return config.mailboxes.support ?? config.mailboxes.postmaster ?? null;
}
