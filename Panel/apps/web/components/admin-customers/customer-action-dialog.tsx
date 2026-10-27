"use client";

import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { DurationUnit } from "@/lib/api/client";
import {
  useDeleteLicense,
  useDeleteUser,
  useModifyLicenseDuration,
  useResetLicenseIp,
  useToggleLicenseBan,
  useToggleUserBan,
} from "@/lib/queries";
import type { AdminCustomerDetail } from "@/lib/types";

import { DURATIONS, MIN_SUSPEND_REASON_LENGTH, actionErrorText, type CustomerDialog } from "./actions";
import { fmtDate, useNow } from "./format";

type OpenDialog = NonNullable<CustomerDialog>;

function ActionDialogBody({
  dialog,
  detail,
  onClose,
  onDeleted,
}: {
  dialog: OpenDialog;
  detail: AdminCustomerDetail;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const now = useNow();
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState<DurationUnit>("month");
  const toggleUserBan = useToggleUserBan();
  const deleteUser = useDeleteUser();
  const toggleLicenseBan = useToggleLicenseBan();
  const modifyDuration = useModifyLicenseDuration();
  const resetIp = useResetLicenseIp();
  const deleteLicense = useDeleteLicense();

  const { user } = detail;
  const server = "serverId" in dialog ? detail.servers.find((s) => s.id === dialog.serverId) : undefined;
  const serverName = server?.serverName ?? "server";
  const hasHistory = server !== undefined && (server.playerCount > 0 || server.banCount > 0);
  const durationLabel = DURATIONS.find((d) => d.key === duration)?.label ?? duration;

  const pending =
    toggleUserBan.isPending ||
    deleteUser.isPending ||
    toggleLicenseBan.isPending ||
    modifyDuration.isPending ||
    resetIp.isPending ||
    deleteLicense.isPending;

  const copy = (() => {
    switch (dialog.type) {
      case "suspend-account":
        return {
          title: `Suspend account ${user.username}?`,
          text: "The customer is logged out everywhere and can no longer log in to the panel. Their servers stay untouched; suspend those separately. The panel does not store a reason for account suspensions.",
          confirm: "Suspend account",
          destructive: true,
        };
      case "delete-user":
        return {
          title: `Permanently delete ${user.username}?`,
          text: "Deletes the account with all sessions and API keys. This cannot be undone.",
          confirm: "Delete",
          destructive: true,
        };
      case "suspend-server":
        return {
          title: `Suspend ${serverName}?`,
          text: "The license server refuses this server until it is unsuspended, and an open connection is closed. The reason stays visible to staff.",
          confirm: "Suspend server",
          destructive: true,
        };
      case "add-time":
        return {
          title: `Add time to ${serverName}`,
          text: server?.expiresAt
            ? Date.parse(server.expiresAt) < now
              ? `Expired ${fmtDate(server.expiresAt)}. The time is counted from today.`
              : `Currently expires ${fmtDate(server.expiresAt)}.`
            : "This is a lifetime license.",
          confirm: "Add time",
          destructive: false,
        };
      case "remove-time":
        return {
          title: `Remove time from ${serverName}`,
          text: `Currently expires ${fmtDate(server?.expiresAt ?? null)}.`,
          confirm: "Remove time",
          destructive: true,
        };
      case "reset-ip":
        return {
          title: `Reset server IP for ${serverName}?`,
          text: "The server is disconnected and must be given its IP in the panel again before it can reconnect.",
          confirm: "Reset IP",
          destructive: false,
        };
      case "delete-server":
        return {
          title: `Delete ${serverName}?`,
          text: hasHistory
            ? `${serverName} has ${server?.playerCount ?? 0} players and ${server?.banCount ?? 0} bans on record, so the panel does not allow deleting it. Suspend it instead.`
            : `This permanently removes ${serverName} and its license. This cannot be undone.`,
          confirm: "Delete permanently",
          destructive: true,
        };
    }
  })();

  const needsReason = dialog.type === "suspend-server";
  const showDurations = dialog.type === "add-time" || dialog.type === "remove-time";
  const confirmDisabled =
    pending || (needsReason && reason.trim().length < MIN_SUSPEND_REASON_LENGTH) || (dialog.type === "delete-server" && hasHistory);

  function done(message: string, after?: () => void) {
    toast.success(message);
    after?.();
    onClose();
  }
  const failed = (fallback: string) => (error: unknown) => toast.error(actionErrorText(error, fallback));

  function apply() {
    switch (dialog.type) {
      case "suspend-account":
        toggleUserBan.mutate(user.id, {
          onSuccess: () => done(`${user.username} suspended`),
          onError: failed("Could not suspend the account"),
        });
        return;
      case "delete-user":
        deleteUser.mutate(user.id, {
          onSuccess: () => done(`${user.username} deleted`, onDeleted),
          onError: failed("Could not delete the account"),
        });
        return;
    }
    if (!server) return;
    switch (dialog.type) {
      case "suspend-server":
        toggleLicenseBan.mutate(
          { id: server.id, banReason: reason.trim() },
          { onSuccess: () => done(`${server.serverName} suspended`), onError: failed("Could not suspend the server") },
        );
        return;
      case "add-time":
      case "remove-time":
        modifyDuration.mutate(
          { id: server.id, action: dialog.type === "add-time" ? "add" : "remove", unit: duration },
          {
            onSuccess: () =>
              done(
                dialog.type === "add-time"
                  ? duration === "lifetime"
                    ? `${server.serverName} is now lifetime`
                    : `${durationLabel} added to ${server.serverName}`
                  : `${durationLabel} removed from ${server.serverName}`,
              ),
            onError: failed("Could not change the license time"),
          },
        );
        return;
      case "reset-ip":
        resetIp.mutate(server.id, {
          onSuccess: () => done("IP reset"),
          onError: failed("Could not reset the IP"),
        });
        return;
      case "delete-server":
        deleteLicense.mutate(server.id, {
          onSuccess: () => done(`${server.serverName} deleted`),
          onError: failed("Could not delete the server"),
        });
        return;
    }
  }

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{copy.title}</DialogTitle>
        <DialogDescription>{copy.text}</DialogDescription>
      </DialogHeader>
      {needsReason && (
        <div className="space-y-2">
          <Label htmlFor="customer-action-reason">Reason</Label>
          <Input
            id="customer-action-reason"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. cracked files, chargeback…"
            autoFocus
          />
          <p className="text-xs text-muted-foreground">At least {MIN_SUSPEND_REASON_LENGTH} characters.</p>
        </div>
      )}
      {dialog.type === "delete-server" && hasHistory && (
        <div className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm text-primary">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>Its bans and player history are kept so that bans keep working. Suspending blocks the server without losing them.</span>
        </div>
      )}
      {showDurations && (
        <div className="space-y-2">
          <Label>Duration</Label>
          <div className="flex flex-wrap gap-2">
            {DURATIONS.filter((d) => dialog.type === "add-time" || d.key !== "lifetime").map((d) => (
              <Button key={d.key} size="sm" variant={duration === d.key ? "default" : "outline"} onClick={() => setDuration(d.key)}>
                {d.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button variant={copy.destructive ? "destructive" : "default"} disabled={confirmDisabled} onClick={apply}>
          {pending ? "Working…" : copy.confirm}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export function CustomerActionDialog({
  dialog,
  detail,
  onClose,
  onDeleted,
}: {
  dialog: CustomerDialog;
  detail: AdminCustomerDetail | undefined;
  onClose: () => void;
  onDeleted: () => void;
}) {
  return (
    <Dialog open={dialog !== null && detail !== undefined} onOpenChange={(open) => !open && onClose()}>
      {dialog && detail && (
        <ActionDialogBody key={JSON.stringify(dialog)} dialog={dialog} detail={detail} onClose={onClose} onDeleted={onDeleted} />
      )}
    </Dialog>
  );
}
