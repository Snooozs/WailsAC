"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useConfiguration, useUpdateConfiguration } from "@/lib/queries";
import type { LicenseConfiguration } from "@/lib/types";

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
  const updateConfiguration = useUpdateConfiguration(params.serverId);
  const [draft, setDraft] = useState<{ licenseId: string; values: LicenseConfiguration }>({
    licenseId: params.serverId,
    values: {},
  });
  const draftValues = draft.licenseId === params.serverId ? draft.values : {};
  const state = { ...(configuration ? withDefaults(configuration) : {}), ...draftValues };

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
      )}
    </div>
  );
}
