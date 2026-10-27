"use client";

import { BadgeCheck, Bug, Code, Copy, ExternalLink, Heart, Rocket, ShieldCheck, Sparkles, Users, type LucideIcon } from "lucide-react";
import Image from "next/image";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { UserAvatar } from "@/components/user-avatar";
import type { AdminCustomerDiscord } from "@/lib/types";

import { fmtDate } from "./format";

const BOOST_COLOR = "#f47fff";
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
// Same shape the server builds; anything else never reaches a CSS url().
const BANNER_URL = /^https:\/\/cdn\.discordapp\.com\/banners\/\d{17,20}\/(?:a_)?[a-f0-9]{32}\.png\?size=600$/;

const safeColor = (color: string | null) => (color && HEX_COLOR.test(color) ? color : null);
const CARD_LABEL = "text-[11px] font-semibold tracking-wide text-muted-foreground uppercase";

const BADGE_STYLES: Record<string, { color: string; icon: LucideIcon }> = {
  staff: { color: "#5865f2", icon: ShieldCheck },
  partner: { color: "#5865f2", icon: Users },
  early_supporter: { color: "#a78bfa", icon: Heart },
  active_developer: { color: "#22c55e", icon: Code },
  bug_hunter: { color: "#22c55e", icon: Bug },
  bug_hunter_gold: { color: "#f5c518", icon: Bug },
  early_verified_developer: { color: "#5865f2", icon: BadgeCheck },
};
const DEFAULT_BADGE_STYLE = { color: "#94a3b8", icon: Sparkles };

export function RoleChip({ name, color }: { name: string; color: string | null }) {
  const dot = safeColor(color);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-xs">
      <span className="size-2.5 rounded-full bg-muted-foreground/60" style={dot ? { background: dot } : undefined} />
      {name}
    </span>
  );
}

/** Why the Discord fields are empty, in words an admin can act on. */
export function discordStatusNote(status: AdminCustomerDiscord["status"]): string | null {
  switch (status) {
    case "ok":
      return null;
    case "not_configured":
      return "Discord data is not set up on the server (bot token missing).";
    case "guild_not_configured":
      return "The Wails Discord server is not set up, so roles and join date are not available.";
    case "not_in_guild":
      return "This customer is not on the Wails Discord server.";
    case "unavailable":
      return "Discord could not be reached. Roles and profile details are not available right now.";
  }
}

/** Discord-style profile card. Everything shown comes from the Discord API through the bot: the user (picture,
 * banner, accent colour, public badges) and the member of our own server (join date, boost, roles). Bio, mutual
 * servers and connections are not available to bots and are therefore not part of it. */
