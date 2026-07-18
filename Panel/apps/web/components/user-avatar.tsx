"use client";

import Image from "next/image";
import type { ReactNode } from "react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

/** Shared avatar-with-fallback used anywhere a message/user picture shows up (sidebar, chat,
 *  tickets). Renders the real picture (Discord avatar, via better-auth's User.image) when set;
 *  `fallback` defaults to the Wails logo (sidebar's own-user spot) but chat/ticket message lists
 *  pass initials instead, matching their existing look for authors with no picture set. */
export function UserAvatar({
  image,
  fallback,
  className,
}: {
  image?: string | null;
  fallback?: ReactNode;
  className?: string;
}) {
  return (
    <Avatar className={className}>
      {image && <AvatarImage src={image} alt="" />}
      <AvatarFallback className={className}>
        {fallback ?? <Image src="/brand/wails-logo.png" alt="" width={32} height={32} className="size-full object-contain p-1" />}
      </AvatarFallback>
    </Avatar>
  );
}
