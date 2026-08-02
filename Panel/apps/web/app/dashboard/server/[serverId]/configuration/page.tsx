"use client";

import {
  AlertTriangle,
  Ban,
  Bomb,
  Check,
  FileWarning,
  History,
  Info,
  Loader2,
  Search,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useConfiguration,
  useLicense,
  useLicenseSettings,
  useUpdateLicenseSettings,
  useUpdatePolicy,
} from "@/lib/queries";
import {
  BETA_DETECTION_TYPES,
  DEFAULT_LEGACY_DETECTION_POLICY,
  DEFAULT_LICENSE_CONFIGURATION,
  DETECTION_GROUPS,
  disableLegacyDetectionsWithEmptyLists,
  LEGACY_LIST_REQUIREMENTS,
  LEGACY_POLICY_GROUPS,
  type LegacyDetectionPolicy,
  type LicenseConfiguration,
  type LicenseSettings,
} from "@/lib/types";

const SETTINGS_GROUPS = [
  {
    title: "Discord integration",
    description: "Connect your server to Discord for notifications",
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
    description: "Configure enforcement, evidence and ban duration",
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
    description: "Control player connection requirements and logging",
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
    description: "General server and resource behavior",
    fields: [
      ["EnableAntiBackdoors", "Enable anti-backdoors", "boolean"],
      ["StopServerWhenDetected", "Stop server on detection", "boolean"],
      ["CommandPrefix", "Command prefix", "string"],
      ["IgnoredScripts", "Ignored scripts (comma separated)", "list"],
    ],
  },
] as const;

const CONFIG_TABS: ReadonlyArray<{
  value: string;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "main", label: "Main", icon: ShieldCheck },
  { value: "weapons", label: "Weapons", icon: Ban },
  { value: "entities", label: "Entities", icon: Shield },
  { value: "explosions", label: "Explosions", icon: Bomb },
  { value: "special", label: "Special / Beta", icon: FileWarning },
  { value: "legacy", label: "Legacy policy", icon: History },
  { value: "settings", label: "Settings", icon: Settings },
  { value: "server", label: "Server", icon: Server },
];

const TAB_DETECTION_GROUPS: Record<string, ReadonlyArray<string>> = {
  main: ["Rollout", "Executor / NUI (Legacy)", "Main"],
  weapons: ["Weapons"],
  entities: ["Entities"],
  explosions: ["Explosions / particles"],
  special: ["Special / Beta"],
};

const GROUP_DESCRIPTIONS: Record<string, string> = {
  Rollout: "Arm legacy detections independently from stable protection",
  "Executor / NUI (Legacy)": "Detect legacy executor and NUI manipulation paths",
  Main: "Client state, movement, health and resource protection",
  Weapons: "Weapon, projectile and combat manipulation protection",
  Entities: "Vehicle, ped and object creation and manipulation controls",
  "Explosions / particles": "Explosion and particle creation controls",
  "Special / Beta": "Experimental and uncommon legacy detection paths",
};

function withDefaults(configuration: LicenseConfiguration): LicenseConfiguration {
  return { ...DEFAULT_LICENSE_CONFIGURATION, ...configuration };
}

