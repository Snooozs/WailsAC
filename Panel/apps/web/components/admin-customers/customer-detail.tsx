"use client";

import {
  Activity,
  BadgeCheck,
  Ban,
  Calendar,
  Clock3,
  Copy,
  Fingerprint,
  Globe,
  History,
  KeyRound,
  Mail,
  MapPin,
  MoreHorizontal,
  Server,
  ShieldUser,
  TriangleAlert,
  UserSearch,
  Users,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UserAvatar } from "@/components/user-avatar";
import type { AdminCustomerDetail, AdminCustomerServer } from "@/lib/types";
import { cn } from "@/lib/utils";

import type { CustomerDialog } from "./actions";
import { DiscordProfilePopover, RoleChip, discordStatusNote } from "./discord-profile";
import { countryName, fmtDate, fmtTime, relative } from "./format";
import { ServerCard } from "./server-card";

const TAB_ENTER = "animate-in fade-in-0 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none";
const TAB_CLASS = "configuration-tab-trigger h-9! gap-2 overflow-hidden px-3 data-active:bg-primary data-active:text-primary-foreground";

function Fact({ icon: Icon, label, children }: { icon: typeof Mail; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Icon className="size-3.5" />
      </span>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-sm break-all">{children}</div>
      </div>
    </div>
  );
}

function CopyButton({ value, onCopy }: { value: string; onCopy: (value: string) => void }) {
  return (
    <Button size="icon-xs" variant="ghost" onClick={() => onCopy(value)} aria-label="Copy">
      <Copy />
    </Button>
  );
}

function Initial({ name }: { name: string }) {
  return <span className="font-semibold">{name[0]?.toUpperCase()}</span>;
}

