# Datenverarbeitung im Wails Anticheat — technische Bestandsaufnahme

Stand 2026-09-20, aus dem Quellcode gelesen (Prisma-Schema, Ingress-Handler, Wartungsjobs, Discord-Bot).
Das ist die **Faktenbasis** für Datenschutzerklärung, AVV-Vorlage und Löschkonzept — kein Rechtstext und
kein Rechtsrat. Nicht geprüft: die Produktivkonfiguration (welche Env-Werte gesetzt sind), der
Hosting-Anbieter, ob Cloudflare tatsächlich vor dem Ingress steht (AGENTS.md erwähnt es, das Repo
belegt es nicht). Wer das ausformuliert, sollte diese drei Punkte zuerst klären.

## Zwei Betroffenengruppen, zwei Rollen

| Gruppe | Wer | Rolle von Wails |
|---|---|---|
| Panel-Nutzer | Kunden, Admins, Mitglieder | vermutlich Verantwortlicher |
| Spieler auf Kundenservern | Personen, die sich mit einem geschützten FiveM-Server verbinden | vermutlich Auftragsverarbeiter des Serverbetreibers (AVV nötig) |

Die Spieler kennen Wails nicht. Die Information der Spieler muss der Serverbetreiber leisten; Wails
sollte ihm dafür einen Textbaustein liefern.

## Was gespeichert wird

**Panel-Nutzer** (`User`, `Account`, `Session`, `TwoFactor`, `Member`, `AuditEvent`): Anmeldung nur
über Discord-OAuth, E-Mail/Passwort ist abgeschaltet, also gibt es keine Passwörter. Benutzername,
Anzeigename, E-Mail und Profilbild-URL kommen aus dem Discord-Profil und werden bei jedem Login
überschrieben; dazu die Discord-Konto-Verknüpfung, ein TOTP-Geheimnis bei aktivierter 2FA, pro
Sitzung IP-Adresse und User-Agent, die Discord-ID von Mitgliedern und ein Audit-Protokoll aller
Panel-Aktionen mit IP und User-Agent. Es gibt keinen E-Mail-Versand.

**Spieler** (`Player`, `PlayerIdentifier`, `PlayerSession`): Spielername, Rockstar-License,
erster/letzter Join, Spielzeit, pro Sitzung Join/Leave/Dauer/Drop-Grund. Dazu eine dauerhafte
Identifier-Historie mit Erst-/Letztsichtung und Zähler für `STEAM`, `DISCORD`, `LICENSE`, `LICENSE2`,
`FIVEM`, `XBL`, `LIVE`, **`IP`** und **`HWID`** (Hardware-Tokens und Client-Fingerprints).

**Bans** (`Ban`, `BanIdentifier`, `BanIdentifierAlias`): Grund, Detection-Typ, wer gebannt hat, ein
unveränderlicher Identifier-Snapshot zum Bannzeitpunkt und später ergänzte Alias-Identifier. Die IP
geht in die Durchsetzung nur, wenn `BanIpAddress` an ist; in der Player-Historie steht sie
unabhängig davon.

**Evidence:** pro automatischem Ban ein Video (3 s Vorlauf, 2 s Nachlauf, Bildschirminhalt des
Spielers) plus ein daraus abgeleiteter Screenshot. Ablage lokal auf der Ingress-Platte oder, bei
`EVIDENCE_BACKEND=drive`, in Google Drive (Konto mit Scope `drive.file`).

**Logs und Tickets:** `ServerLog` (Spielername, Meldung), `DevLogBatch` (verschlüsselt, pro
Server/Spieler), Panel-Support-Tickets mit Nachrichten (`Ticket`, `TicketMessage`) und archivierte
Transkripte (`TicketTranscript`). Discord-Bot-Tickets liegen in Discord selbst.

