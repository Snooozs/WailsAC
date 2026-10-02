"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export default function LoginPage() {
  const [pending, setPending] = useState(false);

  async function handleDiscordSignIn() {
    if (pending) return;
    setPending(true);
    try {
      const { error } = await authClient.signIn.social({
        provider: "discord",
        callbackURL: `${window.location.origin}/dashboard`,
      });
      if (error) {
        setPending(false);
        toast.error(error.message ?? "Discord sign-in failed");
      }
    } catch {
      setPending(false);
      toast.error("Discord sign-in failed");
    }
  }

  return (
    <AuthCard
      title="Welcome back"
      description="Sign in with your Discord account."
      footer={
        <>
          Do not have an account yet?{" "}
          <Link href="/register" className="text-primary hover:underline">
            Register with Discord
          </Link>
        </>
      }
    >
      <Button
        type="button"
        className="h-12 w-full rounded-none font-display text-lg uppercase tracking-wide"
        disabled={pending}
        onClick={handleDiscordSignIn}
      >
        {pending ? "Redirecting…" : "Sign in with Discord"}
      </Button>
    </AuthCard>
  );
}
