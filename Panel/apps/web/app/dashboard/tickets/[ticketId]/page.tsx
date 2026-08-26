"use client";

import { ChevronDown, Trash2 } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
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
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/auth-client";
import { useDeleteTicket, useReplyToTicket, useTicket, useUpdateTicketStatus } from "@/lib/queries";
import type { TicketStatus } from "@/lib/types";

const STATUS_OPTIONS: TicketStatus[] = ["OPEN", "IN_PROGRESS", "CLOSED"];
const STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In progress",
  CLOSED: "Closed",
};

function TicketStatusControl({ ticketId, status }: { ticketId: string; status: TicketStatus }) {
  const updateStatus = useUpdateTicketStatus(ticketId);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" className="rounded-none gap-2" />}>
        <TicketStatusBadge status={status} />
        <ChevronDown className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {STATUS_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option}
            disabled={option === status || updateStatus.isPending}
            onClick={() => updateStatus.mutate(option)}
          >
            {STATUS_LABELS[option]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DeleteTicketButton({ ticketId }: { ticketId: string }) {
  const router = useRouter();
  const deleteTicket = useDeleteTicket();

  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="outline" size="icon" className="rounded-none" />}>
        <Trash2 className="size-4" />
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this ticket?</AlertDialogTitle>
          <AlertDialogDescription>
            Permanently deletes the ticket and its whole message history. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-none">Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="rounded-none"
            onClick={() => {
              deleteTicket.mutate(ticketId, {
                onSuccess: () => {
                  toast.success("Ticket deleted");
                  router.push("/dashboard/tickets");
                },
                onError: () => toast.error("Could not delete ticket"),
              });
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function TicketDetailPage() {
  const params = useParams<{ ticketId: string }>();
  const { data: session } = useSession();
  const { data: ticket, isLoading } = useTicket(params.ticketId);
  const reply = useReplyToTicket(params.ticketId);
  const [content, setContent] = useState("");
  const isAdmin = session?.user?.isAdmin ?? false;

  function submitReply() {
    const message = content.trim();
    if (!message || reply.isPending) return;
    reply.mutate(message, { onSuccess: () => setContent("") });
  }

  if (isLoading) {
    return (
      <div className="flex-1 p-4 md:p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!ticket) {
    return (
      <div className="flex-1 p-6">
        <p className="text-sm text-muted-foreground">Ticket not found.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        title={ticket.title}
        description={`Created by ${ticket.authorName}`}
        actions={
          isAdmin ? (
            <div className="flex items-center gap-2">
              <TicketStatusControl ticketId={params.ticketId} status={ticket.status} />
              <DeleteTicketButton ticketId={params.ticketId} />
            </div>
          ) : (
            <TicketStatusBadge status={ticket.status} />
          )
        }
      />
      <div className="flex-1 space-y-4 overflow-y-auto p-4 md:p-6">
        {ticket.messages.map((message) => (
          <div key={message.id} className={cn("flex gap-3", message.isStaff && "flex-row-reverse")}>
            <UserAvatar
              image={message.authorImage}
              className="h-8 w-8 rounded-none shrink-0"
              fallback={
                <span className={cn("flex size-full items-center justify-center", message.isStaff ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  {message.authorName.slice(0, 2).toUpperCase()}
                </span>
              }
            />
            <div className={cn("max-w-lg space-y-1", message.isStaff && "text-right")}>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{message.authorName}</span>
                {message.isStaff && <span className="text-primary">Support</span>}
                <span>{formatDate(message.createdAt)}</span>
              </div>
              <div className={cn("border px-3 py-2 text-sm", message.isStaff ? "bg-primary/10" : "bg-muted/40")}>
                {message.content}
              </div>
            </div>
          </div>
        ))}
      </div>
      {ticket.status !== "CLOSED" && (
        <div className="flex gap-2 border-t p-4 md:p-6">
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              submitReply();
            }}
            placeholder="Write a reply…"
            className="rounded-none"
            disabled={reply.isPending}
          />
          <Button
            className="rounded-none"
            disabled={!content.trim() || reply.isPending}
            onClick={submitReply}
          >
            Send
          </Button>
        </div>
      )}
    </div>
  );
}
