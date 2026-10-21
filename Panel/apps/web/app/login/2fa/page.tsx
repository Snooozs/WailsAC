"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { authClient } from "@/lib/auth-client";

export default function TwoFactorPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const { error } = await authClient.twoFactor.verifyTotp({ code, trustDevice: false });
    setPending(false);
    if (error) {
      toast.error(error.message ?? "Invalid two-factor code");
      return;
    }
    router.push("/dashboard");
  }

  return (
    <AuthCard
      title="Two-factor code"
      description="Enter the 6-digit code from your authenticator app"
      footer={
        <Link href="/login/recovery">Lost access to your authenticator app?</Link>
      }
    >
      <form className="aform otp-form" onSubmit={handleSubmit}>
        <InputOTP maxLength={6} value={code} onChange={setCode}>
          <InputOTPGroup>
            {Array.from({ length: 6 }).map((_, i) => (
              <InputOTPSlot key={i} index={i} className="otp-slot" />
            ))}
          </InputOTPGroup>
        </InputOTP>
        <button type="submit" className="btn white lg" disabled={code.length !== 6 || pending}>
          {pending ? "Checking…" : "Confirm"}
        </button>
      </form>
    </AuthCard>
  );
}
