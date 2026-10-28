export const PRIVACY_SECTIONS: { title: string; items: string[] }[] = [
  {
    title: "1. Who is responsible",
    items: [
      "Wails Anticheat is operated by the people behind wailsac.eu and the Wails Discord server.",
      "For privacy questions and requests, open a ticket on our Discord (link in the footer). There is no other contact channel at the moment.",
      "For the data of players on protected FiveM servers, the server operator decides why and how it is used. Wails processes it on the operator's behalf (see section 5).",
    ],
  },
  {
    title: "2. Visiting the website",
    items: [
      "The site does not use advertising, analytics or tracking scripts, and it does not load fonts or scripts from third parties. Fonts are served from our own server.",
      "When you open a page, our web server necessarily processes your IP address and request data to deliver the page and to defend against attacks.",
      "Profile pictures of logged-in users are loaded from Discord's image servers (cdn.discordapp.com), which means your browser contacts Discord to show them.",
    ],
  },
  {
    title: "3. Account and login",
    items: [
      "You can only sign in with Discord. We have no passwords.",
      "From your Discord profile we store your Discord account link, username, display name, email address and avatar URL. They are refreshed every time you log in.",
      "On login we ask Discord for permission to add you to the Wails Discord server.",
      "We use a session cookie to keep you logged in. It is needed for the login to work. We do not store your IP address or browser details in the login session.",
      "If you turn on two-factor authentication, we store the secret needed for it.",
      "Actions you take in the panel (for example changing a server's configuration or a ban) are written to an audit log together with the time, your account, your IP address and browser information. The audit log protects against abuse and is kept when an account or license is deleted.",
      "Legal basis: contract or use of the service you requested (Art. 6(1)(b) GDPR) and our legitimate interest in security and abuse prevention (Art. 6(1)(f) GDPR).",
    ],
  },
  {
    title: "4. Licenses and servers",
    items: [
      "For each license we store the server's public IP address, the server name and its settings, and the members and permissions you assign.",
      "While the server runs Wails, we also process its connection status, version and technical health data.",
    ],
  },
  {
    title: "5. Players on protected servers",
    items: [
      "When a player joins a server that runs Wails, the server sends us: the player name, the game identifiers (Rockstar license, Steam, FiveM, Discord, Xbox/Live ID), the IP address, and hardware identifiers and client fingerprints used to recognize a banned player again.",
      "We also store when a player joined and left, the play time, ban records (reason, detection type, who banned, date) and server log lines that mention the player.",
      "While a player is online, position, health, ping and status are shown live to the server's staff. These live values are held for seconds only and are not stored in the database.",
      "To show staff where players join from, the IP address is matched to a country and a position in a location database that runs on our own servers. Only the country and a position blurred to an area of about 5 km are kept, while the player is online and for 15 minutes after joining. The IP address is not stored for this.",
      "Whether an IP address belongs to a VPN or proxy is checked with a third-party service (ipinfo.app) every time a player joins, so the player's IP address is sent to that service. The result is only shown to the server's staff.",
      "When an automatic ban happens, a short video clip of the player's game screen and a screenshot are recorded as evidence. They are shown to the server's staff and kept with the ban.",
      "Purpose: detecting cheating, enforcing bans and keeping bans in effect across reconnects. Legal basis: the legitimate interest of the server operator and of Wails in a fair, cheat-free server (Art. 6(1)(f) GDPR).",
      "The server operator has to inform its players about this processing, for example in its rules or privacy notice. If you are a player and want information or deletion, ask the server operator first, or open a ticket on our Discord.",
      "Wails processes this data on behalf of the server operator and only for the purposes described here.",
    ],
  },
  {
    title: "6. Support on Discord",
    items: [
      "Support is only available through tickets on our Discord server. Ticket content is stored by Discord and by our bot.",
      "If AI support is switched on, the messages of a ticket are sent to an AI provider (NVIDIA) to produce an answer. Do not post secrets, tokens or personal data of others in a ticket.",
    ],
  },
  {
    title: "7. Email",
    items: [
      "We send email from our own mail server for wailsac.eu, to the address of your Discord account. We only mail addresses that Discord reports as verified.",
      "Always sent: notices about your account and access (two-factor authentication turned on or off, being added to or removed from a server's team, a new API key, a redeemed license).",
      "Sent unless you turn them off: license reminders before and when a license ends, and server alerts when a server is offline or Wails reports a problem on it. The weekly summary is only sent if you turn it on. You can change this in your account settings or with the link in every such mail.",
      "We keep a copy of every mail we send and of every mail sent to our addresses (for example support@wailsac.eu), to answer it and to see whether it was delivered. Our mail server checks incoming mail for spam. If mail to an address bounces for good, we store the address and stop mailing it.",
      "When mail arrives, the sender, the subject and the first lines are posted to a private staff channel on our Discord server, so support sees it quickly.",
      "Legal basis: contract (Art. 6(1)(b) GDPR) for notices about your account, licenses and servers; our legitimate interest in answering support mail and delivering reliably (Art. 6(1)(f) GDPR); your consent for the weekly summary (Art. 6(1)(a) GDPR), which you can withdraw at any time.",
    ],
  },
  {
    title: "8. Who receives data, and transfers outside the EU",
    items: [
      "Discord (login, support, notifications you set up for your server, profile pictures, and the sender and start of mail sent to us).",
      "Google (Google Drive): database backups and, if enabled, evidence clips and screenshots.",
      "NVIDIA: ticket messages, only when AI support is switched on.",
      "ipinfo.app: the IP address of a joining player, to find out whether it is a VPN or proxy.",
      "Our hosting provider, on whose servers everything is stored and processed.",
      "Some of these providers are in the USA. Transfers rely on the EU-US Data Privacy Framework or standard contractual clauses where the provider offers them.",
      "We do not sell personal data.",
    ],
  },
  {
    title: "9. How long we keep data",
    items: [
      "Statistics and server metrics are deleted after 90 days. Developer log batches are deleted after 14 days.",
      "Ban records and their evidence are kept as long as the ban exists. Evidence is deleted when the ban is lifted with the unban command.",
      "Player history (names, identifiers, sessions) and server logs are kept as long as the server's license exists, unless deleted earlier. Deleting the license deletes them.",
      "Account data is kept until the account is deleted. The audit log is kept after that.",
      "Automatic mails we sent are deleted after 12 months, mail marked as spam after 30 days, and delivery and DMARC reports after 90 days. Support mail is kept as long as the support case needs it and is then deleted by hand.",
      "Database backups are kept for a limited period and then replaced.",
    ],
  },
  {
    title: "10. Your rights",
    items: [
      "You have the right to access, correction, deletion, restriction of processing, data portability and objection under Art. 15 to 21 GDPR.",
      "To use them, open a ticket on our Discord. We may need to check that you are the person concerned. Requests are currently handled by hand.",
      "You may also complain to a data protection supervisory authority, for example the one in your country of residence.",
    ],
  },
  {
    title: "11. Changes",
    items: [
      "We may update this policy when the service changes. The current version is always the one on this page.",
    ],
  },
];
