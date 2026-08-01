"use client";

import { Edit, Trash2, UserPlus } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import type { Member, Permission } from "@/lib/types";
import { useAddMember, useLookupDiscordUser, useMembers, useRemoveMember, useUpdateMemberPermissions } from "@/lib/queries";

// Delegated members get dashboard-only permissions. Membership administration and arbitrary
// FXServer commands are owner/platform-admin-only server controls and intentionally have no
// checkbox here.
const PERMISSION_OPTIONS: { value: Permission; label: string; description: string }[] = [
  { value: "ALL", label: "All dashboard permissions", description: "Full access to the delegatable dashboard actions below" },
  { value: "MANAGE_BANS", label: "Manage bans", description: "View, create, and delete bans" },
  { value: "PLAYERS_LOOKUP", label: "Player lookup", description: "Search and view player records" },
  { value: "VIEW_LOGS", label: "View logs", description: "View server logs" },
  { value: "CONFIGURATION", label: "Configuration", description: "Change server settings and detection configuration" },
];

const DELEGATABLE_PERMISSIONS = new Set<Permission>(PERMISSION_OPTIONS.map((option) => option.value));

function delegatablePermissions(permissions: Permission[]): Permission[] {
  return permissions.filter((permission) => DELEGATABLE_PERMISSIONS.has(permission));
}

function PermissionChecklist({
  selected,
  onToggle,
}: {
  selected: Permission[];
  onToggle: (permission: Permission) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 max-h-64 overflow-y-auto">
      {PERMISSION_OPTIONS.map((option) => (
        <div key={option.value} className="flex items-center space-x-2">
          <Checkbox
            id={`perm-${option.value}`}
            checked={selected.includes(option.value)}
            onCheckedChange={() => onToggle(option.value)}
          />
          <Label htmlFor={`perm-${option.value}`} className="cursor-pointer">
            <div className="font-medium">{option.label}</div>
            <div className="text-xs text-muted-foreground">{option.description}</div>
          </Label>
        </div>
      ))}
    </div>
  );
}

function togglePermission(permissions: Permission[], permission: Permission): Permission[] {
  if (permission === "ALL") return permissions.includes("ALL") ? [] : ["ALL"];
  return permissions.includes(permission)
    ? permissions.filter((p) => p !== permission)
    : [...permissions.filter((p) => p !== "ALL"), permission];
}

function AddMemberDialog({ licenseId }: { licenseId: string }) {
  const [open, setOpen] = useState(false);
  const [discordId, setDiscordId] = useState("");
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const lookup = useLookupDiscordUser(licenseId, discordId);
  const addMember = useAddMember(licenseId);

  const reset = () => {
    setDiscordId("");
    setPermissions([]);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button className="rounded-none" />}>
        <UserPlus className="size-4" /> Add admin
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite admin by Discord ID</DialogTitle>
          <DialogDescription>The user&apos;s Discord ID is resolved through the Wails Discord bot.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Discord-ID</Label>
            <Input
              value={discordId}
              onChange={(e) => setDiscordId(e.target.value.trim())}
              placeholder="e.g. 123456789012345678"
              className="rounded-none font-mono"
            />
          </div>

          {lookup.isFetching && <p className="text-sm text-muted-foreground">Searching…</p>}
          {lookup.isError && (
            <p className="text-sm text-destructive">
              {lookup.error.message === "discord_not_configured"
                ? "Discord bot is not configured yet."
                : "Discord user not found."}
            </p>
          )}
          {lookup.data && (
            <div className="flex items-center gap-3 border p-3">
              <Avatar>
                {lookup.data.avatar && <AvatarImage src={lookup.data.avatar} alt={lookup.data.displayName} />}
                <AvatarFallback>{lookup.data.displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
              </Avatar>
              <div>
                <p className="font-medium">{lookup.data.displayName}</p>
                <p className="text-xs text-muted-foreground">@{lookup.data.username}</p>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label>Permissions</Label>
            <PermissionChecklist
              selected={permissions}
              onToggle={(permission) => setPermissions((prev) => togglePermission(prev, permission))}
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={!lookup.data || addMember.isPending}
            onClick={() =>
              addMember.mutate(
                { discordId: lookup.data!.id, displayName: lookup.data!.displayName, permissions },
                {
                  onSuccess: () => {
                    toast.success(`${lookup.data!.displayName} added`);
                    setOpen(false);
                    reset();
                  },
                  onError: (error) =>
                    toast.error(error.message === "already_member" ? "Already an admin on this server" : "Could not add admin"),
                }
              )
            }
          >
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditPermissionsDialog({ licenseId, member }: { licenseId: string; member: Member }) {
  const [open, setOpen] = useState(false);
  const [permissions, setPermissions] = useState<Permission[]>(delegatablePermissions(member.permissions));
  const updatePermissions = useUpdateMemberPermissions(licenseId);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setPermissions(delegatablePermissions(member.permissions));
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" className="rounded-none" />}>
        <Edit className="size-4" />
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit permissions for {member.displayName}</DialogTitle>
          <DialogDescription>Controls what this admin can do on this server.</DialogDescription>
        </DialogHeader>
        <PermissionChecklist
          selected={permissions}
          onToggle={(permission) => setPermissions((prev) => togglePermission(prev, permission))}
        />
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={updatePermissions.isPending}
            onClick={() =>
              updatePermissions.mutate(
                { memberId: member.id, permissions },
                {
                  onSuccess: () => {
                    toast.success("Permissions updated");
                    setOpen(false);
                  },
                  onError: (error) =>
                    toast.error(
                      error.message === "cannot_modify_own_permissions" ? "You cannot edit your own permissions" : "Could not update permissions"
                    ),
                }
              )
            }
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminsPage() {
  const params = useParams<{ serverId: string }>();
  const { data: members, isLoading } = useMembers(params.serverId);
  const removeMember = useRemoveMember(params.serverId);

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader
        title="Server-Admins"
        description="Who has access to this server profile"
        actions={<AddMemberDialog licenseId={params.serverId} />}
      />

      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {members?.map((member) => (
            <Card key={member.id}>
              <CardContent className="flex items-start justify-between gap-3 py-4">
                <div className="min-w-0">
                  <p className="font-medium">{member.displayName}</p>
                  <p className="font-mono text-xs text-muted-foreground">{member.discordId}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {member.permissions.length === 0 ? (
                      <span className="text-xs text-muted-foreground">No permissions</span>
                    ) : (
                      member.permissions.map((perm) => (
                        <Badge key={perm} variant="outline" className="rounded-none text-xs">
                          {perm}
                        </Badge>
                      ))
                    )}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">Added {formatDate(member.addedAt)}</p>
                </div>
                <div className="flex items-center gap-1">
                  <EditPermissionsDialog licenseId={params.serverId} member={member} />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="rounded-none text-destructive"
                    onClick={() => {
                      removeMember.mutate(member.id);
                      toast.success(`${member.displayName} removed`);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
