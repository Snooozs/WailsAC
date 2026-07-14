"use client";

import { Trash2, UserPlus } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { useAddMember, useLookupDiscordUser, useMembers, useRemoveMember } from "@/lib/queries";

function AddMemberDialog({ licenseId }: { licenseId: string }) {
  const [open, setOpen] = useState(false);
  const [discordId, setDiscordId] = useState("");
  const lookup = useLookupDiscordUser(discordId);
  const addMember = useAddMember(licenseId);

  const reset = () => {
    setDiscordId("");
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
        <UserPlus className="size-4" /> Admin hinzufügen
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Admin per Discord-ID einladen</DialogTitle>
          <DialogDescription>Die Discord-ID des Nutzers wird über den Wails-Discord-Bot aufgelöst.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Discord-ID</Label>
            <Input
              value={discordId}
              onChange={(e) => setDiscordId(e.target.value.trim())}
              placeholder="z.B. 123456789012345678"
              className="rounded-none font-mono"
            />
          </div>

          {lookup.isFetching && <p className="text-sm text-muted-foreground">Suche…</p>}
          {lookup.isError && (
            <p className="text-sm text-destructive">
              {lookup.error.message === "discord_not_configured"
                ? "Discord-Bot noch nicht konfiguriert."
                : "Discord-Nutzer nicht gefunden."}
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
        </div>
        <DialogFooter>
          <Button
            className="rounded-none"
            disabled={!lookup.data || addMember.isPending}
            onClick={() =>
              addMember.mutate(
                { discordId: lookup.data!.id, displayName: lookup.data!.displayName },
                {
                  onSuccess: () => {
                    toast.success(`${lookup.data!.displayName} hinzugefügt`);
                    setOpen(false);
                    reset();
                  },
                  onError: (error) =>
                    toast.error(error.message === "already_member" ? "Bereits Admin auf diesem Server" : "Hinzufügen fehlgeschlagen"),
                }
              )
            }
          >
            Hinzufügen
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
        description="Wer hat Zugriff auf dieses Panel-Server-Profil"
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
                      <span className="text-xs text-muted-foreground">Keine Berechtigungen</span>
                    ) : (
                      member.permissions.map((perm) => (
                        <Badge key={perm} variant="outline" className="rounded-none text-xs">
                          {perm}
                        </Badge>
                      ))
                    )}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">Hinzugefügt {formatDate(member.addedAt)}</p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-none text-destructive"
                  onClick={() => {
                    removeMember.mutate(member.id);
                    toast.success(`${member.displayName} entfernt`);
                  }}
                >
                  <Trash2 className="size-4" />
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
