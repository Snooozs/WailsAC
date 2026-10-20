"use client";

import { Plus, ShieldOff, Trash2, User, Users } from "lucide-react";
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { BYPASS_GROUP_LIMITS, DETECTION_GROUPS, fitsUtf8Bytes, type BypassGroup } from "@wails/types";

/** Every detection an operator can scope an entry to, in the order the configuration page shows
 * them. Self-protection paths are deliberately absent: tamper, heartbeat, transport, policy and
 * artifact integrity and anti-crack are never exemptible, so offering them here would promise
 * something the resource will not honour. */
const EXEMPTABLE_DETECTIONS = [
  ...DETECTION_GROUPS.flatMap((group) =>
    group.items.map((item) => ({ item, category: group.title })),
  ),
  // Not a detection but a switch that changes the player's own view (Beta Features); staff and
  // spectating admins need an exemption from it exactly like from a detection.
  { item: "AntiESP", category: "Beta Features" },
];

/** `kind` is a panel-only presentation choice. It is stored with the entry so the page reopens the
 * way it was left, and stripped before the policy snapshot: the resource treats a one-person
 * exemption and a group identically, so telling it which is which would be noise on the wire. */
function newEntry(kind: "player" | "group"): BypassGroup {
  return {
    kind,
    name: kind === "player" ? "" : "New group",
    // Off by default. Creating an entry should never start exempting somebody before the operator
    // has finished filling it in and pressed save.
    enabled: false,
    identifiers: [],
    aceObjects: [],
    detections: [],
    allDetections: false,
  };
}

/** One entry per line is the shape people already have: a list of licenses copied out of a console
 * or a spreadsheet. Commas are accepted too so a paste from either survives. An entry over the
 * byte limit the resource enforces is skipped, not cut: a shortened identifier names nobody. */
function parseList(value: string, max: number): string[] {
  const seen = new Set<string>();
  for (const raw of value.split(/[\n,]/)) {
    const entry = raw.trim();
    if (entry && fitsUtf8Bytes(entry, BYPASS_GROUP_LIMITS.entryLength)) seen.add(entry);
    if (seen.size >= max) break;
  }
  return [...seen];
}

