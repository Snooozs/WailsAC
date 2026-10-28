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

Aktiviere im Discord Developer Portal fuer die Anwendung **Server Members Intent** und fuer AI-Ticketnachrichten **Message Content Intent**. Der Bot braucht kein `Administrator`. Er braucht mindestens:

- `View Channels`, `Read Message History`, `Send Messages`, `Embed Links` und `Attach Files`
- `Manage Roles` nur fuer die bestehende Verifikation; seine hoechste Rolle muss ueber der Verified-Rolle liegen
- `Manage Channels` fuer Ticket-Erstellung, Loeschung und den Wechsel von der AI- in die Human-Kategorie

Die Discord-Anwendung selbst verwendet die Gateway-Intents `Guilds`, `Guild Members`, `Guild Message Reactions`, `Guild Messages` und `Message Content`.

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

## AI-Support und Human-Handoff

Der vorhandene Bot bleibt ein einzelner Prozess. Mit gesetztem `NVIDIA_API_KEY` entstehen neue Tickets in `AI_TICKET_CATEGORY_ID`; normale Nachrichten des Ticket-Erstellers werden mit dem konfigurierten Nemotron-Modell beantwortet. Bot-, Webhook-, Staff- und fremde Nachrichten loesen keine AI-Antwort aus.

```env
AI_TICKET_CATEGORY_ID=123456789012345678
HUMAN_TICKET_CATEGORY_ID=223456789012345678
SUPPORT_ROLE_IDS=323456789012345678

NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
NVIDIA_MODEL=nvidia/nemotron-3-ultra-550b-a55b
NVIDIA_API_KEY=
NVIDIA_CONTEXT_MESSAGES=30
NVIDIA_MAX_TOKENS=8192
NVIDIA_MAX_RETRIES=2
NVIDIA_RETRY_BASE_MS=1000
NVIDIA_MAX_CONCURRENT_REQUESTS=3
NVIDIA_TIMEOUT_MS=120000
```

Der Bot wartet standardmaessig bis zu zwei Minuten auf Nemotron, verwendet die letzten 30
Ticketnachrichten als Kontext und erlaubt 8192 Ausgabetokens. Sichtbares Modell-Reasoning ist
deaktiviert und es wird keine Thinking-Platzhalternachricht ins Ticket geschrieben. Endet eine
Antwort wegen des Tokenlimits, setzt der Bot sie bis zu zweimal automatisch fort und verteilt die
fertige Antwort bei Bedarf auf mehrere Discord-Nachrichten. Der Kontext kann mit
`NVIDIA_CONTEXT_MESSAGES` bis 100 und
das Ausgabelimit mit `NVIDIA_MAX_TOKENS` bis 16384 erhoeht werden.
Voruebergehende Netzwerk-, Timeout-, Rate-Limit- und 5xx-Fehler werden standardmaessig zweimal
mit exponentiellem Backoff wiederholt. Maximal drei Chats greifen gleichzeitig auf NVIDIA zu,
damit mehrere parallele Tickets das Cloud-Limit nicht unnoetig ausreizen.

Bei aktivierter NVIDIA-Integration sind beide unterschiedlichen Kategorie-IDs und mindestens eine Supportrolle Pflicht. Ohne `NVIDIA_API_KEY` bleibt das bisherige Human-Ticketsystem funktionsfaehig und verwendet `TICKET_CATEGORY_ID` beziehungsweise die automatisch angelegte Human-Kategorie.

Der bestehende `Close Ticket`-Button bleibt erhalten. `Talk to a human` und klar formulierte Anfragen in Deutsch oder Englisch benutzen dieselbe serverseitige Handoff-Funktion. Diese setzt zuerst den persistenten Status auf `HUMAN_SUPPORT`, verschiebt danach den Channel und pingt ausschliesslich `SUPPORT_ROLE_IDS`. Schlaegt die Verschiebung fehl, bleibt AI trotzdem ausgeschaltet. Gleichzeitige Button-/Text-Anfragen werden pro Ticket serialisiert und erzeugen nur eine Transition und einen Support-Ping.

Jede Rolle aus `SUPPORT_ROLE_IDS` und `ADMIN_ROLE_IDS` sieht jedes Ticket und kann darin lesen und schreiben. Eine neu eingetragene Rolle bekommt diese Rechte nach dem naechsten Bot-Start auch in allen bereits offenen Tickets: der Start gleicht jedes gespeicherte, noch offene Ticket ab und ergaenzt fehlende Overwrites. Rechte werden dabei nur hinzugefuegt, nie entfernt.

Bestehende Ticketdateien werden beim Start auf Store-Version 2 migriert. Ein Legacy-Ticket in der explizit konfigurierten AI-Kategorie wird zu `AI_SUPPORT`; jeder unbekannte oder nicht eindeutig zuordenbare Altbestand wird fail-closed zu `HUMAN_SUPPORT`. Human-Tickets werden vor Kontextaufbau und vor jedem NVIDIA-Aufruf ignoriert.

Das Modell erhaelt nur das schmale Tool `request_human_support` mit einem vordefinierten Grund. Es kann weder Channel-, Guild-, Kategorie- noch Rollen-IDs angeben. Die vorhandene Wails-API bleibt auf feste read-only `/wails`-Slash-Commands beschraenkt und wird dem Modell nicht als generischer Request-, SQL- oder Admin-Zugang bereitgestellt. Es existieren insbesondere keine AI-Tools fuer Unban, Ban-Erstellung, Lizenz-Aenderung, Account-Aenderung oder beliebige HTTP-Aufrufe.
