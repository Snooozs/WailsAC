export type Lang = "en" | "de";

/** Home page of each language. */
export const HOME: Record<Lang, string> = { en: "/", de: "/de" };

/** One FAQ answer. Text between backticks renders as inline code; `steps` is a numbered list and
 * `serverCfg` adds the copyable server.cfg block. `trialParagraphs` replace `paragraphs` while the free trial runs. */
export type FaqEntry = {
  question: string;
  paragraphs: string[];
  trialParagraphs?: string[];
  steps?: string[];
  serverCfg?: boolean;
  open?: boolean;
};

export const SERVER_CFG = `add_ace resource.Wails command allow
add_unsafe_child_process_permission "Wails"
add_unsafe_worker_permission "Wails"

ensure Wails`;

const en = {
  nav: { clips: "Clips", faq: "FAQ", access: "Get access", docs: "Docs", dashboard: "Dashboard", login: "Log in", register: "Register" },
  footer: { docs: "Docs", access: "Get access", transparency: "Transparency", terms: "Terms", privacy: "Privacy", other: { label: "Deutsch", href: "/de" } },
  copy: { idle: "Copy", copied: "Copied", failed: "Select it" },
  hero: {
    before: "The FiveM anticheat that ",
    emphasis: "proves",
    after: " every ban. Built to keep cheaters off your server, with a clip and a screenshot saved for every automated ban.",
    access: "Get access",
    clips: "Watch the clips",
    seenBefore: "Seen ",
    seenAfter: " times on TikTok",
  },
  clips: { title: "Cheaters getting cooked", views: "views on @wailsac.eu" },
  faqTitle: "Frequently asked questions",
  accessTitle: "Get access",
  access: {
    title: "Not for sale right now.",
    text: "Licenses can't be bought at the moment. If you want to run Wails on your server, join our Discord and open a ticket.",
    button: "Join the Discord",
    points: [
      "Every detection, no premium tier",
      "Web panel for all your servers",
      "Live console and player feed",
      "Multistream",
      "Bypass groups for staff",
      "Updates itself",
    ],
  },
  trial: {
    badge: "Beta",
    pill: "Free for every server until 31 December",
    heroCta: "Start free trial",
    title: "Completely free until 31 December.",
    text: "Wails is in beta, so every server runs it for free until 31 December 2026. Every detection and the full panel, no payment and no card. Grab a trial key on our Discord and redeem it in the panel.",
    button: "Get your free trial",
    fine: "Needs a verified Discord account that is at least 7 days old. Up to 3 trial licenses per account.",
  },
  pricing: {
    title: "Beta prices",
    text: "When the beta ends after 31 December, prices go up.",
    now: "Beta price",
    later: "After the beta",
    best: "Best value",
    plans: [
      { name: "1 month", now: "€15", later: "€15–20" },
      { name: "3 months", now: "€30", later: "€40" },
      { name: "Lifetime", now: "€80", later: "€120", best: true },
    ],
    note: "The shop isn't open yet, so licenses can't be bought online. Questions about a license? Open a ticket on our Discord. Prices after the beta aren't final.",
  },
  help: {
    title: "Need help?",
    text: "Get in touch if you have questions or suggestions. Please check the docs before you contact support.",
    docs: "Docs",
    discord: "Join the Discord",
  },
  faq: [
    {
      question: "How does installation work?",
      open: true,
      paragraphs: ["Four steps, no framework edits."],
      steps: [
        "Redeem your license in the panel and add your server IP.",
        "Unzip the resource as `resources/Wails`.",
        "Paste three lines into your `server.cfg`.",
        "Start the server. Wails connects and updates itself.",
      ],
      serverCfg: true,
    },
    {
      question: "Does it work with ESX / QBCore?",
      paragraphs: ["Yep. Wails is standalone and runs next to ESX, QBCore or whatever you're using. No framework edits needed."],
    },
    {
      question: "Will it lag my server?",
      paragraphs: ["No. It's built to run next to your framework with minimal overhead."],
    },
    {
      question: "What kinds of cheats does it catch?",
      paragraphs: [
        "Flying around, god mode, aim assist, spawning stuff, cheat menus and executors, server exploits and sketchy joins like VPNs or fresh accounts. You choose what's on, per server. Every detection is included, no premium tier.",
      ],
    },
    {
      question: "What if it bans the wrong guy?",
      paragraphs: [
        "Every automated ban comes with a clip and a screenshot, so you can check it yourself. If it was wrong, unban in one click. Put staff and testers in a bypass group so they never get hit.",
      ],
    },
    {
      question: "Does it catch [insert menu name]?",
      paragraphs: [
        "We don't name menus, cheaters read websites too. No anticheat catches literally everything. We just make cheating on your server a really bad idea.",
      ],
    },
    {
      question: "Does it update itself?",
      paragraphs: [
        "Yes. Wails connects to the license server on every start and updates itself, so there is nothing to download by hand.",
      ],
    },
    {
      question: "I run more than one server.",
      paragraphs: ["One license per server, because it's tied to your server IP. All your servers show up in the same panel."],
    },
    {
      question: "How do I get a license?",
      paragraphs: ["Licenses can't be bought right now. Join our Discord and open a ticket, we'll sort you out there."],
      trialParagraphs: [
        "Right now it's free: during the beta every server gets a free trial until 31 December 2026. Join our Discord, grab a trial key and redeem it in the panel.",
      ],
    },
  ] satisfies FaqEntry[],
};

