"use client";

import { FileUp, FolderOpen, FolderUp, Loader2, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { useState, type DragEvent } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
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
import { ApiError } from "@/lib/api/client";
import { formatDate } from "@/lib/format";
import {
  useAdminVersions,
  useCreateVersion,
  useDeleteReleaseFiles,
  useDeleteVersion,
  usePushHotfix,
  useReleaseFiles,
  useUploadReleaseFiles,
  useRollbackVersion,
} from "@/lib/queries";
import {
  isLuraphObfuscatedLua,
  requiresLuaObfuscation,
  type Version,
} from "@/lib/types";

type QueuedFile = { file: File; path: string };

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function resourcePath(file: File) {
  const relative = file.webkitRelativePath || file.name;
  return relative.replace(/\\/g, "/").replace(/^Wails\//i, "");
}

async function findUnobfuscatedLuaFiles(files: QueuedFile[]) {
  const checks = await Promise.all(files.map(async (entry) => {
    if (!requiresLuaObfuscation(entry.path)) return null;
    try {
      return isLuraphObfuscatedLua(await entry.file.text()) ? null : entry.path;
    } catch {
      return entry.path;
    }
  }));
  return checks.filter((path): path is string => path !== null).sort((a, b) => a.localeCompare(b));
}

function LuaObfuscationWarning({ files }: { files: string[] }) {
  if (files.length === 0) return null;
  return (
    <div role="alert" className="border border-destructive/50 bg-destructive/10 p-3 text-destructive">
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">Upload blocked: Lua files are not Luraph-obfuscated.</p>
          <p className="text-xs">
            Protect all Lua files except fxmanifest.lua and stuff/clientloader/clientloader.lua.
            Keep the clientloader unchanged; it runs separately in each installed resource.
          </p>
          <p className="break-all font-mono text-xs">{files.join(", ")}</p>
        </div>
      </div>
    </div>
  );
}

function uploadFailureMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message === "unobfuscated_lua_files"
    ? "Upload blocked: the final release contains Lua files that are not Luraph-obfuscated."
    : fallback;
}

function unobfuscatedFilesFromUploadError(error: unknown): string[] {
  if (!(error instanceof ApiError) || error.message !== "unobfuscated_lua_files") return [];
  const files = error.body?.files;
  return Array.isArray(files) ? files.filter((path): path is string => typeof path === "string") : [];
}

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
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger render={<Button className="rounded-none" />}>
        <Plus className="size-4" /> New version
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create release draft</DialogTitle>
          <DialogDescription>
            The release becomes available only after you add its deployment files.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Version</Label>
            <Input
              value={version}
              onChange={(event) => setVersion(event.target.value)}
              placeholder="e.g. 0.1.2"
              className="rounded-none"
            />
          </div>
          <div className="space-y-2">
            <Label>Changelog</Label>
            <Textarea
              value={changelog}
              onChange={(event) => setChangelog(event.target.value)}
              rows={5}
              className="rounded-none"
            />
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
                    toast.success(`Version ${version.trim()} created`);
                    setOpen(false);
                    reset();
                  },
                  onError: () => toast.error("Use a version such as 0.1.2 or 0.2.0-beta.1"),
                }
              )
            }
          >
            Create draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PushHotfixDialog() {
  const [open, setOpen] = useState(false);
  const [queued, setQueued] = useState<QueuedFile[]>([]);
  const [unobfuscatedLuaFiles, setUnobfuscatedLuaFiles] = useState<string[]>([]);
  const pushHotfix = usePushHotfix();

  const queueFiles = async (fileList: FileList | null) => {
    if (!fileList) return;
    const next = Array.from(fileList)
      .filter((file) => !file.name.endsWith("OBFUSCATION-TODO.txt"))
      .map((file) => ({ file, path: resourcePath(file) }));
    const invalidLuaFiles = await findUnobfuscatedLuaFiles(next);
    if (invalidLuaFiles.length > 0) {
      setUnobfuscatedLuaFiles(invalidLuaFiles);
      toast.error("Lua upload blocked. Obfuscate the listed files with Luraph first.");
      return;
    }
    setUnobfuscatedLuaFiles([]);
    setQueued((current) => {
      const merged = new Map(current.map((entry) => [entry.path, entry]));
      next.forEach((entry) => merged.set(entry.path, entry));
      return [...merged.values()].sort((a, b) => a.path.localeCompare(b.path));
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQueued([]);
          setUnobfuscatedLuaFiles([]);
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" className="rounded-none" />}>
        <FileUp className="size-4" /> Push hotfix
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Push hotfix</DialogTitle>
          <DialogDescription>
            Upload just the changed file(s). The Panel publishes them as a new patch version on top of the
            current latest release automatically — no version number to pick, every server pulls it like a
            normal update.
          </DialogDescription>
        </DialogHeader>

        <div
          className="border border-dashed p-5 text-center"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void queueFiles(event.dataTransfer.files);
          }}
        >
          <p className="text-sm font-medium">Drop file(s) here</p>
          <p className="mt-1 text-xs text-muted-foreground">or select individual files / a folder</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Label className="inline-flex h-9 cursor-pointer items-center gap-2 border px-3 text-sm font-medium">
              <FileUp className="size-4" /> Select files
              <input type="file" multiple className="hidden" onChange={(event) => void queueFiles(event.currentTarget.files)} />
            </Label>
            <Label className="inline-flex h-9 cursor-pointer items-center gap-2 border px-3 text-sm font-medium">
              <FolderUp className="size-4" /> Select folder
              <input
                type="file"
                multiple
                className="hidden"
                onChange={(event) => void queueFiles(event.currentTarget.files)}
                {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              />
            </Label>
          </div>
        </div>

        <LuaObfuscationWarning files={unobfuscatedLuaFiles} />

        {queued.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">Ready to upload ({queued.length})</p>
              <Button variant="ghost" size="sm" onClick={() => { setQueued([]); setUnobfuscatedLuaFiles([]); }}>Clear</Button>
            </div>
            <div className="max-h-32 overflow-y-auto border">
              {queued.map((entry) => (
                <div key={entry.path} className="flex items-center justify-between gap-3 border-b px-3 py-2 text-xs last:border-b-0">
                  <span className="min-w-0 truncate font-mono">{entry.path}</span>
                  <span className="shrink-0 text-muted-foreground">{formatBytes(entry.file.size)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={queued.length === 0 || unobfuscatedLuaFiles.length > 0 || pushHotfix.isPending}
            onClick={() =>
              pushHotfix.mutate(queued, {
                onSuccess: (result) => {
                  toast.success(`Hotfix published as v${result.version}`);
                  setQueued([]);
                  setUnobfuscatedLuaFiles([]);
                  setOpen(false);
                },
                onError: (error) => {
                  setUnobfuscatedLuaFiles(unobfuscatedFilesFromUploadError(error));
                  toast.error(uploadFailureMessage(error, "Hotfix failed. Check the file paths and signing configuration."));
                },
              })
            }
          >
            {pushHotfix.isPending && <Loader2 className="size-4 animate-spin" />}
            Publish hotfix
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReleaseFilesDialog({ version }: { version: Version }) {
  const [open, setOpen] = useState(false);
  const [queued, setQueued] = useState<QueuedFile[]>([]);
  const [unobfuscatedLuaFiles, setUnobfuscatedLuaFiles] = useState<string[]>([]);
  const [replaceAll, setReplaceAll] = useState(false);
  const stored = useReleaseFiles(version.version, open);
  const upload = useUploadReleaseFiles(version.version);
  const remove = useDeleteReleaseFiles(version.version);

  const queueFiles = async (fileList: FileList | null) => {
    if (!fileList) return;
    const next = Array.from(fileList)
      .filter((file) => !file.name.endsWith("OBFUSCATION-TODO.txt"))
      .map((file) => ({ file, path: resourcePath(file) }));
    const invalidLuaFiles = await findUnobfuscatedLuaFiles(next);
    if (invalidLuaFiles.length > 0) {
      setUnobfuscatedLuaFiles(invalidLuaFiles);
      toast.error("Lua upload blocked. Obfuscate the listed files with Luraph first.");
      return;
    }
    setUnobfuscatedLuaFiles([]);
    setQueued((current) => {
      const merged = new Map(current.map((entry) => [entry.path, entry]));
      next.forEach((entry) => merged.set(entry.path, entry));
      return [...merged.values()].sort((a, b) => a.path.localeCompare(b.path));
    });
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    void queueFiles(event.dataTransfer.files);
  };

  // A version with any stored files already has a signed bundle — the backend now rejects
  // further changes to it (see admin.ts's publishRelease comment). Editing it in place is exactly
  // what let a real device get falsely integrity-banned, so once published this dialog turns
  // read-only; use "Push hotfix" or a new version draft instead.
  const isPublished = !stored.isLoading && (stored.data?.length ?? 0) > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQueued([]);
          setUnobfuscatedLuaFiles([]);
          setReplaceAll(false);
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" className="rounded-none" />}>
        <FolderOpen className="size-4" /> Files
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Release files · v{version.version}</DialogTitle>
          <DialogDescription>
            The first release needs the complete deployment-ready Wails folder. Later releases inherit it, so you can upload only changed files. Every change is signed automatically.
          </DialogDescription>
        </DialogHeader>

        {isPublished ? (
          <div className="border border-dashed p-5 text-center text-sm text-muted-foreground">
            This version is published and immutable. Use <span className="font-medium">Push hotfix</span> to
            ship a fix on top of it, or create a new version draft.
          </div>
        ) : (
          <div
            className="border border-dashed p-5 text-center"
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
          >
            <p className="text-sm font-medium">Drop files here</p>
            <p className="mt-1 text-xs text-muted-foreground">or select individual files / the complete Wails folder</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Label className="inline-flex h-9 cursor-pointer items-center gap-2 border px-3 text-sm font-medium">
                <FileUp className="size-4" /> Select files
                <input type="file" multiple className="hidden" onChange={(event) => void queueFiles(event.currentTarget.files)} />
              </Label>
              <Label className="inline-flex h-9 cursor-pointer items-center gap-2 border px-3 text-sm font-medium">
                <FolderUp className="size-4" /> Select folder
                <input
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(event) => void queueFiles(event.currentTarget.files)}
                  {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                />
              </Label>
            </div>
          </div>
        )}

        <LuaObfuscationWarning files={unobfuscatedLuaFiles} />

        {!isPublished && queued.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">Ready to upload ({queued.length})</p>
              <Button variant="ghost" size="sm" onClick={() => { setQueued([]); setUnobfuscatedLuaFiles([]); }}>Clear</Button>
            </div>
            <div className="max-h-32 overflow-y-auto border">
              {queued.map((entry) => (
                <div key={entry.path} className="flex items-center justify-between gap-3 border-b px-3 py-2 text-xs last:border-b-0">
                  <span className="min-w-0 truncate font-mono">{entry.path}</span>
                  <span className="shrink-0 text-muted-foreground">{formatBytes(entry.file.size)}</span>
                </div>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={replaceAll} onChange={(event) => setReplaceAll(event.target.checked)} />
              Replace the entire release folder (unchecked: add or replace selected files only)
            </label>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-sm font-medium">Stored files ({stored.data?.length ?? 0})</p>
          <div className="max-h-52 overflow-y-auto border">
            {stored.isLoading ? (
              <div className="p-4"><Skeleton className="h-8 w-full" /></div>
            ) : stored.data?.length ? (
              stored.data.map((file) => (
                <div key={file.path} className="flex items-center gap-3 border-b px-3 py-2 text-xs last:border-b-0">
                  <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                  <span className="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
                  {!isPublished && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${file.path}`}
                      disabled={remove.isPending}
                      onClick={() =>
                        remove.mutate([file.path], {
                          onSuccess: () => toast.success(`${file.path} removed`),
                          onError: () => toast.error("Could not remove file"),
                        })
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              ))
            ) : (
              <p className="p-4 text-sm text-muted-foreground">No files yet. This version is still a draft.</p>
            )}
          </div>
        </div>

        {!isPublished && (
          <DialogFooter>
            <Button
              className="rounded-none"
              disabled={queued.length === 0 || unobfuscatedLuaFiles.length > 0 || upload.isPending}
              onClick={() =>
                upload.mutate(
                  { files: queued, replaceAll },
                  {
                    onSuccess: () => {
                      toast.success(`Release v${version.version} signed and published`);
                      setQueued([]);
                      setUnobfuscatedLuaFiles([]);
                      setReplaceAll(false);
                    },
                    onError: (error) => {
                      setUnobfuscatedLuaFiles(unobfuscatedFilesFromUploadError(error));
                      toast.error(uploadFailureMessage(error, "Upload failed. Check the file paths and signing configuration."));
                    },
                  }
                )
              }
            >
              {upload.isPending && <Loader2 className="size-4 animate-spin" />}
              {replaceAll ? "Replace and publish" : "Upload and publish"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function AdminVersionsPage() {
  const { data: versions, isLoading } = useAdminVersions();
  const current = versions?.find((version) => version.hasBundle && version.isActive);
  const rollback = useRollbackVersion();
  const deleteVersion = useDeleteVersion();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Versions"
        description="Create releases, manage their resource files and publish signed updates"
        actions={
          <div className="flex gap-2">
            <PushHotfixDialog />
            <PushVersionDialog />
          </div>
        }
      />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-3">
          {versions?.map((version) => (
            <Card key={version.id}>
              <CardContent className="flex flex-wrap items-start justify-between gap-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    v{version.version}
                    {current?.id === version.id && <span className="ml-2 text-xs text-primary">Current</span>}
                    {version.hasBundle && !version.isActive && <span className="ml-2 text-xs text-muted-foreground">Inactive</span>}
                    {!version.hasBundle && <span className="ml-2 text-xs text-muted-foreground">Draft</span>}
                  </p>
                  <p className="text-sm text-muted-foreground">{version.changelog}</p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-xs text-muted-foreground">{formatDate(version.updatedAt)}</span>
                  {version.hasBundle && current?.id !== version.id && (
                    <AlertDialog>
                      <AlertDialogTrigger render={<Button size="sm" variant="outline" className="rounded-none" />}>
                        Roll forward
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Roll forward to v{version.version}?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Publishes this version&apos;s files again as the next patch version. Every server on any
                            other version updates to it on its next start. Nothing is deactivated or deleted, and
                            this cannot be undone. Servers can only move to a newer version, which is why this
                            never goes back to the old number.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            className="rounded-none"
                            onClick={() =>
                              rollback.mutate(version.version, {
                                onSuccess: (result) => toast.success(`Published v${result.version} from v${version.version}`),
                                onError: () => toast.error("Roll forward failed"),
                              })
                            }
                          >
                            Publish
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                  {/* Published versions can still be running on customer servers; deleting the row would make the integrity check read the reported version as fabricated. */}
                  {!version.hasBundle && <Button size="icon-sm" variant="outline" className="rounded-none text-destructive" onClick={() => deleteVersion.mutate(version.version, { onSuccess: () => toast.success(`Deleted v${version.version}`), onError: () => toast.error("Could not delete version") })}><Trash2 className="size-3.5" /></Button>}
                  <ReleaseFilesDialog version={version} />
                </div>
              </CardContent>
            </Card>
          ))}
          {!versions?.length && <p className="text-sm text-muted-foreground">No release drafts yet.</p>}
        </div>
      )}
    </div>
  );
}
