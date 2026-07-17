"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

export default function RegisterPage() {
  const router = useRouter();
  const [accountKey, setAccountKey] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function createAnonymousAccount() {
    setPending(true);
    try {
      const response = await fetch(`${apiUrl}/api/auth/account-key/register`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = await response.json() as { key?: string };
      if (!response.ok || !body.key) {
        toast.error(response.status === 429
          ? "Zu viele Registrierungen. Bitte versuche es später erneut."
          : "Account konnte nicht erstellt werden.");
        return;
      }
      setAccountKey(body.key);
    } catch {
      toast.error("Account konnte nicht erstellt werden.");
    } finally {
      setPending(false);
    }
  }

  async function copyKey() {
    if (!accountKey) return;
    try {
      await navigator.clipboard.writeText(accountKey);
      toast.success("Account-Key kopiert");
    } catch {
      toast.error("Kopieren fehlgeschlagen. Bitte markiere den Key manuell.");
    }
  }

  async function continueToDashboard() {
    if (!accountKey) return;
    setPending(true);
    try {
      const resolvedResponse = await fetch(`${apiUrl}/api/auth/account-key/resolve`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: accountKey }),
      });
      if (!resolvedResponse.ok) {
        toast.error("Der neue Account konnte nicht angemeldet werden.");
        return;
      }
      const { email } = await resolvedResponse.json() as { email: string };
      const { error } = await authClient.signIn.email({ email, password: accountKey });
      if (error) {
        toast.error(error.message ?? "Anmeldung fehlgeschlagen");
        return;
      }
      router.push("/dashboard");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Anonymen Account erstellen"
      description="Keine E-Mail, kein Name und kein Passwort erforderlich"
      footer={
        <>
          Bereits registriert?{" "}
          <Link href="/login" className="text-primary hover:underline">
            Anmelden
          </Link>
        </>
      }
    >
      {accountKey ? (
        <div className="space-y-4">
          <div className="border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-200">
            Dieser Key wird nur einmal angezeigt. Ohne ihn kann dein Account nicht wiederhergestellt werden.
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-account-key">Dein Wails Account-Key</Label>
            <Input
              id="new-account-key"
              readOnly
              value={accountKey}
              className="rounded-none font-mono text-sm uppercase"
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
          <Button type="button" variant="outline" className="w-full rounded-none" onClick={copyKey}>
            Account-Key kopieren
          </Button>
          <Button type="button" className="w-full rounded-none" disabled={pending} onClick={continueToDashboard}>
            {pending ? "Wird angemeldet…" : "Key gespeichert – zum Dashboard"}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Wails erzeugt einen zufälligen Account-Key. Er ist deine einzige Anmeldung und wird nur gehasht gespeichert.
          </p>
          <Button type="button" className="w-full rounded-none" disabled={pending} onClick={createAnonymousAccount}>
            {pending ? "Account wird erstellt…" : "Wails-Key erzeugen und registrieren"}
          </Button>
        </div>
      )}
    </AuthCard>
  );
}
