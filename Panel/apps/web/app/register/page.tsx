"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export default function RegisterPage() {
  const [pending, setPending] = useState(false);

  async function registerWithDiscord() {
    if (pending) return;
    setPending(true);
    try {
      const { error } = await authClient.signIn.social({
        provider: "discord",
        callbackURL: `${window.location.origin}/dashboard`,
      });
      if (error) {
        setPending(false);
        toast.error(error.message ?? "Discord registration failed");
      }
    } catch {
      setPending(false);
      toast.error("Discord registration failed");
    }
  }

  return (
    <AuthCard
      title="Join Wails"
      description="One click with Discord. That's it."
      footer={
        <>
          Already registered?{" "}
          <Link href="/login" className="text-primary hover:underline">
            Sign in with Discord
          </Link>
        </>
      }
    >
      <Button
        type="button"
        className="h-12 w-full rounded-none font-display text-lg uppercase tracking-wide"
        disabled={pending}
        onClick={registerWithDiscord}
      >
        {pending ? "Redirecting…" : "Register with Discord"}
      </Button>
    </AuthCard>
  );
}