export function CustomerDetail({
  detail,
  tab,
  isSelf,
  onTab,
  onCopy,
  onToggleAccount,
  onDialog,
  onToggleServer,
}: {
  detail: AdminCustomerDetail;
  tab: string;
  /** The signed-in admin; the API refuses to suspend or delete one's own account. */
  isSelf: boolean;
  onTab: (tab: string) => void;
  onCopy: (value: string) => void;
  onToggleAccount: () => void;
  onDialog: (dialog: CustomerDialog) => void;
  onToggleServer: (server: AdminCustomerServer) => void;
}) {
  const { user, discord, sessions, servers } = detail;
  const online = servers.filter((s) => s.serverInfo?.isOnline).length;
  const connected = servers.reduce((sum, s) => sum + (s.serverInfo?.isOnline ? s.serverInfo.playerCount : 0), 0);
  const bans = servers.reduce((sum, s) => sum + s.banCount, 0);
  const country = countryName(sessions.lastLoginCountry);
  const discordNote = discord ? discordStatusNote(discord.status) : null;
  const avatar = discord?.avatarUrl ?? user.image;

  return (
    <div className="min-w-0 animate-in space-y-4 duration-300 fade-in-0 slide-in-from-right-3 motion-reduce:animate-none">
      <Card className="gap-0 overflow-hidden py-0">
        <div
          className="h-24"
          style={{
            background:
              "radial-gradient(60% 140% at 18% 0%, oklch(0.604 0.213 29 / 0.38), transparent 70%), linear-gradient(90deg, oklch(0.604 0.213 29 / 0.16), transparent 75%)",
          }}
        />
        <div className="px-5 pb-5">
          <div className="-mt-16 flex flex-wrap items-end gap-4">
            <div className="relative">
              <DiscordProfilePopover discord={discord} username={user.username} image={user.image} onCopy={onCopy}>
                <UserAvatar image={avatar} fallback={<Initial name={user.username} />} className="size-20 text-2xl ring-4 ring-card" />
              </DiscordProfilePopover>
              {online > 0 && (
                <span className="absolute right-0.5 bottom-0.5 size-4 rounded-full border-[3px] border-card bg-emerald-500" title="Has a server online" />
              )}
            </div>
            <div className="min-w-0 flex-1 pb-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-semibold">{user.username}</h2>
                {user.isBanned ? (
                  <Badge variant="outline" className="border-primary/50 text-primary">
                    Account suspended
                  </Badge>
                ) : (
                  <Badge variant="outline" className="border-emerald-500/40 text-emerald-500">
                    Account active
                  </Badge>
                )}
                {user.isAdmin && (
                  <Badge variant="outline" className="border-primary/40 text-primary">
                    <ShieldUser /> Admin
                  </Badge>
                )}
                {user.twoFactorEnabled && (
                  <Badge variant="outline">
                    <BadgeCheck /> 2FA
                  </Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                {user.email} · {sessions.lastLoginAt ? `last seen ${relative(sessions.lastLoginAt)}` : "no login on record"}
              </p>
            </div>
            <div className="flex items-center gap-2 pb-1">
              <Button
                variant={user.isBanned ? "outline" : "destructive"}
                disabled={isSelf}
                title={isSelf ? "You cannot suspend your own account" : undefined}
                onClick={onToggleAccount}
              >
                <Ban /> {user.isBanned ? "Unsuspend account" : "Suspend account"}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button size="icon" variant="outline" aria-label="More" />}>
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem render={<Link href="/dashboard/admin/users" />}>Open in Users</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" disabled={isSelf || servers.length > 0} onClick={() => onDialog({ type: "delete-user" })}>
                    {servers.length > 0 ? "Permanently delete (owns servers)" : "Permanently delete"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {user.isBanned && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm text-primary">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span>
                <b>Account suspended:</b> the customer cannot log in. The panel does not store a reason for account suspensions.
              </span>
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-4">
            {[
              ["Servers", servers.length],
              ["Online now", online],
              ["Players connected", connected],
              ["Bans issued", bans],
            ].map(([label, value]) => (
              <div key={label} className="bg-card px-4 py-3">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="text-xl font-semibold tabular-nums">{value}</p>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Tabs value={tab} onValueChange={(value) => onTab(String(value))}>
        <TabsList className="h-auto w-fit flex-wrap justify-start">
          <TabsTrigger value="overview" className={TAB_CLASS}>
            <UserSearch className="size-4" />
            <span>Overview</span>
          </TabsTrigger>
          <TabsTrigger value="servers" className={TAB_CLASS}>
            <Server className="size-4" />
            <span>Servers ({servers.length})</span>
          </TabsTrigger>
          <TabsTrigger value="activity" className={TAB_CLASS}>
            <History className="size-4" />
            <span>Activity</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className={cn("mt-2 grid gap-4 xl:grid-cols-2", TAB_ENTER)}>
          <Card>
            <CardHeader>
              <CardTitle>Discord</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {discord ? (
                <>
                  <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                    <DiscordProfilePopover discord={discord} username={user.username} image={user.image} onCopy={onCopy}>
                      <UserAvatar image={avatar} fallback={<Initial name={user.username} />} className="size-12" />
                    </DiscordProfilePopover>
                    <div className="min-w-0">
                      <p className="font-medium">{discord.displayName ?? user.username}</p>
                      <p className="text-xs text-muted-foreground">Click the picture to open the Discord profile</p>
                    </div>
                  </div>
                  <Fact icon={Fingerprint} label="Discord ID">
                    <span className="font-mono">{discord.id}</span>
                    <CopyButton value={discord.id} onCopy={onCopy} />
                  </Fact>
                  <Fact icon={Calendar} label="Discord account created">
                    {discord.createdAt ? fmtDate(discord.createdAt) : "–"}
                    <span className="text-xs text-muted-foreground">(read from the ID)</span>
                  </Fact>
                  <Fact icon={Users} label="Joined Discord server">
                    {discord.joinedGuildAt ? fmtDate(discord.joinedGuildAt) : "–"}
                  </Fact>
                  <Fact icon={ShieldUser} label="Roles on Wails Discord">
                    {discordNote ? (
                      <span className="text-xs text-muted-foreground">{discordNote}</span>
                    ) : discord.roles.length === 0 ? (
                      <span className="text-xs text-muted-foreground">No roles besides @everyone</span>
                    ) : (
                      discord.roles.map((role) => <RoleChip key={role.id} name={role.name} color={role.color} />)
                    )}
                  </Fact>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">This account has no linked Discord login.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Panel account</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Fact icon={Mail} label="Email">
                {user.email}
                <CopyButton value={user.email} onCopy={onCopy} />
                {!user.email.endsWith(".invalid") && (
                  <Link href={`/dashboard/admin/mail?compose=${encodeURIComponent(user.email)}`} className="text-xs text-primary underline-offset-2 hover:underline">
                    Write mail
                  </Link>
                )}
              </Fact>
              <Fact icon={Clock3} label="Registered">
                {fmtDate(user.createdAt)} <span className="text-xs text-muted-foreground">{relative(user.createdAt)}</span>
              </Fact>
              <Fact icon={Activity} label="Last login">
                {sessions.lastLoginAt ? (
                  <>
                    {fmtTime(sessions.lastLoginAt)} <span className="text-xs text-muted-foreground">{relative(sessions.lastLoginAt)}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">No login on record</span>
                )}
              </Fact>
              <Fact icon={Globe} label="Last login IP">
                {sessions.lastLoginIp ? (
                  <>
                    <span className="font-mono">{sessions.lastLoginIp}</span>
                    <CopyButton value={sessions.lastLoginIp} onCopy={onCopy} />
                  </>
                ) : (
                  <span className="text-muted-foreground">–</span>
                )}
              </Fact>
              <Fact icon={MapPin} label="Country (from IP)">
                {country ?? <span className="text-muted-foreground">Unknown</span>}
              </Fact>
              <Fact icon={KeyRound} label="Open sessions · redeemed keys">
                {sessions.open} · {detail.redeemedKeys}
              </Fact>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="servers" className={cn("mt-2 space-y-4", TAB_ENTER)}>
          {servers.length === 0 && (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">This customer has no server yet.</CardContent>
            </Card>
          )}
          {servers.map((s) => (
            <ServerCard key={s.id} server={s} onCopy={onCopy} onToggle={() => onToggleServer(s)} onDialog={onDialog} />
          ))}
        </TabsContent>

        <TabsContent value="activity" className={cn("mt-2", TAB_ENTER)}>
          <Card>
            <CardHeader>
              <CardTitle>Recent activity</CardTitle>
            </CardHeader>
            <CardContent>
              {detail.activity.length === 0 ? (
                <p className="text-sm text-muted-foreground">No panel activity recorded for this customer yet.</p>
              ) : (
                <ol className="relative space-y-4 border-l pl-5">
                  {detail.activity.map((entry) => (
                    <li key={entry.id} className="relative">
                      <span className="absolute top-1.5 -left-[25px] size-2 rounded-full bg-primary ring-4 ring-primary/20" />
                      <p className="text-sm">{entry.text}</p>
                      <p className="text-xs text-muted-foreground">
                        {entry.actor ? `${entry.actor} · ` : ""}
                        {fmtTime(entry.at)} · {relative(entry.at)}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
