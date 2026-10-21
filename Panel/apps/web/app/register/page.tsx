"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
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
          <Link href="/login">Sign in with Discord</Link>
        </>
      }
    >
      <button type="button" className="btn white lg" disabled={pending} onClick={registerWithDiscord}>
        {pending ? "Redirecting…" : "Register with Discord"}
      </button>
    </AuthCard>
  );
}
