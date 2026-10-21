"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { AuthCard } from "@/components/auth-card";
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
      toast.error(error.message ?? "Invalid backup code");
      return;
    }
    router.push("/dashboard");
  }

  return (
    <AuthCard title="Use a backup code" description="Enter one of your saved backup codes">
      <form className="aform" onSubmit={handleSubmit}>
        <div>
          <label className="lbl" htmlFor="backup-code">
            Backup code
          </label>
          <input
            id="backup-code"
            required
            autoComplete="off"
            placeholder="xxxxx-xxxxx"
            className="inp"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <button type="submit" className="btn white lg" disabled={pending}>
          {pending ? "Checking…" : "Use code"}
        </button>
      </form>
    </AuthCard>
  );
}
