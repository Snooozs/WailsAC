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
      title="Create an account"
      description="Create your Wails account with Discord"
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
        className="w-full rounded-none"
        disabled={pending}
        onClick={registerWithDiscord}
      >
        {pending ? "Redirecting…" : "Register with Discord"}
      </Button>
    </AuthCard>
  );
}
