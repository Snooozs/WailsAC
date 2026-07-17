"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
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
      toast.error(error.message ?? "Ungültiger Zwei-Faktor-Code");
      return;
    }
    router.push("/dashboard");
  }

  return (
    <AuthCard
      title="Zwei-Faktor-Code"
      description="Gib den 6-stelligen Code aus deiner Authenticator-App ein"
      footer={
        <Link href="/login/recovery" className="text-primary hover:underline">
          Kein Zugriff auf deine Authenticator-App?
        </Link>
      }
    >
      <form className="flex flex-col items-center gap-4" onSubmit={handleSubmit}>
        <InputOTP maxLength={6} value={code} onChange={setCode}>
          <InputOTPGroup>
            {Array.from({ length: 6 }).map((_, i) => (
              <InputOTPSlot key={i} index={i} />
            ))}
          </InputOTPGroup>
        </InputOTP>
        <Button type="submit" className="w-full rounded-none" disabled={code.length !== 6 || pending}>
          {pending ? "Wird geprüft…" : "Bestätigen"}
        </Button>
      </form>
    </AuthCard>
  );
}
