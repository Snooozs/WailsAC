"use client";

import { Ban, Search, Server, UserSearch, Users, Wifi } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { CustomerActionDialog } from "@/components/admin-customers/customer-action-dialog";
import { CustomerDetail } from "@/components/admin-customers/customer-detail";
import type { CustomerDialog } from "@/components/admin-customers/actions";
import { actionErrorText } from "@/components/admin-customers/actions";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { UserAvatar } from "@/components/user-avatar";
import { useSession } from "@/lib/auth-client";
import { useAdminCustomer, useAdminCustomers, useToggleLicenseBan, useToggleUserBan } from "@/lib/queries";
import type { AdminCustomerFilter, AdminCustomerServer } from "@/lib/types";
import { cn } from "@/lib/utils";

const SEARCH_DEBOUNCE_MS = 250;

const FILTERS: { key: AdminCustomerFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "online", label: "Online" },
  { key: "expiring", label: "Expires within 14 days" },
  { key: "suspended", label: "Suspended" },
  { key: "withserver", label: "With server" },
  { key: "noserver", label: "No server" },
];

/** A stat tile that doubles as a list filter. */
function StatFilter({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      data-active={active}
      onClick={onClick}
      className="block w-full cursor-pointer rounded-xl text-left outline-none transition-transform duration-200 hover:-translate-y-0.5 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none [&>[data-slot=card]]:transition-shadow [&>[data-slot=card]]:duration-200 hover:[&>[data-slot=card]]:ring-primary/40 data-[active=true]:[&>[data-slot=card]]:bg-primary/5 data-[active=true]:[&>[data-slot=card]]:ring-2 data-[active=true]:[&>[data-slot=card]]:ring-primary/60"
    >
      {children}
    </button>
  );
}

/** Animates its own height whenever the content changes, so swapping a customer or a tab slides
 * instead of snapping. The 4px padding keeps card rings from being clipped by overflow-hidden. */
function SmoothHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const element = inner.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.getBoundingClientRect().height));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className="-m-1 overflow-hidden p-1 transition-[height] duration-300 ease-out motion-reduce:transition-none"
      style={{ height: height === null ? undefined : height + 8 }}
    >
      <div ref={inner} className="flow-root">
        {children}
      </div>
    </div>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-primary/25 text-inherit">{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export default function FindCustomerPage() {
  const { data: session } = useSession();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AdminCustomerFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The tab belongs to the customer it was chosen for, so another customer opens on Overview again.
  const [tabChoice, setTabChoice] = useState<{ id: string | null; tab: string }>({ id: null, tab: "overview" });
  const [dialog, setDialog] = useState<CustomerDialog>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  const trimmed = query.trim();
  const debouncedQuery = useDebounced(trimmed, SEARCH_DEBOUNCE_MS);
  const list = useAdminCustomers({ q: debouncedQuery, filter });
  const toggleUserBan = useToggleUserBan();
  const toggleLicenseBan = useToggleLicenseBan();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === "/" && target?.tagName !== "INPUT" && target?.tagName !== "TEXTAREA") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = list.data?.customers ?? [];
  const stats = list.data?.stats;
  const settled = debouncedQuery === trimmed && !list.isPlaceholderData;
  const activeId =
    selectedId && results.some((customer) => customer.id === selectedId)
      ? selectedId
      : settled && trimmed && results.length === 1
        ? results[0]!.id
        : null;
  const detail = useAdminCustomer(activeId);
  const tab = tabChoice.id === activeId ? tabChoice.tab : "overview";

  function select(id: string) {
    setSelectedId(id);
    if (window.innerWidth < 1024) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

  function toggleStat(next: AdminCustomerFilter) {
    setFilter((current) => (current === next ? "all" : next));
    setQuery("");
    setSelectedId(null);
  }

  function copy(value: string) {
    void navigator.clipboard?.writeText(value).then(
      () => toast.success("Copied"),
      () => toast.error("Could not copy"),
    );
  }

  function toggleAccount() {
    const user = detail.data?.user;
    if (!user) return;
    if (!user.isBanned) {
      setDialog({ type: "suspend-account" });
      return;
    }
    toggleUserBan.mutate(user.id, {
      onSuccess: () => toast.success(`${user.username} unsuspended`),
      onError: (error) => toast.error(actionErrorText(error, "Could not unsuspend the account")),
    });
  }

  function toggleServer(server: AdminCustomerServer) {
    if (!server.isBanned) {
      setDialog({ type: "suspend-server", serverId: server.id });
      return;
    }
    toggleLicenseBan.mutate(
      { id: server.id },
      {
        onSuccess: () => toast.success(`${server.serverName} unsuspended`),
        onError: (error) => toast.error(actionErrorText(error, "Could not unsuspend the server")),
      },
    );
  }

  const filterLabel = FILTERS.find((f) => f.key === filter)?.label;
  const total = list.data?.total ?? 0;

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader
        title="Find customer"
        description="Search by Discord ID, username, email, server name, license key or IP and manage everything in one place"
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatFilter active={false} onClick={() => toggleStat("all")}>
          <StatCard label="Customers" icon={Users} value={stats?.customers ?? 0} isLoading={!stats} hint="Show all" />
        </StatFilter>
        <StatFilter active={filter === "withserver"} onClick={() => toggleStat("withserver")}>
          <StatCard label="Servers" icon={Server} value={stats?.servers ?? 0} isLoading={!stats} hint="Customers with a server" />
        </StatFilter>
        <StatFilter active={filter === "online"} onClick={() => toggleStat("online")}>
          <StatCard label="Servers online" icon={Wifi} value={stats?.serversOnline ?? 0} isLoading={!stats} hint="Customers with a server online" />
        </StatFilter>
        <StatFilter active={filter === "suspended"} onClick={() => toggleStat("suspended")}>
          <StatCard label="Suspended" icon={Ban} value={stats?.suspended ?? 0} isLoading={!stats} hint="Accounts or servers" />
        </StatFilter>
      </div>

      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-3 left-3.5 size-4 text-muted-foreground" />
          <Input
            ref={searchRef}
            value={query}
            maxLength={100}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedId(null);
            }}
            placeholder="Discord ID, username, email, server name, license key or IP…"
            className="h-10 pr-10 pl-10 text-sm"
            spellCheck={false}
            autoComplete="off"
          />
          <kbd className="pointer-events-none absolute top-2.5 right-3 hidden h-5 items-center rounded border bg-muted px-1.5 font-mono text-[11px] text-muted-foreground sm:flex">/</kbd>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {FILTERS.map(({ key, label }) => (
            <Button key={key} size="xs" variant={filter === key ? "default" : "outline"} onClick={() => setFilter(key)}>
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <Card className="gap-0 py-0">
          <div className="border-b px-4 py-2.5 text-xs text-muted-foreground">
            {list.isLoading ? (
              "Loading…"
            ) : (
              <>
                {total} {total === 1 ? "customer" : "customers"}
                {debouncedQuery && <> for “{debouncedQuery}”</>}
                {filter !== "all" && <> · {filterLabel}</>}
                {total > results.length && <> · showing the newest {results.length}</>}
              </>
            )}
          </div>
          {list.isLoading ? (
            <div className="space-y-3 p-4">
              {Array.from({ length: 5 }, (_, index) => (
                <Skeleton key={index} className="h-14 w-full" />
              ))}
            </div>
          ) : list.isError ? (
            <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-sm text-muted-foreground">
              <p>Could not load customers.</p>
              <Button size="sm" variant="outline" onClick={() => list.refetch()}>
                Try again
              </Button>
            </div>
          ) : results.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-12 text-center text-sm text-muted-foreground">
              <UserSearch className="size-8 opacity-60" />
              <p>No customer found</p>
              <p className="text-xs">Check the Discord ID or try the server name or IP.</p>
            </div>
          ) : (
            <ul className={cn("divide-y transition-opacity duration-150", list.isPlaceholderData && "opacity-60")}>
              {results.map((c) => {
                const match = c.matchedBy;
                return (
                  <li key={c.id} className="animate-in duration-200 fade-in-0 slide-in-from-left-2 motion-reduce:animate-none">
                    <button
                      type="button"
                      data-selected={c.id === activeId}
                      onClick={() => select(c.id)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 data-[selected=true]:bg-primary/10 data-[selected=true]:shadow-[inset_2px_0_0_var(--primary)]"
                    >
                      <UserAvatar image={c.image} fallback={<span className="font-semibold">{c.username[0]?.toUpperCase()}</span>} className="size-10" />
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex flex-wrap items-center gap-1.5 font-medium">
                          <Highlight text={c.username} query={match?.field === "Username" ? debouncedQuery : ""} />
                          {c.isAdmin && (
                            <Badge variant="outline" className="border-primary/40 text-primary">
                              Admin
                            </Badge>
                          )}
                          {c.isBanned && (
                            <Badge variant="outline" className="border-primary/50 text-primary">
                              Suspended
                            </Badge>
                          )}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          <Highlight text={c.email} query={match?.field === "Email" ? debouncedQuery : ""} />
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {c.serverCount} {c.serverCount === 1 ? "server" : "servers"}
                          {c.suspendedServerCount > 0 && ` · ${c.suspendedServerCount} suspended`}
                        </span>
                        {match && match.field !== "Username" && match.field !== "Email" && (
                          <span className="mt-1 inline-block max-w-full truncate rounded border border-primary/40 px-1.5 text-[11px] text-primary">
                            {match.field}: <Highlight text={match.value} query={debouncedQuery} />
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div ref={detailRef} className="min-w-0 scroll-mt-20">
          <SmoothHeight>
            {activeId && detail.data ? (
              <CustomerDetail
                key={activeId}
                detail={detail.data}
                tab={tab}
                isSelf={detail.data.user.id === session?.user?.id}
                onTab={(next) => setTabChoice({ id: activeId, tab: next })}
                onCopy={copy}
                onToggleAccount={toggleAccount}
                onDialog={setDialog}
                onToggleServer={toggleServer}
              />
            ) : activeId && detail.isError ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-3 py-16 text-center text-sm text-muted-foreground">
                  <p>{actionErrorText(detail.error, "Could not load this customer.")}</p>
                  <Button size="sm" variant="outline" onClick={() => detail.refetch()}>
                    Try again
                  </Button>
                </CardContent>
              </Card>
            ) : activeId ? (
              <Skeleton className="h-96 w-full" />
            ) : (
              <Card className="animate-in duration-300 fade-in-0 motion-reduce:animate-none">
                <CardContent className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
                  <UserSearch className="size-8 opacity-60" />
                  <p className="font-medium text-foreground">Select a customer</p>
                  <p className="text-xs">Paste a Discord ID into the search to open the full profile.</p>
                </CardContent>
              </Card>
            )}
          </SmoothHeight>
        </div>
      </div>

      <CustomerActionDialog
        dialog={dialog}
        detail={detail.data}
        onClose={() => setDialog(null)}
        onDeleted={() => {
          setSelectedId(null);
          setDialog(null);
        }}
      />
    </div>
  );
}
