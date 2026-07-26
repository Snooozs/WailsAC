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
  const [mode, setMode] = useState<"key" | "email">("key");
  const [accountKey, setAccountKey] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [socialPending, setSocialPending] = useState(false);

  async function handleDiscordSignIn() {
    if (socialPending) return;
    setSocialPending(true);
    try {
      const { error } = await authClient.signIn.social({
        provider: "discord",
        callbackURL: `${window.location.origin}/dashboard`,
      });
      if (error) {
        setSocialPending(false);
        toast.error(error.message ?? "Discord sign-in failed");
      }
    } catch {
      setSocialPending(false);
      toast.error("Discord sign-in failed");
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    let loginEmail = email;
    let loginPassword = password;

    if (mode === "key") {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
      const response = await fetch(`${apiUrl}/api/auth/legacy-key/resolve`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: accountKey }),
      });
      if (!response.ok) {
        setPending(false);
        toast.error(response.status === 429 ? "Too many attempts. Please wait a moment." : "Invalid account key");
        return;
      }
      const resolved = await response.json() as { email: string };
      loginEmail = resolved.email;
      loginPassword = accountKey.toUpperCase();
    }

    const { data, error } = await authClient.signIn.email({ email: loginEmail, password: loginPassword });
    setPending(false);

    if (error) {
      toast.error(error.message ?? "Sign-in failed");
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
      title="Sign in"
      description="Sign in to your Wails account"
      footer={
        <>
          Do not have an account yet?{" "}
          <Link href="/register" className="text-primary hover:underline">
            Register
          </Link>
        </>
      }
    >
      <div className="mb-4 grid grid-cols-2 gap-2">
        <Button type="button" variant={mode === "key" ? "default" : "outline"} onClick={() => setMode("key")}>
          Account-Key
        </Button>
        <Button type="button" variant={mode === "email" ? "default" : "outline"} onClick={() => setMode("email")}>
          E-Mail
        </Button>
      </div>
      <form className="space-y-4" onSubmit={handleSubmit}>
        {mode === "key" ? (
          <div className="space-y-2">
            <Label htmlFor="account-key">Wails Account-Key</Label>
            <Input
              id="account-key"
              required
              autoComplete="current-password"
              className="rounded-none font-mono uppercase"
              placeholder="WAILS-XXXX-XXXX-XXXX-XXXX"
              value={accountKey}
              onChange={(e) => setAccountKey(e.target.value)}
            />
          </div>
        ) : (
          <>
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
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                required
                className="rounded-none"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </>
        )}
        <Button type="submit" className="w-full rounded-none" disabled={pending || socialPending}>
          {pending ? "Checking…" : "Sign in"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full rounded-none"
          disabled={pending || socialPending}
          onClick={handleDiscordSignIn}
        >
          {socialPending ? "Redirecting…" : "Sign in with Discord"}
        </Button>
      </form>
    </AuthCard>
  );
}
