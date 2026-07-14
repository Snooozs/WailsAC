"use client";

import { MoreHorizontal, Search, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useSession } from "@/lib/auth-client";
import { formatDate } from "@/lib/format";
import { useDeleteUser, useToggleUserAdmin, useToggleUserBan, useUsers } from "@/lib/queries";
import type { User } from "@/lib/types";

export default function AdminUsersPage() {
  const { data: session } = useSession();
  const { data: users, isLoading } = useUsers();
  const toggleBan = useToggleUserBan();
  const toggleAdmin = useToggleUserAdmin();
  const deleteUser = useDeleteUser();
  const [search, setSearch] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const currentUserId = session?.user?.id;

  const filtered = (users ?? []).filter((u) => `${u.username} ${u.email}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="flex-1 space-y-4 p-4 md:p-6">
      <PageHeader title="Benutzer" description={`${users?.length ?? 0} registrierte Accounts`} />
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input placeholder="Benutzername oder E-Mail…" className="rounded-none pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Benutzer</TableHead>
                <TableHead>E-Mail</TableHead>
                <TableHead>2FA</TableHead>
                <TableHead>Registriert</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Aktion</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((user) => (
                <TableRow key={user.id}>
                  <TableCell className="font-medium">
                    <span className="flex items-center gap-1.5">
                      {user.username}
                      {user.isAdmin && <ShieldCheck className="size-3.5 text-primary" />}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{user.email}</TableCell>
                  <TableCell>{user.totpEnabled ? "Aktiv" : "–"}</TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(user.createdAt)}</TableCell>
                  <TableCell>
                    {user.isBanned ? (
                      <Badge variant="outline" className="rounded-none border-primary/50 text-primary">
                        Gesperrt
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="rounded-none border-emerald-500/40 text-emerald-500">
                        Aktiv
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="outline"
                            className="rounded-none"
                            disabled={user.id === currentUserId}
                          />
                        }
                      >
                        <MoreHorizontal className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="rounded-none">
                        <DropdownMenuItem
                          onClick={() => {
                            toggleAdmin.mutate(user.id);
                            toast.success(user.isAdmin ? `${user.username} ist kein Admin mehr` : `${user.username} ist jetzt Admin`);
                          }}
                        >
                          {user.isAdmin ? "Admin entfernen" : "Zu Admin machen"}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => {
                            toggleBan.mutate(user.id);
                            toast.success(user.isBanned ? `${user.username} entsperrt` : `${user.username} gesperrt`);
                          }}
                        >
                          {user.isBanned ? "Entsperren" : "Sperren"}
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(user)}>
                          Endgültig löschen
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget?.username} endgültig löschen?</AlertDialogTitle>
            <AlertDialogDescription>
              Löscht den Account und alle zugehörigen Sessions, Tickets und API-Keys unwiderruflich. Nicht möglich, solange der
              Nutzer noch Lizenzen besitzt.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-none">Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              className="rounded-none"
              onClick={() => {
                if (!deleteTarget) return;
                deleteUser.mutate(deleteTarget.id, {
                  onSuccess: () => toast.success(`${deleteTarget.username} gelöscht`),
                  onError: (error) =>
                    toast.error(error.message === "user_has_licenses" ? "Nutzer besitzt noch Lizenzen" : "Löschen fehlgeschlagen"),
                });
                setDeleteTarget(null);
              }}
            >
              Löschen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
