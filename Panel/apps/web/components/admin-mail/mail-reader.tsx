"use client";

import { Archive, ArchiveRestore, ArrowLeft, Download, Mail, MailOpen, Reply, RotateCcw, ShieldAlert, ShieldCheck, Trash2, UserRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadMailAttachment } from "@/lib/api/client";
import { formatDate } from "@/lib/format";
import { useDeleteMail, useRetryMail, useUpdateMail } from "@/lib/queries";
import type { MailThread } from "@/lib/types";
import { cn } from "@/lib/utils";

import { counterparty, formatBytes, mailSrcDoc, sentAt, statusBadge, templateLabel } from "./mail-format";

const TONES = {
  muted: "bg-muted text-muted-foreground",
  warning: "bg-yellow-500/15 text-yellow-600 dark:text-yellow-400",
  danger: "bg-destructive/15 text-destructive",
  success: "bg-emerald-500/15 text-emerald-600",
} as const;

export function MailStatusBadge({ item }: { item: Parameters<typeof statusBadge>[0] }) {
  const badge = statusBadge(item);
  if (!badge) return null;
  return <span className={cn("px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide", TONES[badge.tone])}>{badge.label}</span>;
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-sm">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

export function MailReader({
  thread,
  isLoading,
  onBack,
  onSelect,
  onReply,
  onDeleted,
}: {
  thread: MailThread | undefined;
  isLoading: boolean;
  onBack: () => void;
  onSelect: (id: string) => void;
  onReply: () => void;
  onDeleted: () => void;
}) {
  const [view, setView] = useState<"html" | "text">("html");
  const update = useUpdateMail();
  const remove = useDeleteMail();
  const retry = useRetryMail();

  if (isLoading || !thread) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const message = thread.message;
  const showHtml = view === "html" && Boolean(message.htmlBody);
  const template = templateLabel(message.category);
  const change = (changes: { read?: boolean; archived?: boolean; spam?: boolean }, done: string) =>
    update.mutate({ id: message.id, changes }, { onSuccess: () => toast.success(done), onError: () => toast.error("Could not update the mail") });

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b p-2">
        <Button variant="ghost" size="sm" className="lg:hidden" onClick={onBack}>
          <ArrowLeft className="size-4" />
          Back
        </Button>
        {message.kind !== "REPORT" && (
          <Button variant="ghost" size="sm" onClick={onReply}>
            <Reply className="size-4" />
            Reply
          </Button>
        )}
        {message.archivedAt ? (
          <Button variant="ghost" size="sm" onClick={() => change({ archived: false }, "Moved back")}>
            <ArchiveRestore className="size-4" />
            Unarchive
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => change({ archived: true }, "Archived")}>
            <Archive className="size-4" />
            Archive
          </Button>
        )}
        {message.direction === "INBOUND" && (
          <>
            <Button variant="ghost" size="sm" onClick={() => change({ read: false }, "Marked as unread")}>
              <Mail className="size-4" />
              Unread
            </Button>
            {message.isSpam ? (
              <Button variant="ghost" size="sm" onClick={() => change({ spam: false }, "Moved to the inbox")}>
                <ShieldCheck className="size-4" />
                Not spam
              </Button>
            ) : message.kind === "RECEIVED" ? (
              <Button variant="ghost" size="sm" onClick={() => change({ spam: true }, "Moved to spam")}>
                <ShieldAlert className="size-4" />
                Spam
              </Button>
            ) : null}
          </>
        )}
        {(message.status === "FAILED" || message.status === "BOUNCED") && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => retry.mutate(message.id, { onSuccess: () => toast.success("Queued again"), onError: () => toast.error("Could not queue it again") })}
          >
            <RotateCcw className="size-4" />
            Retry
          </Button>
        )}
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="ghost" size="sm" className="ml-auto text-destructive" />}>
            <Trash2 className="size-4" />
            Delete
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this mail from the panel?</AlertDialogTitle>
              <AlertDialogDescription>
                {message.direction === "INBOUND"
                  ? "The panel's copy goes away. The original stays in the mailbox on the mail server."
                  : message.status === "QUEUED"
                    ? "It has not been sent yet and will not be sent."
                    : "The panel's record of this sent mail goes away."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  remove.mutate(message.id, {
                    onSuccess: () => {
                      toast.success("Deleted");
                      onDeleted();
                    },
                    onError: () => toast.error("Could not delete the mail"),
                  })
                }
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      <div className="space-y-4 overflow-y-auto p-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold break-words">{message.subject || "(no subject)"}</h2>
            <MailStatusBadge item={message} />
            {template && <Badge variant="secondary">{template}</Badge>}
          </div>
          <div className="space-y-1">
            <Meta label="From">
              {message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress}
              {message.sentByName && <span className="text-muted-foreground"> · written by {message.sentByName}</span>}
            </Meta>
            <Meta label="To">{message.toAddresses.join(", ")}</Meta>
            {message.ccAddresses.length > 0 && <Meta label="Cc">{message.ccAddresses.join(", ")}</Meta>}
            {message.replyTo && message.direction === "INBOUND" && <Meta label="Reply-To">{message.replyTo}</Meta>}
            <Meta label="Date">{formatDate(sentAt(message))}</Meta>
            {message.user && (
              <Meta label="Account">
                <Link href={`/dashboard/admin/find-customer`} className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
                  <UserRound className="size-3.5" />
                  {message.user.username}
                </Link>
              </Meta>
            )}
            {message.direction === "INBOUND" && (message.authSummary || message.spamScore !== null) && (
              <Meta label="Checks">
                <span className="text-muted-foreground">
                  {[message.authSummary, message.spamScore !== null ? `spam score ${message.spamScore}` : null].filter(Boolean).join(" · ")}
                </span>
              </Meta>
            )}
            {message.lastError && (
              <Meta label={message.status === "SENT" ? "Note" : "Error"}>
                <span className={message.status === "SENT" ? "text-muted-foreground" : "text-destructive"}>{message.lastError}</span>
              </Meta>
            )}
            {message.status === "QUEUED" && message.nextAttemptAt && (
              <Meta label="Next try">
                {formatDate(message.nextAttemptAt)} (attempt {message.attempts + 1})
              </Meta>
            )}
          </div>
        </div>

        {thread.thread.length > 1 && (
          <div className="border">
            <p className="border-b px-3 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Conversation · {thread.thread.length} mails
            </p>
            <ul>
              {thread.thread.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(item.id)}
                    className={cn(
                      "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent",
                      item.id === message.id && "bg-accent",
                    )}
                  >
                    {item.direction === "INBOUND" ? <MailOpen className="size-3.5 shrink-0 text-muted-foreground" /> : <Reply className="size-3.5 shrink-0 text-muted-foreground" />}
                    <span className="truncate">{item.direction === "INBOUND" ? counterparty(item) : `To ${counterparty(item)}`}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatDate(sentAt(item))}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {message.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {message.attachments.map((attachment) => (
              <Button
                key={attachment.id}
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadMailAttachment(message.id, attachment.id, attachment.filename).catch(() => toast.error("Could not download the file"))
                }
              >
                <Download className="size-4" />
                <span className="max-w-[14rem] truncate">{attachment.filename}</span>
                <span className="text-muted-foreground">{formatBytes(attachment.size)}</span>
              </Button>
            ))}
          </div>
        )}

        {message.htmlBody && message.textBody && (
          <div className="flex gap-1 text-xs">
            <Button variant={view === "html" ? "secondary" : "ghost"} size="sm" onClick={() => setView("html")}>
              Formatted
            </Button>
            <Button variant={view === "text" ? "secondary" : "ghost"} size="sm" onClick={() => setView("text")}>
              Plain text
            </Button>
          </div>
        )}

        {showHtml ? (
          <div className="space-y-1">
            <iframe
              title="Mail content"
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerPolicy="no-referrer"
              srcDoc={mailSrcDoc(message.htmlBody!)}
              className="h-[60vh] w-full border bg-white"
            />
            <p className="text-xs text-muted-foreground">Remote images and scripts are blocked.</p>
          </div>
        ) : (
          <pre className="whitespace-pre-wrap break-words border bg-muted/30 p-3 font-sans text-sm">{message.textBody || "(no text)"}</pre>
        )}
      </div>
    </div>
  );
}
