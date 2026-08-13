"use client";

import { MoreVertical, Trash2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/auth-client";
import { useChatMessages, useDeleteChatMessage, useMuteChatUser, useSendChatMessage } from "@/lib/queries";

const MUTE_OPTIONS = [
  { label: "Mute 10 min", minutes: 10 },
  { label: "Mute 1 hour", minutes: 60 },
  { label: "Mute 1 day", minutes: 60 * 24 },
];

export default function ChatPage() {
  const { data: session } = useSession();
  const { data: messages, isLoading } = useChatMessages();
  const sendMessage = useSendChatMessage();
  const deleteMessage = useDeleteChatMessage();
  const muteUser = useMuteChatUser();
  const [content, setContent] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const isAdmin = session?.user?.isAdmin ?? false;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  function submit() {
    const message = content.trim();
    if (!message || sendMessage.isPending) return;
    sendMessage.mutate(message, {
      onSuccess: () => setContent(""),
      onError: (error) => toast.error(error instanceof Error ? error.message : "Message rejected"),
    });
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title="Community chat" description="Public chat for all Wails customers" />
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4 md:p-6">
        {isLoading ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          messages?.map((message) => (
            <div key={message.id} className="group flex items-start gap-3">
              <UserAvatar
                image={message.authorImage}
                className="h-8 w-8 shrink-0 rounded-none"
                fallback={
                  <span className={cn("flex size-full items-center justify-center", message.isStaff ? "bg-primary text-primary-foreground" : "bg-muted")}>
                    {message.authorName.slice(0, 2).toUpperCase()}
                  </span>
                }
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-medium">{message.authorName}</span>
                  {message.isStaff && <span className="text-primary">Staff</span>}
                  <span className="text-muted-foreground">{formatDate(message.createdAt)}</span>
                </div>
                <p className="text-sm">{message.content}</p>
              </div>
              {message.canDelete && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                        aria-label={`Actions for ${message.authorName}'s message`}
                      />
                    }
                  >
                    <MoreVertical className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {message.canDelete && (
                      <DropdownMenuItem
                        disabled={deleteMessage.isPending}
                        onClick={() =>
                          deleteMessage.mutate(message.id, {
                            onSuccess: () => toast.success("Message deleted"),
                            onError: () => toast.error("Could not delete message"),
                          })
                        }
                      >
                        <Trash2 className="size-4" /> Delete
                      </DropdownMenuItem>
                    )}
                    {isAdmin && message.authorId && MUTE_OPTIONS.map((option) => (
                      <DropdownMenuItem
                        key={option.minutes}
                        onClick={() =>
                          muteUser.mutate(
                            { userId: message.authorId!, minutes: option.minutes },
                            {
                              onSuccess: () => toast.success(`${message.authorName} muted`),
                              onError: () => toast.error("Could not mute user"),
                            }
                          )
                        }
                      >
                        <VolumeX className="size-4" /> {option.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          ))
        )}
      </div>
      <div className="flex gap-2 border-t p-4 md:p-6">
        <Input
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            submit();
          }}
          placeholder="Write a message…"
          className="rounded-none"
          disabled={sendMessage.isPending}
        />
        <Button className="rounded-none" onClick={submit} disabled={!content.trim() || sendMessage.isPending}>
          Send
        </Button>
      </div>
    </div>
  );
}
