"use client";

import { useState } from "react";
import { toast } from "sonner";
import QRCode from "qrcode";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { authClient, useSession } from "@/lib/auth-client";

// The server only asks for a password when the account has one (Discord-only accounts don't).
// The first request goes out without it; if a password is needed the server answers
// INVALID_PASSWORD without writing anything, and the field appears.
function EnableTwoFactorDialog({ onEnabled }: { onEnabled: (backupCodes: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"start" | "verify">("start");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  const reset = () => {
    setStep("start");
    setNeedsPassword(false);
    setPassword("");
    setCode("");
    setQrDataUrl(null);
    setBackupCodes([]);
  };

  const handleStart = async () => {
    setPending(true);
    const { data, error } = await authClient.twoFactor.enable({ password: needsPassword ? password : undefined });
    setPending(false);
    if (error?.code === "INVALID_PASSWORD" && !needsPassword) {
      setNeedsPassword(true);
      return;
    }
    if (error || !data) {
      toast.error(error?.code === "INVALID_PASSWORD" ? "Incorrect password" : (error?.message ?? "Could not start 2FA setup"));
      return;
    }
    setBackupCodes(data.backupCodes);
    setQrDataUrl(await QRCode.toDataURL(data.totpURI));
    setStep("verify");
  };

  const handleVerify = async () => {
    setPending(true);
    const { error } = await authClient.twoFactor.verifyTotp({ code });
    setPending(false);
    if (error) {
      toast.error("Invalid code");
      return;
    }
    toast.success("2FA enabled");
    setOpen(false);
    onEnabled(backupCodes);
    reset();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" className="rounded-none" />}>Enable</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set up 2FA</DialogTitle>
          <DialogDescription>
            {step === "start" && (needsPassword ? "Confirm your password to begin." : "Continue to generate your QR code.")}
            {step === "verify" && "Scan the QR code with your authenticator app and enter the 6-digit code."}
          </DialogDescription>
        </DialogHeader>

        {step === "start" && needsPassword && (
          <div className="space-y-2 py-2">
            <Label>Password</Label>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-none"
              onKeyDown={(e) => e.key === "Enter" && password && handleStart()}
            />
          </div>
        )}

        {step === "verify" && qrDataUrl && (
          <div className="flex flex-col items-center gap-4 py-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrDataUrl} alt="TOTP QR-Code" className="size-48 border" />
            <InputOTP maxLength={6} value={code} onChange={setCode}>
              <InputOTPGroup>
                {Array.from({ length: 6 }).map((_, i) => (
                  <InputOTPSlot key={i} index={i} />
                ))}
              </InputOTPGroup>
            </InputOTP>
          </div>
        )}

        <DialogFooter>
          {step === "start" && (
            <Button
              className="rounded-none"
              disabled={(needsPassword && !password) || pending}
              onClick={handleStart}
            >
              Continue
            </Button>
          )}
          {step === "verify" && (
            <Button className="rounded-none" disabled={code.length !== 6 || pending} onClick={handleVerify}>
              Confirm
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DisableTwoFactorDialog() {
  const [open, setOpen] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);

  const reset = () => {
    setNeedsPassword(false);
    setPassword("");
  };

  const handleDisable = async () => {
    setPending(true);
    const { error } = await authClient.twoFactor.disable({ password: needsPassword ? password : undefined });
    setPending(false);
    if (error?.code === "INVALID_PASSWORD" && !needsPassword) {
      setNeedsPassword(true);
      return;
    }
    if (error) {
      toast.error(error.code === "INVALID_PASSWORD" ? "Incorrect password" : (error.message ?? "Could not disable 2FA"));
      return;
    }
    toast.success("2FA disabled");
    setOpen(false);
    reset();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" className="rounded-none text-destructive" />}>
        Disable
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Disable 2FA</DialogTitle>
          <DialogDescription>
            {needsPassword ? "Confirm your password." : "Turn off two-factor authentication for this account."}
          </DialogDescription>
        </DialogHeader>
        {needsPassword && (
          <div className="space-y-2 py-2">
            <Label>Password</Label>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-none"
              onKeyDown={(e) => e.key === "Enter" && password && handleDisable()}
            />
          </div>
        )}
        <DialogFooter>
          <Button
            variant="destructive"
            className="rounded-none"
            disabled={(needsPassword && !password) || pending}
            onClick={handleDisable}
          >
            Disable
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AccountPage() {
  const { data: session } = useSession();
  const [usernameOverride, setUsernameOverride] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newBackupCodes, setNewBackupCodes] = useState<string[] | null>(null);
  const username = usernameOverride ?? session?.user?.username ?? "";

  const handleSaveProfile = async () => {
    setSaving(true);
    const { error } = await authClient.updateUser({ username });
    setSaving(false);
    if (error) {
      toast.error(error.message ?? "Saving failed");
      return;
    }
    toast.success("Profile saved");
  };

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Account" description="Profile and security settings" />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
            <CardDescription>Your basic account details</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>Username</Label>
              <Input value={username} onChange={(e) => setUsernameOverride(e.target.value)} className="rounded-none" />
            </div>
            <div className="space-y-2">
              <Label>E-Mail</Label>
              <Input value={session?.user?.email ?? ""} disabled className="rounded-none" />
            </div>
            <Button className="rounded-none" disabled={saving || !username.trim()} onClick={handleSaveProfile}>
              Save
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Two-factor authentication</CardTitle>
            <CardDescription>Adds another layer of protection with an app such as Authy or Google Authenticator</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <Label className="font-normal">2FA enabled</Label>
              {session?.user?.twoFactorEnabled ? (
                <DisableTwoFactorDialog />
              ) : (
                <EnableTwoFactorDialog onEnabled={setNewBackupCodes} />
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Lives on the page, not in the enable dialog: enabling refreshes the session, which swaps
          the enable dialog out, and the codes would disappear before anyone could save them. */}
      <Dialog open={newBackupCodes !== null} onOpenChange={(o) => !o && setNewBackupCodes(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save your backup codes</DialogTitle>
            <DialogDescription>Each code works only once. Keep them in a secure place.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-1 border bg-muted p-2 font-mono text-xs">
            {newBackupCodes?.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <DialogFooter>
            <Button className="rounded-none" onClick={() => setNewBackupCodes(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
