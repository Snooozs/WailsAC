"use client";

import {
  Box,
  Car,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  ExternalLink,
  Flame,
  ImageOff,
  Search,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  GTA_MODELS,
  gtaHashFormats,
  gtaModelExternalPreview,
  gtaModelImageUrl,
  type GtaModel,
  type GtaModelCategory,
} from "@/lib/gta-models";
import { cn } from "@/lib/utils";

type Category = GtaModelCategory;

const CATEGORY_ICON: Record<Category, LucideIcon> = {
  vehicles: Car,
  peds: UserRound,
  weapons: Crosshair,
  objects: Box,
  explosions: Flame,
};

const CATEGORY_LABEL: Record<Category, string> = {
  vehicles: "Vehicles",
  peds: "Peds",
  weapons: "Weapons",
  objects: "Objects",
  explosions: "Explosions",
};

const PAGE_SIZE = 60;

const THUMB_FRAME =
  "relative flex w-full items-center justify-center overflow-hidden bg-[radial-gradient(70%_90%_at_50%_0%,oklch(0.604_0.213_29/0.16),transparent_75%)] bg-muted/30";

function ModelThumb({ model, className }: { model: GtaModel; className?: string }) {
  const url = gtaModelImageUrl(model);
  const [failed, setFailed] = useState(false);
  const Icon = CATEGORY_ICON[model.category];

  if (!url || failed) {
    const Fallback = url ? ImageOff : Icon;
    return (
      <div className={cn(THUMB_FRAME, "text-muted-foreground/60", className)}>
        <Fallback className="size-9" strokeWidth={1.4} />
      </div>
    );
  }

  return (
    <div className={cn(THUMB_FRAME, className)}>
      {/* Live hotlink to docs.fivem.net (see gtaModelImageUrl), not a Next/Image asset: the URL is
          third-party and the CSP only allows that one host. The referrer is withheld so the panel
          address never reaches it. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={model.name}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className="size-full object-contain p-2"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function ModelDetailDialog({ model }: { model: GtaModel }) {
  const formats = gtaHashFormats(model.hash);
  const externalPreview = gtaModelExternalPreview(model);
  const rows = [
    { label: "Hex", value: formats.hex },
    { label: "Decimal (unsigned)", value: formats.decimalUnsigned },
    { label: "Decimal (signed)", value: formats.decimalSigned },
  ];

  return (
    <Dialog>
      <DialogTrigger
        render={
          <Card className="cursor-pointer gap-0 py-0 text-left transition-colors hover:bg-muted/40 hover:ring-primary/30" />
        }
      >
        <ModelThumb model={model} className="h-36 border-b" />
        <CardContent className="flex items-center justify-between gap-2 py-3">
          <div className="min-w-0">
            <p className="truncate font-mono text-sm">{model.name}</p>
            <p className="font-mono text-xs text-muted-foreground">{model.hash}</p>
          </div>
          <Badge variant="outline" className="shrink-0">
            {CATEGORY_LABEL[model.category]}
          </Badge>
        </CardContent>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-mono">{model.name}</DialogTitle>
          <DialogDescription>{CATEGORY_LABEL[model.category]}</DialogDescription>
        </DialogHeader>
        <ModelThumb model={model} className="h-56 rounded-lg border" />
        {externalPreview && (
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<a href={externalPreview} target="_blank" rel="noopener noreferrer" />}
          >
            <ExternalLink className="size-4" /> Preview on PlebMasters Forge
          </Button>
        )}
        <div className="space-y-2">
          {rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-3 border px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{row.label}</p>
                <p className="truncate font-mono text-sm">{row.value}</p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Copy ${row.label}`}
                onClick={() => {
                  navigator.clipboard.writeText(row.value);
                  toast.success("Copied");
                }}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function ModelsPage() {
  const [category, setCategory] = useState<Category | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const filtered = useMemo(
    () =>
      GTA_MODELS.filter(
        (m) =>
          (category === "all" || m.category === category) &&
          (m.name.toLowerCase().includes(search.toLowerCase()) || m.hash.toLowerCase().includes(search.toLowerCase()))
      ),
    [category, search]
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Models"
        description={`Reference for GTA model hashes (${GTA_MODELS.length.toLocaleString("en-US")} entries)`}
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
          <Input
            placeholder="Search by model or hash…"
            className="pl-8"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <Tabs
          value={category}
          onValueChange={(v) => {
            setCategory((v as Category | "all") ?? "all");
            setPage(1);
          }}
        >
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            {(Object.keys(CATEGORY_LABEL) as Category[]).map((c) => (
              <TabsTrigger key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {paginated.map((model) => (
          <ModelDetailDialog key={`${model.category}-${model.name}`} model={model} />
        ))}
        {filtered.length === 0 && <p className="text-sm text-muted-foreground">No matches.</p>}
      </div>

      {filtered.length > 0 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)} of {filtered.length.toLocaleString("en-US")}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              disabled={page === 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-sm text-muted-foreground">
              Page {page} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              disabled={page === totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