function humanize(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function optionDescription(key: string) {
  if (key === "LegacyDetectionSuite") {
    return "Master switch for legacy detections only. Stable detections remain active independently.";
  }
  if (key.endsWith("WindowMs")) return "Rolling observation window in milliseconds.";
  if (key.endsWith("LimitIn5Seconds")) return "Maximum allowed actions inside the configured window.";
  if (key.startsWith("BlackListed")) return "Configured values that are rejected by the matching detection.";
  if (key.startsWith("WhiteListed")) return "Configured values accepted by the matching detection.";
  return `Controls ${humanize(key).toLowerCase()}.`;
}

function matchesQuery(query: string, ...values: Array<string | undefined>) {
  const normalized = query.trim().toLowerCase();
  return normalized.length === 0 || values.some((value) => value?.toLowerCase().includes(normalized));
}

function InfoHint({ label, description }: { label: string; description: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" aria-label={`More information about ${label}`} className="grid size-5 place-items-center" />}
      >
        <Info className="size-3.5 text-muted-foreground" />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{description}</TooltipContent>
    </Tooltip>
  );
}

function SectionCard({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description: string;
  icon: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <Card className="mb-4 break-inside-avoid">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Icon className="size-5 text-primary" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-hidden border border-border/70">{children}</div>
      </CardContent>
    </Card>
  );
}

function BooleanOption({
  id,
  label,
  description,
  checked,
  beta = false,
  onCheckedChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  beta?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b border-border/70 px-3 py-2 last:border-b-0 hover:bg-muted/30">
      <div className="flex min-w-0 items-center gap-2">
        <Label htmlFor={id} className="truncate font-medium">
          {label}
        </Label>
        {beta ? <Badge variant="secondary" className="text-[10px]">Beta</Badge> : null}
        <InfoHint label={label} description={description} />
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export default function ConfigurationPage() {
  const params = useParams<{ serverId: string }>();
  const { data: configuration, isLoading: configurationLoading } = useConfiguration(params.serverId);
  const { data: license, isLoading: licenseLoading } = useLicense(params.serverId);
  const { data: settings, isLoading: settingsLoading } = useLicenseSettings(params.serverId);
  const updateSettings = useUpdateLicenseSettings(params.serverId);
  const updatePolicy = useUpdatePolicy(params.serverId);
  const [activeTab, setActiveTab] = useState("main");
  const [searchQuery, setSearchQuery] = useState("");
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverIp, setServerIp] = useState<string | null>(null);
  const [appealDiscordUrl, setAppealDiscordUrl] = useState<string | null>(null);
  const [gameplayProofEnabled, setGameplayProofEnabled] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<{ licenseId: string; values: LicenseConfiguration }>({
    licenseId: params.serverId,
    values: {},
  });
  const [settingsDraft, setSettingsDraft] = useState<Record<string, unknown>>({});
  const [legacyPolicyDraft, setLegacyPolicyDraft] = useState<Partial<LegacyDetectionPolicy>>({});

  const draftValues = draft.licenseId === params.serverId ? draft.values : {};
  const rawState = { ...(configuration ? withDefaults(configuration) : {}), ...draftValues };
  const mergedSettings = { ...(settings ?? {}), ...settingsDraft };
  const storedLegacyPolicy = settings?.LegacyDetectionPolicy as LegacyDetectionPolicy | undefined;
  const legacyPolicy = {
    ...DEFAULT_LEGACY_DETECTION_POLICY,
    ...(storedLegacyPolicy ?? {}),
    ...legacyPolicyDraft,
  } as LegacyDetectionPolicy;
  const legacyRepair = disableLegacyDetectionsWithEmptyLists(rawState, legacyPolicy);
  const state = legacyRepair.configuration as LicenseConfiguration;
  const isLoading = configurationLoading || licenseLoading || settingsLoading;
  const isSaving = updateSettings.isPending || updatePolicy.isPending;
  const hasServerChanges = serverName !== null || serverIp !== null || appealDiscordUrl !== null || gameplayProofEnabled !== null;
  const hasPolicyChanges = Object.keys(draftValues).length > 0
    || Object.keys(settingsDraft).length > 0
    || Object.keys(legacyPolicyDraft).length > 0
    || legacyRepair.disabled.length > 0;
  const hasPendingChanges = hasServerChanges
    || hasPolicyChanges;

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

  const setDetection = (item: string, checked: boolean) => {
    const requiredList = LEGACY_LIST_REQUIREMENTS.find(([toggle]) => toggle === item)?.[1];
    if (checked && state.LegacyDetectionSuite === true && requiredList) {
      const entries = legacyPolicy[requiredList];
      if (!Array.isArray(entries) || entries.length === 0) {
        toast.error(`${humanize(item)} needs at least one entry in ${humanize(requiredList)}.`);
        setActiveTab("legacy");
        return;
      }
    }
    setDraft((current) => ({
      licenseId: params.serverId,
      values: {
        ...(current.licenseId === params.serverId ? current.values : {}),
        [item]: checked,
      },
    }));
  };

  const cancelChanges = () => {
    setDraft({ licenseId: params.serverId, values: {} });
    setSettingsDraft({});
    setLegacyPolicyDraft({});
    setServerName(null);
    setServerIp(null);
    setAppealDiscordUrl(null);
    setGameplayProofEnabled(null);
  };

  const saveChanges = async () => {
    if (isLoading) return;
    try {
      if (hasServerChanges) {
        await updateSettings.mutateAsync({
          serverName: serverName ?? undefined,
          serverIp: serverIp ?? undefined,
          appealDiscordUrl: appealDiscordUrl ?? undefined,
          gameplayProofEnabled: gameplayProofEnabled ?? undefined,
        });
      }
      if (hasPolicyChanges) {
        await updatePolicy.mutateAsync({
          configuration: state,
          settings: {
            ...mergedSettings,
            LegacyDetectionPolicy: legacyPolicy,
          } as LicenseSettings,
        });
      }
      cancelChanges();
      toast.success("Configuration saved", legacyRepair.disabled.length > 0 ? {
        description: `${legacyRepair.disabled.length} empty-list legacy detection${legacyRepair.disabled.length === 1 ? " was" : "s were"} switched off safely.`,
      } : undefined);
    } catch {
      toast.error("Could not save configuration");
    }
  };

  const renderDetectionGroup = (group: (typeof DETECTION_GROUPS)[number]) => {
    const items = group.items.filter((item) => matchesQuery(searchQuery, item, humanize(item), group.title));
    if (items.length === 0) return null;
    const Icon = group.title === "Weapons" ? Ban
      : group.title === "Entities" ? Shield
      : group.title === "Explosions / particles" ? Bomb
      : group.title === "Special / Beta" || group.title === "Executor / NUI (Legacy)" ? FileWarning
      : ShieldCheck;
    return (
      <SectionCard key={group.title} title={group.title} description={GROUP_DESCRIPTIONS[group.title] ?? "Detection controls"} icon={Icon}>
        {items.map((item) => (
          <BooleanOption
            key={item}
            id={`detection-${item}`}
            label={humanize(item)}
            description={optionDescription(item)}
            beta={BETA_DETECTION_TYPES.has(item)}
            checked={state[item] ?? false}
            onCheckedChange={(checked) => setDetection(item, checked)}
          />
        ))}
      </SectionCard>
    );
  };

  const renderSettingsGroup = (group: (typeof SETTINGS_GROUPS)[number]) => {
    const fields = group.fields.filter(([key, label]) => matchesQuery(searchQuery, key, label, group.title));
    if (fields.length === 0) return null;
    return (
      <SectionCard key={group.title} title={group.title} description={group.description} icon={Settings}>
        {fields.map(([key, label, type]) => {
          const value = mergedSettings[key];
          if (type === "boolean") {
            return (
              <BooleanOption
                key={key}
                id={`setting-${key}`}
                label={label}
                description={optionDescription(key)}
                checked={Boolean(value)}
                onCheckedChange={(checked) => setSetting(key, type, checked)}
              />
            );
          }
          const inputValue = type === "list" ? (Array.isArray(value) ? value.join(", ") : "") : String(value ?? "");
          return (
            <div key={key} className="space-y-2 border-b border-border/70 p-3 last:border-b-0">
              <div className="flex items-center gap-2">
                <Label htmlFor={`setting-${key}`}>{label}</Label>
                <InfoHint label={label} description={optionDescription(key)} />
              </div>
              <Input
                id={`setting-${key}`}
                type={type === "number" ? "number" : key.endsWith("Webhook") ? "password" : "text"}
                autoComplete={key.endsWith("Webhook") ? "off" : undefined}
                value={inputValue}
                onChange={(event) => setSetting(key, type, event.target.value)}
              />
            </div>
          );
        })}
      </SectionCard>
    );
  };

  const renderLegacyGroup = (group: (typeof LEGACY_POLICY_GROUPS)[number]) => {
    const fields = group.fields.filter((field) => matchesQuery(searchQuery, field, humanize(field), group.title));
    if (fields.length === 0) return null;
    return (
      <SectionCard key={group.title} title={group.title} description="Editable legacy lists, thresholds and behavior" icon={History}>
        {fields.map((field) => {
          const template = DEFAULT_LEGACY_DETECTION_POLICY[field];
          const value = legacyPolicy[field];
          const label = humanize(field);
          if (typeof template === "boolean") {
            return (
              <BooleanOption
                key={field}
                id={`legacy-${field}`}
                label={label}
                description={optionDescription(field)}
                checked={Boolean(value)}
                onCheckedChange={(checked) => setLegacyPolicyValue(field, checked)}
              />
            );
          }
          return (
            <div key={field} className="space-y-2 border-b border-border/70 p-3 last:border-b-0">
              <div className="flex items-center gap-2">
                <Label htmlFor={`legacy-${field}`}>{label}</Label>
                <InfoHint label={label} description={optionDescription(field)} />
              </div>
              {Array.isArray(template) ? (
                <Textarea
                  id={`legacy-${field}`}
                  className="min-h-24 font-mono text-xs"
                  value={(value as Array<string | number>).join("\n")}
                  onChange={(event) => setLegacyPolicyValue(field, event.target.value)}
                />
              ) : (
                <Input
                  id={`legacy-${field}`}
                  type={typeof template === "number" ? "number" : "text"}
                  min={typeof template === "number" ? 0 : undefined}
                  value={String(value ?? "")}
                  onChange={(event) => setLegacyPolicyValue(field, event.target.value)}
                />
              )}
            </div>
          );
        })}
      </SectionCard>
    );
  };

  const renderServerSettings = () => (
    <SectionCard title="Server settings" description="Identity, network binding and evidence preferences" icon={Server}>
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="server-name">Server name</Label>
          <Input id="server-name" value={serverName ?? license?.serverName ?? ""} onChange={(event) => setServerName(event.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="server-ip">Server IP</Label>
          <Input id="server-ip" className="font-mono" value={serverIp ?? license?.serverIp ?? ""} onChange={(event) => setServerIp(event.target.value)} />
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="appeal-url">Appeal Discord URL</Label>
          <Input id="appeal-url" value={appealDiscordUrl ?? license?.appealDiscordUrl ?? ""} onChange={(event) => setAppealDiscordUrl(event.target.value)} />
        </div>
      </div>
      <BooleanOption
        id="gameplay-proof"
        label="Gameplay proof (video + screenshot)"
        description="Capture both evidence formats for supported bans."
        checked={gameplayProofEnabled ?? license?.gameplayProofEnabled ?? true}
        onCheckedChange={setGameplayProofEnabled}
      />
    </SectionCard>
  );

  const detectionGroupsForTab = (tab: string) => DETECTION_GROUPS.filter((group) => TAB_DETECTION_GROUPS[tab]?.includes(group.title));
  const filteredDetectionGroups = DETECTION_GROUPS.filter((group) => group.items.some((item) => matchesQuery(searchQuery, item, humanize(item), group.title)));
  const filteredSettingsGroups = SETTINGS_GROUPS.filter((group) => group.fields.some(([key, label]) => matchesQuery(searchQuery, key, label, group.title)));
  const filteredLegacyGroups = LEGACY_POLICY_GROUPS.filter((group) => group.fields.some((field) => matchesQuery(searchQuery, field, humanize(field), group.title)));
  const serverSearchMatch = matchesQuery(searchQuery, "server settings", "server name", "server ip", "appeal discord url", "gameplay proof");
  const searchResultCount = filteredDetectionGroups.reduce((total, group) => total + group.items.filter((item) => matchesQuery(searchQuery, item, humanize(item), group.title)).length, 0)
    + filteredSettingsGroups.reduce((total, group) => total + group.fields.filter(([key, label]) => matchesQuery(searchQuery, key, label, group.title)).length, 0)
    + filteredLegacyGroups.reduce((total, group) => total + group.fields.filter((field) => matchesQuery(searchQuery, field, humanize(field), group.title)).length, 0)
    + (serverSearchMatch ? 4 : 0);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Configuration" description="Configure every protection layer for this server" />

      {hasPendingChanges ? (
        <div className="flex items-center gap-3 border-l-[3px] border-l-yellow-500 bg-card p-3 ring-1 ring-foreground/10">
          <AlertTriangle className="size-4 text-yellow-500" />
          <p className="flex-1 text-sm">You have unsaved configuration changes.</p>
          <Button size="sm" disabled={isSaving || isLoading} onClick={saveChanges}>
            {isSaving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            Save
          </Button>
        </div>
      ) : null}

      {legacyRepair.disabled.length > 0 ? (
        <div className="flex items-start gap-3 border border-yellow-500/60 bg-yellow-500/10 p-3 text-sm text-yellow-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <p>
            {legacyRepair.disabled.length} legacy detection{legacyRepair.disabled.length === 1 ? "" : "s"} use empty lists and will be saved as disabled: {legacyRepair.disabled.map(({ toggle }) => humanize(toggle)).join(", ")}. Add entries under Legacy policy before enabling them.
          </p>
        </div>
      ) : null}

      <Card>
        <CardContent className="space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search configuration options..."
              className="pl-9"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" disabled={!hasPendingChanges || isSaving} onClick={cancelChanges}>
              <X className="size-4" />
              Cancel changes
            </Button>
            <Button size="sm" disabled={!hasPendingChanges || isSaving || isLoading} onClick={saveChanges}>
              {isSaving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
              Save changes
            </Button>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-64" />)}
        </div>
      ) : searchQuery.trim() ? (
        searchResultCount > 0 ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Search className="size-4" />
              {searchResultCount} options found for “{searchQuery}”
            </div>
            <div className="columns-1 gap-4 md:columns-2 xl:columns-3">
              {serverSearchMatch ? renderServerSettings() : null}
              {filteredDetectionGroups.map(renderDetectionGroup)}
              {filteredSettingsGroups.map(renderSettingsGroup)}
              {filteredLegacyGroups.map(renderLegacyGroup)}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center border border-dashed p-12 text-center">
            <Search className="mb-4 size-12 text-muted-foreground/60" />
            <h3 className="font-medium">No results found</h3>
            <p className="mt-1 text-sm text-muted-foreground">No configuration option matches “{searchQuery}”.</p>
          </div>
        )
      ) : (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-3">
          <div className="overflow-x-auto pb-1">
            <TabsList className="h-auto min-w-full justify-start p-1">
              {CONFIG_TABS.map(({ value, label, icon: Icon }) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className="min-h-9 gap-2 px-3 data-active:bg-primary data-active:text-primary-foreground"
                >
                  <Icon className="size-4" />
                  <span className="hidden sm:inline">{label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {CONFIG_TABS.map(({ value }) => (
            <TabsContent key={value} value={value}>
              {value === "server" ? (
                <div className="max-w-4xl">{renderServerSettings()}</div>
              ) : value === "settings" ? (
                <div className="columns-1 gap-4 md:columns-2 xl:columns-3">{SETTINGS_GROUPS.map(renderSettingsGroup)}</div>
              ) : value === "legacy" ? (
                <div className="columns-1 gap-4 md:columns-2 xl:columns-3">{LEGACY_POLICY_GROUPS.map(renderLegacyGroup)}</div>
              ) : (
                <div className="columns-1 gap-4 md:columns-2 xl:columns-3">{detectionGroupsForTab(value).map(renderDetectionGroup)}</div>
              )}
            </TabsContent>
          ))}
        </Tabs>
      )}
    </div>
  );
}
