"use client";

import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GTA_MODELS, type GtaModelCategory } from "@/lib/gta-models";

type Category = GtaModelCategory;

const CATEGORY_LABEL: Record<Category, string> = {
  vehicles: "Fahrzeuge",
  peds: "Peds",
  weapons: "Waffen",
  objects: "Objekte",
  explosions: "Explosionen",
};

const PAGE_SIZE = 60;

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

  useEffect(() => setPage(1), [category, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Models"
        description={`Nachschlagewerk für GTA-Model-Hashes (${GTA_MODELS.length.toLocaleString("de-DE")} Einträge)`}
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-sm flex-1">
          <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input placeholder="Model oder Hash suchen…" className="rounded-none pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Tabs value={category} onValueChange={(v) => setCategory((v as Category | "all") ?? "all")}>
          <TabsList className="rounded-none">
            <TabsTrigger value="all" className="rounded-none">Alle</TabsTrigger>
            {(Object.keys(CATEGORY_LABEL) as Category[]).map((c) => (
              <TabsTrigger key={c} value={c} className="rounded-none">
                {CATEGORY_LABEL[c]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {paginated.map((model) => (
          <Card key={`${model.category}-${model.name}`}>
            <CardContent className="flex items-center justify-between py-3">
              <div className="min-w-0">
                <p className="truncate font-mono text-sm">{model.name}</p>
                <p className="font-mono text-xs text-muted-foreground">{model.hash}</p>
              </div>
              <Badge variant="outline" className="shrink-0 rounded-none">
                {CATEGORY_LABEL[model.category]}
              </Badge>
            </CardContent>
          </Card>
        ))}
        {filtered.length === 0 && <p className="text-sm text-muted-foreground">Keine Treffer.</p>}
      </div>

      {filtered.length > 0 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)} von {filtered.length.toLocaleString("de-DE")}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              className="rounded-none"
              disabled={page === 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-sm text-muted-foreground">
              Seite {page} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              className="rounded-none"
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