**Nur flüchtig:** Live-Position, Gesundheit, Ping und Status jedes Spielers alle 2 s, in Redis mit
10 s Lebensdauer, nie in Postgres. Multistream-Video wird nur live über WebRTC gezeigt und nicht
gespeichert; ein selbst gehosteter TURN-Server (coturn) sieht dabei die IPs beider Seiten.

## Wohin Daten das System verlassen

| Empfänger | Was | Wann |
|---|---|---|
| Discord | OAuth-Login; Ban-/Log-Embeds über Webhooks (Server-IP und Spieler-IP-Identifier nur mit `ShowIpAddress`); Bot-Tickets; Avatar-Abruf im Browser des Nutzers | immer bzw. wenn Webhooks/Bot konfiguriert |
| Google (Drive) | Evidence-Videos und -Screenshots | nur bei `EVIDENCE_BACKEND=drive` |
| NVIDIA (`integrate.api.nvidia.com`) | Ticket-Nachrichten als KI-Kontext, Standard 30, maximal 100 Nachrichten pro Anfrage | nur wenn der Bot mit `NVIDIA_API_KEY` läuft |
| Heleket | Zahlungsdaten der Krypto-Zahlung | beim Kauf |
| Hosting-Anbieter | alles auf dem Produktivserver | immer |
| Cloudflare | vermutlich Ingress-Verkehr | ungeklärt, siehe oben |

Drittlandübermittlung (mindestens Google, NVIDIA, Discord) muss in der Datenschutzerklärung und im
AVV mit Garantie (DPF/SCC) stehen.

## Aufbewahrung — Ist-Stand

- **Automatisch gelöscht:** `ServerMetrics` und `GlobalStats` nach 90 Tagen; verwaiste
  Evidence-Captures stündlich. Panel-Support-Tickets werden 7 Tage nach dem Schließen ins
  Transkript-Archiv überführt und gelöscht — das ist eine Umlagerung, das Archiv selbst hat keine
  Löschfrist.
- **Evidence:** an den Ban gekoppelt, keine Frist. `wails unban` löscht sie. Bans laufen nur ab,
  wenn `expiresAt` gesetzt ist.
- **Ohne automatische Löschung:** `Player`, `PlayerIdentifier`, `PlayerSession`, `ServerLog`,
  `DevLogBatch`, `TicketTranscript`. Sie verschwinden nur mit der Lizenz (Cascade) oder dem Konto.
- **`AuditEvent` überlebt Konto- und Lizenzlöschung absichtlich** (kein Foreign Key, append-only).
  Das kollidiert mit einem Löschbegehren, solange es keine Pseudonymisierungsregel gibt.
- **Es gibt keinen Endpunkt und keine Panel-Funktion**, um die Daten *einer* Person zu exportieren
  oder zu löschen. Auskunfts- und Löschbegehren wären heute Handarbeit in der Datenbank.

## Entscheidungen, die nur ihr treffen könnt

1. Rollenverteilung bestätigen und die AVV-Vorlage für Serverbetreiber beauftragen.
2. Rechtsgrundlage und Erforderlichkeit dokumentieren, besonders für `HWID`/Fingerprints, IP-Historie
   und Video-Evidence (berechtigtes Interesse an Cheat-Abwehr ist die naheliegende Linie, aber das
   entscheidet ein Anwalt).
3. Löschfristen festlegen für Player-Historie, Logs, Transkripte und Evidence. „Unbefristet, solange
   der Ban existiert“ ist eine Entscheidung, die aufgeschrieben gehört.
4. `AuditEvent`: Pseudonymisierung bei Kontolöschung oder eine Frist.
5. Wer beantwortet Auskunfts- und Löschbegehren von Spielern, und braucht das Panel dafür eine
   Funktion?
6. Hinweis an Ticket-Ersteller, dass ihre Nachrichten an NVIDIA gehen, oder die KI-Funktion für
   EU-Kunden abschalten.
7. Impressum und Datenschutzerklärung mit Betreiberdaten veröffentlichen — die stehen nicht im
   Repo und dürfen nicht erraten werden.
