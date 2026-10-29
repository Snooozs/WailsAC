# Anfragen an Vergleichsseiten (Stand 2026-10-29)

Alles hier steht schon öffentlich auf wailsac.eu oder im Discord. Keine Erkennungsdetails, keine Erkennungsraten,
keine Aussagen über andere Anticheats, kein Preis nach der Beta (nur „free during the public beta until 31 December
2026, pricing after the beta not announced yet“), offen sagen, dass wir der Anbieter sind. Unterschrift immer
„snoozs“ vom Wails-Team, Testlizenz über https://discord.gg/wails („open a ticket and mention this mail“).

Absender: support@wailsac.eu (Panel → Admin → Mail → New mail). Antworten und Bounces landen im Panel unter Mail
(Inbox bzw. Reports & bounces). Solange Gmail unsere Mails noch oft als Spam einsortiert, nach einer Woche ohne
Antwort dieselbe Mail noch einmal von einer normalen Adresse schicken.

## Versandprotokoll

| Datum | Seite | Weg | Stand |
|---|---|---|---|
| 2026-10-29 | FiveMonitor, „Best FiveM anticheat in 2026: an honest comparison“ | Mail an info@asdsolutions.es über das Panel | gesendet, kein Bounce bei der Prüfung direkt danach |
| 2026-10-29 | XGamingServer, „FiveM Anticheat Guide: Options, Setup & Layered Protection (2026)“ | Gast-Ticket auf billing.xgamingserver.com, Abteilung General Enquiries, Antwortadresse support@wailsac.eu | Ticket #926355 angelegt, Bestätigungsmail war direkt danach noch nicht im Panel |
| 2026-10-29 | VeryCloud, „Install an anticheat on your FiveM server“ | Mail an contact@verycloud.fr (Adresse für Partner, Reseller und Presse auf verycloud.fr/en-US/contact) | **gebounct:** `550 5.7.1 … client [5.175.192.21] blocked using b.barracudacentral.org`. Nicht angekommen |
| 2026-10-29 | VeryCloud (zweiter Weg) | Gast-Ticket auf manager.verycloud.fr, Abteilung Service Commercial, Antwortadresse support@wailsac.eu, derselbe Text („mention this message“ statt „this mail“) | Ticket #FSC-648115 angelegt. Antworten kommen per Mail an; eine Antwort von uns per Mail scheitert an derselben Sperre, also über die Ticket-Ansicht antworten |
| 2026-10-29 | CyberNex, „FiveM Anti-Cheat Guide - Protect Your RP Server from Cheaters“ | Mail an support@cybernex.lk (cybernex.lk/contact) | gesendet, kein Bounce bei der Prüfung direkt danach |

Geprüft und verworfen (2026-10-29): der Medium-Artikel „FiveM Anticheat Comparison 2026: I Tested Every Major
Option“ (Autor schreibt selbst, dass er an Fiveuxe beteiligt ist), fivemcoach.com (nennt eine Partnerschaft mit
ZeroTrust, Seite war nicht erreichbar), agencyg.de (nennt kein einziges Anticheat), supercraft.host (nennt keine
Anticheats), dazu alle Seiten von Anticheat-Anbietern selbst (Electron, WaveShield, Fiveuxe, BlackGuard,
FairShield, ZeroTrust).

## Faktenprüfung vor dem Versand (2026-10-29)

- wailsac.eu sagt „Not for sale right now“ und nennt die kostenlose Beta bis 31.12. nicht. Das steht nur im
  Discord (Trial-Panel und Bot-Wissen). Der Discord-Bot nennt auf Nachfrage außerdem eine Preisliste
  (15/30/80 EUR); wer dort fragt, sieht also Preise, obwohl die Mails „not announced yet“ sagen.
- Clip und Screenshot: die Startseite sagt „for every automated ban“, das Bot-Wissen „can carry“. In den Mails
  steht deshalb „recorded with automated bans“.
