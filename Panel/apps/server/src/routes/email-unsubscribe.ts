import express, { Router, type Response } from "express";
import { db } from "@wails/database";
import { mailConfig } from "../lib/mail/config.js";
import { escapeHtml } from "../lib/mail/templates.js";
import { verifyUnsubscribeToken, type OptionalMailCategory } from "../lib/mail/unsubscribe.js";

/** Public, token-authenticated unsubscribe for the optional mails. A GET only shows a button: mail
 * scanners follow links, and a click by one of them must not switch anything off. The POST is
 * also the RFC 8058 one-click target that mail clients call from the List-Unsubscribe header. */
export const emailUnsubscribeRouter = Router({ caseSensitive: true });

const LABELS: Record<OptionalMailCategory, { en: string; de: string }> = {
  licenseReminders: { en: "license reminders", de: "Lizenz-Erinnerungen" },
  serverAlerts: { en: "server alerts", de: "Server-Warnungen" },
  weeklyDigest: { en: "the weekly summary", de: "die Wochenübersicht" },
};

function page(res: Response, status: number, title: string, body: string, form?: { action: string; button: string }) {
  res.status(status);
  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  const settings = `${mailConfig().webUrl}/dashboard/account`;
  res.send(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>` +
      `<body style="margin:0;background:#0a0a0a;color:#e4e4e7;font:15px/1.6 Arial,Helvetica,sans-serif;">` +
      `<main style="max-width:480px;margin:12vh auto;padding:24px;border-top:4px solid #dc2626;background:#18181b;">` +
      `<p style="margin:0 0 8px;font-weight:700;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#dc2626;">Wails Anticheat</p>` +
      `<h1 style="margin:0 0 12px;font-size:20px;">${escapeHtml(title)}</h1>${body}` +
      (form
        ? `<form method="post" action="${escapeHtml(form.action)}"><button type="submit" style="margin-top:12px;background:#dc2626;color:#fff;border:0;padding:10px 18px;font:600 14px Arial,Helvetica,sans-serif;cursor:pointer;">${escapeHtml(form.button)}</button></form>`
        : "") +
      `<p style="margin:20px 0 0;font-size:13px;color:#a1a1aa;">All email settings: <a style="color:#a1a1aa;" href="${escapeHtml(settings)}">${escapeHtml(settings)}</a></p>` +
      `</main></body></html>`,
  );
}

function tokenOf(query: unknown): string | undefined {
  const value = (query as Record<string, unknown> | undefined)?.t;
  return typeof value === "string" ? value : undefined;
}

emailUnsubscribeRouter.get("/email/unsubscribe", (req, res) => {
  const secret = mailConfig().unsubscribeSecret;
  const token = tokenOf(req.query);
  const parsed = secret ? verifyUnsubscribeToken(secret, token) : null;
  if (!parsed) return page(res, 400, "This link doesn't work", "<p>Change your email settings in your Wails account instead.</p>");
  const label = LABELS[parsed.category];
  return page(
    res,
    200,
    `Stop ${label.en}?`,
    `<p>You won't get ${escapeHtml(label.en)} by email any more. Security and account notices still go out.</p><p style="color:#a1a1aa;">Keine ${escapeHtml(label.de)} mehr per E-Mail. Hinweise zur Sicherheit deines Kontos kommen weiterhin.</p>`,
    { action: `/email/unsubscribe?t=${encodeURIComponent(token!)}`, button: "Unsubscribe" },
  );
});

emailUnsubscribeRouter.post("/email/unsubscribe", express.urlencoded({ extended: false, limit: "2kb" }), async (req, res) => {
  const secret = mailConfig().unsubscribeSecret;
  const parsed = secret ? verifyUnsubscribeToken(secret, tokenOf(req.query)) : null;
  if (!parsed) return page(res, 400, "This link doesn't work", "<p>Change your email settings in your Wails account instead.</p>");
  const user = await db.user.findUnique({ where: { id: parsed.userId }, select: { id: true } });
  if (user) {
    await db.emailPreference.upsert({
      where: { userId: user.id },
      create: { userId: user.id, [parsed.category]: false },
      update: { [parsed.category]: false },
    });
  }
  const label = LABELS[parsed.category];
  return page(res, 200, "Unsubscribed", `<p>You won't get ${escapeHtml(label.en)} by email any more.</p><p style="color:#a1a1aa;">Du bekommst keine ${escapeHtml(label.de)} mehr per E-Mail.</p>`);
});
