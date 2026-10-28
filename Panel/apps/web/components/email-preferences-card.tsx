"use client";

import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useEmailPreferences, useUpdateEmailPreferences } from "@/lib/queries";
import type { EmailLocale, EmailPreferencesUpdate } from "@/lib/types";

const OPTIONS: Array<{ key: "licenseReminders" | "serverAlerts" | "weeklyDigest"; label: string; hint: string }> = [
  { key: "licenseReminders", label: "License reminders", hint: "Before and when a license ends" },
  { key: "serverAlerts", label: "Server alerts", hint: "A server is offline or Wails reports a problem, at most once a day per server" },
  { key: "weeklyDigest", label: "Weekly summary", hint: "Joins, players and bans of the past week, every Monday" },
];

const LOCALES: Array<{ key: EmailLocale; label: string }> = [
  { key: "en", label: "English" },
  { key: "de", label: "Deutsch" },
];

export function EmailPreferencesCard() {
  const preferences = useEmailPreferences();
  const update = useUpdateEmailPreferences();

  function save(changes: EmailPreferencesUpdate) {
    update.mutate(changes, { onSuccess: () => toast.success("Email settings saved"), onError: () => toast.error("Could not save the email settings") });
  }

  const data = preferences.data;
  return (
    <Card className="md:col-span-2">
      <CardHeader>
        <CardTitle>Email</CardTitle>
        <CardDescription>
          {data?.deliverable
            ? `Mail goes to ${data.email}, the address of your Discord account. Notices about your account's security always go out.`
            : "Notices about your account's security always go out."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {preferences.isLoading || !data ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <>
            {!data.deliverable && (
              <p className="border border-yellow-500/40 p-3 text-sm">
                {"Your Discord account gave us no verified email address, so the panel can't mail you. Add and verify one in Discord, then sign in again."}
              </p>
            )}
            {data.suppressed && (
              <p className="border border-destructive/40 p-3 text-sm">
                Mail to {data.email} bounced, so the panel stopped sending to it. Open a ticket on our Discord once the address works again.
              </p>
            )}
            <div className="divide-y">
              {OPTIONS.map((option) => (
                <div key={option.key} className="flex items-center justify-between gap-4 py-3">
                  <div className="space-y-0.5">
                    <Label htmlFor={`email-${option.key}`}>{option.label}</Label>
                    <p className="text-xs text-muted-foreground">{option.hint}</p>
                  </div>
                  <Switch
                    id={`email-${option.key}`}
                    checked={data[option.key]}
                    disabled={update.isPending}
                    onCheckedChange={(checked) => save({ [option.key]: checked })}
                  />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Label className="mr-2">Language</Label>
              {LOCALES.map((locale) => (
                <Button
                  key={locale.key}
                  size="sm"
                  variant={data.locale === locale.key ? "secondary" : "outline"}
                  disabled={update.isPending}
                  onClick={() => data.locale !== locale.key && save({ locale: locale.key })}
                >
                  {locale.label}
                </Button>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
