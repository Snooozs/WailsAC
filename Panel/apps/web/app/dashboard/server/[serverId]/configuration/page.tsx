"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  useConfiguration,
  useLicense,
  useLicenseSettings,
  useUpdateConfiguration,
  useUpdateLicenseSettings,
  useUpdateLicenseSettingsFields,
} from "@/lib/queries";
import {
  BETA_DETECTION_TYPES,
  DEFAULT_LEGACY_DETECTION_POLICY,
  DEFAULT_LICENSE_CONFIGURATION,
  legacyDetectionPolicyCompatibilityErrors,
  DETECTION_GROUPS,
  LEGACY_POLICY_GROUPS,
  type LegacyDetectionPolicy,
  type LicenseConfiguration,
  type LicenseSettings,
} from "@/lib/types";

const SETTINGS_GROUPS = [
  {
    title: "Discord integration",
    fields: [
      ["EnableDiscordLogs", "Enable Discord logs", "boolean"],
      ["ShowIpAddress", "Show IP address in logs", "boolean"],
      ["MainWebhook", "Main webhook URL", "string"],
      ["EntitiesWebhook", "Entities webhook URL", "string"],
      ["ExplosionsWebhook", "Explosions webhook URL", "string"],
      ["WeaponsWebhook", "Weapons webhook URL", "string"],
      ["UnbansWebhook", "Unbans webhook URL", "string"],
      ["ConnectionsWebhook", "Connections webhook URL", "string"],
      ["CommunityLogsWebhook", "Community logs webhook URL", "string"],
      ["AntiCrackWebhook", "Anti-crack webhook URL", "string"],
    ],
  },
  {
    title: "Ban system",
    fields: [
      ["EnableBans", "Enable bans", "boolean"],
      ["DisableBypassesForAdmins", "Disable bypasses for admins", "boolean"],
      ["EnableScreenShots", "Capture screenshots", "boolean"],
      ["EnableGameplayRecord", "Capture gameplay video", "boolean"],
      ["BanDuration", "Ban duration (days, 0 = permanent)", "number"],
      ["BanIpAddress", "Ban IP address", "boolean"],
      ["BanMessage", "Ban message", "string"],
      ["LogUnbansToDiscord", "Log unbans to Discord", "boolean"],
    ],
  },
  {
    title: "Connection management",
    fields: [
      ["LogConnectionsToDiscord", "Log connections to Discord", "boolean"],
      ["LogConnectionsToConsole", "Log connections to console", "boolean"],
      ["LogOnConnect", "Log player connects", "boolean"],
      ["LogOnDisconnect", "Log player disconnects", "boolean"],
      ["AntiVPN", "Block VPN connections", "boolean"],
      ["AntiXSSInjections", "Block XSS injections", "boolean"],
      ["AntiConnectionDupe", "Block connection duplicates", "boolean"],
      ["RequireDiscord", "Require Discord identifier", "boolean"],
      ["RequireAlphanumericName", "Require alphanumeric names", "boolean"],
    ],
  },
  {
    title: "System settings",
    fields: [
      ["EnableAntiBackdoors", "Enable anti-backdoors", "boolean"],
      ["StopServerWhenDetected", "Stop server on detection", "boolean"],
      ["CommandPrefix", "Command prefix", "string"],
      ["IgnoredScripts", "Ignored scripts (comma separated)", "list"],
    ],
  },
] as const;

function withDefaults(configuration: LicenseConfiguration): LicenseConfiguration {
  return { ...DEFAULT_LICENSE_CONFIGURATION, ...configuration };
}

