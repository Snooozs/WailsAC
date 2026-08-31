"use client";

import { Plus, ShieldOff, Trash2 } from "lucide-react";
import { useState } from "react";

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
import { BYPASS_GROUP_LIMITS, DETECTION_GROUPS, type BypassGroup } from "@wails/types";

/** Every detection an operator can scope a group to, in the order the configuration page shows
 * them. Self-protection paths are deliberately absent: tamper, heartbeat, transport, policy and
 * artifact integrity and anti-crack are never exemptible, so offering them here would promise
 * something the resource will not honour. */
const EXEMPTABLE_DETECTIONS = DETECTION_GROUPS.flatMap((group) =>
  group.items.map((item) => ({ item, category: group.title })),
);

function emptyGroup(): BypassGroup {
  return {
    name: "New group",
    // Off by default. Creating a group should never silently start exempting somebody before the
    // operator has finished filling it in and pressed save.
    enabled: false,
    identifiers: [],
    aceObjects: [],
    detections: [],
    allDetections: false,
  };
}

/** One entry per line is the shape people already have: a list of licenses copied out of a console
 * or a spreadsheet. Commas are accepted too so a paste from either survives. */
function parseList(value: string, max: number): string[] {
  const seen = new Set<string>();
  for (const raw of value.split(/[\n,]/)) {
    const entry = raw.trim().slice(0, BYPASS_GROUP_LIMITS.entryLength);
    if (entry) seen.add(entry);
    if (seen.size >= max) break;
  }
  return [...seen];
}

export function BypassGroupsEditor({
  groups,
  onChange,
  disabled,
}: {
  groups: BypassGroup[];
  onChange: (next: BypassGroup[]) => void;
  disabled?: boolean;
}) {
  // Textareas are uncontrolled between edits: rewriting them from the parsed array on every
  // keystroke would delete the newline the moment someone typed it.
  const [detectionFilter, setDetectionFilter] = useState("");

  const update = (index: number, patch: Partial<BypassGroup>) => {
    onChange(groups.map((group, position) => (position === index ? { ...group, ...patch } : group)));
  };

  const toggleDetection = (index: number, detection: string, checked: boolean) => {
    const current = groups[index]?.detections ?? [];
    update(index, {
      detections: checked
        ? [...new Set([...current, detection])].slice(0, BYPASS_GROUP_LIMITS.detectionsPerGroup)
        : current.filter((entry) => entry !== detection),
    });
  };

  const filteredDetections = detectionFilter
    ? EXEMPTABLE_DETECTIONS.filter(({ item }) =>
        item.toLowerCase().includes(detectionFilter.toLowerCase()))
    : EXEMPTABLE_DETECTIONS;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldOff className="size-4" />
            Detection bypass
          </CardTitle>
          <CardDescription>
            Players listed here are exempt from the gameplay detections you pick, and from nothing
            else. Wails&apos; self-protection — tamper, heartbeat, transport, policy integrity and
            anti-crack — is never exemptible and is not listed. Changes apply to a running server
            within a few seconds; no restart, no server.cfg.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No groups yet. Nobody is exempt from anything.
            </p>
          ) : null}

          {groups.map((group, index) => (
            <div key={index} className="space-y-4 border border-border p-4">
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  value={group.name}
                  maxLength={BYPASS_GROUP_LIMITS.nameLength}
                  disabled={disabled}
                  onChange={(event) => update(index, { name: event.target.value })}
                  className="max-w-64"
                  aria-label="Group name"
                />
                <div className="flex items-center gap-2">
                  <Switch
                    id={`bypass-enabled-${index}`}
                    checked={group.enabled}
                    disabled={disabled}
                    onCheckedChange={(checked) => update(index, { enabled: checked === true })}
                  />
                  <Label htmlFor={`bypass-enabled-${index}`} className="text-sm">
                    {group.enabled ? "Active" : "Disabled"}
                  </Label>
                </div>
                <Badge variant="outline">
                  {group.identifiers.length} identifier{group.identifiers.length === 1 ? "" : "s"}
                </Badge>
                <Badge variant="outline">
                  {group.allDetections
                    ? "all detections"
                    : `${group.detections.length} detection${group.detections.length === 1 ? "" : "s"}`}
                </Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  className="ml-auto text-destructive"
                  onClick={() => onChange(groups.filter((_, position) => position !== index))}
                >
                  <Trash2 className="size-4" />
                  Remove
                </Button>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor={`bypass-identifiers-${index}`}>
                    Identifiers — one per line
                  </Label>
                  <textarea
                    id={`bypass-identifiers-${index}`}
                    defaultValue={group.identifiers.join("\n")}
                    disabled={disabled}
                    rows={5}
                    spellCheck={false}
                    placeholder={"license:ed5e0224f5b77c6e...\ndiscord:153242988099692..."}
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
                    Exactly as the server reports them. Run <code>wails bypass</code> in the FXServer
                    console to print the identifiers of everyone connected.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor={`bypass-ace-${index}`}>
                    FXServer ACE objects — optional, one per line
                  </Label>
                  <textarea
                    id={`bypass-ace-${index}`}
                    defaultValue={group.aceObjects.join("\n")}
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
                    servers it does not, which is why this list exists at all.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Switch
                    id={`bypass-all-${index}`}
                    checked={group.allDetections}
                    disabled={disabled}
                    onCheckedChange={(checked) => update(index, { allDetections: checked === true })}
                  />
                  <Label htmlFor={`bypass-all-${index}`} className="text-sm">
                    Exempt from every gameplay detection
                  </Label>
                </div>

                {group.allDetections ? null : (
                  <div className="space-y-2">
                    <Input
                      value={detectionFilter}
                      disabled={disabled}
                      placeholder="Filter detections"
                      onChange={(event) => setDetectionFilter(event.target.value)}
                      className="max-w-64"
                    />
                    <div className="max-h-56 overflow-y-auto border border-border p-2">
                      <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                        {filteredDetections.map(({ item, category }) => (
                          <label
                            key={item}
                            className="flex items-center gap-2 px-1 py-0.5 text-xs"
                            title={category}
                          >
                            <input
                              type="checkbox"
                              checked={group.detections.includes(item)}
                              disabled={disabled}
                              onChange={(event) =>
                                toggleDetection(index, item, event.target.checked)}
                            />
                            <span className="truncate">{item}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                    {group.detections.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Nothing selected, so this group exempts nobody from anything — it is stored
                        and visible, but has no effect until you pick a detection.
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          ))}

          <Button
            variant="outline"
            size="sm"
            disabled={disabled || groups.length >= BYPASS_GROUP_LIMITS.groups}
            onClick={() => onChange([...groups, emptyGroup()])}
          >
            <Plus className="size-4" />
            Add group
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
