"use client";

import { useState } from "react";

import { flagSrc } from "@/lib/globe/countries";
import { cn } from "@/lib/utils";

/** A country flag from the copy shipped with the app. A code without a flag file shows a plain tile. */
export function Flag({ code, className }: { code: string; className?: string }) {
  const [missing, setMissing] = useState(false);
  const base = "h-4 w-[22px] shrink-0 rounded-[3px] bg-white/10 ring-1 ring-white/20";
  if (missing) return <span aria-label={code} className={cn("inline-block", base, className)} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a 22x16 SVG from our own origin, nothing for next/image to optimise
    <img
      src={flagSrc(code)}
      alt={code}
      title={code}
      width={22}
      height={16}
      draggable={false}
      onError={() => setMissing(true)}
      className={cn("object-cover", base, className)}
    />
  );
}
