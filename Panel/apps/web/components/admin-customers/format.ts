import { useState } from "react";

const DAY_MS = 86_400_000;

/** The time a component first rendered; keeps `Date.now()` out of the render path. */
export function useNow(): number {
  const [now] = useState(() => Date.now());
  return now;
}

export const fmtDate = (iso: string | null) =>
  iso === null ? "Never" : new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export function relative(iso: string, now = Date.now()): string {
  const diff = now - Date.parse(iso);
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60_000);
  const hours = Math.round(abs / 3_600_000);
  const days = Math.round(abs / DAY_MS);
  const text = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min` : hours < 48 ? `${hours} h` : `${days} days`;
  if (text === "just now") return text;
  return diff >= 0 ? `${text} ago` : `in ${text}`;
}

/** Whole days until an expiry, negative once it has passed. */
export function daysUntil(iso: string, now = Date.now()): number {
  return Math.ceil((Date.parse(iso) - now) / DAY_MS);
}

const regionNames = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

export function countryName(code: string | null): string | null {
  if (!code) return null;
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
}
