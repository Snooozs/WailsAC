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
import {
  useConfiguration,
  useLicense,
  useLicenseSettings,
  useUpdateConfiguration,
  useUpdateLicenseSettings,
  useUpdateLicenseSettingsFields,
} from "@/lib/queries";
import type { LicenseConfiguration, LicenseSettings } from "@/lib/types";

type DetectionGroup = { title: string; items: string[] };

const GROUPS: DetectionGroup[] = [
  { title: "Main", items: ["Teleport", "NoClip", "SpeedHack", "Invisible"] },
  { title: "Weapons", items: ["GiveWeapon", "InfiniteAmmo", "AimBot", "ExplosiveBullets"] },
  { title: "Entities", items: ["SpawnVehicle", "SpawnPed", "SpawnObject"] },
  { title: "Explosions", items: ["SpawnExplosion", "InvisibleExplosion"] },
  { title: "Particles", items: ["SpawnParticle", "AttachedParticle"] },
  { title: "Special / Beta", items: ["SilentAim", "Magneto", "Anti-Invincible V2"] },
];

const BETA_ITEMS = new Set(["Magneto", "Anti-Invincible V2", "SilentAim"]);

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
      ["MaxThreatScore", "Maximum threat score", "number"],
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
  const result: LicenseConfiguration = { ...configuration };
  for (const group of GROUPS) {
    for (const item of group.items) {
      if (result[item] === undefined) result[item] = !BETA_ITEMS.has(item);
    }
  }
  return result;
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
  const draftValues = draft.licenseId === params.serverId ? draft.values : {};
  const state = { ...(configuration ? withDefaults(configuration) : {}), ...draftValues };
  const mergedSettings = { ...(settings ?? {}), ...settingsDraft };

  const setSetting = (key: string, type: string, value: string | boolean) => {
    let next: unknown = value;
    if (type === "number") next = value === "" ? 0 : Number(value);
    if (type === "list") next = String(value).split(",").map((item) => item.trim()).filter(Boolean);
    setSettingsDraft((current) => ({ ...current, [key]: next }));
  };

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Configuration"
        description="Enable or disable detections for this server"
        actions={
          <Button
            className="rounded-none"
            disabled={updateConfiguration.isPending || isLoading}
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
          {GROUPS.map((group) => (
            <Card key={group.title}>
              <CardHeader>
                <CardTitle className="text-base">{group.title}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {group.items.map((item) => (
                  <div key={item} className="flex items-center justify-between">
                    <Label htmlFor={item} className="font-normal">
                      {item}
                      {BETA_ITEMS.has(item) && <span className="ml-2 text-xs text-primary">Beta</span>}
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
