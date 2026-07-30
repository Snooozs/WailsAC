# Wails Discord Bot

Ein einzelner Discord.js-Bot fuer Wails: Verifikation, Support-Tickets und sichere Status-/Ban-Abfragen ueber die bestehende Wails-API. Er ersetzt die getrennten Vorgängerbots, ohne deren Tokens, Webhooks oder altes MySQL-Schema zu uebernehmen.

## Start

```powershell
cd C:\Users\Admin\Documents\GitHub\WailsAC-newww\discord-bot
npm install
Copy-Item .env.example .env
# .env mit den Discord-IDs und dem Bot-Token ausfuellen
npm start
```

Aktiviere im Discord Developer Portal fuer die Anwendung **Server Members Intent**. Der Bot braucht mindestens die Berechtigungen `View Channels`, `Read Message History`, `Send Messages`, `Embed Links`, `Attach Files`, `Manage Roles` (nur Verifikation) und `Manage Channels` (nur Tickets). Seine hoechste Rolle muss ueber der Verified-Rolle liegen.

`DISCORD_GUILD_ID` sorgt beim Einrichten fuer sofort sichtbare Guild-Commands. Ohne den Wert werden globale Commands registriert, deren Verteilung bei Discord dauern kann.

## Befehle

- `/rulesetup` richtet die Rules-Gate ein und nimmt automatisch die zuletzt geschriebene Nachricht des gewaehlten Channels. Rufe als Bot-Owner/Discord-Administrator einfach `/rulesetup channel:#rules` auf. Standard ist der gruene Haken `✅`; ein anderes Emoji kann optional gesetzt werden.
- Erst nachdem ein Mitglied auf genau diese Nachricht mit `✅` reagiert hat, vergibt der **Verify**-Button `VERIFIED_ROLE_ID`. Entfernt das Mitglied die Reaktion spaeter, entfernt der Bot die Rolle sofort. Beim Start und direkt nach `/rulesetup` gleicht der Bot bestehende Verified-Rollen ebenfalls ab.
- `/verifysetup` postet den **Verify**-Button.
- `/ticketsetup`, `/close`, `/closetickets`, `/mytickets`, `/alltickets` verwalten persistente Support-Tickets.
- `/message`, `/serverinfo`, `/ping`, `/licensede`, `/licenseen` uebernehmen die Kommunikationsfunktionen des bisherigen Bots.
- `/wails stats`, `/wails bans`, `/wails player`, `/wails api-usage` lesen ausschliesslich die vorhandene Wails-`/v1`-API. Dafuer muessen `WAILS_API_BASE_URL`, `WAILS_API_KEY` und `WAILS_API_SECRET` gesetzt sein. Diese Antworten sind auf Support/Admins beschraenkt und ephemeral.

Die bisherigen MySQL-Schreibbefehle werden bewusst nicht uebernommen: Das Wails-Panel nutzt ein anderes PostgreSQL/Prisma-Modell und stellt Admin-Aenderungen ueber die abgesicherte Panel-Oberflaeche bereit. Der Bot verwendet daher keine Datenbank-Root-Zugangsdaten und keine veralteten Tabellen.

Ticket-Zuordnungen und die Rules-Gate liegen lokal in `data/tickets.json`, werden atomar gespeichert und nach einem Neustart weiter ueber die gleichen Button-IDs verarbeitet. Das Logo unter `assets/wails-logo.png` wird als Discord-Anhang in den Embeds verwendet.