function DetectionScope({
  entry,
  index,
  disabled,
  onPatch,
}: {
  entry: BypassGroup;
  index: number;
  disabled?: boolean;
  onPatch: (index: number, patch: Partial<BypassGroup>) => void;
}) {
  const [filter, setFilter] = useState("");
  const onChange = (patch: Partial<BypassGroup>) => onPatch(index, patch);
  const shown = filter
    ? EXEMPTABLE_DETECTIONS.filter(({ item }) => item.toLowerCase().includes(filter.toLowerCase()))
    : EXEMPTABLE_DETECTIONS;

  const toggle = (detection: string, checked: boolean) => {
    onChange({
      detections: checked
        ? [...new Set([...entry.detections, detection])].slice(0, BYPASS_GROUP_LIMITS.detectionsPerGroup)
        : entry.detections.filter((value) => value !== detection),
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Switch
          id={`bypass-all-${index}`}
          checked={entry.allDetections}
          disabled={disabled}
          onCheckedChange={(checked) => onChange({ allDetections: checked === true })}
        />
        <Label htmlFor={`bypass-all-${index}`} className="text-sm">
          Exempt from every gameplay detection
        </Label>
      </div>

      {entry.allDetections ? null : (
        <div className="space-y-2">
          <Input
            value={filter}
            disabled={disabled}
            placeholder="Filter detections"
            onChange={(event) => setFilter(event.target.value)}
            className="max-w-64"
          />
          <div className="max-h-56 overflow-y-auto border border-border p-2">
            <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map(({ item, category }) => (
                <label key={item} className="flex items-center gap-2 px-1 py-0.5 text-xs" title={category}>
                  <input
                    type="checkbox"
                    checked={entry.detections.includes(item)}
                    disabled={disabled}
                    onChange={(event) => toggle(item, event.target.checked)}
                  />
                  <span className="truncate">{item}</span>
                </label>
              ))}
            </div>
          </div>
          {entry.detections.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Nothing selected, so this exempts nobody from anything — it is saved and visible, but
              has no effect until you pick a detection.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

const MemoDetectionScope = memo(DetectionScope);

export function BypassGroupsEditor({
  groups,
  onChange,
  disabled,
}: {
  groups: BypassGroup[];
  onChange: (next: BypassGroup[]) => void;
  disabled?: boolean;
}) {
  const latest = useRef({ groups, onChange });
  useLayoutEffect(() => {
    latest.current = { groups, onChange };
  });
  const update = useCallback((index: number, patch: Partial<BypassGroup>) => {
    const current = latest.current;
    current.onChange(current.groups.map((entry, position) => (position === index ? { ...entry, ...patch } : entry)));
  }, []);
  const remove = (index: number) => onChange(groups.filter((_, position) => position !== index));
  const add = (kind: "player" | "group") => onChange([...groups, newEntry(kind)]);

  const atLimit = groups.length >= BYPASS_GROUP_LIMITS.groups;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldOff className="size-4" />
          Detection bypass
        </CardTitle>
        <CardDescription>
          Players listed here are exempt from the gameplay detections you pick, and from nothing
          else. Wails&apos; own self-protection is never exemptible and is not listed. Changes
          reach a running server within a few seconds; no restart, no server.cfg.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing here yet, so nobody is exempt from anything.
          </p>
        ) : null}

        {groups.map((entry, index) => {
          const isPlayer = entry.kind === "player";
          return (
            <div key={index} className="space-y-4 border border-border p-4">
              <div className="flex flex-wrap items-center gap-3">
                {isPlayer ? <User className="size-4 shrink-0 text-muted-foreground" /> : null}
                {isPlayer ? null : <Users className="size-4 shrink-0 text-muted-foreground" />}

                {isPlayer ? (
                  <Input
                    value={entry.identifiers[0] ?? ""}
                    maxLength={BYPASS_GROUP_LIMITS.entryLength}
                    disabled={disabled}
                    spellCheck={false}
                    placeholder="license:ed5e0224f5b77c6e…"
                    aria-label="Identifier"
                    className="max-w-md font-mono text-xs"
                    onChange={(event) => {
                      const value = event.target.value.trim();
                      if (!fitsUtf8Bytes(value, BYPASS_GROUP_LIMITS.entryLength)) return;
                      update(index, {
                        identifiers: value ? [value] : [],
                        // The identifier is the label for a one-person entry; carrying a separate
                        // name would just be a second thing to keep in sync.
                        name: value || "Player",
                      });
                    }}
                  />
                ) : (
                  <Input
                    value={entry.name}
                    maxLength={BYPASS_GROUP_LIMITS.nameLength}
                    disabled={disabled}
                    aria-label="Group name"
                    className="max-w-64"
                    onChange={(event) => {
                      if (fitsUtf8Bytes(event.target.value, BYPASS_GROUP_LIMITS.nameLength)) {
                        update(index, { name: event.target.value });
                      }
                    }}
                  />
                )}

                <div className="flex items-center gap-2">
                  <Switch
                    id={`bypass-enabled-${index}`}
                    checked={entry.enabled}
                    disabled={disabled}
                    onCheckedChange={(checked) => update(index, { enabled: checked === true })}
                  />
                  <Label htmlFor={`bypass-enabled-${index}`} className="text-sm">
                    {entry.enabled ? "Active" : "Disabled"}
                  </Label>
                </div>

                {isPlayer ? null : (
                  <Badge variant="outline">
                    {entry.identifiers.length} identifier{entry.identifiers.length === 1 ? "" : "s"}
                  </Badge>
                )}
                <Badge variant="outline">
                  {entry.allDetections
                    ? "all detections"
                    : `${entry.detections.length} detection${entry.detections.length === 1 ? "" : "s"}`}
                </Badge>

                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  className="ml-auto text-destructive"
                  onClick={() => remove(index)}
                >
                  <Trash2 className="size-4" />
                  Remove
                </Button>
              </div>

              {isPlayer ? null : (
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor={`bypass-identifiers-${index}`}>Identifiers — one per line</Label>
                    <textarea
                      id={`bypass-identifiers-${index}`}
                      defaultValue={entry.identifiers.join("\n")}
                      disabled={disabled}
                      rows={5}
                      spellCheck={false}
                      placeholder={"license:ed5e0224f5b77c6e…\ndiscord:153242988099692…"}
                      className="w-full border border-input bg-transparent px-3 py-2 font-mono text-xs outline-none focus-visible:border-ring"
                      onBlur={(event) =>
                        update(index, {
                          identifiers: parseList(
                            event.target.value,
                            BYPASS_GROUP_LIMITS.identifiersPerGroup,
                          ),
                        })}
                    />
                    <p className="text-xs text-muted-foreground">
                      Exactly as the server reports them. Run <code>wails bypass</code> in the
                      FXServer console to print the identifiers of everyone connected. Lines longer
                      than {BYPASS_GROUP_LIMITS.entryLength} bytes are skipped.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor={`bypass-ace-${index}`}>
                      FXServer ACE objects — optional, one per line
                    </Label>
                    <textarea
                      id={`bypass-ace-${index}`}
                      defaultValue={entry.aceObjects.join("\n")}
                      disabled={disabled}
                      rows={5}
                      spellCheck={false}
                      placeholder="my.staff.ace"
                      className="w-full border border-input bg-transparent px-3 py-2 font-mono text-xs outline-none focus-visible:border-ring"
                      onBlur={(event) =>
                        update(index, {
                          aceObjects: parseList(
                            event.target.value,
                            BYPASS_GROUP_LIMITS.aceObjectsPerGroup,
                          ),
                        })}
                    />
                    <p className="text-xs text-muted-foreground">
                      Anyone passing <code>IsPlayerAceAllowed</code> for one of these counts as a
                      member. Leave empty unless you know your ACE setup resolves reliably — on some
                      servers it does not, which is why this page exists at all.
                    </p>
                  </div>
                </div>
              )}

              <MemoDetectionScope entry={entry} index={index} disabled={disabled} onPatch={update} />
            </div>
          );
        })}

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={disabled || atLimit} onClick={() => add("player")}>
            <User className="size-4" />
            Add player
          </Button>
          <Button variant="outline" size="sm" disabled={disabled || atLimit} onClick={() => add("group")}>
            <Plus className="size-4" />
            Add group
          </Button>
          {atLimit ? (
            <p className="self-center text-xs text-muted-foreground">
              Limit of {BYPASS_GROUP_LIMITS.groups} entries reached.
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
