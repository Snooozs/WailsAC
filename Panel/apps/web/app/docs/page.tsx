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

import { PageHeader, PageShell } from "@/components/landing/page-kit";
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
  ["wails status", "A checklist of this installation: what is in place, what is missing, and the one next step."],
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
    <div className="code">
      {label && (
        <div className="ch">
          <span>{label}</span>
        </div>
      )}
      <pre>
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
    <section id={id} className="dsec">
      <p className="k">{kicker}</p>
      <h2>{title}</h2>
      <p className="lead">{description}</p>
      <div className="inner">{children}</div>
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
    <div className={warning ? "dnote warn" : "dnote"}>
      <Icon className="lic" />
      <div>
        <b>{title}</b>
        <div className="body">{children}</div>
      </div>
    </div>
  );
}

function InfoCard({ title, mono = false, children }: { title: string; mono?: boolean; children: React.ReactNode }) {
  return (
    <div className="dcard">
      <h3 className={mono ? "mono" : undefined}>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

export default function DocsPage() {
  return (
    <PageShell>
      <PageHeader
        kicker="docs"
        title="From download to"
        accent="protected."
        description="How to install Wails, let it instrument your other resources, exempt the people who need it, and ship updates safely."
      >
        <Link className="btn white" href="#quick-start">
          <Zap />
          Start installation
        </Link>
        <Link className="btn" href="#commands">
          <Terminal />
          Commands
        </Link>
        <Link className="btn" href="/dashboard/download">
          <Download />
          Downloads
        </Link>
      </PageHeader>

      <div className="in dgrid">
        <aside className="dside">
          <p>
            <BookOpen className="lic" /> On this page
          </p>
          <nav aria-label="Documentation sections">
            {DOCS_NAV.map((item) => (
              <Link key={item.id} href={`#${item.id}`}>
                {item.label}
              </Link>
            ))}
          </nav>
        </aside>

        <article className="doc">
          <DocsSection
            id="quick-start"
            kicker="01 · Installation"
            title="Quick start"
            description="Wails identifies your server by the public IP it connects from, so the license you pin that IP to in the Panel is the license it uses."
          >
            <div className="g2">
              {[
                ["1", "Redeem and pin the IP", "Redeem your license in the Panel, open Server Details and enter the exact public IP your FXServer connects from. This is what matches a running server to its license."],
                ["2", "Download", "Download the latest release. The ZIP contains a folder named Wails: copy that folder into resources, so the manifest sits at resources/Wails/fxmanifest.lua."],
                ["3", "Configure", "Add the three lines below to server.cfg, above ensure Wails."],
                ["4", "Start", "Restart FXServer completely. Wails prints its version and connection state to the console, and says what to do if something is missing. Type wails status for a checklist."],
              ].map(([step, title, body]) => (
                <div key={step} className="dcard">
                  <div className="top">
                    <span className="dnum">{step}</span>
                    <h3>{title}</h3>
                  </div>
                  <p>{body}</p>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 14 }}>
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
            description="Three lines, all read before Wails starts. Wails checks them at boot and keeps protection closed until all three are in place."
          >
            <CodeBlock label="server.cfg">{`add_ace resource.Wails command allow
add_unsafe_child_process_permission "Wails"
add_unsafe_worker_permission "Wails"

ensure Wails`}</CodeBlock>
            <div className="g3" style={{ marginTop: 14 }}>
              {[
                ["resource.Wails command", "Lets Wails run console commands, which is how it restarts the server after a manifest change and how the wails commands reach it."],
                ["Child process permission", "Used by Wails' automatic update path."],
                ["Worker permission", "Runs the shared-integration installer in an isolated worker."],
              ].map(([title, body]) => (
                <InfoCard key={title} title={title} mono>
                  {body}
                </InfoCard>
              ))}
            </div>
            <div className="g2" style={{ marginTop: 14 }}>
              <Note title="Restart fully after changing these" warning>
                Capabilities are read when the server process starts, so use a complete FXServer
                restart rather than <code>restart Wails</code>.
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
            description="Your other resources legitimately do things that look like cheating: repairing a car, spawning an entity, teleporting a player to a job marker. The installer adds a small managed block to their manifests so these are not mistaken for cheating."
          >
            <div className="g3">
              {[
                [FileCode2, "Automatic", "After a successful authenticated boot, Wails scans eligible resources and adds managed shared.lua / shared.js manifest entries."],
                [ShieldCheck, "Bounded", "Authorizations are narrow and short-lived, and a script cannot widen them."],
                [RefreshCw, "Idempotent", "Running it again updates the managed block in place. Your own manifest content is left alone."],
              ].map(([Icon, title, body]) => {
                const ItemIcon = Icon as typeof FileCode2;
                return (
                  <div key={title as string} className="dcard">
                    <ItemIcon className="lic" />
                    <h3>{title as string}</h3>
                    <p>{body as string}</p>
                  </div>
                );
              })}
            </div>

            <div className="stack-y" style={{ marginTop: 20 }}>
              <div className="g2">
                <InfoCard title="Excluding a resource">
                  Add it to <code>IgnoredScripts</code> on the Configuration page, or put a <code>wails_ignore</code> marker
                  in the resource. Escrow-protected resources are excluded on their own.
                </InfoCard>
                <InfoCard title="Atomic writes">
                  Manifests are written atomically, and a single failure cancels the automatic
                  restart and names the resource in the console so you can fix it.
                </InfoCard>
              </div>
              <Note title="Restart after manifest changes" warning>
                When manifests changed cleanly and the txAdmin monitor is running, Wails announces
                a five-second countdown and exits so the monitor restarts FXServer. Without a
                monitor it asks you to restart manually.
              </Note>
              <Note title="Protected network events">
                Managed <code>RegisterNetEvent</code> / <code>AddEventHandler</code> and JavaScript <code>onNet</code> callbacks are protected
                both ways, so only your own resources can trigger your handlers. Events your
                resources reuse locally keep working, and purely local handlers are untouched.
              </Note>
              <Note title="Review integration changes" warning>
                When the integration of your resources changes significantly, the Configuration
                page asks you to review and acknowledge it before a new configuration can be
                saved. Economy, inventory, job and ownership decisions still need server-side
                validation inside your own resource.
              </Note>
            </div>
          </DocsSection>

          <DocsSection
            id="commands"
            kicker="04 · Operations"
            title="Console commands"
            description="Run these in the FXServer live console. They are console-only, so a player cannot reach them from chat or from a script."
          >
            <div className="dlist">
              {COMMANDS.map(([command, description]) => (
                <div key={command}>
                  <code>{command}</code>
                  <p>{description}</p>
                </div>
              ))}
            </div>
            <p className="fine">
              Command output also appears in the Panel&apos;s live console as <code>Wails Command</code>. The alias{" "}
              <code>wailsban &lt;serverId&gt; [reason]</code> stays available for existing operational scripts.
            </p>
          </DocsSection>

          <DocsSection
            id="bypass"
            kicker="05 · Exemptions"
            title="Detection bypass"
            description="Admins and testers need to fly through a map without collecting a ban. The Bypass page in your server's sidebar lists who is exempt from which detections, and takes effect on a running server within seconds."
          >
            <div className="stack-y">
              <div className="dcard">
                <div className="top">
                  <ShieldOff className="lic" />
                  <h3>How an entry works</h3>
                </div>
                <p>
                  Add a <strong>player</strong> for a single identifier, or a <strong>group</strong> for a named list of them.
                  For each entry you pick the detections it covers, or switch on every gameplay detection at once. An entry
                  starts disabled, so nothing changes until you enable it and save.
                </p>
                <p>
                  Membership is matched on the identifiers a player actually presents — <code>license:</code>,{" "}
                  <code>discord:</code>, <code>steam:</code> and so on. Run <code>wails bypass</code> in the console to print
                  them for everyone connected, ready to paste.
                </p>
                <div style={{ marginTop: 16 }}>
                  <CodeBlock label="FXServer console">{`wails bypass

[Wails] Bypass diagnostic - membership comes from the Panel policy snapshot.
[Wails]   group "Staff": enabled, 3 identifier(s), 0 ace object(s) - every gameplay detection
[Wails]   [1] Gurke - exempt from anything: YES
[Wails]       NoClip           exempt
[Wails]       AimBot           exempt
[Wails]       AntiCheatTamper  enforced
[Wails]       identifier license:ed5e0224f5b77c6eaa71800587e076315365abb0`}</CodeBlock>
                </div>
              </div>

              <div className="g2">
                <InfoCard title="Scoped per detection">
                  An entry covering NoClip changes nothing about aimbot detection for the same
                  person. Exempt exactly what the work needs.
                </InfoCard>
                <InfoCard title="Self-protection always runs">
                  Wails&apos; own protection applies to everyone, including exempt players. That
                  is what keeps an exemption from becoming a way in — and it is why <code>AntiCheatTamper</code> reads{" "}
                  <code>enforced</code> above.
                </InfoCard>
                <InfoCard title="Live, without a restart">
                  Saving reaches every connected server within seconds. Disabling an entry takes
                  effect just as quickly.
                </InfoCard>
                <InfoCard title="txAdmin and your own scripts">
                  The txAdmin player modes (noclip, godmode, spectate, teleport, heal) are recognised when an admin uses
                  them, and so are states that your integrated scripts set on purpose. Staff who use any other tool
                  still belong in a Bypass entry for the matching detections.
                </InfoCard>
                <InfoCard title="Optional ACE objects">
                  An entry can also name FXServer ACE objects, and anyone passing <code>IsPlayerAceAllowed</code> for one
                  counts as a member. Useful when your roles already live in server.cfg.
                </InfoCard>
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
            description="Every gameplay detection has its own switch. A saved configuration reaches each server as one consistent set."
          >
            <div className="g2">
              {[
                [Settings, "Independent switches", "Each detection is controlled on its own, so turning one off leaves the rest exactly as they were."],
                [ListChecks, "Lists carry entries", "A blacklist or whitelist you enable needs at least one valid entry, which keeps an empty placeholder from looking active."],
                [ShieldCheck, "Applied as a whole", "A server applies a saved configuration at once, so it never runs half of an old one and half of a new one."],
                [Check, "Validated", "Values, limits and lists are checked when you save."],
              ].map(([Icon, title, body]) => {
                const ItemIcon = Icon as typeof Settings;
                return (
                  <div key={title as string} className="dcard row">
                    <ItemIcon className="lic" />
                    <div>
                      <h3>{title as string}</h3>
                      <p>{body as string}</p>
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
            <div className="stack-y">
              <CodeBlock label="server.cfg">{`add_ace resource.my_resource wails.integration.grace allow`}</CodeBlock>
              <CodeBlock label="server-side Lua">{`-- Call immediately before the scripted action.
local ok, errorCode = exports.Wails:GrantPlayerAction(source, 'movement', 3000)
if not ok then
    print(('Wails action grant failed: %s'):format(errorCode))
end`}</CodeBlock>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 10 }}>Action categories</h3>
                <div className="tags">
                  {ACTION_GRANTS.map((action) => (
                    <code key={action} className="dtag">
                      {action}
                    </code>
                  ))}
                </div>
                <p className="fine">
                  The target must be connected, the call has to come from the ACE-authorized
                  server resource, and the window is between 0 and 5,000 ms. Grants are
                  server-side, so a client cannot ask for one.
                </p>
              </div>

              <div className="g2">
                <InfoCard title="wails.integration.ban" mono>
                  Authorizes <code>exports.Wails:BanPlayer(serverId, reason)</code>. The ban runs through the same evidence,
                  Ban ID and durable pipeline as every other ban, so it appears in the Panel like the rest.
                </InfoCard>
                <InfoCard title="wails.integration.weapon" mono>
                  Authorizes <code>exports.Wails:AttributeWeapon(serverId, weaponHash)</code>. Marks a weapon your resource
                  just handed out as legitimate, so AntiWeaponSpawner does not treat it as spawned. This is what strict mode
                  below builds on.
                </InfoCard>
                <InfoCard title="wails.integration.log" mono>
                  Authorizes <code>exports.Wails:WailsLog(...)</code>, which writes bounded entries from your resource into
                  the Panel&apos;s live console.
                </InfoCard>
              </div>

              <div className="dnote danger">
                <b>Strict weapon attribution</b>
                <p>
                  By default Wails also accepts weapon attributions from client-side scripts, so
                  frameworks that hand out weapons client-side keep working without any changes.
                  Strict mode switches that off and accepts only the server-side export above.
                </p>
                <p className="strong">Migrate first, then enable. In this order.</p>
                <ol>
                  <li>
                    Find every place that gives a player a weapon: loadouts, job scripts,
                    inventories, weapon shops, admin commands.
                  </li>
                  <li>
                    Call <code>AttributeWeapon</code> from the server right after each one, and give that resource the{" "}
                    <code>wails.integration.weapon</code> ACE.
                  </li>
                  <li>
                    Watch the live console. Every resource that still attributes weapons through
                    the client path reports itself there once per restart under <code>Weapon attribution</code>. Keep
                    going until that list is empty.
                  </li>
                  <li>Only then add the line below and restart.</li>
                </ol>
                <p>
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
            <div className="dlist t">
              {[
                ["Not sure what is wrong", "Type wails status into the server console. It lists what is in place, what is missing and the next step. Paste its output into a support ticket."],
                ["FXServer cannot find the resource Wails", "There is no folder resources/Wails with fxmanifest.lua directly inside it. Look for a different folder name (wails, Wails-v..., Wails-main) or a Wails folder inside another Wails folder, and fix the name. The folder has to be named exactly Wails."],
                ["FXServer cannot find a dependency of Wails", "FXServer names /onesync or /server:14317 in that message and does not start Wails at all. Switch OneSync on (txAdmin settings, or set onesync on in server.cfg), or update the FXServer artifacts to build 14317 or newer."],
                ["No license for this IP", "Put the caller IP that Wails printed on the right license under Server Details. A first request never binds itself to a license automatically. Wails connects by itself a few seconds after you save; no restart is needed."],
                ["Protocol or policy upgrade required", "Install the latest release. Until the upgrade succeeds the server can only receive an update."],
                ["License server unavailable", "Check outbound HTTPS and WebSocket connectivity and give it a moment. Repeated restarts run into the authentication rate limit and slow the recovery down. If the connection drops while players are online, Wails keeps them in the game for two minutes and queues any ban made in the meantime. If it has not come back by then, protection can no longer be verified and every player is removed with \"Server protection is temporarily unavailable\"; new joins wait until the connection and the ban list are back."],
                ["Required permission missing", "Put all three capability lines above ensure Wails and restart the whole FXServer process."],
                ["Installer changed manifests", "Let the txAdmin monitor restart FXServer, or restart it yourself when Wails reports that no monitor is available."],
                ["Installer reports manifest errors", "Fix the first resource it names, or add it to IgnoredScripts if it should not be instrumented, then run wails install again."],
                ["A list cannot be saved", "Add at least one entry to the blacklist or whitelist you enabled, or switch that detection off."],
                ["Someone is still being detected", "Run wails bypass. It shows the exemption each connected player actually has, and the identifiers to add if one is missing."],
              ].map(([title, body]) => (
                <div key={title}>
                  <b>{title}</b>
                  <p>{body}</p>
                </div>
              ))}
            </div>
            <div className="helpbar">
              <div>
                <b>Need help with a server-specific error?</b>
                <p>Open a ticket on our Discord and include the first relevant FXServer log lines.</p>
              </div>
              <a className="btn" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
                <Wrench />
                Open support
              </a>
            </div>
          </DocsSection>
        </article>
      </div>
    </PageShell>
  );
}
