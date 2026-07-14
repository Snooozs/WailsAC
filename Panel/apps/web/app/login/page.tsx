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

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const { data, error } = await authClient.signIn.email({ email, password });
    setPending(false);

    if (error) {
      toast.error(error.message ?? "Anmeldung fehlgeschlagen");
      return;
    }
    if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) {
      router.push("/login/2fa");
      return;
    }
    router.push("/dashboard");
  }

  return (
    <AuthCard
      title="Anmelden"
      description="Melde dich bei deinem Wails-Account an"
      footer={
        <>
          Noch keinen Account?{" "}
          <Link href="/register" className="text-primary hover:underline">
            Registrieren
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Label htmlFor="email">E-Mail</Label>
          <Input
            id="email"
            type="email"
            required
            className="rounded-none"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Passwort</Label>
          <Input
            id="password"
            type="password"
            required
            className="rounded-none"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button type="submit" className="w-full rounded-none" disabled={pending}>
          {pending ? "Wird geprüft…" : "Anmelden"}
        </Button>
      </form>
    </AuthCard>
  );
}
