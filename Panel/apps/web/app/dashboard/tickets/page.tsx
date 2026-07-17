"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { TicketStatusBadge } from "@/components/status-badge";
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
import { formatRelative } from "@/lib/format";
import { useCreateTicket, useTickets } from "@/lib/queries";

function NewTicketDialog() {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const createTicket = useCreateTicket();
  const router = useRouter();

  const reset = () => {
    setTitle("");
    setContent("");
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
        <Plus className="size-4" /> New ticket
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Open support ticket</DialogTitle>
          <DialogDescription>Describe the issue and include the details needed to reproduce it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Subject</Label>
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={120}
              className="rounded-none"
              placeholder="Short summary"
            />
          </div>
          <div className="space-y-2">
            <Label>Message</Label>
            <Textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              maxLength={4000}
              rows={7}
              className="rounded-none"
              placeholder="What happened?"
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={title.trim().length < 3 || !content.trim() || createTicket.isPending}
            onClick={() =>
              createTicket.mutate(
                { title: title.trim(), content: content.trim() },
                {
                  onSuccess: (ticket) => {
                    toast.success("Ticket opened");
                    setOpen(false);
                    reset();
                    router.push(`/dashboard/tickets/${ticket.id}`);
                  },
                  onError: () => toast.error("Could not open ticket"),
                }
              )
            }
          >
            Open ticket
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function TicketsPage() {
  const { data: tickets, isLoading } = useTickets();

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Support tickets"
        description="Resolve questions and issues with Wails support"
        actions={<NewTicketDialog />}
      />

      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-2">
          {tickets?.map((ticket) => (
            <Link key={ticket.id} href={`/dashboard/tickets/${ticket.id}`}>
              <Card className="transition-colors hover:bg-muted/40">
                <CardContent className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{ticket.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {ticket.messages.length} messages · last updated {formatRelative(ticket.updatedAt)}
                    </p>
                  </div>
                  <TicketStatusBadge status={ticket.status} />
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