- FXServer 14317 und OneSync stehen nicht auf der Website, nur in `docs/customer-setup.md` und im Bot-Wissen.
- Multistream (bis zu 16 Streams) ist auf der Website genannt, ein Stream mit einem echten fremden Spieler ist
  laut AGENTS.md aber noch nie gelaufen (Livetest 2026-10-26 schwarz). Wer das testet, sieht wahrscheinlich kein
  Bild.

---

## 1. FiveMonitor (gesendet 2026-10-29)

**An:** info@asdsolutions.es (ASD Solutions SL, Adresse aus der Datenschutzerklärung von FiveMonitor)
**Betreff:** Wails Anticheat for your FiveM anticheat comparison

```
Hi Pedro and the FiveMonitor team,

I'm snoozs from the Wails Anticheat team (https://wailsac.eu), a FiveM anticheat. I read your "Best FiveM anticheat in 2026" comparison and liked that every row in the table names its source. Your article says vendors are welcome to send corrections, so here are our facts in the same columns, in case you want to add us. To be upfront: we're the vendor, so treat this as a vendor statement and check it against our site.

- Anticheat: Wails Anticheat
- Website: https://wailsac.eu (docs: https://wailsac.eu/docs)
- Monthly / Lifetime: free during our public beta, until 31 December 2026. Pricing after the beta hasn't been announced yet. Licences currently come through our Discord, not a shop.
- Stands out for:
  - a short video clip and a screenshot recorded with automated bans, viewable in the web panel, where the ban can also be lifted
  - Multistream: up to 16 live player streams at once, with ban and kick from the stream
  - every detection included, no premium tier; each server switches detections on and off itself
  - one web panel for all your servers: live console, live player list and map, ban management, bypass groups for staff, Discord webhook logs
  - standalone, runs next to ESX, QBCore and others without framework edits, and updates itself
- Requirements: FXServer artifact 14317 or newer, OneSync enabled, three permission lines in server.cfg
- Source: vendor statement, checked against https://wailsac.eu on 29 October 2026

We don't publish detection-rate numbers, for the same reason you give in the article: nobody outside a vendor could verify them.

If you want to try it yourselves before listing anything, we'll set you up with a free licence: join https://discord.gg/wails, open a ticket and mention this mail.

Thanks for keeping that page honest.

snoozs
Wails Anticheat team · https://wailsac.eu
```

---

## 2. XGamingServer (gesendet 2026-10-29, Ticket #926355)

**Weg:** Kontaktlink auf xgamingserver.com → Gast-Ticket auf billing.xgamingserver.com (mit Cloudflare-Prüfung, die
ein Mensch anklicken muss). Name „snoozs“, E-Mail support@wailsac.eu, Abteilung General Enquiries, Priorität Medium.
**Betreff:** Suggestion for your FiveM anticheat guide: Wails Anticheat

```
Hi,

your FiveM anticheat guide (https://xgamingserver.com/blog/fivem-anticheat-guide/) has a "Quick comparison" section. Could you consider adding Wails Anticheat (https://wailsac.eu)? Short version:

- free during our public beta, until 31 December 2026; pricing after the beta not announced yet
- a short clip and a screenshot recorded with automated bans
- Multistream with up to 16 live player streams
- every detection included, no premium tier
- standalone (runs next to ESX, QBCore and others), needs OneSync and FXServer artifact 14317 or newer, updates itself

We're the vendor, so please check everything against https://wailsac.eu. If you'd like to test it, we'll give you a free licence: join https://discord.gg/wails, open a ticket and mention this message.

snoozs, Wails Anticheat team
```

---

## 3. VeryCloud (Mail gebounct, danach als Ticket #FSC-648115 gesendet, 2026-10-29)

Unsere Server-IP steht auf der Barracuda-Sperrliste. Die Austragung über barracudacentral.org/rbl/removal-request
verlangt eine Telefonnummer und Name und E-Mail des „Barracuda Customer“, sie ist deshalb nicht gestellt.

