import { KeyRound } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

export default function ApiKeysPage() {
  return (
    <div className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader
        title="API-Keys"
        description="Secure access to the Wails API for your own integrations"
      />

      <Card className="min-h-80">
        <CardContent className="flex min-h-80 flex-col items-center justify-center gap-4 text-center">
          <div className="flex size-16 items-center justify-center border bg-muted/40">
            <KeyRound className="size-7 text-muted-foreground" />
          </div>
          <Badge variant="outline" className="rounded-none uppercase tracking-widest">
            Coming soon
          </Badge>
          <div className="max-w-lg space-y-2">
            <h2 className="text-xl font-semibold">API access is in development</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              API keys are temporarily unavailable while we finish the public API and its
              security controls. This page will become the central place to create and manage
              integration credentials.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
