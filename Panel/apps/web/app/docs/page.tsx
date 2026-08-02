import {
  BookOpen,
  Check,
  Download,
  FileCode2,
  KeyRound,
  ListChecks,
  RefreshCw,
  Settings,
  ShieldCheck,
  Terminal,
  TriangleAlert,
  Wrench,
  Zap,
} from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const DOCS_NAV = [
  { id: "quick-start", label: "Quick start" },
  { id: "server-cfg", label: "server.cfg" },
  { id: "installer", label: "Shared installer" },
  { id: "commands", label: "Console commands" },
  { id: "permissions", label: "ACE permissions" },
  { id: "configuration", label: "Configuration" },
  { id: "integrations", label: "Script integrations" },
  { id: "releases", label: "Releases & updates" },
  { id: "troubleshooting", label: "Troubleshooting" },
  { id: "security-boundary", label: "Protection boundary" },
] as const;

const COMMANDS = [
  ["wails", "Shows the same output as wails help."],
  ["wails help", "Shows every command and the running resource version."],
  ["wails version", "Prints the running resource version."],
  ["wails ban <serverId> [reason]", "Manually bans a connected player and returns the Ban ID."],
  ["wails unban <banId>", "Removes a ban by its Ban ID and refreshes the local ban cache."],
  ["wails install", "Runs the shared integration installer or updater immediately."],
  ["wails uninstall", "Removes managed integration entries for one server boot."],
] as const;

const ACTION_GRANTS = [
  "movement",
  "appearance",
  "protection",
  "vehicle",
  "entity",
  "resource",
  "weapon",
  "camera",
  "stamina",
  "ui",
  "voice",
] as const;

function CodeBlock({ label, children }: { label?: string; children: string }) {
  return (
    <div className="overflow-hidden border bg-black">
      {label && (
        <div className="border-b border-zinc-800 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-zinc-500">
          {label}
        </div>
      )}
      <pre className="overflow-x-auto p-4 text-xs leading-6 text-zinc-300">
        <code>{children}</code>
      </pre>
    </div>
  );
}

function DocsSection({
  id,
  kicker,
  title,
  description,
  children,
}: {
  id: string;
  kicker: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-36 border-t pt-10 first:border-t-0 first:pt-0">
      <p className="font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-primary">{kicker}</p>
      <h2 className="mt-2 text-2xl font-black tracking-tight md:text-3xl">{title}</h2>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-muted-foreground">{description}</p>
      <div className="mt-6">{children}</div>
    </section>
  );
}

function Note({
  title,
  children,
  warning = false,
}: {
  title: string;
  children: React.ReactNode;
  warning?: boolean;
}) {
  const Icon = warning ? TriangleAlert : ShieldCheck;
  return (
    <div className={warning ? "border border-amber-500/30 bg-amber-500/5 p-4" : "border border-primary/30 bg-primary/5 p-4"}>
      <div className="flex gap-3">
        <Icon className={warning ? "mt-0.5 size-4 shrink-0 text-amber-400" : "mt-0.5 size-4 shrink-0 text-primary"} />
        <div>
          <p className="text-sm font-semibold">{title}</p>
          <div className="mt-1 text-sm leading-6 text-muted-foreground">{children}</div>
        </div>
      </div>
    </div>
  );
}

