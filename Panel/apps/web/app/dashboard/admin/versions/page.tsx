"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatDate } from "@/lib/format";
import { useCreateVersion, useVersions } from "@/lib/queries";

function PushVersionDialog() {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState("");
  const [changelog, setChangelog] = useState("");
  const createVersion = useCreateVersion();

  const reset = () => {
    setVersion("");
    setChangelog("");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button className="rounded-none" />}>
        <Plus className="size-4" /> Neue Version
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Version veröffentlichen</DialogTitle>
          <DialogDescription>Erscheint sofort als aktuelle Version auf der Download-Seite.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Version</Label>
            <Input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="z.B. 1.4.0" className="rounded-none" />
          </div>
          <div className="space-y-2">
            <Label>Changelog</Label>
            <Textarea value={changelog} onChange={(e) => setChangelog(e.target.value)} rows={5} className="rounded-none" />
          </div>
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={!version.trim() || !changelog.trim() || createVersion.isPending}
            onClick={() =>
              createVersion.mutate(
                { version: version.trim(), changelog: changelog.trim() },
                {
                  onSuccess: () => {
                    toast.success(`Version ${version} veröffentlicht`);
                    setOpen(false);
                    reset();
                  },
                }
              )
            }
          >
            Veröffentlichen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminVersionsPage() {
  const { data: versions, isLoading } = useVersions();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Versionen" description="Anticheat-Releases und Changelog pflegen" actions={<PushVersionDialog />} />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-3">
          {versions?.map((version, i) => (
            <Card key={version.id}>
              <CardContent className="flex items-start justify-between gap-4 py-3">
                <div>
                  <p className="font-medium">
                    v{version.version} {i === 0 && <span className="ml-2 text-xs text-primary">Aktuell</span>}
                  </p>
                  <p className="text-sm text-muted-foreground">{version.changelog}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">{formatDate(version.updatedAt)}</span>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
