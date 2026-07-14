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

export default function RegisterPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const { error } = await authClient.signUp.email({
      email,
      password,
      name: username,
      username,
    } as Parameters<typeof authClient.signUp.email>[0]);
    setPending(false);

    if (error) {
      toast.error(error.message ?? "Registrierung fehlgeschlagen");
      return;
    }
    router.push("/dashboard");
  }

  return (
    <AuthCard
      title="Account erstellen"
      description="Registriere dich, um Lizenzen zu verwalten"
      footer={
        <>
          Bereits registriert?{" "}
          <Link href="/login" className="text-primary hover:underline">
            Anmelden
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Label>Benutzername</Label>
          <Input required className="rounded-none" value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label>E-Mail</Label>
          <Input
            type="email"
            required
            className="rounded-none"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label>Passwort</Label>
          <Input
            type="password"
            required
            className="rounded-none"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <Button type="submit" className="w-full rounded-none" disabled={pending}>
          {pending ? "Wird erstellt…" : "Account erstellen"}
        </Button>
      </form>
    </AuthCard>
  );
}
