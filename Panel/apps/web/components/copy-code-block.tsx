"use client";

import { useState } from "react";

export function CopyCodeBlock({ label, code, footer }: { label: string; code: string; footer?: React.ReactNode }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1600);
  }

  return (
    <div className="min-w-0 border border-zinc-800 bg-black">
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5 font-mono text-xs font-bold text-zinc-300">
        <span>{label}</span>
        <button
          type="button"
          onClick={copy}
          className="bg-white px-3 py-1.5 font-display text-[15px] uppercase leading-none tracking-wide text-black transition-colors hover:bg-primary hover:text-white"
        >
          {state === "copied" ? "Copied ✓" : state === "failed" ? "Select it" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-5 py-5 font-mono text-[13.5px] leading-7 text-zinc-200">
        <code>{code}</code>
      </pre>
      {footer && <div className="border-t border-zinc-800 px-5 py-3.5 text-sm text-zinc-400">{footer}</div>}
    </div>
  );
}
