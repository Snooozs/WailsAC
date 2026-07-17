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
  const [mode, setMode] = useState<"key" | "email">("key");
  const [accountKey, setAccountKey] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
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
          ? "Too many registrations. Please try again later."
          : "The account could not be created.");
        return;
      }
      setAccountKey(body.key);
    } catch {
      toast.error("The account could not be created.");
    } finally {
      setPending(false);
    }
  }

  async function registerWithEmail(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    const { error } = await authClient.signUp.email({
      email,
      password,
      name: username,
      username,
    } as Parameters<typeof authClient.signUp.email>[0]);
    setPending(false);

    if (error) {
      toast.error(error.message ?? "Registration failed");
      return;
    }
    router.push("/dashboard");
  }

  async function registerWithDiscord() {
    setPending(true);
    const { error } = await authClient.signIn.social({
      provider: "discord",
      callbackURL: `${window.location.origin}/dashboard`,
    });
    if (error) {
      setPending(false);
      toast.error(error.message ?? "Discord registration failed");
    }
  }

  async function copyKey() {
    if (!accountKey) return;
    try {
      await navigator.clipboard.writeText(accountKey);
      toast.success("Account key copied");
    } catch {
      toast.error("Copying failed. Please select the key manually.");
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
        toast.error("The new account could not be signed in.");
        return;
      }
      const { email: internalEmail } = await resolvedResponse.json() as { email: string };
      const { error } = await authClient.signIn.email({ email: internalEmail, password: accountKey });
      if (error) {
        toast.error(error.message ?? "Sign-in failed");
        return;
      }
      router.push("/dashboard");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Create an account"
      description="Register anonymously, by email, or with Discord"
      footer={
        <>
          Already registered?{" "}
          <Link href="/login" className="text-primary hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      {accountKey ? (
        <div className="space-y-4">
          <div className="border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-200">
            This key is shown only once. Your account cannot be recovered without it.
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-account-key">Your Wails account key</Label>
            <Input
              id="new-account-key"
              readOnly
              value={accountKey}
              className="rounded-none font-mono text-sm uppercase"
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
          <Button type="button" variant="outline" className="w-full rounded-none" onClick={copyKey}>
            Copy account key
          </Button>
          <Button type="button" className="w-full rounded-none" disabled={pending} onClick={continueToDashboard}>
            {pending ? "Signing in…" : "I saved the key — continue to dashboard"}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant={mode === "key" ? "default" : "outline"} onClick={() => setMode("key")}>
              Wails-Key
            </Button>
            <Button type="button" variant={mode === "email" ? "default" : "outline"} onClick={() => setMode("email")}>
              E-Mail
            </Button>
          </div>

          {mode === "key" ? (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Wails generates a random account key. No name or email address is required.
              </p>
              <Button type="button" className="w-full rounded-none" disabled={pending} onClick={createAnonymousAccount}>
                {pending ? "Creating account…" : "Generate a Wails key and register"}
              </Button>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={registerWithEmail}>
              <div className="space-y-2">
                <Label htmlFor="register-username">Username</Label>
                <Input
                  id="register-username"
                  required
                  maxLength={32}
                  className="rounded-none"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="register-email">E-Mail</Label>
                <Input
                  id="register-email"
                  type="email"
                  required
                  autoComplete="email"
                  className="rounded-none"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="register-password">Password</Label>
                <Input
                  id="register-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="rounded-none"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              <Button type="submit" className="w-full rounded-none" disabled={pending}>
                {pending ? "Creating account…" : "Register with email"}
              </Button>
            </form>
          )}

          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <div className="h-px flex-1 bg-border" />
            or
            <div className="h-px flex-1 bg-border" />
          </div>
          <Button
            type="button"
            variant="outline"
            className="w-full rounded-none"
            disabled={pending}
            onClick={registerWithDiscord}
          >
            Register with Discord
          </Button>
        </div>
      )}
    </AuthCard>
  );
}
