import { format, formatDistanceToNow } from "date-fns";
import { enUS } from "date-fns/locale";

export function formatDate(iso: string): string {
  return format(new Date(iso), "MMM d, yyyy HH:mm", { locale: enUS });
}

export function formatRelative(iso: string): string {
  return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: enUS });
}

export function formatPlaytime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins}m`;
  return `${hours}h ${mins}m`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function maskIdentifier(value: string): string {
  const [prefix, rest] = value.split(":");
  if (!rest) return value;
  return `${prefix}:${rest.slice(0, 6)}…${rest.slice(-4)}`;
}
