"use client";

import { useState } from "react";
import { toast } from "sonner";
import QRCode from "qrcode";

import { PageHeader } from "@/components/page-header";
import { showPrivacyToolsBanner } from "@/components/privacy-tools-banner";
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

function EnableTwoFactorDialog() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"password" | "verify" | "done">("password");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  const reset = () => {
    setStep("password");
    setPassword("");
    setCode("");
    setQrDataUrl(null);
    setBackupCodes([]);
  };

  const handleEnable = async () => {
    setPending(true);
    const { data, error } = await authClient.twoFactor.enable({ password });
    setPending(false);
    if (error || !data) {
      toast.error(error?.message ?? "Falsches Passwort");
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
      toast.error("Code ungültig");
      return;
    }
    setStep("done");
    toast.success("2FA aktiviert");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" className="rounded-none" />}>Aktivieren</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>2FA einrichten</DialogTitle>
          <DialogDescription>
            {step === "password" && "Bestätige dein Passwort, um zu starten."}
            {step === "verify" && "Scanne den QR-Code in deiner Authenticator-App und gib den 6-stelligen Code ein."}
            {step === "done" && "Fertig — bewahre deine Backup-Codes sicher auf."}
          </DialogDescription>
        </DialogHeader>

        {step === "password" && (
          <div className="space-y-2 py-2">
            <Label>Passwort</Label>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-none"
              onKeyDown={(e) => e.key === "Enter" && password && handleEnable()}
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

        {step === "done" && (
          <div className="space-y-2 py-2">
            <p className="text-xs text-muted-foreground">
              Jeder Code funktioniert nur einmal. Bewahre sie an einem sicheren Ort auf.
            </p>
            <div className="grid grid-cols-2 gap-1 border bg-muted p-2 font-mono text-xs">
              {backupCodes.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </div>
          </div>
        )}

        <DialogFooter>
          {step === "password" && (
            <Button className="rounded-none" disabled={!password || pending} onClick={handleEnable}>
              Weiter
            </Button>
          )}
          {step === "verify" && (
            <Button className="rounded-none" disabled={code.length !== 6 || pending} onClick={handleVerify}>
              Bestätigen
            </Button>
          )}
          {step === "done" && (
            <Button className="rounded-none" onClick={() => setOpen(false)}>
              Schließen
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DisableTwoFactorDialog() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);

  const handleDisable = async () => {
    setPending(true);
    const { error } = await authClient.twoFactor.disable({ password });
    setPending(false);
    if (error) {
      toast.error("Falsches Passwort");
      return;
    }
    toast.success("2FA deaktiviert");
    setOpen(false);
    setPassword("");
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" className="rounded-none text-destructive" />}>
        Deaktivieren
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>2FA deaktivieren</DialogTitle>
          <DialogDescription>Bestätige dein Passwort.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label>Passwort</Label>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="rounded-none"
            onKeyDown={(e) => e.key === "Enter" && password && handleDisable()}
          />
        </div>
        <DialogFooter>
          <Button variant="destructive" className="rounded-none" disabled={!password || pending} onClick={handleDisable}>
            Deaktivieren
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PrivacyBannerSettings() {
  const showBanner = () => {
    showPrivacyToolsBanner();
    toast.success("Privacy-Leiste wird wieder angezeigt");
  };

  return (
    <Card className="md:col-span-2">
      <CardHeader>
        <CardTitle>Privacy-Leiste</CardTitle>
        <CardDescription>Empfohlene Privacy-Tools und der Hinweis zu digitaler Freiheit.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted-foreground">
          Wenn du die Leiste oben weggeklickt hast, kannst du sie hier jederzeit wieder einblenden.
        </p>
        <Button variant="outline" size="sm" className="rounded-none" onClick={showBanner}>
          Wieder einblenden
        </Button>
      </CardContent>
    </Card>
  );
}

export default function AccountPage() {
  const { data: session } = useSession();
  const [usernameOverride, setUsernameOverride] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const username = usernameOverride ?? session?.user?.username ?? "";

  const handleSaveProfile = async () => {
    setSaving(true);
    const { error } = await authClient.updateUser({ username });
    setSaving(false);
    if (error) {
      toast.error(error.message ?? "Speichern fehlgeschlagen");
      return;
    }
    toast.success("Profil gespeichert");
  };

  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader title="Account" description="Profil und Sicherheitseinstellungen" />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Profil</CardTitle>
            <CardDescription>Deine Basisdaten</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>Benutzername</Label>
              <Input value={username} onChange={(e) => setUsernameOverride(e.target.value)} className="rounded-none" />
            </div>
            <div className="space-y-2">
              <Label>E-Mail</Label>
              <Input value={session?.user?.email ?? ""} disabled className="rounded-none" />
            </div>
            <Button className="rounded-none" disabled={saving || !username.trim()} onClick={handleSaveProfile}>
              Speichern
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Zwei-Faktor-Authentifizierung</CardTitle>
            <CardDescription>Schützt dein Konto zusätzlich mit einer App wie Authy oder Google Authenticator</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <Label className="font-normal">2FA aktiviert</Label>
              {session?.user?.twoFactorEnabled ? <DisableTwoFactorDialog /> : <EnableTwoFactorDialog />}
            </div>
          </CardContent>
        </Card>
        <PrivacyBannerSettings />
      </div>
    </div>
  );
}
