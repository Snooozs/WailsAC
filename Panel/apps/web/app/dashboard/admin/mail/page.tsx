"use client";

import {
  AlertTriangle,
  Archive,
  Bot,
  FileBarChart,
  Inbox,
  Layers,
  Paperclip,
  PenSquare,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, type ComponentType } from "react";
import { toast } from "sonner";

import { EMPTY_DRAFT, MailComposeDialog, type ComposeDraft } from "@/components/admin-mail/mail-compose-dialog";
import { counterparty, forwardSubject, quoteForReply, replyRecipients, replySubject, sentAt, templateLabel } from "@/components/admin-mail/mail-format";
import { MailReader, MailStatusBadge } from "@/components/admin-mail/mail-reader";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatRelative } from "@/lib/format";
import { useMailList, useMailOverview, useMailThread, useSyncMail } from "@/lib/queries";
import type { MailFolder, MailListItem } from "@/lib/types";
import { cn } from "@/lib/utils";

const FOLDERS: Array<{ key: MailFolder; label: string; icon: ComponentType<{ className?: string }> }> = [
  { key: "inbox", label: "Inbox", icon: Inbox },
  { key: "sent", label: "Sent", icon: Send },
  { key: "system", label: "Automatic", icon: Bot },
  { key: "failed", label: "Failed", icon: AlertTriangle },
  { key: "spam", label: "Spam", icon: ShieldAlert },
  { key: "reports", label: "Reports & bounces", icon: FileBarChart },
  { key: "archived", label: "Archived", icon: Archive },
  { key: "all", label: "All", icon: Layers },
];

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function MailRow({ item, active, onClick }: { item: MailListItem; active: boolean; onClick: () => void }) {
  const unread = item.direction === "INBOUND" && !item.readAt;
  const template = item.kind === "SYSTEM" ? templateLabel(item.category) : null;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full flex-col gap-0.5 border-b px-3 py-2.5 text-left transition-colors hover:bg-accent/60",
        active && "bg-accent",
      )}
    >
      <div className="flex items-center gap-2">
        {unread && <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
        <span className={cn("truncate text-sm", unread ? "font-semibold" : "font-medium")}>
          {item.direction === "OUTBOUND" ? `To ${counterparty(item)}` : counterparty(item)}
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground" title={formatDate(sentAt(item))}>
          {formatRelative(sentAt(item))}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className={cn("truncate text-sm", unread ? "text-foreground" : "text-muted-foreground")}>{item.subject || "(no subject)"}</span>
        {item.attachmentCount > 0 && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />}
      </div>
      <div className="flex items-center gap-2">
        <MailStatusBadge item={item} />
        {template && <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{template}</span>}
        {item.user && <span className="truncate text-xs text-primary">@{item.user.username}</span>}
        {!template && <span className="truncate text-xs text-muted-foreground">{item.snippet}</span>}
      </div>
    </button>
  );
}

function MailPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [folder, setFolder] = useState<MailFolder>("inbox");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(params.get("id"));
  const [compose, setCompose] = useState<{ open: boolean; draft: ComposeDraft; key: number }>(() => {
    const to = params.get("compose");
    return { open: Boolean(to), draft: to ? { ...EMPTY_DRAFT, to } : EMPTY_DRAFT, key: 0 };
  });

  const debouncedQuery = useDebounced(query.trim(), 300);
  const overview = useMailOverview();
  const list = useMailList(folder, debouncedQuery);
  const thread = useMailThread(selectedId);
  const sync = useSyncMail();

  const messages = useMemo(() => list.data?.pages.flatMap((page) => page.messages) ?? [], [list.data]);
  const counts = overview.data?.counts;
  const configured = overview.data?.configured;

  // Keeps ?id= in the address bar, so a Discord link or a reload opens the same mail.
  useEffect(() => {
    const current = params.get("id");
    if (current === selectedId) return;
    const next = new URLSearchParams(params.toString());
    if (selectedId) next.set("id", selectedId);
    else next.delete("id");
    next.delete("compose");
    router.replace(`/dashboard/admin/mail${next.size ? `?${next.toString()}` : ""}`, { scroll: false });
  }, [selectedId, params, router]);

  function openCompose(draft: ComposeDraft) {
    setCompose((current) => ({ open: true, draft, key: current.key + 1 }));
  }

  function reply() {
    const message = thread.data?.message;
    if (!message) return;
    openCompose({
      to: replyRecipients(message),
      cc: "",
      subject: replySubject(message.subject),
      text: quoteForReply(message, formatDate(sentAt(message))),
      replyToId: message.id,
    });
  }

  function forward() {
    const message = thread.data?.message;
    if (!message) return;
    openCompose({ to: "", cc: "", subject: forwardSubject(message.subject), text: quoteForReply(message, formatDate(sentAt(message))), replyToId: null });
  }

  function runSync() {
    sync.mutate(undefined, {
      onSuccess: (result) => toast.success(result.finished ? "Mailboxes checked" : "Still checking, new mail shows up shortly"),
      onError: () => toast.error("Could not check the mailboxes"),
    });
  }

  const syncErrors = (overview.data?.mailboxes ?? []).filter((mailbox) => mailbox.lastError);
  const lastSync = (overview.data?.mailboxes ?? []).map((mailbox) => mailbox.lastSyncAt).filter((at): at is string => Boolean(at)).sort().pop();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Mail"
        description={
          overview.data?.sendAddress
            ? `${overview.data.sendAddress} and every mail the panel sends${lastSync ? ` · checked ${formatRelative(lastSync)}` : ""}`
            : "Inbox, sent and automatic mail"
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={runSync} disabled={sync.isPending || !configured?.sync}>
              <RefreshCw className={cn("size-4", sync.isPending && "animate-spin")} />
              Check now
            </Button>
            <Button size="sm" onClick={() => openCompose(EMPTY_DRAFT)} disabled={!configured?.support}>
              <PenSquare className="size-4" />
              New mail
            </Button>
          </>
        }
      />

      {overview.data && !configured?.sync && (
        <Card className="border-yellow-500/40 p-4 text-sm">
          Mail is not set up on this server: no mailbox password is configured. The panel neither receives nor sends mail.
        </Card>
      )}
      {overview.data && configured?.sync && !configured.automatic && (
        <Card className="border-yellow-500/40 p-4 text-sm">Automatic mail (reminders, alerts, notices) is off on this server.</Card>
      )}
      {syncErrors.length > 0 && (
        <Card className="border-destructive/40 p-4 text-sm">
          {syncErrors.map((mailbox) => (
            <p key={`${mailbox.mailbox}-${mailbox.folder}`}>
              <span className="font-medium">{mailbox.mailbox}</span> ({mailbox.folder}): {mailbox.lastError}
            </p>
          ))}
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[13rem_minmax(0,22rem)_minmax(0,1fr)]">
        <nav className={cn("flex gap-1 overflow-x-auto lg:flex-col", selectedId && "hidden lg:flex")}>
          {FOLDERS.map(({ key, label, icon: Icon }) => {
            const count = key === "inbox" ? counts?.unread : key === "failed" ? counts?.failed : undefined;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setFolder(key);
                  setSelectedId(null);
                }}
                className={cn(
                  "flex shrink-0 items-center gap-2 px-3 py-2 text-sm transition-colors hover:bg-accent",
                  folder === key ? "bg-accent font-medium" : "text-muted-foreground",
                )}
              >
                <Icon className="size-4" />
                <span>{label}</span>
                {count ? (
                  <span className={cn("ml-auto px-1.5 text-xs tabular-nums", key === "failed" ? "bg-destructive/15 text-destructive" : "bg-primary text-primary-foreground")}>
                    {count}
                  </span>
                ) : (
                  <span className="ml-auto text-xs tabular-nums text-muted-foreground">{counts?.[key] ?? ""}</span>
                )}
              </button>
            );
          })}
        </nav>

        <Card className={cn("flex min-h-[24rem] flex-col gap-0 overflow-hidden p-0 lg:h-[calc(100vh-14rem)]", selectedId && "hidden lg:flex")}>
          <div className="relative border-b p-2">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search subject, sender, text" className="pl-8" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isLoading ? (
              <div className="space-y-2 p-3">
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-14 w-full" />
                ))}
              </div>
            ) : messages.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">{debouncedQuery ? "No mail matches the search." : "Nothing here."}</p>
            ) : (
              <>
                {messages.map((item) => (
                  <MailRow key={item.id} item={item} active={item.id === selectedId} onClick={() => setSelectedId(item.id)} />
                ))}
                {list.hasNextPage && (
                  <div className="p-3">
                    <Button variant="outline" size="sm" className="w-full" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                      {list.isFetchingNextPage ? "Loading…" : "Load more"}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </Card>

        <Card className={cn("min-h-[24rem] gap-0 overflow-hidden p-0 lg:h-[calc(100vh-14rem)]", !selectedId && "hidden lg:flex")}>
          {selectedId ? (
            <MailReader
              thread={thread.data}
              isLoading={thread.isLoading}
              onBack={() => setSelectedId(null)}
              onSelect={setSelectedId}
              onReply={reply}
              onDeleted={() => setSelectedId(null)}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
              <Inbox className="size-8" />
              Pick a mail on the left.
            </div>
          )}
          {selectedId && thread.data && (
            <div className="border-t p-2">
              <Button variant="ghost" size="sm" onClick={forward}>
                Forward
              </Button>
            </div>
          )}
        </Card>
      </div>

      <MailComposeDialog
        key={compose.key}
        open={compose.open}
        onOpenChange={(open) => setCompose((current) => ({ ...current, open }))}
        initial={compose.draft}
        fromAddress={overview.data?.sendAddress ?? null}
      />
    </div>
  );
}

export default function AdminMailPage() {
  return (
    <Suspense fallback={null}>
      <MailPage />
    </Suspense>
  );
}