export default function DocsPage() {
  return (
    <div className="min-h-screen">
      <PublicNav />

      <main>
        <section className="border-b bg-[radial-gradient(circle_at_top_right,oklch(0.25_0.09_25/0.28),transparent_38%)]">
          <div className="mx-auto max-w-7xl px-4 py-16 md:px-6 md:py-20">
            <div className="flex max-w-3xl items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
              <BookOpen className="size-4 text-primary" /> Wails documentation
            </div>
            <h1 className="mt-4 max-w-4xl text-4xl font-black tracking-tight md:text-6xl">
              From download to a protected FiveM server.
            </h1>
            <p className="mt-5 max-w-2xl text-sm leading-7 text-muted-foreground md:text-base">
              The operational reference for installing Wails, running the shared integration,
              assigning ACE permissions, managing bans and publishing safe updates.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button className="rounded-none" nativeButton={false} render={<Link href="#quick-start" />}>
                Start installation <Zap className="size-4" />
              </Button>
              <Button variant="outline" className="rounded-none" nativeButton={false} render={<Link href="#commands" />}>
                Command reference <Terminal className="size-4" />
              </Button>
              <Button variant="ghost" className="rounded-none" nativeButton={false} render={<Link href="/dashboard/download" />}>
                Open downloads <Download className="size-4" />
              </Button>
            </div>
          </div>
        </section>

        <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 md:px-6 lg:grid-cols-[230px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-28 lg:h-fit">
            <div className="border bg-card p-3">
              <p className="px-2 pb-2 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">
                On this page
              </p>
              <nav aria-label="Documentation sections" className="grid grid-cols-2 gap-1 text-xs sm:grid-cols-3 lg:grid-cols-1">
                {DOCS_NAV.map((item) => (
                  <Link
                    key={item.id}
                    href={`#${item.id}`}
                    className="border-l-2 border-transparent px-2 py-2 text-muted-foreground transition-colors hover:border-primary hover:bg-primary/5 hover:text-foreground"
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            </div>
          </aside>

          <article className="min-w-0 space-y-14">
            <DocsSection
              id="quick-start"
              kicker="01 · Installation"
              title="Quick start"
              description="Wails selects your license by its public IP and proves the exact installation with a local Ed25519 identity. There is no license key, ingress URL or permanent shared secret to paste into server.cfg."
            >
              <div className="grid gap-4 md:grid-cols-2">
                {[
                  ["1", "Redeem and bind", "Redeem your license in the Panel, open Server Details and set the exact public IP used by FXServer."],
                  ["2", "Download", "Download the latest release and extract it once as resources/Wails. Avoid a nested Wails/Wails folder."],
                  ["3", "Configure", "Add the two mandatory capability lines before ensure Wails in server.cfg."],
                  ["4", "Open enrollment", "In Server Details, allow the first installation for five minutes. For an existing server, use Rotate only when replacing its installation identity."],
                  ["5", "Restart", "Start or fully restart FXServer before the five-minute window expires. Wails creates and enrolls its local key automatically. An older v3 installation may use this same window only to download a strictly newer signed release; normal control-plane access stays blocked until v4 enrollment succeeds."],
                ].map(([step, title, body]) => (
                  <Card key={step}>
                    <CardHeader className="flex-row items-center gap-3">
                      <span className="flex size-8 shrink-0 items-center justify-center border border-primary/40 bg-primary/10 font-mono text-xs font-bold text-primary">
                        {step}
                      </span>
                      <CardTitle className="text-base">{title}</CardTitle>
                    </CardHeader>
                    <CardContent className="text-sm leading-6 text-muted-foreground">{body}</CardContent>
                  </Card>
                ))}
              </div>
              <div className="mt-4">
                <Note title="Resource name matters">
                  Keep the folder name exactly <code className="font-mono text-foreground">Wails</code>. The managed shared integration references that resource name directly.
                </Note>
              </div>
              <div className="mt-4">
                <Note title="Installation identity">
                  The private installation key remains in FXServer&apos;s resource KVP storage and is never shown in the Panel or sent as a secret. Authentication signs a one-time challenge; the resulting WebSocket token is short-lived and single-use. If the KVP is lost, open an explicit five-minute rotation window in Server Details before starting Wails again.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="server-cfg"
              kicker="02 · Required capabilities"
              title="server.cfg"
              description="Both lines must be loaded before Wails starts. The first permits Wails to run its protected server command flow; the second permits the isolated installer worker."
            >
              <CodeBlock label="server.cfg">{`add_ace resource.Wails command allow
add_unsafe_child_process_permission "Wails"

ensure Wails`}</CodeBlock>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <Note title="No per-resource installer ACE">
                  Resources instrumented by the managed installer do not need their own ACE entry. The installed hook accepts only Wails&apos; fixed native allowlist and fixed short authorization window.
                </Note>
                <Note title="Restart after permission changes" warning>
                  When either required line was missing, update server.cfg and restart the complete FXServer process. Do not rely on only <code className="font-mono text-foreground">restart Wails</code>.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="installer"
              kicker="03 · Automatic integration"
              title="Shared installer"
              description="The installer observes trusted script actions such as vehicle repair, entity creation or scripted teleports so normal resources do not look like cheats. It never gives a resource a permanent player bypass."
            >
              <div className="grid gap-4 md:grid-cols-3">
                {[
                  [FileCode2, "Automatic", "After a successful authenticated boot, Wails scans eligible resources and adds managed shared.lua/shared.js manifest entries."],
                  [ShieldCheck, "Bounded", "Hooks authorize only recognized actions or the exact next server event. Action grants last at most five seconds and are consumed once."],
                  [RefreshCw, "Idempotent", "Running the installer again updates existing managed blocks instead of duplicating them."],
                ].map(([Icon, title, body]) => {
                  const ItemIcon = Icon as typeof FileCode2;
                  return (
                    <Card key={title as string}>
                      <CardHeader>
                        <ItemIcon className="size-5 text-primary" />
                        <CardTitle className="text-base">{title as string}</CardTitle>
                      </CardHeader>
                      <CardContent className="text-sm leading-6 text-muted-foreground">{body as string}</CardContent>
                    </Card>
                  );
                })}
              </div>

              <div className="mt-5 space-y-4 text-sm leading-6 text-muted-foreground">
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="border p-4">
                    <p className="font-semibold text-foreground">Skipped resources</p>
                    <p className="mt-1">Panel <code className="font-mono text-foreground">IgnoredScripts</code>, resources marked <code className="font-mono text-foreground">wails_ignore</code>, protected escrow resources and Wails itself are not modified.</p>
                  </div>
                  <div className="border p-4">
                    <p className="font-semibold text-foreground">Safe writes</p>
                    <p className="mt-1">Manifest changes are written atomically. One manifest error prevents the automatic restart and is printed for the operator.</p>
                  </div>
                </div>
                <Note title="What happens after changes" warning>
                  If manifests changed without errors and the txAdmin monitor resource is running, Wails announces a five-second countdown and exits so the monitor can restart FXServer. Without the monitor, restart FXServer manually.
                </Note>
                <Note title="One-time uninstall">
                  <code className="font-mono text-foreground">wails uninstall</code> removes only Wails-managed manifest entries. The next boot skips automatic installation once; the following boot resumes normal automatic installation.
                </Note>
                <Note title="Protected network-event handlers">
                  Managed Lua <code className="font-mono text-foreground">RegisterNetEvent</code>/<code className="font-mono text-foreground">AddEventHandler</code> and JavaScript <code className="font-mono text-foreground">onNet</code> callbacks are protected in both directions. Client→server calls require a short-lived Wails session intent before the server resource callback runs. Server→client callbacks accept Cfx&apos;s authoritative network source. Existing resources may still reuse events locally: managed <code className="font-mono text-foreground">TriggerEvent</code>/<code className="font-mono text-foreground">emit</code> calls receive a private synchronous dispatch lease. The public <code className="font-mono text-foreground">TriggerEventInternal</code>, <code className="font-mono text-foreground">TriggerServerEventInternal</code> and latent Internal bridges require that same lease, so direct executor calls are dropped. Purely local handlers and local server events with <code className="font-mono text-foreground">source = 0</code> remain unchanged. This gate is permanent and ignores <code className="font-mono text-foreground">Wails.Bypass</code>.
                </Note>
                <Note title="Coverage fingerprint and rollout review" warning>
                  Every installer pass records source hashes plus literal event and framework-callback callsites. Ignored, escrowed, failed, dynamic or truncated paths appear on the Configuration page. A changed risky fingerprint must be reviewed and acknowledged before a policy snapshot can be saved. Callsite identity is defense in depth; economy, inventory, job, admin, ownership and target decisions still require server-authoritative validation inside the destination resource.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="commands"
              kicker="04 · Operations"
              title="Live console commands"
              description="These commands are intended for the FXServer live console. Player chat and client scripts cannot use them."
            >
              <div className="divide-y border">
                {COMMANDS.map(([command, description]) => (
                  <div key={command} className="grid gap-2 p-4 md:grid-cols-[minmax(240px,0.8fr)_1.2fr] md:items-center">
                    <code className="font-mono text-xs text-foreground">{command}</code>
                    <p className="text-sm leading-6 text-muted-foreground">{description}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-xs leading-5 text-muted-foreground">
                The legacy console alias <code className="font-mono text-foreground">wailsban &lt;serverId&gt; [reason]</code> remains available for existing operational scripts.
              </p>
            </DocsSection>

            <DocsSection
              id="permissions"
              kicker="05 · Authorization"
              title="ACE permissions"
              description="Runtime player exemptions are controlled only by FXServer ACE. License ownership and Panel administrator roles never create an anticheat bypass."
            >
              <div className="space-y-5">
                <Card>
                  <CardHeader>
                    <KeyRound className="size-5 text-primary" />
                    <CardTitle>Wails.Bypass</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4 text-sm leading-6 text-muted-foreground">
                    <p>
                      Grants a full exemption from configurable gameplay detections such as NoClip, movement checks and server-side gameplay-event enforcement. It is evaluated live on the server.
                    </p>
                    <CodeBlock label="Direct identifier">{`add_ace identifier.license:YOUR_LICENSE_IDENTIFIER Wails.Bypass allow`}</CodeBlock>
                    <CodeBlock label="Recommended group">{`add_ace group.wails_bypass Wails.Bypass allow
add_principal identifier.license:YOUR_LICENSE_IDENTIFIER group.wails_bypass`}</CodeBlock>
                    <p>
                      It does <strong className="text-foreground">not</strong> bypass heartbeat/liveness, Anti-Tamper, Anti-Vanity, Anti-Bypass, transport/auth/replay checks, policy or artifact integrity, the protection gate, manual bans or authorized bans from another server resource.
                    </p>
                  </CardContent>
                </Card>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold text-foreground">Wails.MenuPerms</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Reserved for a future ingame admin menu. It currently has no runtime check and grants nothing.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold text-foreground">Panel roles</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Owner, platform admin, invited member and the Panel&apos;s ALL permission control dashboard access only. None maps to Wails.Bypass.
                    </p>
                  </div>
                </div>
              </div>
            </DocsSection>

            <DocsSection
              id="configuration"
              kicker="06 · Policy"
              title="Configuration rules"
              description="Every gameplay detection is controlled by its own switch. Wails validates the complete configuration before distributing one consistent policy snapshot to the resource."
            >
              <div className="grid gap-4 md:grid-cols-2">
                {[
                  [Settings, "Independent switches", "There is no legacy master switch. Enabling or disabling one detection does not silently change unrelated detections."],
                  [ListChecks, "Lists must be real", "An enabled blacklist or whitelist must contain at least one valid entry. Empty placeholders are rejected."],
                  [ShieldCheck, "Core protection is fixed", "Heartbeat, transport, anti-tamper, anti-bypass and integrity controls are not customer configuration and have no Panel switch."],
                  [Check, "Safe publication", "Values, limits and lists are validated before save and again when the resource accepts a new policy revision."],
                ].map(([Icon, title, body]) => {
                  const ItemIcon = Icon as typeof Settings;
                  return (
                    <div key={title as string} className="flex gap-3 border p-4">
                      <ItemIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                      <div>
                        <p className="text-sm font-semibold">{title as string}</p>
                        <p className="mt-1 text-sm leading-6 text-muted-foreground">{body as string}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </DocsSection>

            <DocsSection
              id="integrations"
              kicker="07 · Trusted scripts"
              title="Server-resource integrations"
              description="The automatic installer covers supported native calls. Use the explicit server export only for a trusted scripted action that needs a custom authorization window."
            >
              <div className="space-y-5">
                <CodeBlock label="server.cfg">{`add_ace resource.my_resource wails.integration.grace allow`}</CodeBlock>
                <CodeBlock label="server-side Lua">{`-- Call immediately before the trusted scripted action.
local ok, errorCode = exports.Wails:GrantPlayerAction(source, 'movement', 3000)
if not ok then
    print(('Wails action grant failed: %s'):format(errorCode))
end`}</CodeBlock>
                <div>
                  <p className="mb-2 text-sm font-semibold">Available action categories</p>
                  <div className="flex flex-wrap gap-2">
                    {ACTION_GRANTS.map((action) => (
                      <code key={action} className="border bg-muted/30 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                        {action}
                      </code>
                    ))}
                  </div>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    The target must be connected, the call must come from the ACE-authorized server resource and the duration must be between 0 and 5,000 ms. There is no client request event.
                  </p>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold">wails.integration.ban</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Authorizes <code className="font-mono text-foreground">exports.Wails:BanPlayer(serverId, reason)</code>. The normal evidence, Ban ID and durable ban pipeline remain centralized.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold">wails.integration.log</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Authorizes <code className="font-mono text-foreground">exports.Wails:WailsLog(...)</code> for bounded server-resource logs.
                    </p>
                  </div>
                </div>
              </div>
            </DocsSection>

            <DocsSection
              id="releases"
              kicker="08 · Platform administration"
              title="Releases and updates"
              description="Customer servers download signed releases from the Panel and can install later signed updates automatically. Release publication itself is restricted to platform administrators."
            >
              <div className="space-y-4">
                <div className="grid gap-4 md:grid-cols-3">
                  {[
                    ["First release", "Upload the complete deployment-ready Wails folder."],
                    ["Later release", "Create a draft or push only changed files as a hotfix."],
                    ["Published release", "Immutable after signing; publish another version instead of editing it in place."],
                  ].map(([title, body]) => (
                    <div key={title} className="border p-4">
                      <p className="text-sm font-semibold">{title}</p>
                      <p className="mt-2 text-sm leading-6 text-muted-foreground">{body}</p>
                    </div>
                  ))}
                </div>
                <Note title="Lua obfuscation is mandatory" warning>
                  Every <code className="font-mono text-foreground">.lua</code> file must be genuinely Luraph-obfuscated before publication. Only the root <code className="font-mono text-foreground">fxmanifest.lua</code> may remain readable. Both browser and backend block invalid uploads.
                </Note>
                <p className="text-sm leading-6 text-muted-foreground">
                  Production resource JavaScript must also come from the production build. A readable development build is for local testing only and must not be published as a finished release.
                </p>
              </div>
            </DocsSection>

            <DocsSection
              id="troubleshooting"
              kicker="09 · Recovery"
              title="Troubleshooting"
              description="Start with the first Wails message in the FXServer console. Later reconnect or rate-limit messages are often consequences of the original startup problem."
            >
              <div className="divide-y border">
                {[
                  ["No license for this IP", "Set the caller IP printed by Wails on the correct license in Server Details. The first request never auto-binds a license."],
                  ["Installation enrollment required", "Open the five-minute first-installation window in Server Details, then start Wails before it expires."],
                  ["Installation identity mismatch", "Do not keep restarting. Verify that this is the intended FXServer. If its previous KVP identity was legitimately lost, open the five-minute Rotate window and start it once."],
                  ["Protocol or policy upgrade required", "Install the latest signed Wails resource. For a v3 migration, first open the initial five-minute enrollment window; that old resource then receives only the newer signed update and cannot use normal control-plane operations."],
                  ["License server unavailable", "Verify outbound HTTPS/WebSocket connectivity and wait for recovery. Do not repeatedly restart Wails, because repeated authentication attempts can reach the rate limit."],
                  ["Required permission missing", "Place both required lines before ensure Wails and perform a full FXServer restart."],
                  ["Installer changed manifests", "Let the txAdmin monitor restart FXServer, or restart it manually when Wails says no monitor is available."],
                  ["Installer reports manifest errors", "Fix the first listed resource or add it to IgnoredScripts when it must not be instrumented, then run wails install again."],
                  ["Blacklist or whitelist cannot be saved", "Add at least one valid entry or disable that individual detection. Empty lists are intentionally rejected."],
                ].map(([title, body]) => (
                  <div key={title} className="grid gap-2 p-4 md:grid-cols-[220px_1fr]">
                    <p className="text-sm font-semibold">{title}</p>
                    <p className="text-sm leading-6 text-muted-foreground">{body}</p>
                  </div>
                ))}
              </div>
            </DocsSection>

            <DocsSection
              id="security-boundary"
              kicker="10 · Always on"
              title="What cannot be bypassed"
              description="Wails separates gameplay policy from the mechanisms that keep the anticheat itself trustworthy."
            >
              <div className="border border-primary/30 bg-primary/5 p-5">
                <div className="flex gap-3">
                  <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
                  <div>
                    <p className="font-semibold">Internal protection stays active for everyone.</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Heartbeat and liveness, anti-tamper, anti-bypass, Anti-Vanity, secure transport, authentication, replay protection, policy and artifact integrity, the protection gate and ban-pipeline hardening have no customer switch and ignore Wails.Bypass.
                    </p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Product decision: Wails currently remains pure Lua/JavaScript. It can harden the resource VM and correlate independent OneSync state, but it cannot prove that the GTA process, native dispatcher, injected DLLs or the operating-system kernel are clean. Native-invariant findings start as bounded telemetry, and heartbeat is a liveness/correlation signal rather than process attestation.
                    </p>
                  </div>
                </div>
              </div>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t pt-5">
                <div>
                  <p className="text-sm font-semibold">Need help with a server-specific error?</p>
                  <p className="mt-1 text-xs text-muted-foreground">Open a support ticket and include the first relevant FXServer log lines.</p>
                </div>
                <Button variant="outline" className="rounded-none" nativeButton={false} render={<Link href="/dashboard/tickets" />}>
                  Open support <Wrench className="size-4" />
                </Button>
              </div>
            </DocsSection>
          </article>
        </div>
      </main>
    </div>
  );
}
