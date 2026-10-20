"use client";

import { Save } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { BypassGroupsEditor } from "@/components/bypass-groups-editor";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLicense, useLicenseSettings, useUpdateLicenseSettingsFields } from "@/lib/queries";
import type { BypassGroup } from "@wails/types";

export default function BypassPage() {
  const params = useParams<{ serverId: string }>();
  const { data: settings, isLoading } = useLicenseSettings(params.serverId);
  const { data: license } = useLicense(params.serverId);
  const updateSettings = useUpdateLicenseSettingsFields(params.serverId);
  // The server restores the stored groups for anyone else, so offering the editor would only
  // show a save that silently reverts.
  const canEdit = license?.viewerIsPlatformAdmin === true || license?.viewerIsOwner === true;

  // null means "no edits yet", which is what keeps the page showing server state until the first
  // change instead of freezing a snapshot taken while the query was still loading.
  const [draft, setDraft] = useState<BypassGroup[] | null>(null);

  const stored = Array.isArray(settings?.BypassGroups)
    ? (settings.BypassGroups as BypassGroup[])
    : [];
  const groups = draft ?? stored;
  const hasChanges = draft !== null;

  const save = () => {
    if (!draft) return;
    updateSettings.mutate(
      // Only this field travels. The configuration page submits settings wholesale, which is fine
      // there; here it would mean a bypass save could quietly revert a setting someone changed on
      // another page in the meantime.
      { ...(settings ?? {}), BypassGroups: draft },
      {
        onSuccess: () => {
          setDraft(null);
          toast.success("Bypass groups saved", {
            description: "Connected servers pick this up within a few seconds. No restart needed.",
          });
        },
        onError: () => toast.error("Could not save bypass groups"),
      },
    );
  };

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Bypass"
        description="Exempt trusted players from specific gameplay detections, without touching server.cfg."
        actions={(
          <Button onClick={save} disabled={!canEdit || !hasChanges || updateSettings.isPending}>
            <Save className="size-4" />
            {updateSettings.isPending ? "Saving…" : "Save changes"}
          </Button>
        )}
      />

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : (
        <BypassGroupsEditor
          groups={groups}
          onChange={setDraft}
          disabled={updateSettings.isPending || !canEdit}
        />
      )}
      {!canEdit && license ? (
        <p className="text-sm text-muted-foreground">Only the server owner can change bypass groups.</p>
      ) : null}

      {hasChanges ? (
        <p className="text-sm text-muted-foreground">
          You have unsaved changes.
        </p>
      ) : null}
    </div>
  );
}