function DiscordProfileCard({
  discord,
  fallbackName,
  fallbackImage,
  onCopy,
}: {
  discord: AdminCustomerDiscord;
  fallbackName: string;
  fallbackImage: string | null;
  onCopy: (value: string) => void;
}) {
  const name = discord.displayName ?? fallbackName;
  const accent = safeColor(discord.accentColor) ?? "#e5484d";
  const banner = discord.bannerUrl && BANNER_URL.test(discord.bannerUrl) ? discord.bannerUrl : null;
  const note = discordStatusNote(discord.status);
  const badges = discord.badges.map((badge) => ({ label: badge.label, ...(BADGE_STYLES[badge.key] ?? DEFAULT_BADGE_STYLE) }));
  if (discord.boostingSince) badges.push({ label: "Server Booster", color: BOOST_COLOR, icon: Rocket });

  return (
    <div>
      <div
        className="relative h-24 bg-cover bg-center"
        style={
          banner
            ? { backgroundImage: `url("${banner}")` }
            : { background: `linear-gradient(135deg, ${accent}, ${accent}55)` }
        }
      >
        <div className="absolute top-2 right-2 flex gap-1.5">
          <Button size="icon-sm" variant="secondary" aria-label="Copy Discord ID" onClick={() => onCopy(discord.id)}>
            <Copy />
          </Button>
          <Button
            size="icon-sm"
            variant="secondary"
            aria-label="Open in Discord"
            nativeButton={false}
            render={<a href={`https://discord.com/users/${encodeURIComponent(discord.id)}`} target="_blank" rel="noreferrer noopener" />}
          >
            <ExternalLink />
          </Button>
        </div>
      </div>
      <div className="px-4 pb-4">
        <div className="-mt-10 w-fit rounded-full">
          <UserAvatar
            image={discord.avatarUrl ?? fallbackImage}
            fallback={<span className="font-semibold">{name[0]?.toUpperCase()}</span>}
            className="size-20 text-2xl ring-[6px] ring-popover"
          />
        </div>
        <h3 className="mt-2 text-lg leading-tight font-semibold">{name}</h3>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {discord.username && <span>{discord.username}</span>}
          {badges.length > 0 && (
            <span className="flex items-center gap-1 rounded-full border bg-muted/40 px-1.5 py-0.5">
              {badges.map(({ label, color, icon: Icon }) => (
                <span
                  key={label}
                  title={label}
                  className="flex size-4 items-center justify-center rounded-full"
                  style={{ background: `${color}33`, color }}
                >
                  <Icon className="size-2.5" />
                </span>
              ))}
            </span>
          )}
        </div>

        <div className="mt-3 space-y-3 rounded-lg border bg-muted/30 p-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className={CARD_LABEL}>Discord member since</p>
              <p>{discord.createdAt ? fmtDate(discord.createdAt) : "–"}</p>
            </div>
            <div>
              <p className={CARD_LABEL}>Joined Wails Discord</p>
              <p className="flex items-center gap-1.5">
                <Image src="/brand/wails-logo.png" alt="" width={14} height={14} className="size-3.5 object-contain" />
                {discord.joinedGuildAt ? fmtDate(discord.joinedGuildAt) : "–"}
              </p>
            </div>
          </div>
          {discord.boostingSince && (
            <div>
              <p className={CARD_LABEL}>Boosting Wails since</p>
              <p className="flex items-center gap-1.5">
                <Rocket className="size-3.5" style={{ color: BOOST_COLOR }} />
                {fmtDate(discord.boostingSince)}
              </p>
            </div>
          )}
          <Separator />
          <div>
            <p className={CARD_LABEL}>Roles on Wails Discord ({discord.roles.length})</p>
            {note ? (
              <p className="mt-2 text-xs text-muted-foreground">{note}</p>
            ) : discord.roles.length === 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">No roles besides @everyone.</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {discord.roles.map((role) => (
                  <RoleChip key={role.id} name={role.name} color={role.color} />
                ))}
              </div>
            )}
          </div>
          <Separator />
          <div>
            <p className={CARD_LABEL}>Discord ID</p>
            <p className="font-mono text-xs">{discord.id}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Wraps an avatar so a click opens the Discord profile card. Without a linked Discord account there is nothing to open. */
export function DiscordProfilePopover({
  discord,
  username,
  image,
  onCopy,
  children,
}: {
  discord: AdminCustomerDiscord | null;
  username: string;
  image: string | null;
  onCopy: (value: string) => void;
  children: ReactNode;
}) {
  if (!discord) return <>{children}</>;
  return (
    <div className="flex w-fit flex-col items-center gap-1">
      <span className="rounded-full border border-primary/40 bg-background/70 px-1.5 py-px text-[10px] leading-4 font-medium whitespace-nowrap text-primary backdrop-blur-sm">
        Preview roles
      </span>
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={`Open Discord profile of ${username}`}
              title="Open Discord profile"
              className="block cursor-pointer rounded-full outline-none transition-transform duration-200 hover:scale-105 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
            />
          }
        >
          {children}
        </PopoverTrigger>
        <PopoverContent side="bottom" align="start" sideOffset={10} className="w-[22rem] gap-0 overflow-hidden p-0">
          <DiscordProfileCard discord={discord} fallbackName={username} fallbackImage={image} onCopy={onCopy} />
        </PopoverContent>
      </Popover>
    </div>
  );
}
