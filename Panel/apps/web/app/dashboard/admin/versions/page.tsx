"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Upload } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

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
import { useCreateVersion, useUploadVersionBundle, useVersions } from "@/lib/queries";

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

const uploadBundleSchema = z.object({
  version: z.string().min(1, "Version erforderlich"),
  changelog: z.string().min(1, "Changelog erforderlich"),
  bundle: z
    .any()
    .refine((files) => files instanceof FileList && files.length === 1, "Bitte genau eine ZIP-Datei auswählen")
    .refine((files) => files?.[0]?.name?.toLowerCase().endsWith(".zip"), "Nur .zip-Dateien erlaubt"),
});

type UploadBundleForm = z.infer<typeof uploadBundleSchema>;

function UploadBundleDialog() {
  const [open, setOpen] = useState(false);
  const uploadBundle = useUploadVersionBundle();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<UploadBundleForm>({
    resolver: zodResolver(uploadBundleSchema),
    defaultValues: { version: "", changelog: "" },
  });

  const onSubmit = handleSubmit((data) => {
    const bundle = (data.bundle as FileList)[0];
    uploadBundle.mutate(
      { version: data.version.trim(), changelog: data.changelog.trim(), bundle },
      {
        onSuccess: () => {
          toast.success(`Bundle für Version ${data.version.trim()} hochgeladen`);
          setOpen(false);
          reset();
        },
        onError: (error) => toast.error(error.message === "invalid_signature" ? "Signaturprüfung fehlgeschlagen" : "Upload fehlgeschlagen"),
      }
    );
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button variant="outline" className="rounded-none" />}>
        <Upload className="size-4" /> Bundle hochladen
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={onSubmit} className="contents">
          <DialogHeader>
            <DialogTitle>Signiertes Bundle hochladen</DialogTitle>
            <DialogDescription>
              ZIP des deploy-fertigen dist/Wails/-Ordners. Erstellt oder aktualisiert die Version.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label>Version</Label>
              <Input {...register("version")} placeholder="z.B. 1.4.0" className="rounded-none" />
              {errors.version && <p className="text-xs text-destructive">{errors.version.message}</p>}
            </div>
            <div className="space-y-2">
              <Label>Changelog</Label>
              <Textarea {...register("changelog")} rows={5} className="rounded-none" />
              {errors.changelog && <p className="text-xs text-destructive">{errors.changelog.message}</p>}
            </div>
            <div className="space-y-2">
              <Label>Bundle (.zip)</Label>
              <Input type="file" accept=".zip" {...register("bundle")} className="rounded-none" />
              {errors.bundle && <p className="text-xs text-destructive">{errors.bundle.message as string}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" className="rounded-none" disabled={uploadBundle.isPending}>
              {uploadBundle.isPending ? "Wird hochgeladen…" : "Hochladen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminVersionsPage() {
  const { data: versions, isLoading } = useVersions();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Versionen"
        description="Anticheat-Releases und Changelog pflegen"
        actions={
          <>
            <UploadBundleDialog />
            <PushVersionDialog />
          </>
        }
      />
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
