"use client";

import { TriangleAlert } from "lucide-react";
import { useEffect, useRef } from "react";

import { GLASS } from "@/components/map3d/map-panels";
import { byName, countryName, type ConfirmCopy } from "@/lib/globe/countries";
import { cn } from "@/lib/utils";

/** Asked before the restriction is saved: who will no longer be able to join. */
export function ConfirmDialog({
  copy,
  countries,
  saving,
  onCancel,
  onConfirm,
}: {
  copy: ConfirmCopy;
  countries: ReadonlySet<string>;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);

  return (
    <div
      className="gl-fade absolute inset-0 z-[12] grid place-items-center bg-black/60 p-5 backdrop-blur-[3px]"
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onCancel();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label="Confirm allowed countries" className={cn(GLASS, "gl-appear w-[min(430px,100%)] bg-[rgba(12,10,11,.9)] p-[18px]")}>
        <h4 className="text-[15px] font-semibold">{copy.title}</h4>
        <p className="mt-1.5 text-[12.5px] leading-normal text-white/60">{copy.lead}</p>
        {countries.size > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {byName(countries).map((code) => (
              <span key={code} className="rounded-full border border-primary/45 bg-primary/22 px-2.5 py-[3px] text-xs">
                {countryName(code)}
              </span>
            ))}
          </div>
        )}
        {copy.risk && (
          <div className="mt-3 flex gap-2.5 rounded-xl border border-[rgba(246,194,62,.38)] bg-[rgba(246,194,62,.08)] px-3 py-2.5 text-[12.5px] leading-normal text-white/90">
            <TriangleAlert className="mt-px size-[18px] shrink-0 text-[#f6c23e]" />
            <span>{copy.risk}</span>
          </div>
        )}
        {copy.versionNotice && (
          <div className="mt-2 rounded-xl border border-white/15 bg-white/6 px-3 py-2 text-[12.5px] leading-normal text-white/80">{copy.versionNotice}</div>
        )}
        <div className="mt-4 flex gap-2">
          <button ref={cancel} type="button" disabled={saving} onClick={onCancel} className="flex flex-1 items-center justify-center rounded-xl border border-white/15 px-3 py-2 text-[13px] font-medium text-white/85 hover:bg-white/10 disabled:opacity-50">
            Cancel
          </button>
          <button type="button" disabled={saving} onClick={onConfirm} className="flex flex-1 items-center justify-center rounded-xl border border-primary/60 bg-primary px-3 py-2 text-[13px] font-medium text-white hover:bg-primary/90 disabled:opacity-60">
            {saving ? "Saving…" : "Yes, save"}
          </button>
        </div>
      </div>
    </div>
  );
}
