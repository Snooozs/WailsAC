"use client";

import { useEffect, useRef, useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/format";
import { useChatMessages, useSendChatMessage } from "@/lib/queries";

export default function ChatPage() {
  const { data: messages, isLoading } = useChatMessages();
  const sendMessage = useSendChatMessage();
  const [content, setContent] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  function submit() {
    if (!content.trim()) return;
    sendMessage.mutate(content);
    setContent("");
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title="Community-Chat" description="Öffentlicher Chat für alle Wails-Kunden" />
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4 md:p-6">
        {isLoading ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          messages?.map((message) => (
            <div key={message.id} className="flex items-start gap-3">
              <Avatar className="h-8 w-8 shrink-0 rounded-none">
                <AvatarFallback className={cn("rounded-none", message.isStaff ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  {message.authorName.slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-medium">{message.authorName}</span>
                  {message.isStaff && <span className="text-primary">Staff</span>}
                  <span className="text-muted-foreground">{formatDate(message.createdAt)}</span>
                </div>
                <p className="text-sm">{message.content}</p>
              </div>
            </div>
          ))
        )}
      </div>
      <div className="flex gap-2 border-t p-4 md:p-6">
        <Input
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="Nachricht schreiben…"
          className="rounded-none"
        />
        <Button className="rounded-none" onClick={submit} disabled={!content.trim()}>
          Senden
        </Button>
      </div>
    </div>
  );
}