export default function ConfigurationPage() {
  const params = useParams<{ serverId: string }>();
  const { data: configuration, isLoading } = useConfiguration(params.serverId);
  const { data: license } = useLicense(params.serverId);
  const { data: settings } = useLicenseSettings(params.serverId);
  const updateConfiguration = useUpdateConfiguration(params.serverId);
  const updateSettings = useUpdateLicenseSettings(params.serverId);
  const updateLegacySettings = useUpdateLicenseSettingsFields(params.serverId);
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverIp, setServerIp] = useState<string | null>(null);
  const [appealDiscordUrl, setAppealDiscordUrl] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ licenseId: string; values: LicenseConfiguration }>({
    licenseId: params.serverId,
    values: {},
  });
  const [settingsDraft, setSettingsDraft] = useState<Record<string, unknown>>({});
  const [legacyPolicyDraft, setLegacyPolicyDraft] = useState<Partial<LegacyDetectionPolicy>>({});
  const draftValues = draft.licenseId === params.serverId ? draft.values : {};
  const state = { ...(configuration ? withDefaults(configuration) : {}), ...draftValues };
  const mergedSettings = { ...(settings ?? {}), ...settingsDraft };
  const storedLegacyPolicy = settings?.LegacyDetectionPolicy as LegacyDetectionPolicy | undefined;
  const legacyPolicy = {
    ...DEFAULT_LEGACY_DETECTION_POLICY,
    ...(storedLegacyPolicy ?? {}),
    ...legacyPolicyDraft,
  } as LegacyDetectionPolicy;
  const legacyCompatibilityErrors = legacyDetectionPolicyCompatibilityErrors(state, legacyPolicy);

  const setSetting = (key: string, type: string, value: string | boolean) => {
    let next: unknown = value;
    if (type === "number") next = value === "" ? 0 : Number(value);
    if (type === "list") next = String(value).split(",").map((item) => item.trim()).filter(Boolean);
    setSettingsDraft((current) => ({ ...current, [key]: next }));
  };

  const setLegacyPolicyValue = (key: keyof LegacyDetectionPolicy, raw: string | boolean) => {
    const template = DEFAULT_LEGACY_DETECTION_POLICY[key];
    let value: LegacyDetectionPolicy[keyof LegacyDetectionPolicy];
    if (typeof template === "boolean") {
      value = Boolean(raw);
    } else if (typeof template === "number") {
      const minimum = key.endsWith("LimitIn5Seconds") || key.endsWith("WindowMs") ? 1 : 0;
      value = Math.max(minimum, Number(raw) || minimum);
    } else if (Array.isArray(template)) {
      const entries = String(raw).split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean);
      value = (template.length > 0 && typeof template[0] === "number"
        ? entries.map(Number).filter(Number.isSafeInteger)
        : entries) as LegacyDetectionPolicy[keyof LegacyDetectionPolicy];
    } else {
      value = String(raw).slice(0, 256);
    }
    setLegacyPolicyDraft((current) => ({ ...current, [key]: value }));
  };

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Configuration"
        description="Enable or disable detections for this server"
        actions={
          <Button
            className="rounded-none"
            disabled={updateConfiguration.isPending || isLoading || legacyCompatibilityErrors.length > 0}
            onClick={() =>
              updateConfiguration.mutate(state, {
                onSuccess: () => {
                  setDraft({ licenseId: params.serverId, values: {} });
                  toast.success("Configuration saved");
                },
                onError: () => toast.error("Could not save configuration"),
              })
            }
          >
            {updateConfiguration.isPending ? "Saving…" : "Save"}
          </Button>
        }
      />

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-48" />
          ))}
        </div>
      ) : (
        <>
        <Card>
          <CardHeader><CardTitle className="text-base">Server settings</CardTitle></CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2"><Label>Server name</Label><Input value={serverName ?? license?.serverName ?? ""} onChange={(e) => setServerName(e.target.value)} className="rounded-none" /></div>
            <div className="space-y-2"><Label>Server IP</Label><Input value={serverIp ?? license?.serverIp ?? ""} onChange={(e) => setServerIp(e.target.value)} className="rounded-none font-mono" /></div>
            <div className="space-y-2"><Label>Appeal Discord URL</Label><Input value={appealDiscordUrl ?? license?.appealDiscordUrl ?? ""} onChange={(e) => setAppealDiscordUrl(e.target.value)} className="rounded-none" /></div>
            <div className="flex items-center justify-between gap-3"><Label>Gameplay proof (video + screenshot)</Label><Switch checked={license?.gameplayProofEnabled ?? true} onCheckedChange={(checked) => updateSettings.mutate({ gameplayProofEnabled: checked })} /></div>
            <Button className="w-fit rounded-none" disabled={updateSettings.isPending} onClick={() => updateSettings.mutate({ serverName: serverName ?? undefined, serverIp: serverIp ?? undefined, appealDiscordUrl: appealDiscordUrl ?? undefined }, { onSuccess: () => { setServerName(null); setServerIp(null); setAppealDiscordUrl(null); toast.success("Server settings saved"); }, onError: () => toast.error("Could not save server settings") })}>Save server settings</Button>
          </CardContent>
        </Card>
        {legacyCompatibilityErrors.length > 0 ? (
          <Card className="border-destructive">
            <CardContent className="pt-6 text-sm text-destructive">
              Legacy rollout cannot be saved: every enabled blacklist or whitelist needs at least one entry.
              {" "}{legacyCompatibilityErrors.join(", ")}
            </CardContent>
          </Card>
        ) : null}
        <div className="grid gap-4 md:grid-cols-2">
          {SETTINGS_GROUPS.map((group) => (
            <Card key={group.title}>
              <CardHeader><CardTitle className="text-base">{group.title}</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                {group.fields.map(([key, label, type]) => {
                  const value = mergedSettings[key];
                  if (type === "boolean") {
                    return <div key={key} className="flex items-center justify-between gap-3"><Label>{label}</Label><Switch checked={Boolean(value)} onCheckedChange={(checked) => setSetting(key, type, checked)} /></div>;
                  }
                  const inputValue = type === "list" ? (Array.isArray(value) ? value.join(", ") : "") : String(value ?? "");
                  return <div key={key} className="space-y-2"><Label>{label}</Label><Input type={type === "number" ? "number" : key.endsWith("Webhook") ? "password" : "text"} autoComplete={key.endsWith("Webhook") ? "off" : undefined} value={inputValue} onChange={(event) => setSetting(key, type, event.target.value)} className="rounded-none" /></div>;
                })}
                <Button className="rounded-none" disabled={updateLegacySettings.isPending} onClick={() => updateLegacySettings.mutate(mergedSettings as LicenseSettings, { onSuccess: () => { setSettingsDraft({}); toast.success("Server configuration saved"); }, onError: () => toast.error("Could not save server configuration") })}>{updateLegacySettings.isPending ? "Savingâ€¦" : "Save settings"}</Button>
              </CardContent>
            </Card>
          ))}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {LEGACY_POLICY_GROUPS.map((group) => (
            <Card key={group.title}>
              <CardHeader><CardTitle className="text-base">{group.title}</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                {group.fields.map((field) => {
                  const template = DEFAULT_LEGACY_DETECTION_POLICY[field];
                  const value = legacyPolicy[field];
                  const label = field.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
                  if (typeof template === "boolean") {
                    return <div key={field} className="flex items-center justify-between gap-3"><Label>{label}</Label><Switch checked={Boolean(value)} onCheckedChange={(checked) => setLegacyPolicyValue(field, checked)} /></div>;
                  }
                  if (Array.isArray(template)) {
                    return <div key={field} className="space-y-2"><Label>{label}</Label><Textarea className="min-h-24 rounded-none font-mono text-xs" value={(value as Array<string | number>).join("\n")} onChange={(event) => setLegacyPolicyValue(field, event.target.value)} /></div>;
                  }
                  return <div key={field} className="space-y-2"><Label>{label}</Label><Input type={typeof template === "number" ? "number" : "text"} min={typeof template === "number" ? 0 : undefined} value={String(value ?? "")} onChange={(event) => setLegacyPolicyValue(field, event.target.value)} className="rounded-none" /></div>;
                })}
                <Button className="rounded-none" disabled={updateLegacySettings.isPending || legacyCompatibilityErrors.length > 0} onClick={() => updateLegacySettings.mutate(
                  { ...mergedSettings, LegacyDetectionPolicy: legacyPolicy } as LicenseSettings,
                  { onSuccess: () => { setLegacyPolicyDraft({}); toast.success("Legacy detection policy saved"); }, onError: () => toast.error("Could not save legacy detection policy") }
                )}>{updateLegacySettings.isPending ? "Saving…" : "Save legacy policy"}</Button>
              </CardContent>
            </Card>
          ))}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {DETECTION_GROUPS.map((group) => (
            <Card key={group.title}>
              <CardHeader>
                <CardTitle className="text-base">{group.title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {group.items.map((item) => (
                  <div key={item} className="flex items-center justify-between">
                    <Label htmlFor={item} className="font-normal">
                      {item}
                      {BETA_DETECTION_TYPES.has(item) && <span className="ml-2 text-xs text-primary">Beta</span>}
                    </Label>
                    <Switch
                      id={item}
                      checked={state[item] ?? false}
                      onCheckedChange={(checked) =>
                        setDraft((prev) => ({
                          licenseId: params.serverId,
                          values: {
                            ...(prev.licenseId === params.serverId ? prev.values : {}),
                            [item]: checked,
                          },
                        }))
                      }
                    />
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
        </>
      )}
    </div>
  );
}