**An:** contact@verycloud.fr (Bounce), danach Ticket-Formular manager.verycloud.fr → Service Commercial
**Betreff:** Wails Anticheat for your FiveM anticheat article

```
Hi VeryCloud team,

I'm snoozs from the Wails Anticheat team (https://wailsac.eu), a FiveM anticheat. Your docs article "Install an anticheat on your FiveM server" (https://verycloud.fr/en-US/docs/article/fivem-anticheat) has a solutions comparison table. If you update it, could you consider adding Wails? In the same columns:

- AC: Wails Anticheat
- Price: free during our public beta, until 31 December 2026. Pricing after the beta hasn't been announced yet.
- Type: commercial, standalone, with a web panel; runs next to ESX, QBCore and others and updates itself
- Note: a short clip and a screenshot recorded with automated bans, which helps with the appeal step your article describes; up to 16 live player streams at once; every detection included, no premium tier

Requirements, if useful: FXServer artifact 14317 or newer and OneSync enabled.

We're the vendor, so please check everything against https://wailsac.eu. If you'd like to test it on one of your servers, we'll set you up with a free licence: join https://discord.gg/wails, open a ticket and mention this mail. No obligation to say anything nice about it.

snoozs
Wails Anticheat team · https://wailsac.eu
```

---

## 4. CyberNex (gesendet 2026-10-29)

**An:** support@cybernex.lk
**Betreff:** Wails Anticheat for your FiveM anti-cheat guide

```
Hi Roshan and the CyberNex team,

I'm snoozs from the Wails Anticheat team (https://wailsac.eu), a FiveM anticheat. I read your "FiveM Anti-Cheat Guide - Protect Your RP Server from Cheaters" (https://cybernex.lk/blog/fivem-anticheat-guide). If you update it, could you consider adding Wails as another option? Short version:

- free during our public beta, until 31 December 2026; pricing after the beta not announced yet
- a short clip and a screenshot recorded with automated bans, which fits your "never unban without evidence" rule
- up to 16 live player streams at once, with ban and kick from the stream
- every detection included, no premium tier
- standalone, runs next to ESX, QBCore and others, needs OneSync and FXServer artifact 14317 or newer, updates itself

We're the vendor, so please check everything against https://wailsac.eu. If you'd like to test it, we'll set you up with a free licence: join https://discord.gg/wails, open a ticket and mention this mail. No obligation to say anything nice about it.

snoozs
Wails Anticheat team · https://wailsac.eu
```

---

## 5. Allgemeine Vorlage (andere Seiten, YouTuber, Server-Listen)

**Englisch**

```
Hi [Name],

I'm snoozs from the Wails Anticheat team (https://wailsac.eu), a FiveM anticheat. It's free during our public beta until 31 December 2026; pricing after the beta hasn't been announced yet. Every automated ban records a short clip and a screenshot, you can watch up to 16 players live, and every detection is included. If you'd like to test it for [your comparison / a video / your list], we'll set you up with a free licence: join https://discord.gg/wails, open a ticket and mention this mail. No obligation to say anything nice about it. To be upfront: we're the vendor.

snoozs · Wails Anticheat team · https://wailsac.eu
```

**Deutsch**

```
Hi [Name],

ich bin snoozs vom Team von Wails Anticheat (https://wailsac.eu), einem FiveM Anticheat. Während der öffentlichen Beta bis 31. Dezember 2026 ist es kostenlos; Preise für die Zeit danach sind noch nicht angekündigt. Zu automatischen Bans werden ein kurzer Clip und ein Screenshot gespeichert, du kannst bis zu 16 Spieler live ansehen, und alle Detections sind dabei. Wenn du es für [deinen Vergleich / ein Video / deine Liste] testen willst, richten wir dir eine kostenlose Lizenz ein: komm auf https://discord.gg/wails, öffne ein Ticket und erwähne diese Mail. Du musst danach nichts Bestimmtes darüber sagen. Damit es klar ist: wir sind der Anbieter.

snoozs · Wails-Anticheat-Team · https://wailsac.eu
```
