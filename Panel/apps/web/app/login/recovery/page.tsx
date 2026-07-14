"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function RecoveryPage() {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setTimeout(() => router.push("/dashboard"), 500);
  }

  return (
    <AuthCard title="Backup-Code einlösen" description="Gib einen deiner gespeicherten Backup-Codes ein">
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Label>Backup-Code</Label>
          <Input required placeholder="xxxx-xxxx-xxxx" className="rounded-none font-mono" />
        </div>
        <Button type="submit" className="w-full rounded-none" disabled={pending}>
          {pending ? "Wird geprüft…" : "Einlösen"}
        </Button>
      </form>
    </AuthCard>
  );
}
