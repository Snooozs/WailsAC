"use client";

import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** The arrow that folds a card down to its header. */
export function FoldButton({ folded, label, upWhenOpen = false, onToggle }: { folded: boolean; label: string; upWhenOpen?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={`${folded ? "Show" : "Hide"} ${label}`}
      aria-expanded={!folded}
      className="grid size-7 place-items-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white"
    >
      <ChevronDown className={cn("size-4 transition-transform duration-300", upWhenOpen !== folded && "rotate-180")} />
    </button>
  );
}

/** Content that slides shut instead of disappearing. */
export function FoldBody({ folded, children }: { folded: boolean; children: ReactNode }) {
  return (
    <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-out", folded ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")}>
      <div className="min-h-0 overflow-hidden" inert={folded}>
        {children}
      </div>
    </div>
  );
}
