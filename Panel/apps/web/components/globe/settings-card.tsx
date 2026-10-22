"use client";

import { X } from "lucide-react";

import { GLASS } from "@/components/map3d/map-panels";
import { byName, countryName } from "@/lib/globe/countries";
import { cn } from "@/lib/utils";

/** The small window under the statistics card: which countries may join. */
export function SettingsCard({
  canEdit,
  loaded,
  draft,
  dirty,
  onRemove,
  onDiscard,
  onSave,
}: {
  canEdit: boolean;
  loaded: boolean;
  draft: ReadonlySet<string>;
  dirty: boolean;
  onRemove: (code: string) => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const hint = !canEdit
    ? "Only the server owner can change this."
    : !loaded
      ? "Loading countries…"
      : draft.size
        ? "Click a country to add it or take it off again."
        : "Click a country on the globe to select it.";

  return (
    <section className={cn(GLASS, "gl-appear p-3.5")} aria-label="Server settings">
      <p className="mb-2.5 text-[13px] font-semibold">Server settings</p>
      <p className="text-xs font-medium text-white/90">Allowed countries</p>
      <p className="mt-0.5 text-[11.5px] leading-snug text-white/60">Only players from the selected countries can join this server. Nothing selected means everyone can join.</p>
      <p className="mt-2 rounded-lg bg-white/6 px-2.5 py-1.5 text-[11.5px] text-white/70">{hint}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {byName(draft).map((code) => (
          <span key={code} className="inline-flex items-center gap-1 rounded-full border border-primary/45 bg-primary/22 py-[3px] pr-1 pl-2.5 text-xs">
            {countryName(code)}
            {canEdit && (
              <button type="button" aria-label={`Remove ${countryName(code)}`} onClick={() => onRemove(code)} className="grid size-[18px] place-items-center rounded-full text-white/70 hover:bg-white/15 hover:text-white">
                <X className="size-[11px]" strokeWidth={2.4} />
              </button>
            )}
          </span>
        ))}
      </div>
      {canEdit && dirty && (
        <div className="gl-appear mt-3 flex gap-2 border-t border-white/10 pt-3">
          <button type="button" onClick={onDiscard} className="flex flex-1 items-center justify-center rounded-xl border border-white/15 px-3 py-1.5 text-xs font-medium text-white/85 hover:bg-white/10">
            Discard
          </button>
          <button type="button" onClick={onSave} className="flex flex-1 items-center justify-center rounded-xl border border-primary/60 bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary/90">
            Save
          </button>
        </div>
      )}
    </section>
  );
}
