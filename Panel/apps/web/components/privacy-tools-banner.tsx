"use client";

import { ExternalLink, X } from "lucide-react";
import { useSyncExternalStore } from "react";

const DISMISSED_STORAGE_KEY = "wails-privacy-tools-dismissed";
const DISMISS_EVENT = "wails-privacy-tools-dismissed-change";

function subscribeToDismissal(onStoreChange: () => void) {
  const onStorageChange = (event: StorageEvent) => {
    if (event.key === DISMISSED_STORAGE_KEY) onStoreChange();
  };

  window.addEventListener("storage", onStorageChange);
  window.addEventListener(DISMISS_EVENT, onStoreChange);

  return () => {
    window.removeEventListener("storage", onStorageChange);
    window.removeEventListener(DISMISS_EVENT, onStoreChange);
  };
}

function getDismissedSnapshot() {
  return window.localStorage.getItem(DISMISSED_STORAGE_KEY) === "true";
}

export function showPrivacyToolsBanner() {
  window.localStorage.removeItem(DISMISSED_STORAGE_KEY);
  window.dispatchEvent(new Event(DISMISS_EVENT));
}

type PrivacyTool = {
  name: string;
  description: string;
  href: string;
  logoSrc: string;
  accentClassName: string;
  logoClassName?: string;
};

const tools: PrivacyTool[] = [
  {
    name: "Mullvad",
    description: "Privacy-first VPN",
    href: "https://mullvad.net/en/vpn",
    logoSrc: "https://mullvad.net/press/MullvadVPN_logo_Round_RGB_Color_positive.svg",
    accentClassName: "bg-[#ffd524]",
  },
  {
    name: "KeePassXC",
    description: "Lokaler Passwortmanager",
    href: "https://keepassxc.org/",
    logoSrc: "https://raw.githubusercontent.com/keepassxreboot/keepassxc/develop/share/branding/scalable/keepassxc.svg",
    accentClassName: "bg-[#64b5f6]",
  },
  {
    name: "Disroot",
    description: "Datensparsame Online-Dienste",
    href: "https://disroot.org/",
    logoSrc: "https://git.fosscommunity.in/disroot/assests/raw/branch/master/d.svg",
    accentClassName: "bg-[#8d7bd8]",
  },
  {
    name: "GrapheneOS",
    description: "Sicheres mobiles Betriebssystem",
    href: "https://grapheneos.org/",
    logoSrc: "https://raw.githubusercontent.com/GrapheneOS/branding-extra/main/simple_centered.svg",
    accentClassName: "bg-[#e5e5e5]",
    logoClassName: "brightness-0 invert",
  },
];

/**
 * Unpaid recommendations with a local opt-out. No ad SDK, tracking or affiliate parameters.
 * The logos are only used to identify the linked projects and point directly to their official sites.
 */
type PrivacyToolsBannerProps = {
  compact?: boolean;
  inline?: boolean;
};

export function PrivacyToolsBanner({ compact = false, inline = false }: PrivacyToolsBannerProps) {
  const isDismissed = useSyncExternalStore(subscribeToDismissal, getDismissedSnapshot, () => false);

  const dismiss = () => {
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, "true");
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };

  if (isDismissed) return null;

  if (inline) {
    return (
      <section className="border-b bg-muted/20" aria-label="Empfohlene Privacy-Tools">
        <p className="px-4 pt-1.5 text-center text-[10px] font-semibold text-muted-foreground md:px-6">
          Free the Internet! A society that gives up freedom for security loses both.
        </p>
        <div className="mx-auto flex max-w-6xl items-center justify-start gap-1 overflow-x-auto px-4 py-1.5 md:justify-center md:px-6">
          {tools.map((tool) => (
            <a
              key={tool.name}
              href={tool.href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="relative flex h-8 min-w-31 items-center gap-1.5 overflow-hidden border border-zinc-800 bg-zinc-950 px-2 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`${tool.name} – offizielle Website in einem neuen Tab öffnen`}
            >
              <span className={`absolute inset-y-0 left-0 w-0.5 ${tool.accentClassName}`} aria-hidden="true" />
              <span className="flex size-5 shrink-0 items-center justify-center bg-black p-0.5">
                {/* External project logos are deliberate here; Next's image optimizer is not used for third-party brand assets. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={tool.logoSrc} alt="" className={`size-full object-contain ${tool.logoClassName ?? ""}`} loading="lazy" />
              </span>
              <span className="text-[10px] font-bold tracking-tight">{tool.name}</span>
            </a>
          ))}
          <button
            type="button"
            onClick={dismiss}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Privacy-Empfehlungen ausblenden"
            title="Ausblenden"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className={`border-b bg-muted/20 px-4 md:px-6 ${compact ? "py-2" : "py-2.5"}`} aria-labelledby="privacy-tools-heading">
      <div className={`flex items-start justify-between gap-3 ${compact ? "mb-1" : "mb-2"}`}>
        <div>
          <h2
            id="privacy-tools-heading"
            className={`font-semibold uppercase tracking-[0.16em] text-muted-foreground ${compact ? "text-[10px]" : "text-xs"}`}
          >
            Free the Internet!
          </h2>
          <p className={`mt-0.5 truncate text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"}`}>
            Eine Gesellschaft, die Freiheit für Sicherheit aufgibt, verliert am Ende beides.
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className={`inline-flex shrink-0 items-center justify-center rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? "size-6" : "size-7"}`}
          aria-label="Privacy-Empfehlungen ausblenden"
          title="Ausblenden"
        >
          <X className={compact ? "size-3.5" : "size-4"} aria-hidden="true" />
        </button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {tools.map((tool) => (
          <a
            key={tool.name}
            href={tool.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={`relative flex items-center overflow-hidden border border-zinc-800 bg-zinc-950 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? "min-h-[4.5rem] gap-2.5 px-3 py-2" : "min-h-24 gap-3.5 px-4 py-3"}`}
            aria-label={`${tool.name} – offizielle Website in einem neuen Tab öffnen`}
          >
            <span className={`absolute inset-y-0 left-0 ${compact ? "w-0.5" : "w-1"} ${tool.accentClassName}`} aria-hidden="true" />
            <span className={`absolute -right-3 select-none font-black tracking-tighter text-white/[0.035] ${compact ? "-top-3 text-4xl" : "-top-5 text-5xl"}`} aria-hidden="true">
              {tool.name}
            </span>
            <span className={`relative flex shrink-0 items-center justify-center border border-zinc-700 bg-black shadow-sm ${compact ? "size-11 p-1.5" : "size-14 p-2"}`}>
              {/* External project logos are deliberate here; Next's image optimizer is not used for third-party brand assets. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={tool.logoSrc}
                alt=""
                className={`size-full object-contain ${tool.logoClassName ?? ""}`}
                loading="lazy"
              />
            </span>
            <span className="relative min-w-0 flex-1">
              <span className={`block truncate font-black tracking-tight ${compact ? "text-sm" : "text-base"}`}>{tool.name}</span>
              <span className={`mt-0.5 block truncate font-medium uppercase tracking-[0.12em] text-zinc-400 ${compact ? "text-[9px]" : "text-[10px]"}`}>{tool.description}</span>
            </span>
            <ExternalLink className={`relative shrink-0 text-zinc-500 ${compact ? "size-3" : "size-3.5"}`} aria-hidden="true" />
          </a>
        ))}
      </div>
    </section>
  );
}
