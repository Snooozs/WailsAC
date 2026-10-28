"use client";

import { Paperclip, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api/client";
import { useMailRecipients, useSendMail } from "@/lib/queries";
import { MAIL_LIMITS } from "@/lib/types";

import { formatBytes } from "./mail-format";

export type ComposeDraft = {
  to: string;
  cc: string;
  subject: string;
  text: string;
  replyToId: string | null;
};

export const EMPTY_DRAFT: ComposeDraft = { to: "", cc: "", subject: "", text: "", replyToId: null };

const SEND_ERRORS: Record<string, string> = {
  invalid_recipients: "Check the recipients: one of the addresses is not valid.",
  invalid_cc: "Check Cc: one of the addresses is not valid.",
  too_many_recipients: `At most ${MAIL_LIMITS.recipients} recipients.`,
  attachments_too_large: `Attachments can be ${formatBytes(MAIL_LIMITS.attachmentBytes)} in total.`,
  mail_not_configured: "No mailbox to send from is set up on the server.",
  reply_target_not_found: "The mail you are replying to no longer exists.",
  invalid_body: "Subject and text are required.",
};

/** The last, unfinished address in a comma separated field. */
function currentToken(value: string): string {
  return value.split(/[,;]/).pop()?.trim() ?? "";
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** Mount it with a new `key` for every new draft: the form takes `initial` only when it mounts. */
export function MailComposeDialog({
  open,
  onOpenChange,
  initial,
  fromAddress,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: ComposeDraft;
  fromAddress: string | null;
}) {
  const [draft, setDraft] = useState<ComposeDraft>(initial);
  const [files, setFiles] = useState<File[]>([]);
  const [toFocused, setToFocused] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const send = useSendMail();
  const token = useDebounced(currentToken(draft.to), 200);
  const suggestions = useMailRecipients(toFocused && !token.includes("@") ? token : "");

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const tooLarge = totalBytes > MAIL_LIMITS.attachmentBytes;
  const canSend = draft.to.trim() !== "" && draft.subject.trim() !== "" && draft.text.trim() !== "" && !tooLarge && !send.isPending;

  function pickSuggestion(email: string) {
    const parts = draft.to.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
    parts.pop();
    setDraft({ ...draft, to: [...parts, email].join(", ") + ", " });
  }

  function addFiles(list: FileList | null) {
    if (!list) return;
    setFiles((current) => [...current, ...Array.from(list)].slice(0, MAIL_LIMITS.attachments));
    if (fileInput.current) fileInput.current.value = "";
  }

  function submit() {
    send.mutate(
      { ...draft, to: draft.to.replace(/[,;\s]+$/, ""), files },
      {
        onSuccess: (result) => {
          toast.success("Mail queued");
          if (result.suppressed.length > 0) {
            toast.warning(`${result.suppressed.join(", ")} bounced before. The mail may not arrive.`);
          }
          onOpenChange(false);
        },
        onError: (error) => {
          const code = error instanceof ApiError ? error.message : "";
          toast.error(SEND_ERRORS[code] ?? "Could not send the mail");
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{draft.replyToId ? "Reply" : "New mail"}</DialogTitle>
          <DialogDescription>{fromAddress ? `Sent from ${fromAddress}` : "No mailbox to send from"}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative space-y-1.5">
            <Label htmlFor="mail-to">To</Label>
            <Input
              id="mail-to"
              value={draft.to}
              autoComplete="off"
              placeholder="name@example.com, or type a username"
              onFocus={() => setToFocused(true)}
              onBlur={() => setTimeout(() => setToFocused(false), 150)}
              onChange={(event) => setDraft({ ...draft, to: event.target.value })}
            />
            {toFocused && (suggestions.data?.length ?? 0) > 0 && (
              <div className="absolute z-20 mt-1 w-full border bg-popover shadow-md">
                {suggestions.data!.map((entry) => (
                  <button
                    key={entry.userId}
                    type="button"
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-accent"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pickSuggestion(entry.email)}
                  >
                    <span className="font-medium">{entry.username}</span>
                    <span className="truncate text-xs text-muted-foreground">{entry.email}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mail-cc">Cc</Label>
            <Input id="mail-cc" value={draft.cc} autoComplete="off" onChange={(event) => setDraft({ ...draft, cc: event.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mail-subject">Subject</Label>
            <Input
              id="mail-subject"
              value={draft.subject}
              maxLength={MAIL_LIMITS.subject}
              onChange={(event) => setDraft({ ...draft, subject: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mail-text">Text</Label>
            <Textarea
              id="mail-text"
              rows={14}
              value={draft.text}
              maxLength={MAIL_LIMITS.body}
              className="font-mono text-sm"
              onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            />
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <input ref={fileInput} type="file" multiple className="hidden" onChange={(event) => addFiles(event.target.files)} />
              <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={files.length >= MAIL_LIMITS.attachments}>
                <Paperclip className="size-4" />
                Attach files
              </Button>
              <span className={tooLarge ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {files.length > 0 ? `${formatBytes(totalBytes)} of ${formatBytes(MAIL_LIMITS.attachmentBytes)}` : `Up to ${MAIL_LIMITS.attachments} files, ${formatBytes(MAIL_LIMITS.attachmentBytes)} in total`}
              </span>
            </div>
            {files.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {files.map((file, index) => (
                  <li key={`${file.name}-${index}`} className="flex items-center gap-1 border px-2 py-1 text-xs">
                    <span className="max-w-[16rem] truncate">{file.name}</span>
                    <span className="text-muted-foreground">{formatBytes(file.size)}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => setFiles(files.filter((_, at) => at !== index))}
                    >
                      <X className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!canSend || !fromAddress}>
            <Send className="size-4" />
            {send.isPending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
