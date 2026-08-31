"use client";

import { DoorOpen, MessageSquare, ShieldBan } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/textarea";
import {
  useBanLivePlayer,
  useKickLivePlayer,
  useSendLivePlayerMessage,
} from "@/lib/queries";

type StreamPlayerTarget = {
  id: number;
  license: string;
  connectionEpoch: number;
  resourceBootId: string;
  name: string;
};

export function StreamPlayerActions({
  licenseId,
  player,
}: {
  licenseId: string;
  player: StreamPlayerTarget;
}) {
  const banLivePlayer = useBanLivePlayer(licenseId);
  const kickLivePlayer = useKickLivePlayer(licenseId);
  const sendLivePlayerMessage = useSendLivePlayerMessage(licenseId);
  const [banOpen, setBanOpen] = useState(false);
  const [kickOpen, setKickOpen] = useState(false);
  const [messageOpen, setMessageOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [messageError, setMessageError] = useState<string | null>(null);

  const target = {
    serverId: player.id,
    playerLicense: player.license,
    connectionEpoch: player.connectionEpoch,
    resourceBootId: player.resourceBootId,
  };

  function closeBanDialog() {
    setBanOpen(false);
    setReason("");
    setReasonError(null);
  }

  function banPlayer() {
    const normalizedReason = reason.trim();
    if (!normalizedReason) {
      setReasonError("A reason is required");
      return;
    }
    if (normalizedReason.length > 300) {
      setReasonError("Maximum 300 characters");
      return;
    }

    setReasonError(null);
    banLivePlayer.mutate(
      { ...target, reason: normalizedReason },
      {
        onSuccess: () => {
          toast.success(`${player.name} banned`);
          closeBanDialog();
        },
        onError: () => toast.error("Ban failed"),
      }
    );
  }

  function kickPlayer() {
    kickLivePlayer.mutate(target, {
      onSuccess: () => {
        toast.success(`${player.name} kicked`);
        setKickOpen(false);
      },
      onError: () => toast.error("Kick failed"),
    });
  }

  function closeMessageDialog() {
    setMessageOpen(false);
    setMessage("");
    setMessageError(null);
  }

  function sendMessage() {
    const normalizedMessage = message.trim();
    if (!normalizedMessage) {
      setMessageError("A message is required");
      return;
    }
    if (normalizedMessage.length > 300) {
      setMessageError("Maximum 300 characters");
      return;
    }

    setMessageError(null);
    sendLivePlayerMessage.mutate(
      { ...target, message: normalizedMessage },
      {
        onSuccess: () => {
          toast.success(`Message sent to ${player.name}`);
          closeMessageDialog();
        },
        onError: () => toast.error("Message failed"),
      }
    );
  }

  return (
    <div
      role="group"
      aria-label={`Moderate ${player.name}`}
      className="absolute bottom-2 right-3 z-20 flex max-w-[calc(100%_-_1rem)] items-center gap-1 rounded-none border border-white/10 bg-black/55 p-1 shadow-sm backdrop-blur-sm"
    >
      <Dialog
        open={banOpen}
        onOpenChange={(open) => {
          setBanOpen(open);
          if (!open) {
            setReason("");
            setReasonError(null);
          }
        }}
      >
        <DialogTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="rounded-none text-red-400 hover:bg-red-500/15 hover:text-red-300"
              aria-label={`Ban ${player.name}`}
              title={`Ban ${player.name}`}
            />
          }
        >
          <ShieldBan className="size-4" />
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ban {player.name}</DialogTitle>
            <DialogDescription>
              The player will be disconnected immediately and blocked from rejoining.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`stream-ban-reason-${player.id}`}>Reason</Label>
            <Textarea
              id={`stream-ban-reason-${player.id}`}
              value={reason}
              maxLength={300}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. using a cheat menu"
              className="rounded-none"
            />
            {reasonError ? <p className="text-xs text-destructive">{reasonError}</p> : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="rounded-none"
              disabled={banLivePlayer.isPending}
              onClick={closeBanDialog}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="rounded-none"
              disabled={banLivePlayer.isPending}
              onClick={banPlayer}
            >
              {banLivePlayer.isPending ? "Banning…" : "Ban player"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <span aria-hidden="true" className="h-4 w-px bg-white/15" />

      <AlertDialog open={kickOpen} onOpenChange={setKickOpen}>
        <AlertDialogTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="rounded-none text-orange-400 hover:bg-orange-500/15 hover:text-orange-300"
              aria-label={`Kick ${player.name}`}
              title={`Kick ${player.name}`}
            />
          }
        >
          <DoorOpen className="size-4" />
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Kick {player.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The player will be disconnected from the server but can join again immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-none" disabled={kickLivePlayer.isPending}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              type="button"
              variant="destructive"
              className="rounded-none"
              disabled={kickLivePlayer.isPending}
              onClick={kickPlayer}
            >
              {kickLivePlayer.isPending ? "Kicking…" : "Kick player"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <span aria-hidden="true" className="h-4 w-px bg-white/15" />

      <Dialog
        open={messageOpen}
        onOpenChange={(open) => {
          setMessageOpen(open);
          if (!open) {
            setMessage("");
            setMessageError(null);
          }
        }}
      >
        <DialogTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="rounded-none text-sky-400 hover:bg-sky-500/15 hover:text-sky-300"
              aria-label={`Message ${player.name}`}
              title={`Message ${player.name}`}
            />
          }
        >
          <MessageSquare className="size-4" />
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Message {player.name}</DialogTitle>
            <DialogDescription>
              Send a private in-game notification to this player only.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`stream-player-message-${player.id}`}>Message</Label>
            <Input
              id={`stream-player-message-${player.id}`}
              value={message}
              maxLength={300}
              autoFocus
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Type a message for this player…"
              className="rounded-none"
            />
            {messageError ? <p className="text-xs text-destructive">{messageError}</p> : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="rounded-none"
              disabled={sendLivePlayerMessage.isPending}
              onClick={closeMessageDialog}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="rounded-none"
              disabled={sendLivePlayerMessage.isPending}
              onClick={sendMessage}
            >
              {sendLivePlayerMessage.isPending ? "Sending…" : "Send message"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
