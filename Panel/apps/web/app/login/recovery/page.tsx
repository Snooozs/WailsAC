"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";

export default function RecoveryPage() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const { error } = await authClient.twoFactor.verifyBackupCode({ code, trustDevice: false });
    setPending(false);
    if (error) {
      toast.error(error.message ?? "Ungültiger Backup-Code");
      return;
    }
    router.push("/dashboard");
  }

  return (
    <AuthCard title="Backup-Code einlösen" description="Gib einen deiner gespeicherten Backup-Codes ein">
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Label>Backup-Code</Label>
          <Input
            required
            placeholder="xxxxx-xxxxx"
            className="rounded-none font-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <Button type="submit" className="w-full rounded-none" disabled={pending}>
          {pending ? "Wird geprüft…" : "Einlösen"}
        </Button>
      </form>
    </AuthCard>
  );
}
