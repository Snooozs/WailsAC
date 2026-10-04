import {
  BookOpen,
  Check,
  Download,
  FileCode2,
  ListChecks,
  RefreshCw,
  Settings,
  ShieldCheck,
  ShieldOff,
  Terminal,
  TriangleAlert,
  Wrench,
  Zap,
} from "lucide-react";
import Link from "next/link";

import { PublicNav } from "@/components/public-nav";
import { SiteFooter } from "@/components/site-footer";
import { SitePageHeader } from "@/components/site-page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DISCORD_URL } from "@/lib/site-links";

const DOCS_NAV = [
  { id: "quick-start", label: "Quick start" },
  { id: "server-cfg", label: "server.cfg" },
  { id: "installer", label: "Shared integration" },
  { id: "commands", label: "Console commands" },
  { id: "bypass", label: "Detection bypass" },
  { id: "configuration", label: "Configuration" },
  { id: "integrations", label: "Script integrations" },
  { id: "troubleshooting", label: "Troubleshooting" },
] as const;

const COMMANDS = [
  ["wails help", "Every command, plus the running resource version. Bare `wails` prints the same."],
  ["wails version", "The running resource version."],
  ["wails ban <serverId> [reason]", "Bans a connected player and returns the Ban ID."],
  ["wails unban <banId>", "Lifts a ban and refreshes the local ban cache immediately."],
  ["wails bypass", "Who is currently exempt from what, with each player's identifiers."],
  ["wails install", "Runs the shared integration installer or updater now."],
  ["wails uninstall", "Removes managed manifest entries for one server boot."],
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
    <div className="overflow-hidden border border-zinc-800 bg-black">
      {label && (
        <div className="border-b border-zinc-800 px-4 py-2.5 font-mono text-xs font-bold text-zinc-300">
          {label}
        </div>
      )}
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-7 text-zinc-200">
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
    <section id={id} className="scroll-mt-24 border-t border-zinc-800 pt-12 first:border-t-0 first:pt-0">
      <p className="font-mono text-xs font-bold lowercase tracking-[0.12em] text-primary">{"// "}{kicker}</p>
      <h2 className="mt-3 font-display text-4xl uppercase leading-none md:text-5xl">{title}</h2>
      <p className="mt-4 max-w-3xl text-[15px] leading-7 text-zinc-400">{description}</p>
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
    <div className="min-h-screen bg-black text-white">
      <PublicNav />

      <main>
        <SitePageHeader
          kicker="docs"
          title="From download to"
          accent="protected."
          description="How to install Wails, let it instrument your other resources, exempt the people who need it, and ship updates safely."
        >
          <Button
            className="h-[50px] rounded-none px-6 font-display text-[19px] uppercase tracking-wide"
            nativeButton={false}
            render={<Link href="#quick-start" />}
          >
            Start installation <Zap className="size-4" />
          </Button>
          <Button
            variant="outline"
            className="h-[50px] rounded-none border-zinc-700 bg-transparent px-6 font-display text-[19px] uppercase tracking-wide text-white hover:border-white"
            nativeButton={false}
            render={<Link href="#commands" />}
          >
            Commands <Terminal className="size-4" />
          </Button>
          <Button
            variant="ghost"
            className="h-[50px] rounded-none px-6 font-display text-[19px] uppercase tracking-wide"
            nativeButton={false}
            render={<Link href="/dashboard/download" />}
          >
            Downloads <Download className="size-4" />
          </Button>
        </SitePageHeader>

        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 md:px-6 lg:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-24 lg:h-fit">
            <div className="border border-zinc-800 bg-zinc-950 p-3">
              <p className="flex items-center gap-2 px-2 pb-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-zinc-500">
                <BookOpen className="size-3.5 text-primary" /> On this page
              </p>
              <nav aria-label="Documentation sections" className="grid grid-cols-2 gap-1 text-sm sm:grid-cols-3 lg:grid-cols-1">
                {DOCS_NAV.map((item) => (
                  <Link
                    key={item.id}
                    href={`#${item.id}`}
                    className="border-l-2 border-transparent px-2 py-2 text-zinc-400 transition-colors hover:border-primary hover:bg-primary/5 hover:text-white"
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
              description="Wails identifies your server by the public IP it connects from, so the license you pin that IP to in the Panel is the license it uses."
            >
              <div className="grid gap-4 md:grid-cols-2">
                {[
                  ["1", "Redeem and pin the IP", "Redeem your license in the Panel, open Server Details and enter the exact public IP your FXServer connects from. This is what matches a running server to its license."],
                  ["2", "Download", "Download the latest release and extract it once as resources/Wails, so the manifest sits at resources/Wails/fxmanifest.lua."],
                  ["3", "Configure", "Add the three lines below to server.cfg, above ensure Wails."],
                  ["4", "Start", "Start FXServer. Wails authenticates on boot and prints its version and connection state to the console."],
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
                <Note title="Keep the folder named Wails">
                  The managed shared integration references the resource by that exact name, so
                  renaming the folder breaks the entries it writes into your other resources.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="server-cfg"
              kicker="02 · Required capabilities"
              title="server.cfg"
              description="Three lines, all read before Wails starts. Wails verifies each one with a real capability probe at boot and keeps the protection gate shut until all three pass."
            >
              <CodeBlock label="server.cfg">{`add_ace resource.Wails command allow
add_unsafe_child_process_permission "Wails"
add_unsafe_worker_permission "Wails"

ensure Wails`}</CodeBlock>
              <div className="mt-4 grid gap-4 md:grid-cols-3">
                {[
                  ["resource.Wails command", "Lets Wails run console commands, which is how it restarts the server after a manifest change and how the wails commands reach it."],
                  ["Child process permission", "Used by the update path to verify and activate a signed release."],
                  ["Worker permission", "Runs the shared-integration installer in an isolated worker instead of in the server thread."],
                ].map(([title, body]) => (
                  <div key={title} className="border p-4">
                    <p className="font-mono text-xs font-bold text-foreground">{title}</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">{body}</p>
                  </div>
                ))}
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <Note title="Restart fully after changing these" warning>
                  Capabilities are read when the server process starts, so use a complete FXServer
                  restart rather than <code className="font-mono text-foreground">restart Wails</code>.
                </Note>
                <Note title="Missing worker permission repairs itself">
                  An installation that already grants the child-process permission can add the
                  worker line to its own cfg and, with txAdmin running, schedule the required full
                  restart on its own.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="installer"
              kicker="03 · Automatic integration"
              title="Shared integration"
              description="Your other resources do things that look exactly like cheating: repairing a car, spawning an entity, teleporting a player to a job marker. The installer adds a small managed block to their manifests so Wails can tell those apart from the real thing."
            >
              <div className="grid gap-4 md:grid-cols-3">
                {[
                  [FileCode2, "Automatic", "After a successful authenticated boot, Wails scans eligible resources and adds managed shared.lua / shared.js manifest entries."],
                  [ShieldCheck, "Bounded", "An observed action authorizes one category for three seconds and is consumed once. The caller picks neither the category nor the duration."],
                  [RefreshCw, "Idempotent", "Running it again updates the managed block in place. Your own manifest content is left alone."],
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
                    <p className="font-semibold text-foreground">Excluding a resource</p>
                    <p className="mt-1">
                      Add it to <code className="font-mono text-foreground">IgnoredScripts</code> on
                      the Configuration page, or put a <code className="font-mono text-foreground">wails_ignore</code> marker
                      in the resource. Escrow-protected resources are excluded on their own.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="font-semibold text-foreground">Atomic writes</p>
                    <p className="mt-1">
                      Manifests are written atomically, and a single failure cancels the automatic
                      restart and names the resource in the console so you can fix it.
                    </p>
                  </div>
                </div>
                <Note title="Restart after manifest changes" warning>
                  When manifests changed cleanly and the txAdmin monitor is running, Wails announces
                  a five-second countdown and exits so the monitor restarts FXServer. Without a
                  monitor it asks you to restart manually.
                </Note>
                <Note title="Protected network events">
                  Managed <code className="font-mono text-foreground">RegisterNetEvent</code> /
                  <code className="font-mono text-foreground"> AddEventHandler</code> and JavaScript
                  <code className="font-mono text-foreground"> onNet</code> callbacks are protected
                  both ways: a client→server call needs a short-lived Wails session intent before
                  your handler runs, and server→client callbacks use Cfx&apos;s authoritative source.
                  Your resources keep reusing events locally through a private synchronous dispatch
                  lease, and purely local handlers are untouched.
                </Note>
                <Note title="Review the coverage fingerprint" warning>
                  Each pass records source hashes and literal event callsites. When that fingerprint
                  changes in a risky way, the Configuration page asks you to review and acknowledge
                  it before a new policy snapshot can be saved. Treat callsite identity as one layer:
                  economy, inventory, job and ownership decisions still need server-side validation
                  inside your own resource.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="commands"
              kicker="04 · Operations"
              title="Console commands"
              description="Run these in the FXServer live console. They are console-only, so a player cannot reach them from chat or from a script."
            >
              <div className="divide-y border">
                {COMMANDS.map(([command, description]) => (
                  <div key={command} className="grid gap-2 p-4 md:grid-cols-[minmax(260px,0.8fr)_1.2fr] md:items-center">
                    <code className="font-mono text-xs text-foreground">{command}</code>
                    <p className="text-sm leading-6 text-muted-foreground">{description}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-xs leading-5 text-muted-foreground">
                Command output also appears in the Panel&apos;s live console as{" "}
                <code className="font-mono text-foreground">Wails Command</code>. The alias{" "}
                <code className="font-mono text-foreground">wailsban &lt;serverId&gt; [reason]</code>{" "}
                stays available for existing operational scripts.
              </p>
            </DocsSection>

            <DocsSection
              id="bypass"
              kicker="05 · Exemptions"
              title="Detection bypass"
              description="Admins and testers need to fly through a map without collecting a ban. The Bypass page in your server's sidebar lists who is exempt from which detections, and takes effect on a running server within seconds."
            >
              <div className="space-y-5">
                <Card>
                  <CardHeader>
                    <ShieldOff className="size-5 text-primary" />
                    <CardTitle>How an entry works</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4 text-sm leading-6 text-muted-foreground">
                    <p>
                      Add a <strong className="text-foreground">player</strong> for a single
                      identifier, or a <strong className="text-foreground">group</strong> for a
                      named list of them. For each entry you pick the detections it covers, or
                      switch on every gameplay detection at once. An entry starts disabled, so
                      nothing changes until you enable it and save.
                    </p>
                    <p>
                      Membership is matched on the identifiers a player actually presents —{" "}
                      <code className="font-mono text-foreground">license:</code>,{" "}
                      <code className="font-mono text-foreground">discord:</code>,{" "}
                      <code className="font-mono text-foreground">steam:</code> and so on. Run{" "}
                      <code className="font-mono text-foreground">wails bypass</code> in the console
                      to print them for everyone connected, ready to paste.
                    </p>
                    <CodeBlock label="FXServer console">{`wails bypass

[Wails] Bypass diagnostic - membership comes from the Panel policy snapshot.
[Wails]   group "Staff": enabled, 3 identifier(s), 0 ace object(s) - every gameplay detection
[Wails]   [1] Gurke - exempt from anything: YES
[Wails]       NoClip           exempt
[Wails]       AimBot           exempt
[Wails]       AntiCheatTamper  enforced
[Wails]       identifier license:ed5e0224f5b77c6eaa71800587e076315365abb0`}</CodeBlock>
                  </CardContent>
                </Card>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="border p-4">
                    <p className="text-sm font-semibold">Scoped per detection</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      An entry covering NoClip changes nothing about aimbot detection for the same
                      person. Exempt exactly what the work needs.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="text-sm font-semibold">Self-protection always runs</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Anti-tamper, heartbeat, transport and integrity checks apply to everyone,
                      including exempt players. That is what keeps an exemption from becoming a way
                      in — and it is why <code className="font-mono text-foreground">AntiCheatTamper</code>{" "}
                      reads <code className="font-mono text-foreground">enforced</code> above.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="text-sm font-semibold">Live, without a restart</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Saving bumps the policy revision and every connected server picks it up on its
                      next heartbeat. Disabling an entry takes effect just as quickly.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="text-sm font-semibold">Optional ACE objects</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      An entry can also name FXServer ACE objects, and anyone passing{" "}
                      <code className="font-mono text-foreground">IsPlayerAceAllowed</code> for one
                      counts as a member. Useful when your roles already live in server.cfg.
                    </p>
                  </div>
                </div>

                <Note title="Dashboard roles and exemptions are separate">
                  Owner, platform admin and invited members control what someone can do in the
                  Panel. Who is exempt in game is decided only by the entries on the Bypass page, so
                  giving somebody dashboard access never changes what the anticheat does to them.
                </Note>
              </div>
            </DocsSection>

            <DocsSection
              id="configuration"
              kicker="06 · Policy"
              title="Configuration"
              description="Every gameplay detection has its own switch. Wails validates the whole configuration before it becomes one consistent, versioned policy snapshot that the resource either accepts completely or not at all."
            >
              <div className="grid gap-4 md:grid-cols-2">
                {[
                  [Settings, "Independent switches", "Each detection is controlled on its own, so turning one off leaves the rest exactly as they were."],
                  [ListChecks, "Lists carry entries", "A blacklist or whitelist you enable needs at least one valid entry, which keeps an empty placeholder from looking active."],
                  [ShieldCheck, "Versioned snapshots", "Each save increments the policy revision. A server applies a whole revision at once, so it never runs half of one policy and half of another."],
                  [Check, "Validated twice", "Values, limits and lists are checked when you save and again when the resource accepts the revision."],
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
              title="Script integrations"
              description="The shared integration already covers the native calls your resources make. Use these exports when a scripted action needs an authorization window of its own, or when your resource should be able to ban and log through Wails."
            >
              <div className="space-y-5">
                <CodeBlock label="server.cfg">{`add_ace resource.my_resource wails.integration.grace allow`}</CodeBlock>
                <CodeBlock label="server-side Lua">{`-- Call immediately before the scripted action.
local ok, errorCode = exports.Wails:GrantPlayerAction(source, 'movement', 3000)
if not ok then
    print(('Wails action grant failed: %s'):format(errorCode))
end`}</CodeBlock>
                <div>
                  <p className="mb-2 text-sm font-semibold">Action categories</p>
                  <div className="flex flex-wrap gap-2">
                    {ACTION_GRANTS.map((action) => (
                      <code key={action} className="border bg-muted/30 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                        {action}
                      </code>
                    ))}
                  </div>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    The target must be connected, the call has to come from the ACE-authorized
                    server resource, and the window is between 0 and 5,000 ms. Grants are
                    server-side, so a client cannot ask for one.
                  </p>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold">wails.integration.ban</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Authorizes <code className="font-mono text-foreground">exports.Wails:BanPlayer(serverId, reason)</code>.
                      The ban runs through the same evidence, Ban ID and durable pipeline as every
                      other ban, so it appears in the Panel like the rest.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold">wails.integration.weapon</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Authorizes <code className="font-mono text-foreground">exports.Wails:AttributeWeapon(serverId, weaponHash)</code>.
                      Marks a weapon your resource just handed out as legitimate, so
                      AntiWeaponSpawner does not treat it as spawned. Unlike the automatic
                      client-side detection, the calling resource is proven here rather than
                      claimed, which is what makes strict mode below possible.
                    </p>
                  </div>
                  <div className="border p-4">
                    <p className="font-mono text-xs font-bold">wails.integration.log</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      Authorizes <code className="font-mono text-foreground">exports.Wails:WailsLog(...)</code>,
                      which writes bounded entries from your resource into the Panel&apos;s live
                      console.
                    </p>
                  </div>
                </div>

                <div className="border border-destructive/40 bg-destructive/5 p-4">
                  <p className="text-sm font-semibold">Strict weapon attribution</p>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    By default Wails also accepts weapon attributions observed on the client, so
                    frameworks that hand out weapons client-side keep working without any changes.
                    That path cannot be made forgery-proof: a network event carries no provable
                    sender resource, so anyone able to send it can mark a weapon as legitimate.
                    Strict mode switches the client path off entirely and leaves only the export
                    above, where the calling resource is verified inside the server.
                  </p>
                  <p className="mt-3 text-sm font-semibold text-destructive">
                    Migrate first, then enable. In this order.
                  </p>
                  <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-muted-foreground">
                    <li>
                      Find every place that gives a player a weapon: loadouts, job scripts,
                      inventories, weapon shops, admin commands.
                    </li>
                    <li>
                      Call <code className="font-mono text-foreground">AttributeWeapon</code> from
                      the server right after each one, and give that resource the
                      <code className="font-mono text-foreground"> wails.integration.weapon </code>
                      ACE.
                    </li>
                    <li>
                      Watch the live console. Every resource that still attributes weapons through
                      the client path reports itself there once per restart under
                      <code className="font-mono text-foreground"> Weapon attribution</code>. Keep
                      going until that list is empty.
                    </li>
                    <li>Only then add the line below and restart.</li>
                  </ol>
                  <p className="mt-3 text-sm leading-6 text-muted-foreground">
                    Enabling it while a single weapon still arrives through the client path means
                    that weapon counts as spawned, and the players carrying it are banned for a
                    loadout your own server gave them. The switch is local to this server and is
                    read once at startup, so it never changes mid-session.
                  </p>
                </div>
                <CodeBlock label="server.cfg">{`add_ace resource.Wails wails.strict.weapon-attribution allow`}</CodeBlock>
              </div>
            </DocsSection>

            <DocsSection
              id="troubleshooting"
              kicker="08 · Recovery"
              title="Troubleshooting"
              description="Start with the first Wails line in the FXServer console. Reconnect and rate-limit messages further down are usually consequences of that first one."
            >
              <div className="divide-y border">
                {[
                  ["No license for this IP", "Put the caller IP that Wails printed on the right license under Server Details. A first request never binds itself to a license automatically."],
                  ["Protocol or policy upgrade required", "Install the latest signed release. Until the upgrade succeeds the server receives only a strictly newer signed update."],
                  ["License server unavailable", "Check outbound HTTPS and WebSocket connectivity and give it a moment. Repeated restarts run into the authentication rate limit and slow the recovery down. If the connection drops while players are online, Wails keeps them in the game for two minutes and queues any ban made in the meantime. If it has not come back by then, protection can no longer be verified and every player is removed with \"Server protection is temporarily unavailable\"; new joins wait until the connection and the ban list are back."],
                  ["Required permission missing", "Put all three capability lines above ensure Wails and restart the whole FXServer process."],
                  ["Installer changed manifests", "Let the txAdmin monitor restart FXServer, or restart it yourself when Wails reports that no monitor is available."],
                  ["Installer reports manifest errors", "Fix the first resource it names, or add it to IgnoredScripts if it should not be instrumented, then run wails install again."],
                  ["A list cannot be saved", "Add at least one entry to the blacklist or whitelist you enabled, or switch that detection off."],
                  ["Someone is still being detected", "Run wails bypass. It shows the exemption each connected player actually has, and the identifiers to add if one is missing."],
                ].map(([title, body]) => (
                  <div key={title} className="grid gap-2 p-4 md:grid-cols-[220px_1fr]">
                    <p className="text-sm font-semibold">{title}</p>
                    <p className="text-sm leading-6 text-muted-foreground">{body}</p>
                  </div>
                ))}
              </div>
              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t pt-5">
                <div>
                  <p className="text-sm font-semibold">Need help with a server-specific error?</p>
                  <p className="mt-1 text-xs text-muted-foreground">Open a ticket on our Discord and include the first relevant FXServer log lines.</p>
                </div>
                <Button variant="outline" className="rounded-none" nativeButton={false} render={<a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" />}>
                  Open support <Wrench className="size-4" />
                </Button>
              </div>
            </DocsSection>
          </article>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