const de: typeof en = {
  nav: { clips: "Clips", faq: "FAQ", access: "Zugang", docs: "Docs", dashboard: "Dashboard", login: "Anmelden", register: "Registrieren" },
  footer: { docs: "Docs", access: "Zugang", transparency: "Transparenz", terms: "Nutzungsbedingungen", privacy: "Datenschutz", other: { label: "English", href: "/" } },
  copy: { idle: "Kopieren", copied: "Kopiert", failed: "Markieren" },
  hero: {
    before: "Das FiveM Anticheat, das jeden Ban ",
    emphasis: "belegt",
    after: ". Hält Cheater von deinem Server fern und speichert zu jedem automatischen Ban einen Clip und einen Screenshot.",
    access: "Zugang bekommen",
    clips: "Clips ansehen",
    seenBefore: "Auf TikTok ",
    seenAfter: " mal angesehen",
  },
  clips: { title: "Cheater, die auffliegen", views: "Aufrufe auf @wailsac.eu" },
  faqTitle: "Häufige Fragen",
  accessTitle: "Zugang",
  access: {
    title: "Gerade nicht zu kaufen.",
    text: "Lizenzen kann man im Moment nicht kaufen. Wenn du Wails auf deinem Server nutzen willst, komm auf unseren Discord und öffne ein Ticket.",
    button: "Zum Discord",
    points: [
      "Alle Detections, keine Premium-Stufe",
      "Web-Panel für alle deine Server",
      "Live-Konsole und Spieler-Feed",
      "Multistream",
      "Bypass-Gruppen für dein Team",
      "Aktualisiert sich selbst",
    ],
  },
  trial: {
    badge: "Beta",
    pill: "Gratis für jeden Server bis 31. Dezember",
    heroCta: "Gratis testen",
    title: "Komplett gratis bis 31. Dezember.",
    text: "Wails ist in der Beta, deshalb läuft es bis zum 31. Dezember 2026 auf jedem Server gratis. Alle Detections und das ganze Panel, ohne Zahlung und ohne Karte. Hol dir auf unserem Discord einen Testschlüssel und löse ihn im Panel ein.",
    button: "Gratis-Test holen",
    fine: "Du brauchst einen verifizierten Discord-Account, der mindestens 7 Tage alt ist. Bis zu 3 Testlizenzen pro Account.",
  },
  pricing: {
    title: "Beta-Preise",
    text: "Wenn die Beta nach dem 31. Dezember endet, steigen die Preise.",
    now: "Beta-Preis",
    later: "Nach der Beta",
    best: "Bestes Angebot",
    plans: [
      { name: "1 Monat", now: "15 €", later: "15–20 €" },
      { name: "3 Monate", now: "30 €", later: "40 €" },
      { name: "Lifetime", now: "80 €", later: "120 €", best: true },
    ],
    note: "Den Shop gibt es noch nicht, Lizenzen kann man nicht online kaufen. Fragen zu einer Lizenz? Öffne ein Ticket auf unserem Discord. Die Preise nach der Beta stehen noch nicht fest.",
  },
  help: {
    title: "Brauchst du Hilfe?",
    text: "Melde dich bei Fragen oder Vorschlägen. Schau bitte zuerst in die Docs, bevor du den Support anschreibst.",
    docs: "Docs",
    discord: "Zum Discord",
  },
  faq: [
    {
      question: "Wie funktioniert die Installation?",
      open: true,
      paragraphs: ["Vier Schritte, ohne Änderungen an deinem Framework."],
      steps: [
        "Löse deine Lizenz im Panel ein und trag deine Server-IP ein.",
        "Entpacke die Resource als `resources/Wails`.",
        "Füge drei Zeilen in deine `server.cfg` ein.",
        "Starte den Server. Wails verbindet sich und aktualisiert sich selbst.",
      ],
      serverCfg: true,
    },
    {
      question: "Läuft es mit ESX / QBCore?",
      paragraphs: ["Ja. Wails ist standalone und läuft neben ESX, QBCore oder was du sonst nutzt. Am Framework musst du nichts ändern."],
    },
    {
      question: "Laggt mein Server dadurch?",
      paragraphs: ["Nein. Wails ist dafür gebaut, mit wenig Last neben deinem Framework zu laufen."],
    },
    {
      question: "Welche Cheats erkennt es?",
      paragraphs: [
        "Rumfliegen, Godmode, Aim-Assist, Spawnen von Sachen, Cheat-Menüs und Executor, Server-Exploits und verdächtige Joins wie VPNs oder frische Accounts. Du entscheidest pro Server, was an ist. Jede Detection ist dabei, es gibt keine Premium-Stufe.",
      ],
    },
    {
      question: "Was, wenn es den Falschen bannt?",
      paragraphs: [
        "Zu jedem automatischen Ban gibt es einen Clip und einen Screenshot, du kannst ihn also selbst prüfen. War er falsch, hebst du ihn mit einem Klick auf. Steck dein Team und deine Tester in eine Bypass-Gruppe, dann trifft es sie nie.",
      ],
    },
    {
      question: "Erkennt es [Name vom Menü]?",
      paragraphs: [
        "Wir nennen keine Menüs, Cheater lesen auch Webseiten. Kein Anticheat erkennt wirklich alles. Wir sorgen dafür, dass Cheaten auf deinem Server eine richtig schlechte Idee ist.",
      ],
    },
    {
      question: "Aktualisiert es sich selbst?",
      paragraphs: [
        "Ja. Wails verbindet sich bei jedem Start mit dem Lizenzserver und aktualisiert sich, du musst nichts von Hand herunterladen.",
      ],
    },
    {
      question: "Ich habe mehr als einen Server.",
      paragraphs: ["Eine Lizenz pro Server, weil sie an deine Server-IP gebunden ist. Alle deine Server stehen im selben Panel."],
    },
    {
      question: "Wie bekomme ich eine Lizenz?",
      paragraphs: ["Lizenzen kann man gerade nicht kaufen. Komm auf unseren Discord und öffne ein Ticket, dort klären wir das."],
      trialParagraphs: [
        "Gerade ist es gratis: In der Beta bekommt jeder Server bis zum 31. Dezember 2026 eine kostenlose Testlizenz. Komm auf unseren Discord, hol dir einen Testschlüssel und löse ihn im Panel ein.",
      ],
    },
  ],
};

export const LANDING_COPY: Record<Lang, typeof en> = { en, de };

/** The FAQ as shown right now: answers switch back from their trial wording once the trial is over. */
export function landingFaq(lang: Lang, trial: boolean): FaqEntry[] {
  return LANDING_COPY[lang].faq.map(({ trialParagraphs, ...entry }) =>
    trial && trialParagraphs ? { ...entry, paragraphs: trialParagraphs } : entry,
  );
}

/** FAQ text without the inline code markers, for structured data. */
export function faqPlainText(entry: FaqEntry): string {
  const steps = (entry.steps ?? []).map((step, index) => `${index + 1}. ${step}`);
  return [...entry.paragraphs, ...steps].join(" ").replace(/`/g, "");
}
