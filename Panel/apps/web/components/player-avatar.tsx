import { cn } from "@/lib/utils";

const TONES = [
  "from-rose-500/30 to-orange-500/20 text-rose-100",
  "from-red-500/30 to-amber-500/20 text-red-100",
  "from-fuchsia-500/25 to-rose-500/20 text-fuchsia-100",
  "from-orange-500/30 to-red-500/20 text-orange-100",
  "from-pink-500/25 to-red-500/25 text-pink-100",
];

function toneFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return TONES[hash % TONES.length];
}

export function playerInitials(name: string): string {
  const letters = name.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  if (letters.length === 0) return "?";
  if (letters.length === 1) return letters[0].slice(0, 2).toUpperCase();
  return (letters[0][0] + letters[1][0]).toUpperCase();
}

export function PlayerAvatar({
  name,
  banned = false,
  className,
}: {
  name: string;
  banned?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-9 shrink-0 select-none items-center justify-center rounded-full bg-gradient-to-br text-xs font-semibold ring-1",
        toneFor(name),
        banned ? "ring-primary/70" : "ring-white/10",
        className
      )}
    >
      {playerInitials(name)}
    </span>
  );
}
