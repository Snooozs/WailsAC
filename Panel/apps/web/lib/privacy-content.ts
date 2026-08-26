/**
 * Source of truth for /privacy, mirroring lib/tos-content.ts.
 *
 * Every claim here is meant to match what the code actually does. When a data path changes -
 * a new identifier type, a different evidence store, another processor - update this file in the
 * same change, not later.
 *
 * Bracketed values are placeholders the operator must fill in; they are the parts that cannot be
 * derived from the codebase.
 */
export const PRIVACY_SECTIONS: { title: string; items: string[] }[] = [
  {
    title: "1. Who is responsible",
    items: [
      "Controller for this website and for customer accounts: [legal entity], [address], [contact email].",
      "For questions about this policy or to exercise your rights, contact [contact email].",
      "This policy covers wailsac.eu, api.wailsac.eu, ingress.wailsac.eu and the Wails Anticheat resource that server operators install.",
    ],
  },
  {
    title: "2. Two different roles",
    items: [
      "As a customer of Wails, we are the controller for your account, licence and payment data.",
      "For data about players on your FiveM server, you as the server operator are the controller and we act as your processor: we process that data on your instruction, to provide anticheat functionality.",
      "That distinction matters for you: informing your players about anticheat processing on your server is your responsibility, not ours.",
    ],
  },
  {
    title: "3. Customer account data",
    items: [
      "Sign-in runs through Discord OAuth. We receive your Discord account identifier, username and email address, and store a session cookie so you stay signed in.",
      "We store your licences, their server IP binding, configuration, and the members you invite to a server.",
      "Payments run through Heleket, a cryptocurrency payment provider. We never see or store card details; we store the order, its status and the resulting licence.",
      "Optional two-factor authentication stores a secret and recovery codes for your account.",
      "Panel actions that change licences, bans or members are recorded in an append-only audit log with secret fields redacted.",
    ],
  },
  {
    title: "4. Player data processed for server operators",
    items: [
      "Player identifiers reported by FiveM: Steam, Discord, licence, FiveM, hardware and IP identifiers, plus the player name shown in game.",
      "Connection history: join and leave times, playtime, and when an identifier was first and last seen.",
      "Live gameplay state while a player is connected - position, health, ping, vehicle and similar values - held for a few seconds to power the dashboard's live view and not stored permanently.",
      "Detection and ban records: the detection type, the reason text, the identifiers captured at ban time, and server logs.",
      "Aggregated server metrics such as player counts, kept as hourly snapshots.",
    ],
  },
  {
    title: "5. Ban evidence recordings",
    items: [
      "When a ban is issued, the anticheat can capture a short video clip of the player's own game view (roughly five seconds around the detection) and a still frame taken from it.",
      "Clips are uploaded over an encrypted channel and stored on Google Drive in an account controlled by us; Google acts as a processor for that storage.",
      "Clips are never public. They are served only through the authenticated dashboard, and the storage location never appears in a link, a Discord message or a log entry.",
      "The full ban reason and the evidence are visible only to the licence owner and members with administrative permission on that server, not to everyone with dashboard access.",
      "A clip is deleted when its ban is deleted. Recordings that never ended up attached to a ban are removed automatically.",
      "Evidence capture can be switched off per licence in the dashboard.",
    ],
  },
  {
    title: "6. Processors and third parties",
    items: [
      "Hosting: [hosting provider], [location] - the panel, the database and the ingress API run there.",
      "Cloudflare, as a proxy and content delivery network in front of our domains.",
      "Google Drive, for ban evidence clips as described above.",
      "Discord, for sign-in, support tickets and optional webhook notifications you configure yourself.",
      "Heleket, for payment processing.",
      "We do not sell data, and we do not use advertising or analytics trackers.",
    ],
  },
  {
    title: "7. How long we keep data",
    items: [
      "Account and licence data: for as long as the account exists.",
      "Bans and their identifiers: until the ban is deleted, because enforcement depends on them.",
      "Ban evidence: for the lifetime of the ban it belongs to.",
      "Server metrics and statistics: 90 days.",
      "Live gameplay state: seconds, in memory only.",
      "Audit log entries: retained deliberately even when the related account or licence is deleted, so security history cannot be erased by deleting a record.",
    ],
  },
  {
    title: "8. Legal basis",
    items: [
      "Providing the software and your account: performance of a contract.",
      "Detecting cheating, protecting licences against abuse, and securing our infrastructure: legitimate interest.",
      "Player data on your server: processed on your instruction as controller, on the basis you rely on towards your players.",
    ],
  },
  {
    title: "9. Your rights",
    items: [
      "You can request access to, correction of, or deletion of your personal data, and you can request a copy in a portable format.",
      "You can object to processing based on legitimate interest, and you can lodge a complaint with a supervisory authority.",
      "If you are a player on a server that runs Wails, direct such requests to that server's operator - they decide what is processed there. We will support them in answering you.",
      "Requests: [contact email].",
    ],
  },
  {
    title: "10. Cookies and changes",
    items: [
      "We set a session cookie when you sign in. It is required for the dashboard to work and is not used for tracking.",
      "We may update this policy when the product changes; the current version always applies.",
      "Last updated: [date].",
    ],
  },
];
