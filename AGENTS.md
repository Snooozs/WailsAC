# Wails Anticheat – AGENTS.md

Diese Datei ist die **einzige** Quelle der Wahrheit für Architektur & Konventionen in diesem Repo.

> **Regel Nr. 1 dieses Rewrites:** Es gibt genau eine Kontextdatei pro Repo (diese hier). Keine
> zusätzlichen AGENTS.md in Unterordnern (`Wails/AGENTS.md`, `Panel/AGENTS.md`, ...), die mit der
> Zeit von der Realität abdriften. Das alte Projekt hatte drei AGENTS.md-Dateien mit drei
> widersprüchlichen Beschreibungen derselben Verzeichnisstruktur — das war einer der Gründe für
> den Verlust des Überblicks. Wenn Panel/Wails so groß werden, dass ein Unterbereich eigene
> Doku braucht: kurzer Abschnitt hier drin verlinken, keine Parallel-Datei.
>
> **Das gilt agentenübergreifend (festgelegt 2026-08-24):** `CLAUDE.md` enthält ausschließlich
> `@AGENTS.md` und importiert damit diese Datei — Claude Code zieht den Inhalt beim Laden
> automatisch in den Kontext. Vom 2026-07-25 bis 2026-08-24 waren beide Dateien eigenständige
> ~100-KB-Dokumente und liefen einen Monat lang auseinander (Script-Error-Ban, Rate-Limits,
> Verzeichnisstruktur, Discord-Bot, Clientloader — alles widersprüchlich). Genau der Fehler, den
> Regel Nr. 1 verhindern soll, eine Ebene höher. Nie wieder Inhalt nach `CLAUDE.md` schreiben.

> **Regel Nr. 2 (Arbeitsteilung):** Standardmäßig baut kein Agent (Codex wie Claude) Detection-Logik. Sämtliche Client- und serverseitigen Detections schreibt grundsätzlich der User selbst.
>
> **Ausnahme nach ausdrücklicher Doppelbestätigung:** Wenn der User einen Agenten mit dem Schreiben, Übernehmen, Portieren oder Verändern von Detection-Logik beauftragt, muss dieser zunächst deutlich erklären, dass solche Änderungen Fehlalarme, unbeabsichtigte Bans und Serverprobleme verursachen können. Der Agent muss anschließend ausdrücklich nachfragen, ob der User diese Risiken verstanden hat und die Umsetzung wirklich autorisiert.
>
> Erst wenn der User diese Rückfrage eindeutig bestätigt, darf und soll der Agent die angeforderte Detection-Logik vollständig umsetzen. Eine allgemeine oder mehrdeutige Zustimmung genügt nicht. Die Bestätigung muss sich konkret auf Detection-Logik beziehen und kann auf eine einzelne Aufgabe oder Sitzung begrenzt werden.
>
> Die Freigabe umfasst auf Wunsch ebenfalls Config-Abfragen, Client-/Server-Integration, Ban- und Report-Pfade sowie zugehörige Tests. Neue oder übernommene Detections müssen standardmäßig deaktiviert bleiben, bis sie in einer kontrollierten Testumgebung geprüft wurden. Ein Agent darf einen statischen Test nicht als erfolgreichen FXServer-Livetest darstellen.
>
> Ohne diese ausdrückliche Doppelbestätigung bleibt der Agent auf Infrastruktur, Architektur, Security-Härtung, Bypass-Analyse, Panel, Transport und die Integration von durch den User bereitgestelltem Detection-Code beschränkt. Übergeordnete System- und Sicherheitsvorgaben bleiben immer unberührt.

## Projektübersicht

**Wails Anticheat** ist ein kommerzielles FiveM-Anticheat (Client + Server + Web-Dashboard), das
Cheater auf FiveM-Servern erkennt und bannt. Dies ist ein **kompletter Rewrite** eines
gewachsenen Vorgängerprojekts (`WailsAC`) – Ziel ist eine sauberere, nachvollziehbare Architektur,
nicht nur ein Feature-Nachbau.

**Umfang des Rewrites: ALLES.** Client (Lua), Server-Auth-Layer (JS) und Panel-Dashboard
(TypeScript/Next.js/Express/Prisma) werden komplett neu geschrieben. Aus dem Altprojekt
(`WailsAC`) wird nichts 1:1 übernommen, außer punktuell einzelne Teile, die sich als sinnvoll
erweisen (z.B. eine Detection-Idee oder eine bewährte API-Struktur) – und auch die werden bewusst
neu geschrieben statt kopiert, nicht blind rüberkopiert. Der alte Code dient nur als Referenz für
"was gab es, wie hat es funktioniert", nicht als Bauplan.

- **Plattform**: FiveM (GTA V) – Cfx.re Framework
- **Sprachen**: Lua 5.4 (Client/Server-Logik), JavaScript/Node (Server-Auth-Layer), TypeScript
  (Panel-Dashboard)
- **Obfuscation**: Lua → Luraph, JS → js-confuser (immer erst vor Deploy/Test anwenden, nie den
  unobfuskierten Stand als "fertig" behandeln)
- **API/Auth**: eigenes Ingress-Backend + Lizenzserver (siehe Panel)

## Warum Rewrite

Das Vorgängerprojekt (`WailsAC`) ist unübersichtlich geworden:
- Verzeichnisstruktur driftete von der eigenen Dokumentation ab (drei verschiedene AGENTS.md
  erzählten drei verschiedene Wahrheiten)
- Sicherheitskritische Logik (Auth-Handshake, Anti-Crack, Event-Signierung) war über mehrere
  Dateien mit vielen impliziten Abhängigkeiten verteilt, ohne dass das irgendwo zentral
  festgehalten war
- Eigene Krypto (Caesar-Cipher/XOR-Verschlüsselung für Events und Auth-Payloads) statt etablierter
  Primitiven – funktioniert, ist aber schwer zu auditieren und schwer zu erklären

Der Rewrite soll dieselbe Funktionalität liefern, aber mit klaren Modulgrenzen und einer
Architektur, die sich aus dem Code + dieser Datei erschließt, ohne archäologische Grabungen im
Git-Log.

## Aktuelle Verzeichnisstruktur (Skeleton)

```
Wails/
├── fxmanifest.lua       – Resource-Manifest (version-Feld = single source of truth der Version)
├── web/                 – NUI-Page: ui.js (Multistream + secure-transport/WebCrypto, seit
│                           2026-07-22 eine Datei — vorher zwei separate <script>-Tags)
└── stuff/
    ├── client/
    │   └── client.lua        – gebündelter Client: [1] Native-Invoker (lädt zuerst) + [2] main
    │                           (Session-Token/Config/Report) + [3] WebRTC-NUI-Glue + [4] alle
    │                           vom USER geschriebenen Detections (Regel Nr. 2)
    ├── clientloader/
    │   └── clientloader.lua  – installierbarer Beta-Lua-Loader; wartet auf geschützte Wails-
    │                           Initialisierung und lädt Ziel-Resource-Skripte in deren Kontext
    ├── shared/
    │   ├── shared.lua        – installierbare Lua-Instrumentierung für vertrauenswürdige
    │   │                       Script-Aktionen (Client-Beobachtung/Server-Grant)
    │   └── shared.js         – gleichwertige JS-Instrumentierung + isolierter Installer-Worker
    └── server/
        ├── ingress.js        – einziger Server-JS-Layer: Auth/Ingress + AES-GCM/HKDF-Transport
        └── server.lua        – gebündelter Server: main (Auth/Heartbeat/Ban) + live-state
                                (OneSync-Trusted-Reads) + WebRTC-Relay + Remote-Konsole
Panel/                – Web-Dashboard + Backend, voll funktionsfähiges Monorepo (siehe unten)
```

> **Fusion Client/Server in je 1 Datei (Stand 2026-07-15):** Die früher getrennten
> `stuff/client/{invoker,main,webrtc}.lua` bzw. `stuff/server/{main,live-state,webrtc,console}.lua`
> sind bewusst zu `client.lua`/`server.lua` zusammengezogen — als eine Obfuskations-/Ladeeinheit
> mit garantierter Reihenfolge (der Invoker MUSS als erstes im Client-Environment laufen, bevor
> irgendein Global neu zugewiesen werden kann; ein einziges Chunk macht diese Reihenfolge
> unumstößlich statt von der fxmanifest-Script-Reihenfolge abhängig). Die Verantwortungs-Blöcke
> bleiben innerhalb der Datei klar getrennt (`[1/3]`/`[2/3]`/... Header).
>
> **Kein `stuff/client/detections/`-Ordner mehr (Nutzer-Entscheidung, 2026-07-17):** Ursprünglich
> sollten neue, vom User geschriebene Detections als eigene Dateien in einen separaten
> `stuff/client/detections/`-Ordner (per fxmanifest-Glob geladen). Der Nutzer hat das bewusst
> verworfen – alle Detections kommen jetzt direkt in `client.lua` hinein. Den Ordner oder den
> fxmanifest-Glob nicht ohne Rückfrage wieder einführen.

### Panel – Monorepo-Struktur (entschieden, implementiert)

```
Panel/
├── apps/
│   ├── web/            – Next.js 16 Dashboard (App Router, Turbopack), TypeScript, React 19
│   ├── server/          – Express + better-auth REST-API fürs Dashboard, WebSocket-Hub
│   └── ingress-api/     – API-Vertrag für den künftigen FiveM-Client (Wails/), HMAC-Auth
├── packages/
│   ├── database/         – Prisma-Schema + Client (PostgreSQL)
│   ├── types/             – geteilte TS-Types (Frontend + Backend)
│   └── crypto/             – Passwort-Hashing, HMAC-Signierung, Secret-Verschlüsselung
├── docker-compose.yml    – Postgres (Port 55432) + Redis (Port 56379) für lokale Entwicklung
└── package.json           – npm workspaces root, `npm run dev` startet alle drei Apps (Turborepo)
```

**Tech-Stack-Details:**
- Web: Tailwind CSS v4 + shadcn/ui (Preset "Nova", Base UI statt Radix – `render`-Prop statt
  `asChild`, z.B. `<Button nativeButton={false} render={<Link .../>}>`), TanStack Query,
  react-hook-form + zod, sonner, recharts. Dunkles Theme als Default (schwarz/rot, `--radius: 0`).
- Server/Ingress: Express 5, Prisma, better-auth (eigenes `password.hash`/`.verify` via
  `@wails/crypto` statt better-auth-interne Hash-Implementierung zu erraten), Redis (ioredis)
  für WebSocket-Pub/Sub und Ingress-Replay-Schutz.
- Realtime: WebSocket-Hub in `apps/server` (`/ws?licenseId=...`), gespeist entweder direkt aus
  `apps/server` oder via Redis-Pub/Sub-Kanal `license:{id}:events` von `apps/ingress-api` –
  Frontend-Hook: `apps/web/lib/use-live-channel.ts`.
- **Ingress-Auth (v3, seit 2026-07-12 – kein Secret UND kein License-Key mehr):**
  Der Endpunkt ist kein Convar mehr. `Wails/stuff/server/ingress.js` verbindet sich fest mit
  `https://ingress.wailsac.eu` (WebSocket: `wss://ingress.wailsac.eu`); es gibt keinen
  Ingress-/Lizenz-Convar. `server.cfg` braucht aber zwingend
  `add_ace resource.Wails command allow`, `add_unsafe_child_process_permission "Wails"` und
  `add_unsafe_worker_permission "Wails"` vor `ensure Wails`. `server.lua` prüft alle drei vor
  Auth/Update über echte Capability-Probes (ACE-Prüfung, harmloser `execSync`-Aufruf und ein
  begrenzter Worker-Start) und hält das
  Protection-Gate bei einer Fehlkonfiguration geschlossen. Fehlt bei einer älteren Installation
  nur die Worker-Permission, darf der bereits freigeschaltete Child-Prozess ausschließlich eine
  eindeutig gefundene, kleine, nicht verlinkte `.cfg` in den begrenzten Elternverzeichnissen der
  Wails-Resource anpassen, sofern sie bereits Wails' Child-Permission enthält. Er legt eine
  Backup-Datei an und fügt die Worker-Zeile direkt darunter ein. Läuft txAdmins `monitor`-Resource,
  plant Wails danach über den bestehenden kontrollierten Exit-Pfad automatisch einen vollständigen
  FXServer-Neustart; ohne Supervisor bleibt es fail-closed und verlangt den Neustart manuell. Bei
  keinem oder mehreren Treffern wird nichts verändert. Ablauf:
  1. `POST /auth` (kein License-Key, keine Signatur) — `apps/ingress-api` sucht die passende
     `License` rein über die Absender-IP des Requests (`License.serverIp` ist `@unique`, siehe
     `lib/license-check.ts` → `findLicenseByCallerIp`). Kein Treffer/gebannt/abgelaufen → 403.
     Liefert Config + ein Session-Token, 5 Min gültig, in Redis (`ingress:pending-session:<token>`).
  2. Client öffnet damit `apps/ingress-api`s WebSocket (`/ws?sessionToken=...`) — Token ist
     single-use (wird beim Connect-Versuch sofort aus Redis gelöscht, Erfolg oder nicht). Die
     Lizenz wird dabei erneut anhand der IP re-verifiziert (defense in depth).
  3. Ab da ist der offene Socket selbst die Vertrauensgrenze für die gesamte Verbindung — keine
     Signatur pro Nachricht mehr nötig. Heartbeat/Players/Bans/Logs/Blacklist laufen als
     JSON-Messages `{ type, payload }` über den Socket (`apps/ingress-api/src/handlers.ts`),
     Antwort kommt als `{ type: "<type>:ack", data }` oder `{ type: "error", for, error }`.
  4. Session endet mit dem Socket — Disconnect heißt: nächster Start braucht neuen `/auth`-Call
     für ein frisches Token. Kein Sliding-TTL, kein Reconnect mit altem Token.
  - **Server-Name wird automatisch synchronisiert (2026-07-12):** `POST /auth` akzeptiert
    optional `serverName` (aus `sv_hostname` des FXServers, siehe `ingress.js`s `authRequest`) und
    überschreibt `License.serverName` damit, falls abweichend – im Gegensatz zu `serverIp` ist der
    Name keine Trust-Boundary, nur Anzeige, daher kein manuelles Panel-Pflegen nötig. Läuft bei
    jedem `/auth`-Call erneut, überschreibt also auch eine im Panel manuell gesetzte Bezeichnung.
  - IPv4/IPv6-Loopback (`127.0.0.1` und `::1`) werden in `normalizeIp()` als identisch behandelt
    (lokales Dev/Test: verschiedene Clients auf derselben Maschine lösen `localhost` nicht
    zwingend gleich auf).
  - `packages/crypto`s `encryptIngressSecret`/`decryptIngressSecret`/`INGRESS_MASTER_KEY` sind
    dadurch komplett entfallen (kein dauerhaftes Secret mehr, das ver-/entschlüsselt werden müsste).
  - **FiveM-Teststand:** Die Backend-Seite (ingress-api, HTTP+WS) ist end-to-end über
    `simulate.ts` verifiziert. Die FiveM-Lua/JS-Seite selbst konnte nur syntax-geprüft werden
    (`node --check`), nicht tatsächlich durchlaufen.
  - **Kein lokales Config-File (`stuff/shared/config.lua` bewusst entfernt, 2026-07-12).**
    Detection-Toggles kommen ausschließlich aus `License.configuration` übers Panel (Antwort auf
    `/auth`, siehe oben) – `detectionConfig` startet in `main.lua` als leere Tabelle `{}` (nichts
    aktiv) bis der erste `connect()` durchläuft, kein hartkodierter Default-Stand mehr. Die
    Resource-Version wird nicht separat gepflegt, sondern per `GetResourceMetadata(resourceName,
    'version', 0)` direkt aus `fxmanifest.lua`s `version`-Feld gelesen (single source of truth).
    `HEARTBEAT_INTERVAL_MS` ist eine einfache Konstante in `main.lua`, kein Config-Wert. Kein
    neues `stuff/shared/config.lua` (oder Äquivalent) ohne Rückfrage wieder einführen. Der
    inzwischen vorhandene Ordner `stuff/shared/` enthält ausschließlich installierbare
    Lua-/JS-Instrumentierung und ausdrücklich keine lokale Detection-Konfiguration.
  - **Admin-Update-Ausnahme:**
    Eine absichtlich ältere oder unveröffentlichte lokale Resource erhält nur dann trotzdem eine
    volle Ingress-Session, wenn ihre Lizenz einem in der Datenbank als Admin markierten
    Wails-Account gehört. Diese Ausnahme wird ausschließlich serverseitig in `routes/auth.ts`
    entschieden und entspricht dem bestehenden `ADMIN_EXEMPTED`-Integritätsurteil; sie ist weder
    per Resource, Auth-Payload, Convar noch `server.cfg` anforderbar. Kundenlizenzen bleiben bei
    einer veralteten Version strikt `update_only`. Mit aktiviertem Auto-Update aktualisiert sich
    auch eine Admin-Lizenz weiterhin normal, weil `getUpdate` im vollen Sitzungsmodus verfügbar
    bleibt.
  - **Bekannter Bug in FXServers Lua↔JS-Bridge (gefunden 2026-07-12 beim ersten echten Testlauf,
    zweite/finale Erkenntnis nach weiterem Testen):** ursprünglich dachten wir, nur rejectete
    JS-Promises würden von `Citizen.Await()` verschluckt (kommt als `nil` zurück statt als
    Lua-Error). Ein zweiter echter Testlauf zeigte aber: **auch erfolgreich resolvte Promises
    gehen verloren**, sobald sie über mehrere Ticks hinweg async settlen (HTTP-Request +
    WebSocket-Handshake) — der komplette Trace auf JS-Seite (console.log direkt in die
    FXServer-Konsole, umgeht die Bridge komplett) zeigte Auth erfolgreich, WS "open", erste
    Message empfangen, `resolve(...)` stand unmittelbar bevor — und trotzdem kam in Lua `nil`
    an. Fazit: **der Promise-Rückgabewert eines JS-Exports ist in dieser FXServer-Version
    grundsätzlich nicht vertrauenswürdig, sobald async über mehrere Ticks gegangen wird** — nicht
    nur bei Rejections. Deshalb kompletter Umbau: `stuff/server/ingress.js` gibt aus Exports
    keinen Promise mehr zurück, der von Lua ge-awaited wird, sondern schickt das Ergebnis per
    `TriggerEvent('wails:internal:result', requestId, json)` zurück — dasselbe Event-System, das
    für alles andere in FXServer benutzt wird (RegisterServerEvent/AddEventHandler), nachweislich
    zuverlässig, anders als das Promise-Marshaling. `stuff/server/main.lua`s `callIngress()`
    erzeugt pro Call eine `requestId` + ein eigenes `promise.new()`, wartet per `Citizen.Await()`
    auf dieses EIGENE Promise (nicht das des Exports), das aus dem `AddEventHandler` heraus
    resolved wird, mit Timeout-Fallback (`{ok=false, error='timeout'}` statt für immer zu hängen).
    Neue Exports/Handler müssen dieses Muster weiterführen (requestId-Parameter + `deliver()` in
    JS, `callIngress()` in Lua), nicht zum alten "Promise zurückgeben" Muster zurückfallen.
- **IP-Pinning**: `License.serverIp` (kein Port, `@unique`) bindet eine Lizenz an genau eine
  Server-IP, editierbar im Panel auf der Server-Übersichtsseite (`Server-Details`-Karte). Strikt:
  matcht keine `License.serverIp` die IP des `/auth`-Callers, blockt `apps/ingress-api` mit
  `no_license_for_ip` (Response enthält `callerIp` – der FiveM-Client printet die IP dann auch,
  damit man sie im Panel eintragen kann) – kein Auto-Bind beim ersten Request, das muss der Kunde
  selbst im Panel setzen. Gebannt/abgelaufen → `license_banned`/`license_expired`. `req.ip` wird
  bewusst NICHT über `trust proxy` aus X-Forwarded-For gelesen (siehe
  `apps/ingress-api/src/index.ts`) – das würde die IP-Prüfung aushebeln, falls die API direkt
  exponiert ist. Bei echtem Reverse-Proxy-Deploy: `trust proxy` gezielt auf die Proxy-IP setzen,
  nie auf `true`.
  HTTP-Auth und der rohe WebSocket-Upgrade müssen dabei denselben Resolver aus
  `apps/ingress-api/src/lib/client-ip.ts` benutzen: WebSocket-Upgrades laufen an Express vorbei,
  weshalb `req.socket.remoteAddress` in Produktion nur Caddys Docker-Gateway (`172.28.0.1`)
  liefert. Forwarded-Header werden ausschließlich hinter `TRUSTED_PROXY_SUBNET` ausgewertet.
- **Standardkonfiguration neuer Lizenzen:** Eine neue Lizenz darf nie mit leerem `{}` starten,
  weil die Resource dann `configLoaded=false` meldet, bis der Benutzer im Dashboard erstmals
  speichert. `apps/server/src/lib/license-configuration.ts` ist die serverseitige Quelle der
  Defaults; Redemption und Payment schreiben sie direkt. Der JSONB-Datenbankdefault dient als
  zusätzliches Sicherheitsnetz für alle weiteren Erstellungswege.
- Lokales Setup: `docker compose up -d && npm install && npm run db:migrate && npm run db:seed
  && npm run dev`. Seed erzeugt `dev@wailsac.eu` / `wailsdev123` (isAdmin) + 3 Test-Lizenzen.
- **Testdaten ohne echten FiveM-Client:** `npm run simulate --workspace=@wails/ingress-api --
  <licenseKey>` fährt den kompletten Ingress-Flow gegen die laufende `ingress-api` (Auth,
  Heartbeat, Player-Sync, 5 Bans mit verschiedenen Detection-Typen, Logs über alle Severities) –
  nützlich um das Dashboard mit frischen, echten Daten zu befüllen, ohne `Wails/` zu bauen.
- **Lizenzen einlösen**: `License.expiresAt` ist nullable (`null` = läuft nie ab, für
  `LicenseType.LIFETIME`). `RedemptionKey` (Code, Lizenztyp, optional `durationDays`) wird per
  `npm run create-redemption-key --workspace=@wails/database -- <TYPE> [durationDays]` erzeugt
  und im Panel unter `/dashboard/redeem` (`POST /api/redeem`, einmalig einlösbar) eingelöst –
  erstellt eine neue `License` fürs eingeloggte Konto, komplett eigenständig (eigener
  `licenseKey`, eigenes verschlüsseltes Ingress-Secret, eigene IP-Bindung).
- Bekannter, unkritischer Lint-Hinweis in generiertem shadcn-Code (`hooks/use-mobile.ts`,
  `react-hooks/set-state-in-effect`) – vendor-generiert, nicht von Hand anfassen.

**Live-Daten-Stand pro Seite:**
- **Bans, Players (Verlauf), Logs/Console, Configuration:** voll echt – DB-persistiert bzw. live
  über WebSocket (`log:created`, `ban:created`, `ban:deleted`).
- **Players (Live-Tab), Map:** ebenfalls echt (seit 2026-07-12) – `Wails/stuff/server/live-state.lua`
  broadcastet alle 2s Position/Health/Ping/Status jedes verbundenen Spielers rein server-seitig
  (OneSync macht `GetEntityCoords`/etc. für alle Spieler server-seitig lesbar, kein Client-
  Roundtrip nötig). Landet über einen neuen WS-Message-Typ `playerState` in Redis
  (`license:{id}:live-players`, `EX 10` – bewusst kein Postgres, siehe `apps/ingress-api/src/
  handlers.ts`s `handlePlayerState`) und wird per `players:live`-Event live an den Browser
  gepusht (`apps/web/lib/use-live-channel.ts`). Map nutzt eine aus dem Altprojekt geerbte
  Leaflet+`CRS.Simple`-Integration (`apps/web/components/gta-map.tsx`,
  `apps/web/lib/map/coordinate-utils.ts`) mit den kopierten Tile-Assets
  (`apps/web/public/map-tiles/{atlas,grid,satelite}`, 318 MB – bewusst als Bild-Assets 1:1
  übernommen, keine Logik). Getestet: Marker an der Vinewood-Sign-Koordinate landet visuell
  korrekt auf den Grid-Tiles.
- **Multistream:** implementiert (seit 2026-07-12), aber **noch nicht gegen einen echten
  verbundenen Spieler getestet** – höchstes technisches Risiko im ganzen Feature. Video-Quelle:
  `Wails/web/ui.js`, ein NUI-Page (`ui_page 'web/ui.html'`), die einen reverse-engineered
  WebGL-Trick nutzt (kein kompiliertes natives Modul, keine externe Resource-Abhängigkeit) –
  ein WebGL-Context mit `desynchronized: true` plus eine exakte Sequenz von
  `gl.texParameterf(TEXTURE_2D, TEXTURE_WRAP_T, ...)`-Aufrufen (`CLAMP_TO_EDGE` →
  `MIRRORED_REPEAT` → `REPEAT` → zurück zu `CLAMP_TO_EDGE`) auf einer Platzhaltertextur bringt
  FiveMs NUI-Compositor dazu, dieselbe Textur mit dem echten laufenden Spiel-Frame zu befüllen.
  `canvas.captureStream(24)` liefert daraus einen echten `MediaStream`. Diese exakte Technik
  stammt aus einem funktionierenden Vorgängerprojekt (Quelle direkt gelesen, nicht geraten) und
  wurde bewusst nah am Original übernommen – der Rest (Signaling, Server-Relay, React-Player)
  wurde neu geschrieben. Signaling-Pfad: Browser → `apps/server` (`POST /licenses/:id/webrtc/
  *`) → Redis-Kanal `license:{id}:downstream` (neu, Gegenrichtung zum bestehenden
  `license:{id}:events`) → `apps/ingress-api` hält eine `Map<licenseId, WebSocket>` offener
  FiveM-Verbindungen und pusht dorthin → `ingress.js` leitet unaufgeforderte Nachrichten per
  `TriggerEvent('wails:push:<type>', ...)` an Lua weiter (Gegenstück zum bestehenden
  `wails:internal:result`-Pattern) → `Wails/stuff/server/webrtc.lua` routet an den spezifischen
  Ziel-Spieler (`TriggerClientEvent`, nie Broadcast) → `Wails/stuff/client/webrtc.lua` reicht an
  die NUI durch. Antwortweg (FiveM → Browser) läuft über den normalen bestehenden
  `license:{id}:events`-Kanal. TURN: selbst gehosteter coturn (`docker-compose.yml`,
  Standard-`use-auth-secret`-Schema, HMAC-SHA1-Ephemeral-Credentials in
  `apps/server/src/lib/turn-credentials.ts`) – Downstream-Kanal und TURN-Credential-Generierung
  sind Ende-zu-Ende verifiziert (eigenes Testskript, echte coturn-Allocation erfolgreich), der
  NUI-Teil (`web/ui.js`) konnte nur syntaxgeprüft werden, nicht gegen einen echten Spieler.
  **Multistream-Seite umgebaut (2026-07-22 von Claude):** Spielerliste steht jetzt rechts als
  eigenes, durchsuchbares Panel; Video-Bereich links passt sein Grid an die Anzahl aktiver Streams
  an (1 Stream → große Einzelansicht, mehr → gestuftes Grid). Max. 16 gleichzeitige Streams hart
  begrenzt. Nur `tsc --noEmit`/`eslint` geprüft, kein lokaler Dev-Stack verfügbar für echten
  Browser-Test.

**Payments (Heleket, nicht Stripe):** Shop (`/dashboard/shop`) und API-Key-Upgrades laufen über
Heleket, einen Krypto-only-Payment-Gateway – bewusste Entscheidung gegen Stripe/generische
Anbieter (alte Vorgabe des Nutzers). `apps/server/src/lib/heleket.ts` übernimmt Signing
(`md5(base64(body) + apiKey)`), die Slash-Escaping-Eigenheit der Webhook-Signaturprüfung und die
Währungs-/Netzwerkliste nahezu 1:1 aus dem Altprojekt (externer API-Vertrag, kein Stil-Rewrite
nötig) – anders als im Altprojekt aber account-gebunden statt anonym, da diese Codebase bereits
volles better-auth hat. `apps/server/src/lib/plans.ts` definiert `LICENSE_PLANS`
(monthly/quarterly/lifetime) und `API_PLANS` (3 Stundenlimit-Tiers). Webhook
(`POST /api/payments/webhook/heleket`) ist mit `express.raw()` **vor** `express.json()`
gemountet (gleiche Notwendigkeit wie der better-auth-Mount, siehe unten) – bewusst anders als das
Altprojekt, das seinen Webhook nach einem globalen `express.json()` mountete (dort vermutlich ein
unbemerkter Bug). Braucht `HELEKET_MERCHANT_UUID`/`HELEKET_API_KEY` in `apps/server/.env`
(aktuell leer) sowie eine öffentlich erreichbare Callback-URL für echte Tests.

**Remote-Konsole:** `POST /licenses/:id/console/execute` → `wails:push:console:execute` →
`Wails/stuff/server/console.lua` ruft FXServers echtes `ExecuteCommand`-Native auf (kein
Output-Capture möglich, dokumentierte Einschränkung). Nutzt denselben generischen
`license:{id}:downstream`-Push-Kanal, der ursprünglich für Multistream gebaut wurde – unverändert
wiederverwendet, keine Änderung an `ingress-api`/`ingress.js` nötig.

**Wails-Konsolenbefehle und Ban-IDs (2026-08-02):** `wails` ohne Argument ist identisch zu
`wails help` und zeigt Resource-Version sowie `ban`, `unban`, `install` und `uninstall`. Die
Antworten werden sowohl in die FXServer-Konsole geschrieben als auch über den authentifizierten
Log-Pfad als Kategorie `Wails Command` in die Panel-Live-Konsole übertragen. `wails ban` nutzt
ausschließlich `reportAndBanPlayer`; es existiert keine zweite Ban-Pipeline. Jeder neue
Resource-Ban erhält vor dem ersten lokalen A/B-Spool-Commit eine UUID, die Offline-Replay und
Postgres-ACK unverändert überleben muss. Vorhandene Panel-Bans behalten ihre Prisma-ID. `wails
unban <banId>` ist lizenzgebunden, löscht gegebenenfalls das zugehörige Evidence-Verzeichnis,
widerruft den Ban per Soft-Delete und aktualisiert danach den lokalen Ban-Cache.

**Admin-Bereich – Funktionsparität mit dem Altprojekt (2026-07-13):** Redemption-Key-Generierung
(`/dashboard/admin/redemption-keys`, eigene Seite – die alte "Lizenzen"-Seite im Altprojekt meinte
Redemption-Keys, nicht License-Datensätze, eine Namenskollision zwischen alt und neu), Nutzer-
Rollenwechsel + Hard-Delete (mit Selbstschutz-Guards und einer Blockade, falls der Nutzer noch
Lizenzen besitzt – `License.ownerId` hat keinen echten FK/Cascade), Lizenz-Sperren+Grund/
IP-Reset/Laufzeit-Anpassung (auf der "Lizenzen"-Tabellenseite, nicht der Karten-basierten
"Server"-Seite), Coupon- und Versions-Erstellen/Löschen (beide hatten bereits UI-Buttons, die nur
an einen `toast.info(...)`-Stub gebunden waren), echtes Live-System-Metrics-Panel (`os`-Modul,
CPU/RAM/Disk/Netzwerk) und ein Quick-Actions-Card auf dem Admin-Dashboard.

**Discord-ID-Einladung:** `apps/server/src/lib/discord.ts` löst eine Discord-Snowflake-ID direkt
über die Discord-REST-API mit Bot-Token auf (kein discord.js-Client/Gateway nötig für einen
einzelnen Lookup). Braucht `DISCORD_BOT_TOKEN` in `apps/server/.env` (aktuell leer). Bewusst NICHT
übernommen: das Altprojekt-Feature "globalen Platzhalter-Account per Discord-ID anlegen" – das
neue `Member`-Schema erlaubt bereits `userId: null` + `discordId` direkt auf dem Member-Datensatz,
der Haupt-Anwendungsfall (Server-Einladung ohne bestehenden Account) ist damit schon abgedeckt.

**Stand (2026-07-13): Payment-Integration, echte TOTP-2FA und Remote-Konsolenbefehle sind
geschlossen** (siehe oben). Was noch aussteht: echte Heleket-/Discord-Bot-Zugangsdaten in
`apps/server/.env` eintragen, Remote-Konsole live testen, und die client-seitige
Cheat-Erkennung – siehe direkt darunter, aktuell in einer zweiten Iteration.

**Client-seitige Cheat-Erkennung – erste Iteration verworfen, Native Invoker als Fundament
gebaut (2026-07-13):** Eine erste Runde mit allen 17 Detection-Typen aus der
Panel-Konfigurationsseite wurde gebaut, dann vom Nutzer komplett gelöscht ("totarsch") mit der
Begründung: die Detections verlassen sich auf native Aufrufe (`GetEntityHealth`,
`GetEntitySpeed`, etc.), die von einem external injizierten Mod-Menü auf Engine-Ebene gehookt
werden können – dann lügt der native Aufruf auch unsere eigene Erkennung an, über genau den
Kanal, den wir zur Erkennung nutzen. Berechtigter Einwand.

Recherche im Altprojekt (`WailsAC/Wails/stuff/client/main.lua`) ergab: es gab dort bereits ein
`Wails.Native`/`Wails.Lua`-System (~62 kuratierte Natives + Lua-Stdlib-Funktionen, in eine
Tabelle kopiert und per Metatable gegen Überschreiben eingefroren) – aber das schützt nur gegen
Manipulation **innerhalb derselben Lua-Ressourcenumgebung** (z.B. falls eigener Code später
versehentlich einen Global überschreibt), nicht gegen das eigentlich beschriebene Problem
(Engine-Ebene-Hook unterhalb der Lua-VM). Das ist strukturell unmöglich aus reinem Lua zu lösen
– der gecachte Funktionsverweis ruft am Ende denselben gehookten Dispatch-Pfad auf.

Gebaut: der erste Block in `Wails/stuff/client/client.lua` (muss innerhalb des fusionierten Chunks
zwingend zuerst laufen) snapshottet alle **aufzählbaren** globalen Funktionen/Tabellen in `_G`
(Lua-Stdlib + CitizenFX-Framework-Globals) in `Wails.Native`, eingefroren per Metatable gegen
Überschreiben einzelner Einträge. GTA-Game-Natives gehören ausdrücklich nicht zu dieser Menge:
FiveM löst sie dynamisch über `_G.__index` auf, weshalb benötigte Infrastruktur-Natives einzeln per
Name gesichert werden müssen. Der `Native`-Slot selbst ist gegen komplettes Ersetzen
(`Wails.Native = {}`)
geschützt (der Rest der `Wails`-Tabelle bleibt bewusst normal mutable, z.B. wird
`Wails.DetectionConfig` legitim zweimal gesetzt: Platzhalter `{}` beim Laden, dann echte Config
bei `wails:init` – ein Freeze der ganzen Tabelle hätte das kaputt gemacht). Ausführlich im
Datei-Header dokumentiert, was das schützt (Same-Environment-Lua-Manipulation) und was **nicht**
(Engine-Ebene-Native-Hooking eines externen Mod-Menüs – dafür gibt es keine Lua-seitige Lösung,
der eigentliche Gegenzug ist server-autoritative Prüfung, z.B. über OneSync wie in
`stuff/server/live-state.lua` bereits genutzt, da der dedizierte Server-Prozess von einem
client-seitigen Mod-Menü nicht erreichbar ist).

**Härtungsrunde 2 (2026-07-13, gleicher Tag):** Nutzer zeigte einen echten, konkreten
Mod-Menü-Payload (Ziel: eine andere, fremde Anticheat-Resource namens "ElectronAC"), der u.a.
`string`/`table`/`math`/`debug` komplett auf `nil` setzt, `setmetatable`/`pairs`/etc. auf No-Ops
umbiegt, gezielte Natives (`GetEntityHealth` → immer 200, `GetPlayerInvincible` → immer false,
`GetSelectedPedWeapon` → hartkodierter Hash, etc.) faked, und `TriggerServerEvent` so umwickelt,
dass Aufrufe mit einem 64-Zeichen-Event-Namen (typisches Muster für Session-Token-artige
Report-Events) stillschweigend verworfen werden. Zwei konkrete, dadurch aufgedeckte Lücken
gefixt:
1. Der Invoker snapshottete bis dahin nur **Funktionen**, keine **Tabellen** – `string = nil`
   wäre also gar nicht abgefangen worden. Jetzt werden auch Tabellen gesnapshottet: für eine
   Allowlist bekannter statischer Stdlib-Tabellen (`string`/`table`/`math`/`os`/`debug`/`json`/
   `utf8`/`coroutine`) wird zusätzlich der Inhalt eingefroren (schützt auch gegen
   In-Place-Manipulation einzelner Mitglieder wie `string.format = ...`), alles andere (z.B.
   FiveMs dynamische Proxy-Globals `Entity`/`Player`/`GlobalState`/`LocalPlayer`, die für
   Live-State-Zugriff Metatables nutzen, keine statischen Daten) bekommt bewusst nur eine reine
   Referenz – ein Deep-Freeze hätte deren Live-Verhalten kaputt gemacht.
2. **Der eigentliche Verbraucher-Code hat den Invoker gar nicht genutzt** – `main.lua`s
   `Wails.Report` rief bare `TriggerServerEvent` auf statt `Wails.Native.TriggerServerEvent`,
   genau die im gezeigten Payload angegriffene Funktion. Invoker allein schützt nichts, wenn der
   eigene Code ihn nicht benutzt. Gefixt in `main.lua` (RegisterNetEvent/AddEventHandler/
   TriggerServerEvent) und `webrtc.lua` (zusätzlich RegisterNUICallback/SendNUIMessage/
   json.encode/json.decode/pcall) – beide nutzen jetzt durchgängig `Wails.Native.*`.

Zusätzlich ein Bootstrap-Selbstcheck ganz am Anfang des Invoker-Blocks in `client.lua`: prüft, ob
`setmetatable`/`pairs`/`next`/`rawget`/`rawset`/`type`/`tostring`/`ipairs`/`pcall` überhaupt noch echte Funktionen sind,
*bevor* der Snapshot-Loop versucht sie zu benutzen. Das ist die strukturelle Grenze aus Punkt 2
oben (`client.lua`-Abschnitt "WHAT THIS DOES NOT PROTECT AGAINST") – falls die Injection vor
unserem Code läuft, kann selbst der Invoker sich nicht mehr korrekt aufbauen.

**Bootstrap-Kompromittierung bannt sofort, nicht nur Logging (2026-07-13, gleicher Tag,
direkt danach):** Nutzer explizit: "nix da mit printen aber, sobald ein spieler detected wird
direkt bannen" – ein reiner Log-Eintrag im F8-Client-Konsolenfenster erreicht niemanden, der
tatsächlich reagieren könnte, während der Cheater selbst genau dieses Fenster sieht und es
ignoriert. `invoker.lua`s Bootstrap-Check feuert bei Fehlschlag jetzt `TriggerServerEvent(
'wails:bootstrapCompromised', primitiveName)` (bare Global, da der Snapshot an dieser Stelle noch
gar nicht existiert – es gibt nichts anderes, worüber der Call laufen könnte). Neuer
Server-Handler in `stuff/server/main.lua` (`wails:bootstrapCompromised`) bannt **ohne
Session-Token-Prüfung** – es gibt zu diesem Zeitpunkt im Verbindungsaufbau noch kein Token, aber
das ist unbedenklich, da `source` server-seitig immer die echte auslösende Verbindung ist (ein
Client kann das nicht gegenüber FXServer fälschen) – kann also nie einen anderen Spieler treffen
als den, der es tatsächlich ausgelöst hat. Nutzt dieselbe geteilte `reportAndBanPlayer(src,
detectionType, reason)`-Funktion wie `wails:reportDetection` (aus dessen Body extrahiert, um
Duplizierung zu vermeiden). Kein Config-Gate über `Wails.IsEnabled` – dieses eine Signal ist so
eindeutig, dass es immer bannt, nicht optional wie die Gameplay-Detection-Typen.

**Nutzer-Entscheidung (2026-07-13): erstmal bewusst KEINE Detection-Logik.** Auf die Nachfrage,
wie die Detections jetzt aufgebaut werden sollen, kam die Antwort: "du sollst nur die natives
saven sodass sie nicht manipuliert werden können, keine detections schreiben. und du sollst uns
gegen bypass versuche absichern" – der Scope ist also bewusst auf den Invoker/die
Infrastruktur-Härtung begrenzt, keine Gameplay-Detections (Teleport/SpeedHack/etc.) schreiben,
bis das explizit wieder angefordert wird.

**Server-autoritative Trusted-State-Foundation (2026-07-13, gleicher Tag, direkt danach):** Auf
die Nachfrage "wie können wir uns denn gegen [Engine-Ebene-Native-Hooking] schützen" – ehrliche
Antwort: gar nicht auf Lua-Ebene, ABER die meisten echten Cheats (Teleport/SpeedHack/
Invincibility/InfiniteAmmo) ändern den *echten* Spielzustand über legitime Native-Calls
(`SetEntityCoords`/`SetEntityHealth`/etc.), und dieser echte Zustand wird über OneSync repliziert
– ein client-seitiger Native-Hook kann nur belügen, was der eigene Client über sich selbst
*abfragt*, nicht was tatsächlich übers Netzwerk an den Server repliziert wird. Nutzer bestätigte
("ja"): `stuff/server/server.lua`s `readTrustedPlayerState()` (bisher: Position/Health/Armor/
Heading/Ping/Status) erweitert um `speed` (`GetEntitySpeed`), `weapon`+`ammo`
(`GetSelectedPedWeapon`/`GetAmmoInPedWeapon`) und `vehicle` (Model/Speed/Health, falls im
Fahrzeug) – alles serverseitig über OneSync gelesen, für einen client-seitigen Mod-Menü
unerreichbar, da anderer Prozess. Die Funktion ist jetzt zusätzlich als `Wails.GetTrustedPlayerState`
exportiert, damit ein *zukünftiger* serverseitiger Check sie direkt aufrufen kann, ohne über
die Panel/Redis/ingress-api-Pipeline gehen zu müssen. **Bewusst NICHT gemacht:** keine
Interpretation/Bewertung dieser Werte (kein "ist das ein Cheat"-Urteil) – nur die vertrauenswürdige
Lesefunktion selbst, exakt wie beim Client-Invoker nur serverseitig. Für die reine Panel-Anzeige
gibt es daneben `readPlayerState()`: Sie darf fehlende OneSync-Werte durch streng begrenzte,
client-gemeldete Display-Telemetrie ergänzen. Dieser Fallback fließt ausdrücklich NICHT in
`Wails.GetTrustedPlayerState` und darf niemals für Detections oder Ban-Entscheidungen verwendet
werden. `livePlayerSchema` und die Frontend-Typen führen die Felder inzwischen vollständig bis ins
Panel durch. Die eine ehrliche Grenze bleibt bestehen und ist nicht lösbar: rein lokaler, nie
replizierter Zustand (z.B. `GetGameplayCamRot`, wofür der
Server naturgemäß kein Äquivalent hat) hat keinen server-autoritativen Gegencheck.

**Persistenz-/Integrations-Härtung (2026-07-26):**
- `License.settings` wird bei Auth und Hot-Updates als strikt gesäubertes
  `RuntimeLicenseSettings` an die Resource übertragen. Webhook-URLs und sonstige Secrets gehören
  nie in diesen Transport.
- Aktiver Ban-Status wird ausschließlich aus `Ban.revokedAt`/`Ban.expiresAt` abgeleitet; es gibt
  kein driftendes `Player.isBanned` mehr. Spieler-Spielzeit stammt aus dauerhaften
  `PlayerSession`-Join/Leave-Datensätzen, Identifier führen First-/Last-Seen/Count/Current-Historie.
- `BanIdentifier` ist der unveränderliche Identifier-Receipt zum Ban-Zeitpunkt.
  `BanIdentifierAlias` erweitert Enforcement nur nach einem bestätigten Ban-Match, ohne den
  Original-Receipt umzuschreiben. `BanIpAddress=false` gilt für beide Enforcement-Mengen, die
  reine Player-Historie darf die IP trotzdem speichern.
- Ingress markiert einen Server beim Socket-Close sofort offline; ein verteilter Maintenance-Job
  (Redis-Lock) repariert Heartbeat-Stale-State nach 45 Sekunden, schließt offene Sessions, schreibt
  stündliche `ServerMetrics`/`GlobalStats` und rotiert Metriken nach 90 Tagen.
- `AuditEvent` ist ein append-only Ledger ohne Foreign Keys (Account-/Lizenz-Löschung darf Historie
  nicht mitlöschen). Panel-Mutationen sowie Ban/Unban/Join/Leave/Anti-Crack-Events werden mit
  redigierten Secret-Feldern persistiert.
- Server-only Resource-Exports: `BanPlayer`, `IsPlayerBanned`, `GetTrustedPlayerState`, `WailsLog`.
  Sie öffnen keine Client-Events; `BanPlayer` delegiert ausschließlich an die zentrale
  `reportAndBanPlayer`-Pipeline.

## Architektur-Prinzipien für den Rewrite

1. **Client/Server-Trennung strikt einhalten.** Der Client detektiert und meldet, der Server
   validiert und bestraft. Niemals eine Bann-Entscheidung allein auf Client-Aussage treffen.
2. **Ein Modul, eine Datei, eine Verantwortung – mit zwei bewussten Ausnahmen.** Ausnahme 1 (Stand
   2026-07-17): neue Detections kommen direkt in `stuff/client/client.lua`; der frühere
   `stuff/client/detections/`-Ordner und sein fxmanifest-Glob bleiben entfernt. Ausnahme 2 (Stand
   2026-07-15): Der Anticheat-Kern selbst ist zu `client.lua`/`server.lua` fusioniert, weil die
   Lade-Reihenfolge (Invoker zuerst) sicherheitskritisch ist und ein einziges Chunk sie garantiert.
   Neue Funktionalität, die keine Detection ist, bekommt weiterhin eine begründete Entscheidung,
   ob sie in den Kern gehört oder eine eigene Datei rechtfertigt.
3. **Sicherheitskritische Pfade zentral dokumentieren, nicht nur im Code verstreuen.** Auth-Flow,
   Event-Signierung und Anti-Crack-Logik gehören in einen eigenen Abschnitt dieser Datei, sobald
   implementiert – inkl. der Frage "was passiert bei Manipulation an Schritt X".
4. **Kryptografie: etablierte Primitiven statt Eigenbau.** Für den Rewrite: HMAC/AES-GCM statt
   Caesar-Cipher/XOR für Event- und Auth-Payload-Verschlüsselung. Xor/Caesar war im Altprojekt
   "es hat funktioniert", aber schwer zu begründen und schwer zu auditieren – bei einem Rewrite
   ist das der richtige Zeitpunkt, das zu beheben.
5. **Keine stillen Zeitbasis-Annahmen.** Altes Bug-Muster: `GetGameTimer()` ist beim Serverstart
   `0`, das hat den Auth-Flow zeitweise gebrochen. Zeitbasierte Checks immer explizit dokumentieren
   (welche Uhr, welche Toleranz, warum).

## Sicherheitskritische Pfade: Client→Server-Reports (Stand 2026-07-15)

Alle vom Client ausgelösten Events werden als potenziell gefälscht behandelt (das Session-Token ist
KEINE Vertrauensgrenze – der Client kennt sein eigenes Token). Die Härtung sitzt komplett in
`stuff/server/server.lua`:

- **Reason-Clamp am Choke-Point.** Jede Ban-Reason wird ausschließlich in `reportAndBanPlayer`
  (nicht pro Call-Site) über `sanitizeReason` auf Typ, Länge (`MAX_REASON_LENGTH`=256) **und valides
  UTF-8** (`clampReasonBytes` schneidet keine Multi-Byte-Codepoints an) geklemmt. `json.encode` des
  Ban-Payloads ist zusätzlich `pcall`-gewrappt – ein Encode-Fehler bricht die Ban-Pipeline nicht
  hart ab.
- **detectionType-Validierung dynamisch, nicht hardcodiert.** Ein gemeldeter Typ gilt als bekannt,
  wenn er in der **vom Panel gelieferten** `detectionConfig` steht (dieselbe Config, die per
  `wails:init` an den Client geht) – KEINE zweite hartcodierte Kopie der Toggle-Liste mehr, die
  driften und einen neuen Panel-Typ zum False-Positive-Ban machen würde. Ein unbekannter oder in
  dieser Revision deaktivierter Typ ersetzt die gemischte/kaputte Session per Reconnect; er ist
  allein kein `AntiCheatTamper`-Ban-Witness.
- **Rate-Limiting pro Event-Klasse.** `allowRequest(src, class)` nutzt getrennte Token-Buckets,
  damit ein WebRTC-Signaling-Burst (Trickle-ICE) keine Detection-Reports aushungert und umgekehrt.
  Ein voller Window refillt auf `burst` (keine fraktionale Akkumulation). `RATE_LIMITS` in
  `server.lua` ist die einzige Quelle der Werte und umfasst inzwischen elf Klassen (u.a.
  `detection` 12/10s, `webrtc` 32/10s, `nativewatch` 60/10s, `livestate` 12/10s, `heartbeat`
  15/10s, `evidence` 264/10s, `init` 2/10s, `nativeinvariant` 12/60s) – beim Hinzufügen eines
  neuen Message-Kinds gehört die passende Klasse dort hinein, nicht in einen der bestehenden
  Buckets mit anderer Semantik.
- **Tamper-/Bootstrap-Signale sind unverwerfbar.** `wails:bootstrapCompromised` und
  `wails:nativeTampered` gehen bewusst durch KEINEN Rate-Bucket (ein garantierter Ban darf nie
  gedroppt werden – sonst drainiert ein Cheater den Bucket mit billigen Events und unterdrückt den
  eigenen Ban). Flood-Schutz ist stattdessen `banInProgress[src]` (eine Ban-Pipeline pro Spieler
  gleichzeitig). Diese Handler bannen mit `dropIfOffline=true`: der Spieler wird auch dann
  entfernt, wenn der Ingress-Socket gerade unten ist und kein Ban-Record geschrieben werden kann.
- **Solo-Session ab Beginn jeder Ban-Pipeline.** Sobald `reportAndBanPlayer` einen Spieler nach
  Dedupe und verfügbarer Ingress-Verbindung annimmt, kommt er vor Evidence-Capture und Ban-API-
  Roundtrip in `2000000000 + source`: ein pro aktiver Source eindeutiger Routing-Bucket mit
  `strict` Entity-Lockdown und deaktivierter Population. Damit kann ein wartender Ban-Kandidat
  keine legitimen Spieler oder Population mehr beeinflussen. Schlägt ein nicht garantierter Ban
  fehl, wird der vorherige Bucket wiederhergestellt; erfolgreiche bzw. sofort durchgesetzte
  Tamper-Bans bleiben bis zum Drop isoliert.
- **Ban-Evidence: 3s Vorlauf + 2s Nachlauf, Video; Screenshot serverseitig aus Frame 1
  (Stand 2026-07-22, von Claude).** `web/ui.js` hält den Video-Ringbuffer in 500ms-Slices, friert
  bei der serverseitigen Capture-Anforderung die letzten 3 Sekunden ein und ergänzt 2 Sekunden
  Post-Roll. Läuft in 2KB-Chunks über den verschlüsselten `evidence_upload`-Pfad. Ingress schreibt
  `clip.webm`, hasht ihn und das Ban-Detail zeigt den daraus abgeleiteten Screenshot an.
  **Kein separates Client-Screenshot mehr** — kostete vorher eine komplette zusätzliche
  Upload-Runde, bevor `handleEvidenceFinalize` zurückkehren konnte, worauf server.lua's
  `requestBanEvidence` blockierend wartet, bevor der eigentliche Ban+Kick passiert. Entfernt, um
  den Spieler schneller zu bannen: `extractFirstFrameScreenshot()` zieht per `ffmpeg -i clip.webm
  -frames:v 1 -q:v 80 screenshot.webp` den ersten Frame selbst — unawaited im Hintergrund, damit
  ein fehlender/fehlgeschlagener ffmpeg-Lauf nie den Ban verzögert (`manifest.json` startet mit
  `screenshotAvailable:false`, wird nachträglich auf `true` gesetzt). `evidenceHash` hasht nur noch
  das Video. `Dockerfile` installiert `ffmpeg` per `apk add` im Runtime-Image.
  **Regression Nr. 2 (gefunden und gefixt 2026-07-22 von Claude, nach dem Wails-Chat-Handoff):**
  die 4KB-Chunk-Größe war am 2026-07-18 gegen einen DIREKTEN, unverschlüsselten
  `TriggerServerEvent` austariert. Seit Secure Transport v2 (s.u.) läuft aber auch
  `evidence_upload` durch die AES-256-GCM+Base64+Envelope-Verpackung — das bläht jeden Chunk um
  ~40% auf und schob den realen Wire-Frame wieder in Richtung/über dieselbe Ceiling, gegen die der
  18.07.-Fix gebaut war. Kein Test hier schickt je einen echten Frame über reales
  FXServer-Networking (die Tests prüfen nur Regex-Muster im Quelltext), weshalb das lautlos
  durchrutschte — exakt dasselbe Bug-Muster wie beim ersten Mal, eine Schicht tiefer. Chunk-Größe
  auf 2KB roh reduziert (ui.js), die davon abhängigen Zähl-Obergrenzen in `server.lua`
  (4200/1100 statt 2100/512) und `handlers.ts`s Zod-Schema entsprechend mitgezogen. **Noch nicht
  vom User auf dem echten Server bestätigt.**
  **Der eigentliche, in Produktions-Logs bestätigte Bug lag aber woanders (gefixt 2026-07-22 von
  Claude, direkt danach, per SSH auf den echten Server verifiziert):** `apps/ingress-api/src/ws.ts`s
  `ws.on("message", async (raw) => {...})` startete für jede eingehende Nachricht eine NEUE,
  nebenläufige Ausführung — Node's EventEmitter wartet nicht darauf, dass ein vorheriger
  async-Listener-Aufruf fertig ist, bevor der nächste losläuft. Das ließ `evidenceChunk`-Nachrichten
  (schneller, rein synchroner Map-Lookup) gegen `evidenceStart` (macht echtes Filesystem-I/O —
  `mkdir` + zwei `writeFile` — bevor `evidenceUploads.set(...)` aufgerufen wird) gewinnen: Chunks
  trafen ein und wurden mit `invalid_capture_state` abgelehnt, bevor `evidenceStart`s eigene
  await-Kette überhaupt fertig war. Live in den Produktions-Logs bestätigt: bei einem echten Testban
  wurden alle 125 Chunks einer Aufnahme innerhalb von ~3,5s nach ihrem `evidenceStart` abgelehnt —
  die Chunks kamen also tatsächlich vollständig durch (das Wire-Size-Problem oben war in diesem Test
  nicht der limitierende Faktor), sie wurden serverseitig nur zu früh verarbeitet. Fix: Nachrichten
  pro Socket laufen jetzt strikt sequenziell durch eine Promise-Queue (`messageQueue`), jede
  vollständig verarbeitet bevor die nächste startet. 51 Ingress-Tests + `tsc --noEmit` grün. **Noch
  nicht auf Produktion deployed** — braucht einen Container-Rebuild von `ingress-api`.
  Nebenbefund beim selben Log-Check (noch nicht behoben): `integrity mismatch ... unknown version
  "0.2.0"` — Resource-Version 0.2.0 wurde nie als `VersionBundle` im Panel registriert; aktuell
  folgenlos (admin-owned Lizenz, "dev testing assumed"), aber vor echtem Kunden-Rollout auf 0.2.0
  nachzuholen.
  **Dritter Bug in derselben Kette, gefunden nach dem ersten erfolgreichen Live-Upload
  (2026-07-22 von Claude, direkt danach):** Screenshot kam im Panel korrekt an, das Video ließ sich
  aber nicht abspielen. Ursache: `web/ui.js`s Ring-Buffer hält nur die letzten `EVIDENCE_BUFFER_MS`
  (3s) an MediaRecorder-Chunks — der WebM/EBML-Container-Header steckt aber ausschließlich im
  allerersten `dataavailable`-Blob einer Recorder-Instanz, jeder spätere Blob ist nur ein
  kopfloses Cluster-Fragment. Der Sliding-Window-Filter wirft diesen Header-Blob schon nach den
  ersten paar Sekunden jeder Session weg. Fix: der erste Blob pro Recorder-Instanz wird jetzt
  separat und dauerhaft gehalten (`evidenceHeaderChunk`) und beim Zusammensetzen des Clips immer
  vorangestellt. Rein clientseitig (`ui.js`), kein Server-/Ingress-Change nötig.
  **Vierter Bug, direkt danach entdeckt (2026-07-22 von Claude, live vom User getestet):** der
  Header-Fix behob "Video öffnet gar nicht", produzierte aber ein neues Symptom — erste ~2s
  sauber, danach Blockartefakte/Rauschen. Ursache: der Header-Blob enthält auch die ersten paar
  echten Frames der Session; direkt dahinter folgten preRoll/postRoll-Chunks von viel später —
  für VP8 (Inter-Frame-codiert) fehlen dazwischen die Referenzframes, gegen die spätere Frames
  prädiziert wurden. Fix: kein Sliding-Window aus rohen Chunks mehr, sondern Rotation ganzer
  `MediaRecorder`-Instanzen alle `EVIDENCE_BUFFER_MS` (`rotateEvidenceSegment()`/
  `evidenceSegmentChunks`) — ein Capture nutzt immer genau eine in sich geschlossene Instanz.
  Rotation pausiert während eines Captures (`evidenceCaptureActive`). Trade-off: Vorlauf jetzt
  0–3s (Schnitt ~1,5s) statt garantiert exakt 3s. Noch nicht erneut getestet.
- **Capture-Qualität dynamisch je nach Multistream-Zuschauern (2026-07-22 von Claude).**
  `web/ui.js`s gemeinsame Capture (Evidence + Spectate teilen dieselbe Canvas/GameView/
  `MediaStream`) läuft standardmäßig mit 720p15fps, schaltet auf 1080p45fps hoch sobald
  mindestens ein Multistream-Zuschauer verbunden ist, zurück sobald der letzte geht. Auflösung
  lässt sich nicht live ändern (Canvas-Maße + WebGL-Hook sind fest an Erzeugungszeit gebunden) —
  `setCaptureQuality()` reißt bei einem echten Wechsel Canvas/GameView/Stream ab
  (`teardownCapture()`) und baut über `ensureCapturing()` neu auf; bei einem No-op (gewünschte
  Qualität schon aktiv) bleibt die laufende Evidence-Session ungestört. Bei einem echten Wechsel
  hängt sich der Evidence-Recorder sofort um (`rotateEvidenceSegment()`), außer während eines
  laufenden Captures. Noch nicht live getestet.
- **Offline-/Restart-fester Evidence-Spool (Stand 2026-07-30).** Die 2-KiB-Cfx-Chunks gehen nicht
  mehr direkt an den externen Lizenz-WebSocket. `stuff/server/ingress.js` schreibt sie zuerst unter
  `stuff/server/.evidence-spool/<captureId>/clip.webm.part`, hält höchstens vier aktive Captures,
  `fsync`t den fertigen Clip und markiert ihn über ein byte-genau verifiziertes `complete.json`
  lokal als fertig. `server.lua`s bestehende A/B-Ban-Spool persistiert `evidenceCaptureId` bereits
  vor dem Client-Request. Deshalb läuft die Aufnahme auch bei getrenntem Ingress weiter und der
  isolierte Spieler kann nach der **lokalen** Durable-Grenze gekickt werden; Player-Drop oder ein
  FXServer-/Resource-Neustart verliert einen bereits finalisierten Clip nicht.
  Beim nächsten verbundenen Queue-Flush sendet `wailsEvidenceUploadCached` den validierten Clip als
  eine bestätigte `evidenceUpload`-Nachricht (max. 1 MiB roh, max. 2-MiB-WS-Frame) statt bis zu 514
  Remote-Nachrichten. Ingress-API schreibt Clip+Manifest erst in ein Staging-Verzeichnis und benennt
  dieses atomar um. Ein Retry derselben `(licenseId,captureId)` liefert nur bei identischem
  Clip-Hash und identischen unveränderlichen Metadaten dieselbe URL/Hash zurück; jede Abweichung ist
  `evidence_conflict` und überschreibt nichts. Erst nachdem URL/Hash wieder in der verifizierten
  Ban-Spool stehen, darf die lokale Kopie gelöscht werden. Grenzen: 205 lokale Einträge/256 MiB,
  unvollständige Orphans 15 Minuten, fertige nicht referenzierte Orphans 7 Tage; Dateien werden auf
  unterstützten Plattformen mit privaten Modi angelegt. Ein record-weites Owner-Fence hält Live-
  Capture, Cache-Upload und Ban-ACK zusammen: ein paralleler Reconnect-Flush überspringt diesen
  Record, arbeitet aber andere Bans weiter ab. `ingress.js` dedupliziert zusätzlich parallele
  Uploads derselben Capture-ID; aktive/unvollständige Captures und lokale I/O-Fehler bleiben
  retrybar und werden nicht als fehlende Evidence gelöscht.
  Gleichzeitig ist der deterministische alte Disconnect behoben: requestId-lose Legacy-
  `evidenceStart`/`evidenceChunk`-Frames erhalten vom Panel weder ACK noch Error, weil ingress.js ein
  unkorreliertes `*:ack` zu Recht als Protokollfehler behandelt. Ein `evidenceUpload` hat dagegen
  zwingend eine Request-ID und genau einen validierten Final-ACK. Qualitätswechsel des gemeinsamen
  Multistream-Captures werden während einer Evidence-Aufnahme bis zu deren `finally` verschoben,
  damit kein Track mitten im Post-Roll beendet wird. Source-/Panel-Tests sind Pflicht; ein echter
  FXServer+Cloudflare-Reconnect-Test bleibt zusätzlich notwendig.
- **Kein allgemeines Evidence-/Validator-Gate vor Gameplay-Reports.** Ein bekannter, aktivierter
  Detection-Typ mit gültigem Token läuft direkt in `reportAndBanPlayer`. Der am 2026-07-22
  zurückgerollte Versuch mit einer leeren `Wails.DetectionValidators`-Registry unterdrückte sonst
  deterministisch jeden normalen Ban. Server-autoritative Checks dürfen künftig von der jeweiligen
  User-Detection gezielt genutzt werden, aber nie als implizite globale Vorbedingung für alle Typen.
- **Secure Client→Server Transport v2 (seit 0.2.0).** `stuff/server/ingress.js` erzeugt pro
  Spieler eine flüchtige 256-Bit-Session und leitet per HKDF-SHA256 getrennte Richtungs-Keys ab.
  Nutzdaten und Message-Kind liegen ausschließlich in AES-256-GCM-Frames; ein monotones
  64-Bit-Sequence-Feld plus 64-Slot-Sliding-Window verwirft Replays. Der Client importiert das
  Bootstrap-Secret im Secure-Transport-Block von `web/ui.js` (eigene, in sich geschlossene IIFE
  ganz am Dateianfang — bis 2026-07-22 eine eigene `secure-transport.js`) sofort als nicht
  exportierbare WebCrypto-Keys und
  nullt den temporären Byte-Puffer. Das ist Transport-Härtung und Obfuskation, keine magische
  Client-Vertrauensgrenze: Ein Angreifer mit vollständiger Prozesskontrolle kann Client-Code und
  Klartext vor dem Encrypt weiterhin beobachten. Deshalb bleiben serverseitige Validierung und
  server-autoritative Zustände zwingend.
- **Dynamische Carrier statt statischer Gameplay-Events.** Pro Resource-Start existieren drei
  zufällige Client→Server- und Server→Client-Eventnamen mit 32/48/64 Zeichen. Detection-Reports,
  Live-State, Evidence, WebRTC, Native-Watch und Heartbeat laufen als verschlüsselte Message-Kinds
  darüber. Die alten statischen Handler sind nicht als Downgrade-Pfad registriert. Statisch bleiben
  nur `wails:requestInit` als Bootstrap sowie `wails:bootstrapCompromised` und
  `wails:nativeTampered` als absichtlich unabhängige Notfallpfade vor/bei Transport-Ausfall;
  `wails:transportInitFailed` ist ein reiner Self-Drop-Diagnosepfad und erzeugt niemals einen Ban.
- **Heartbeat/Liveness v2.** Nach 15s Grace schickt der Server in einer schnellen 200–350ms-
  Rotation frische verschlüsselte Challenges durch alle drei Carrier-Längen. Der Client muss
  Challenge-ID, Nonce und Lane verschlüsselt bestätigen und liefert dabei den Anti-Hook-Probe-
  Status. Der erste Timeout (3s) priorisiert exakt dieselbe Lane für einen zweiten, kürzeren
  Bestätigungsversuch (1,8s nach 100ms Abstand), statt erst die beiden gesunden Lanes erneut
  abzulaufen. Zwei Fehlschläge erkennen damit sowohl einen kompletten `TriggerServerEvent`-No-Op
  als auch einen längenselektiven Event-Blocker im gesunden Runtime-Fall innerhalb des statisch
  getesteten 7s-Budgets. `transport_ready` beweist dabei nur den
  C2S-Bootstrap und setzt bei Wiederholung keinerlei Miss-Counter zurück. Erst der erste vollständig
  erfolgreiche S2C-Challenge→C2S-ACK-Roundtrip setzt `heartbeatVerified=true` (einmaliger sichtbarer
  Server-Log). Schlagen beide Versuche schon davor fehl, wird fail-closed gedroppt, aber nicht
  gebannt; erst nach einem nachweislich funktionierenden Roundtrip kann derselbe Ausfall bei einem
  weiterhin erreichbaren Spieler `AntiCheatTamper` auslösen. Tamper-Enforcement cached die vorher
  erfassten Identifiers und droppt lokal vor dem externen Ingress-Roundtrip; die Panel-Persistierung
  läuft danach weiter, sodass API-Latenz die Entfernung nicht verzögert.
- **NUI-Start ist ein bestätigter Handshake.** `ui.js`s Secure-Transport-Block meldet sich erst nach
  installiertem Browser-Message-Listener über `secure_transport_browser_ready`; Lua puffert die
  Config bis dahin und sendet sie anschließend. Der Server startet Challenges ausschließlich nach
  einem verschlüsselten `transport_ready`. Kommt das innerhalb 30s nie, wird fail-closed gedroppt,
  aber niemals gebannt: fehlende CEF/WebCrypto-Kompatibilität ist kein Cheat-Beweis.
- **Priorisierte NUI-Sendewarteschlange.** Heartbeat und Detection-Reports (`critical`) überholen
  große Evidence/WebRTC-Nachrichten (`bulk`), damit ein legitimer Upload den Liveness-Watchdog
  nicht verhungern lässt. Wiederholtes `wails:requestInit` setzt weder Sequence-Zähler noch
  Watchdog-State zurück und kann daher keinen Replay-/Timeout-Reset erzwingen. NUI-Antworten mit
  `{success=false}` gelten als echte Fehler; ein S2C-Replay-Slot wird erst nach erfolgreicher
  Lua-Callback-Annahme committed, damit ein legitimer Callback-Fehler retrybar bleibt.
- **Anti-Hook-Selbstprüfung.** Der Client vergleicht und restauriert kritische CitizenFX-/Lua-
  Globals gegen die vorab gesicherten Referenzen, prüft die rohen `Wails.Native`-/`Report`-/
  `Transport`-Slots sowie Originalidentität und Member der statischen Stdlib-/`json`-Tabellen. Die
  echte `Wails`-Tabelle bleibt zusätzlich als lokales Root erhalten; Austausch von `_G` oder
  `_G.Wails` wird restauriert und gelatcht, ohne dass der Watchdog auf der Angreifer-Tabelle läuft.
  `io`/`package` sind dabei ebenfalls baseline-gated: nur beim echten Boot vorhandene Tabellen und
  Funktionen werden überwacht, fehlende optionale Runtime-Slots sind kein Tamper-Signal. Raw-Shadows
  auf den eingefrorenen Proxies werden entfernt und gemeldet. Metatable-resolvte Game-Natives
  erscheinen nicht in `pairs(_G)`: Die kuratierte Wails-/Detection-/Payload-Surface wird deshalb
  beim Boot explizit aufgelöst, in `Wails.Native` gesichert und mit derselben Referenz in `_G`
  gepinnt. Ein späteres `_G[name] = nop` wird restauriert und als `dynamic-native-slot` gelatcht;
  eine auf diesem Client-Build nicht vorhandene Native wird gar nicht erst in die Baseline
  aufgenommen. Das schützt Lua-Slots, weiterhin ausdrücklich nicht den Native-Dispatcher unterhalb
  der Lua-VM.
- **Aggregierter, dauerhafter Tamper-Latch.** Der Watchdog sendet nicht mehr pro überschriebenem Slot
  einzelne konkurrierende Ban-Events (bei denen `banInProgress` nur den ersten Grund sichtbar machte),
  sondern pro Tick einen sortierten und längengeklemmten Aggregate-Report. Bis zu 16 eindeutige
  Findings bleiben für die gesamte Client-Session gelatcht und werden zusätzlich in jedem
  verschlüsselten Heartbeat-Probe übertragen. Eine anschließende Restaurierung öffentlicher Globals
  löscht damit nicht mehr die historische Manipulation. Der Server validiert/normalisiert sowohl
  Aggregate als auch Heartbeat-Failure-Listen vor der Ban-Reason.
- **`Wails.IsEnabled`/`Wails.DetectionConfig`/`Wails.Report` gegen drei Bypässe gehärtet
  (Stand 2026-07-22, User-gemeldet, von Claude).** `IsEnabled` war nicht in `protectedWailsSlots` —
  `Wails.IsEnabled = function() return false end` hätte jede sauber prüfende User-Detection
  stillgelegt. Jetzt genauso geschützt wie `Native`/`Report`/`Transport` (Guard + Watchdog).
  `Wails.DetectionConfig` war zusätzlich eine rohe ungeschützte Tabelle — Fix: private lokale
  `detectionConfig` ist die einzige Quelle für `IsEnabled`, `Wails.DetectionConfig` nur noch eine
  Readonly-View (`__newindex` blockt + meldet Tamper, `__metatable = false`). Bewusst NICHT über
  `protectedWailsSlots` (legitimer Doppel-Write bei jedem `wails:init`), stattdessen Watchdog gegen
  ein `trustedDetectionConfigView`-Upvalue, wie bei `Transport`. Drittens: `Wails.Report()` und
  alle anderen internen Aufrufer riefen `Transport.Send(...)` auf — ein kurzzeitiger
  `rawset(Transport, "Send", noop)`-Shadow zwischen zwei Watchdog-Ticks (1000ms) hätte einen Report
  lautlos verschlucken können. Alle rufen jetzt die private `secureSend(...)` direkt auf.
  `Wails.Transport` bleibt als Stolperdraht bestehen, ist aber funktional nicht mehr im Pfad.
  `npm run test:security` grün.
- **S2C ist nach dem Bootstrap ebenfalls verschlüsselt.** `wails:init` bleibt als einziger statischer
  Server→Client-Bootstrap. Heartbeat-Challenges, Evidence-Capture, WebRTC-Steuerung und Native-Watch
  laufen als Message-Kinds im AES-GCM-Control-Frame; die früheren statischen Clientevents sind nicht
  mehr registriert.
- **Integrität akzeptiert nur noch die neueste aktive gebündelte Version (Stand 2026-07-29).**
  Der vom Resource-Client gemeldete Versionsstring wählt nie selbst eine ältere Referenz aus.
  Bekannte ältere Releases erhalten `UPDATE_REQUIRED`, eine fehlende aktuelle Bundle-Referenz
  erhält `REFERENCE_MISSING`; beides hält das Protection-Gate geschlossen, ohne die Lizenz
  fälschlich zu blacklisten. Unbekannte Versionen und echte Dateiabweichungen bleiben
  Anti-Crack-Signale. Die Pfad-Allowlist hängt weiterhin von der serverseitig ausgewählten
  aktuellen Referenz ab: 0.1.x prüft die drei Legacy-Dateien, ab 0.2.0 zusätzlich `client.lua`
  und `web/ui.js`.
- **Offline Mode (2026-07-23, User-Design, `server.lua`).** Ein Ingress-Verbindungsverlust während
  einer laufenden Session (Heartbeat-Fehlschlag, Socket-Drop) führt nicht sofort zum harten
  `lockProtectionGate`, sondern zuerst über `enterOfflineModeOrLockGate` in eine Gnadenfrist von
  `OFFLINE_STATE.graceMs` (2 Minuten). `protectionGateOpen` bleibt dabei bewusst `true`: bereits
  verbundene Spieler spielen unbehelligt weiter. Neue Admission verlangt davon unabhängig einen
  verbundenen Ingress-Socket, einen geladenen Ban-Snapshot **und** `OFFLINE_STATE.active == false`
  – ein bloßer Socket-Reconnect lässt also niemanden herein, solange Fetch-/Queue-Reconciliation
  noch läuft. Offline Mode ändert ausschließlich, ob BESTEHENDE Spieler gekickt werden. Ein Ban
  in diesem Fenster wird sofort lokal durchgesetzt (gekickt + `bannedIdentifiers`) und über
  `queueOfflineBan` in die A/B-Spool persistiert statt verloren zu gehen; `flushOfflineBanQueue()`
  reicht ihn nach Reconnect über den normalen Einzel-Ban-Pfad nach (kein Batch-Endpunkt). Replay
  ist at-least-once: ein Crash nach Panel-Commit vor Spool-Rewrite kann eine doppelte Panel-Zeile
  erzeugen, aber nie einen fehlenden Enforcement-Record. Bewusst NICHT an jeden
  `lockProtectionGate`-Aufrufer angehängt: fehlende `server.cfg`-Permissions und Server-Tamper
  sind Konfigurations-/Sicherheitsprobleme, keine Konnektivitäts-Blips, und springen direkt in den
  harten Lockdown – eine Gnadenfrist wäre dort eine echte Regression.
- **Native-Cross-Check (Stand 2026-07-25, scharf).** `nativeCrossCheckConfig` in `client.lua`
  (`enabled = true`, `intervalMs = 15000`, 12 Targets) vergleicht rotierend je eine benannte
  Getter-Native gegen einen rohen `Citizen.InvokeNative(hash, ...)`-Aufruf mit demselben echten
  Hash: ein gehookter benannter Global kann den rohen Pfad nicht mitfälschen, ohne zusätzlich
  `Citizen.InvokeNative` selbst zu hooken (separat identitäts-überwacht). Ein Mismatch läuft
  über `noteWeakExecutionAnomaly`/`reportTamper('native-cross-check-confirmed', ...)`, braucht also
  zeitliche Bestätigung statt eines Einzel-Ausreißers. Wichtig: die vier Result-Marker
  (`ResultAsInteger`/`ResultAsFloat`/`ResultAsVector`/`ReturnResultAnyway`) werden wie in Cfx'
  eigenem `natives_loader.lua` **genau einmal** erzeugt und danach nur noch gelesen – sie pro Tick
  neu aufzurufen war ein realer Bug (`raw=0` auf einem lebenden Ped). Der frühere Log-Only-Pfad
  (`native_cross_check`-Message, `handleNativeCrossCheck`) existiert nicht mehr. Der ehemals
  danebenstehende Provenance-Check (`debug.getinfo(fn).what == 'C'`) wurde ersatzlos entfernt:
  auf FXServer ist **jede** benannte Native eine generierte Lua-Funktion, der Check konnte
  strukturell nie einen True Positive haben.
- **Regressionstests:** `npm run test:security` fährt inzwischen elf Teilskripte aus `scripts/`
  (`test-wails-security`, `test-legacy-detection-coverage`, `test-shared-installer`,
  `test-esx-clientloader-compat`, `test-worker-permission-repair`, `test-native-invariant-engine`,
  `test-server-authority`, `test-detection-evasion`, `test-secure-transport`,
  `test-heartbeat-crypto`, `test-resource-artifact`), parst die drei geschützten Lua-Chunks
  (`client.lua`, `server.lua`, `stuff/shared/shared.lua`) und fixiert die Security-Verträge;
  einzeln erreichbar über `test:shared-installer`, `test:worker-permission-repair`, `test:artifact`,
  `test:heartbeat`. `npm run test:transport` prüft echte WebCrypto↔Node-AES-GCM-Roundtrips,
  Auth-Tag-Manipulation, Replay-Fenster und simulierte CFX-Carrier-Bindings. Der loopback-gesicherte
  `scripts/executor-bypass-payload.lua` enthält isolierte Fälle für Dynamic-Native-Shadows, globale
  Raw-Slots, Library-Slots/-Member, `Wails.Native`-Rawsets, TSE-Blocker, Multi-Finding-Aggregation
  und eine getrennte Environment-Kontrollprobe.
- **Envelope-Forgery im WebRTC-Relay (Panel-Seite).** `handleWebrtcClientEvent`
  (`apps/ingress-api/src/handlers.ts`) verschachtelt die client-kontrollierte Payload unter `data`
  statt sie top-level zu spreaden – sonst könnte ein Client `type`/`streamId` setzen oder ein
  gefälschtes `ban:deleted`/`log:created`/`players:live`-Event forgen, das der Realtime-Channel als
  echt behandelt. Consumer (`apps/web/lib/webrtc/use-stream-viewer.ts`) liest entsprechend
  `detail.data.answer` / `detail.data.candidate` / `detail.data.reason`. `publishLicenseEvent`
  erzwingt inzwischen strukturell die Signatur `publishLicenseEvent(licenseId, type, data)` und
  baut den Envelope selbst; ein künftiger Handler kann client-kontrollierte Daten dadurch nicht
  mehr in den Routing-Slot spreaden.

## Security-Härtung 2026-07-29

- **Heartbeat-Protokoll v9:** Der Client beantwortet serverseitige Challenges mit einem strikt
  geformten, positionsgebundenen Poly1305-Tag. Die 320 Schlüsselpositionen werden gebatcht
  übertragen; Sequenz-, Replay-, Sprung- und Wrap-Grenzen werden serverseitig geprüft. Der
  authentifizierte Payload führt zusätzlich Thread-Pulse, Tamper-Latch, Detection-Report-Witness,
  Native-Watch- und Config-Witness zusammen. Ein formal ungültiges Paket wird verworfen und öffnet
  keinen alternativen Legacy-Pfad.
- **Heartbeat-Hotpath unter Luraph:** Poly1305, Hex-Encoding und der vollständige Config-Witness
  laufen über `LPH_JIT_MAX`; Control-Flow und Enforcement bleiben virtualisiert. Der Config-Witness
  enumeriert und hasht weiterhin bei jedem Zwei-Sekunden-Heartbeat die tatsächlich aktiven Tabellen,
  cached aber deren validierte kanonische Key-Reihenfolge pro Tabellenidentität. Unveränderte
  Black-/Whitelists werden dadurch nicht erneut alloziert/sortiert; Key-Änderungen invalidieren den
  Plan und bleiben im authentifizierten Fingerprint sichtbar. Das Panel-Live-State-Sampling wird
  rein zeitlich vom Heartbeat-Arbeitsfenster getrennt. Bei aktivem Native-Watch erscheinen im
  60-Sekunden-Profil zusätzlich `heartbeat-config`, `heartbeat-mac` und `heartbeat-send`.
- **Transport- und Heartbeat-Sessionbindung:** Heartbeat v9 MACt Token, AES-Transport-Session-ID
  und -Epoch gemeinsam mit allen bisherigen Witnesses. Unbekannte alte Sessions werden vor dem
  Rate-Bucket still verworfen. Auch `transportInitFailed`, `clientProtocolFailure` und
  `scriptError` muessen exakt an dieses Tupel gebunden sein; Scriptfehler sind Runtime-Faults mit
  Isolation/Reconnect und niemals selbst ein permanenter Ban.
- **Transportfehler sind keine Ban-Evidenz:** Auch nach erfolgreichem AES-GCM-Auth beweist ein
  falscher Message-Typ, Body, Format oder Groessenlimit nur eine kaputte/gemischte Runtime-Session.
  Diese Faelle isolieren und reconnecten ausschliesslich. Dauerhafte `AntiCheatTamper`-Bans duerfen
  nur aus separat validierten Tamper-Witnesses entstehen.
- **Restart-feste Downstream-Ziele:** Jeder Live-Player traegt neben `playerLicense` und
  `connectionEpoch` eine zufaellige 64-Hex-`resourceBootId`. Panel, Redis und FXServer muessen das
  vollstaendige Tupel bei Ban-, Native-Watch-, WebRTC- und Probe-Pushes exakt zurueckbinden.
- **WebRTC-/Evidence-Backpressure:** Client-WebRTC akzeptiert nur serverseitig ausgestellte UUID-
  Stream-IDs und eine explizite Event-Allowlist; pro Spieler gelten vier aktive Streams, eine
  geordnete Queue mit maximal 32 Events/1 MiB, genau ein Ingress-Await und ein eigener Rate-Bucket.
  Aktive Streams verfallen nicht durch reine Signaling-Inaktivitaet; alte Signaling-/Closing-Leases
  werden erst nach einem verschluesselten Stop freigegeben. Evidence erlaubt maximal vier globale
  Captures, 1 MiB/512 geordnete Chunks und bricht bei WebSocket-`bufferedAmount`/Byte-Budget
  best-effort ab. Eine zweite Capture darf den ersten Promise-/Window-Slot nie ueberschreiben; der
  Basis-Ban ist davor bereits A/B-durable.
- **Ingress-ACK-Reserve und Persistenz:** Nichtkritische Requests duerfen nur 104 der 128 globalen
  ACK-Slots belegen; 24 bleiben kritischen Heartbeat/Ban/Policy/Integrity/Update/Finalize-Aufrufen
  reserviert. Der Record-Loss-Fault-Marker gilt erst nach byte-exaktem Readback als geschrieben;
  eine vorhandene Nullbyte-/Leerdatei ist beim Neustart ein harter Fault statt „kein Marker“; die
  A/B-Spool bleibt die versionierte Last-Good-Kette.
- **Anti-Unisolated Thread-Enrollment:** Nur der private Scheduler-Wrapper trägt Coroutines in
  `Trusted.WailsCoroutines` ein. Nachdem am absoluten Ende des fusionierten Chunks alle statischen
  Wails-Threads angelegt wurden, werden `CreateThread`, `Citizen.CreateThread` und die öffentliche
  Native-View synchron auf einen Deny-Wrapper gesetzt. Der frühere verzögerte `Wait(0)`-Lock war
  ein reales Scheduler-Race: ein bereits laufender Executor-Thread konnte in diesem Fenster ein
  eigenes Kind als Wails-Thread enrollen. Ein vor Bootstrap gespeicherter Raw-Scheduler kann danach
  weiterhin einen fremden Thread starten, ihn aber nicht in die private Registry eintragen.
- **Versionierte Policy-Snapshots:** `License.policyRevision` steigt atomar mit jeder Änderung an
  Configuration, Runtime-Settings oder Gameplay-Proof. Redis ist nur ein Wake-up-Hinweis; Ingress
  lädt immer einen vollständigen Snapshot aus Postgres. Jede Heartbeat-Antwort trägt ebenfalls den
  DB-Stand. Lua akzeptiert nur monotone Revisionen, schließt bei Lücken das Gate und reconciled über
  `getPolicy`; verzögerte oder verlorene Publishes können keinen alten Mischzustand aktivieren.
- **Ban-Admission und Offline-Reconciliation:** Lokale Ban-Entscheidungen werden in einer
  begrenzten, atomar geschriebenen Offline-Spool persistiert. Nach Reconnect bleibt Admission
  geschlossen, bis ein autoritativer Ban-Snapshot geladen, die Queue erfolgreich ausgespielt und
  Socket-Epoch sowie Cache-Mutationsrevision erneut geprüft wurden. Ein alter Async-Refresh kann
  dadurch weder einen neuen Socket noch einen gleichzeitig entstandenen lokalen Ban überschreiben.
- **WebSocket-/Session-Grenze:** Session-Tokens sind 64-stellige Hex-Werte und werden mit Redis
  `GETDEL` atomar genau einmal verbraucht. Ingress begrenzt Frame-Größe und Rate, validiert
  Envelopes strikt und bindet ACKs/Pushes an exakt den authentifizierten Socket-Versuch.
  Downstream-Pushes bleiben bis zur bestätigten Lua-Initialisierung gepuffert; Lizenzstatus und
  IP-Pin werden während der Session erneut geprüft.
- **Unvermeidbare Client-Grenze:** Diese Maßnahmen erkennen und erschweren Manipulationen innerhalb
  der Lua-Resource, beweisen aber nicht, dass ein vollständig kontrollierter Client-Prozess den
  Chunk unverändert ausführt. Ein vor dem Bootstrap gespeicherter Raw-Scheduler, ein Hook unterhalb
  der Lua-VM oder vollständige Prozesskontrolle kann rein clientseitig nicht mathematisch
  ausgeschlossen werden. Ban-/Admission-Persistenz und OneSync-Lesewege bleiben deshalb
  serverautoritativ; Client-Witnesses sind zusätzliche Evidenz, keine alleinige Vertrauenswurzel.

## Ban-/Log-Detail nur für Panel-Admins (Stand 2026-07-22, von Claude)

`Ban.detectionType`/`ServerLog.category`+`severity` sichtbar für jeden mit Dashboard-Zugriff;
`Ban.reason` und `message` von `detection`/`critical`-Logs nur für Owner/`MANAGE_ADMINS` — nicht
`User.isAdmin` (globale Wails-Staff-Rolle), sondern die bestehende Per-Lizenz-Admin-Stufe.
`isLicenseAdminTier`/`isLicenseAdmin` in `license-access.ts`; `serializeBan(ban, canSeeReason)`/
`serializeLog(log, canSeeDetail)` nehmen den Parameter zwingend entgegen. WS-Fanout ist der
eigentliche Kniff: ein Redis-Publish erreicht alle Member gleichzeitig mit unterschiedlicher
Berechtigung, also merkt sich `realtime/hub.ts` `canSeeReason` pro `WebSocket` (beim Upgrade
aufgelöst) und redigiert `ban:created`/`log:created` pro Empfänger vor dem Senden. v1-API und
`/public/bans` redigieren immer.
**Derselbe Gedanke für den Spieler selbst (2026-07-22, direkt danach, von Claude):**
`server.lua`s `DropPlayer(...)` in `reportAndBanPlayer` und die "You are banned"-Meldung in
`playerConnecting` zeigten den vollen `reason`-Text dem gebannten Spieler selbst — genau der
Person, die daraus am meisten für Bypass-Versuche lernt. Zeigen jetzt nur noch `detectionType`.
`bannedIdentifiers` speichert entsprechend `detectionType` statt `reason`; `handleGetBans` in
`handlers.ts` liefert dafür jetzt auch `detectionType` mit aus (fehlte vorher). Voller `reason`
bleibt im FXServer-Konsolen-Log und im Ban-Payload ans Ingress erhalten. Noch nicht
deployed/getestet.

### Legacy-Detection-Härtung und autorisierte Spielaktionen (2026-08-01, aktualisiert 2026-08-02)

- Es gibt keinen Legacy-Rollout-Master mehr. Jede Gameplay-/Cheat-Detection wird ausschließlich
  durch ihren eigenen Config-Schalter gesteuert; bestehende und übernommene NoClip-Pfade laufen
  additiv über denselben `NoClip`-Schalter.
- Der Selbstschutz des Anticheats ist niemals Kunden-Policy: Bootstrap-/Native-/Upvalue-Tamper,
  Native-Execution-Guards, Heartbeat/Liveness, Transport/Auth/Replay-Schutz, Policy-/Artefakt-
  Integrität, Protection-Gate, Anti-Crack sowie Report-/Ban-Pipeline-Härtung laufen permanent,
  haben keinen Panel-/Config-Schalter und dürfen auch für Admins nicht deaktiviert werden.
  `AntiVanity` ist ebenfalls permanent aktiv und wird nicht einmal als erzwungenes `true` im
  Policy-Snapshot transportiert. Alte/gefälschte Config-Schlüssel für diese Schutzpfade werden
  beim Normalisieren verworfen.
- `Wails.Bypass` ist die einzige vollständige Gameplay-Detection-Ausnahme. Sie wird live und
  ausschließlich serverseitig über `IsPlayerAceAllowed(source, 'Wails.Bypass')` geprüft. Sie
  verhindert Client-Report-Bans, serverautoritative Gameplay-Detection-Bans und zugehörige
  `CancelEvent()`-Eingriffe, gilt aber ausdrücklich **nicht** für Heartbeat/Liveness, Anti-Tamper,
  Anti-Vanity, Anti-Bypass, Transport/Auth/Replay, Policy-/Artefakt-Integrität, Protection-Gate,
  manuelle Bans oder autorisierte Bans anderer Server-Resources. Lizenz-Owner, Plattform-Admins,
  Panel-Member und deren `ALL`-Dashboardrecht erhalten nie automatisch einen Runtime-Bypass.
  Zuweisung erfolgt nur in der FXServer-ACE-Konfiguration, zum Beispiel mit
  `add_ace identifier.license:<identifier> Wails.Bypass allow`.
- Listenabhängige Legacy-Toggles dürfen nicht mit leerer zugehöriger Liste als
  Policy gespeichert oder von der Resource akzeptiert werden. Disruptive Verhaltensoptionen
  (`DeleteVehicleOnDestroy`, `NoCarKill`, `CancelAllExplosions`, `CancelAllFires`) starten aus.
- Legitimes Teleportieren, Model-/Schutz-/Vehicle-/Entity-/Resource-/Weapon-Umschalten wird nicht
  durch clientseitige Ignore-Events freigegeben. Eine vertrauenswürdige Server-Resource kann vorher
  `exports.Wails:GrantPlayerAction(serverId, action, durationMs)` aufrufen. Dafür ist ausdrücklich
  `add_ace resource.<name> wails.integration.grace allow` nötig. Zulässige Aktionen sind
  `movement`, `appearance`, `protection`, `vehicle`, `entity`, `resource`, `weapon`, `camera`,
  `stamina`, `ui`, `voice`; maximal 60s, ziel- und Connection-Epoch-gebunden. Es existiert
  absichtlich kein Client-Request dafür.
- Der authentifizierte Boot-Flow startet den Shared-Installer ausschließlich als isolierten
  Node-Worker. Er setzt in nicht ignorierten Lua-/JS-Resources einen verwalteten
  Manifest-Block für `@Wails/stuff/shared/shared.lua` bzw. `shared.js`; `IgnoredScripts`,
  `wails_ignore` und verschlüsselte `.fxap`-Resources werden respektiert. Änderungen sind atomar,
  idempotent. Nach einem vollständig fehlerfreien Lauf mit tatsächlichen Manifeständerungen
  kündigt Wails den Neustart fünf Sekunden vorher an und beendet den FXServer-Child einmalig mit
  einem Fehlercode, damit der laufende txAdmin-Monitor ihn automatisch neu startet. Der
  Installer-Worker selbst ist ausdrücklich nicht das Neustartsignal. Ohne laufenden
  `monitor`-System-Resource oder bei einem einzigen Installerfehler bleibt der Server online und
  fordert einen manuellen Neustart an, statt einen unbeaufsichtigten Server dauerhaft zu stoppen.
  `wails uninstall` entfernt ausschließlich verwaltete Manifest-Einträge und speichert als
  Resource-KVP einen **einmaligen** Skip für den unmittelbar folgenden Boot. Dieser eine Boot lädt
  die Resources ohne Shared-Integration; dabei wird der Marker bereits wieder auf `enabled`
  gesetzt, sodass der darauffolgende FXServer-Boot den normalen Auto-Installer erneut ausführt.
  `wails install` führt jederzeit einen normalen Install-/Update-Scan aus und löscht einen noch
  offenen Einmal-Skip. Beide Modi laufen im selben isolierten Worker.
- Die txAdmin-Systemresource `monitor` ist im Installer hart ausgeschlossen. Weder Shared-
  Instrumentierung noch Auto Clientloader dürfen unabhängig von Panel-Config oder Remote-Ignore-
  Liste jemals dort installiert werden. Findet ein neuer Installer einen gültigen alten
  `.wails-clientloader-state.json`-Stand in `monitor`, stellt er das Originalmanifest wieder her
  und entfernt den verwalteten State.
- `RuntimeLicenseSettings.AutoClientLoader` ist ein standardmäßig deaktiviertes Beta-Feature. Das
  Panel verlangt bei jedem Einschalten eine ausdrückliche Lua-only-Bestätigung. Der Installer
  konvertiert ausschließlich statische lokale Lua-`client_script(s)`; JS, C#, NUI und Shared-Skripte
  bleiben im normalen FiveM-Loader. Jede Resource mit bereits vorhandener `clientloader`-Metadata
  wird unabhängig von Name oder bekanntem Fingerprint vollständig vom Auto Clientloader
  übersprungen; ihr eigener Loader bleibt unverändert und Wails gibt serverseitig eine klare
  Warnung aus. Das gilt ausdrücklich auch für die eigene `core`, deren Loader einen eigenen
  Security-Hello-, Event-Signing-, NUI- und Framework-Bootstrap besitzt. Pro veränderter Resource
  speichert `.wails-clientloader-state.json` das Original samt
  SHA-256-Hashes; Ausschalten/Uninstall stellt es wieder her, während fremder Manifest-Drift
  fail-closed nicht überschrieben wird. Die Cfx-Bootstrap-Ressourcen `mapmanager`, `spawnmanager`,
  `basic-gamemode`, `hardcap`, `sessionmanager`, `chat`, `baseevents`, `rconlog` und `runcode`
  werden nie zum Auto Clientloader migriert, bleiben aber normal shared-instrumentiert. Alte
  verwaltete Loader-Stände in diesen Resources werden beim nächsten Installer-Lauf bytegenau
  zurückgebaut. Der kleine installierte Client-Bootstrap fragt ausschließlich den zentralen
  Broker in Wails ab; dieser liest und cached die manifest-deklarierten Lua-Dateien serverseitig.
  Payloads werden erst nach offenem Protection-Gate und gültiger Wails-Session geliefert. Fehlt
  die Bereitschaft, der erste Request oder der Load-ACK 60s,
  folgt nur ein kontrollierter Reconnect-Kick, niemals ein Ban. Aktivieren und Deaktivieren nutzen
  denselben vollständigen FXServer-Neustart nach fünf Sekunden wie andere Manifeständerungen.
  Direkt vor dem Ausführen eines Payloads bestätigt der zentrale Wails-Broker dessen einmaligen
  Delivery-Token und öffnet dadurch für genau diesen Spieler und diese Resource höchstens zehn
  Sekunden lang einen Bootstrap-Übergang. Dieser akzeptiert ausschließlich statisch inventarisierte,
  unkritische, nicht gemultiplexte Events, deren Sender und Handler beide zur selben instrumentierten
  Resource gehören; nach Load-ACK bleiben davon höchstens drei Sekunden zum Leeren neu gestarteter
  Threads. Der erste passende authentifizierte Event-Intent gilt als Bridge-Handshake und schaltet
  die Resource sofort dauerhaft auf die strikte Intent-Prüfung. Abgelaufene, fehlgeschlagene,
  fremde, dynamische, kritische und RPC-Routen bleiben fail-closed.
- Installierte Client-/Server-Instrumentierung ruft den eigenen schmalen
  `ObserveInstalledAction(nativeName, detail)`-Export auf und braucht dafür **keine zusätzliche
  Resource-ACE**. Der Aufrufer kann weder Aktionskategorie noch Dauer wählen: Wails leitet die
  Kategorie aus einer festen Native-Zuordnung ab und setzt immer exakt 3000ms. Client-Meldungen
  sind an Source, Session-Token und aktuelle Transport-Identität gebunden; der Shared-Wrapper
  begrenzt sie zusätzlich auf den eigenen Ped/Player bzw. dessen aktuelles Fahrzeug. Relevante
  aktuelle und Legacy-Detections (einschließlich beider NoClip-Pfade) respektieren dieses kurze
  Fenster. Der separat manuell nutzbare `GrantPlayerAction`-Export bleibt ACE-geschützt.
- Der Anti-Backdoor-Wrapper gibt `mysql_connection_string` nicht pauschal fuer Framework-Namen
  frei. Der Installer inventarisiert stattdessen bytegenau bekannte, eingebettete oxmysql-Builds.
  Zur Bootstrap-Zeit verifiziert der isolierte Node-Layer denselben SHA-256 erneut, verlangt den
  Provider als ersten lokalen JS-Serverloader und lehnt Resources mit eigenen Shared-JS-Dateien
  ab. Pro Resource-Start ist dann genau ein Zugriff aus dem JS-Wrapper erlaubt; jeder weitere
  Zugriff bleibt ein normaler Anti-Backdoor-Fund. Damit kann ein legitimer eingebetteter Provider
  seine Pool-Konfiguration lesen, ohne die gesamte Resource dauerhaft fuer SQL-Secrets zu whitelisten.
- Anti-Backdoor-Interception ist nur nach einem authentifizierten Policy-Snapshot und nur bei
  `EnableAntiBackdoors == true` aktiv; der leere Bootstrap-Stand darf nie als aktiviert gelten.
  Ebenso setzt Wails keine pauschalen FXServer-Gameplay-Blocker (`sv_filterRequestControl`,
  deaktivierte Network-Sounds/Phone-Explosions/Script-Entity-States, Ragdoll-Sanitizer oder
  `block_net_game_event`) mehr. Nur die reine Net-Game-Event-Beobachtung bleibt an; jede
  Cancellation sitzt im zugehoerigen Handler hinter dem exakten Detection-/Legacy-Schalter.
  Die allgemeinen `entityCreating`-Sanitizer greifen ebenfalls erst, wenn mindestens eine
  Schutzoption fuer den konkreten Entity-Typ (oder bewusst `DisableNPCPopulation`) aktiv ist.
  Persistente Bans und IP-Aufnahme verlangen ebenfalls den exakten Wert `true`; ein fehlender
  Bootstrap-Wert darf weder einen Ban erzeugen noch eine IP in dessen Identifier aufnehmen.
- Das Panel zeigt keine wirkungslosen Evidence-/Command-Prefix-Schalter. Evidence bleibt an der
  Resource-Grenze bewusst hart deaktiviert, bis sie durch eine spaetere Source-Aenderung wieder
  freigegeben wird. `ShowIpAddress` steuert dagegen wirklich sowohl die Server-IP als auch
  Player-IP-Identifier in allen erzeugten Discord-Embeds. `EnableBans` wird als Ban-vs.-Kick und
  `StopServerWhenDetected` ausdrücklich als Anti-Backdoor-Verhalten beschriftet.
- Entity-/Particle-Hooks erzeugen keine pauschale Drei-Sekunden-Freigabe. Sie hinterlegen pro
  Aufruf eine höchstens 3000ms gültige, einmalig verbrauchbare Absicht für den exakten Entity-Typ
  plus Modell-Hash beziehungsweise Particle-Hash. `entityCreating`/`ptFxEvent` verbrauchen nur
  einen exakt passenden Eintrag; fremde Modelle, Typen und weitere Spawns laufen normal durch die
  Detection-Policy.
- NoClip-Proben dürfen den Spielerzustand nicht verändern. Insbesondere kein `SetEntityCoords` als
  Detection-Test. Einzelne Client-Native-Mismatches brauchen zeitliche Bestätigung; Teleport,
  Speed und der replizierte NoClip-Movement-Mismatch werden bei aktivem Legacy-Rollout zusätzlich
  rein serverseitig über `readTrustedPlayerState()` korreliert.

## Discord-Bot: AI-Tickets und Human-Handoff (Stand 2026-08-13)

- `discord-bot/` bleibt ein einzelner Discord.js-Prozess fuer Verifikation, Tickets, Slash-Commands
  und AI-Support. Kein zweiter Bot und kein paralleles Ticketsystem. `TicketService` bleibt der
  zentrale Owner fuer Ticket-Erstellung, Close, Verifikation und Handoff.
- Ticket-Store-Version 2 persistiert den autoritativen Modus `AI_SUPPORT`/`HUMAN_SUPPORT` atomar in
  `data/tickets.json`. Legacy-Tickets werden nur dann zu AI migriert, wenn sie eindeutig in der
  konfigurierten `AI_TICKET_CATEGORY_ID` liegen; unbekannte Altzustaende werden fail-closed Human.
- Mit `NVIDIA_API_KEY` sind getrennte `AI_TICKET_CATEGORY_ID`/`HUMAN_TICKET_CATEGORY_ID` und
  mindestens eine `SUPPORT_ROLE_IDS`-Rolle Pflicht. Ohne NVIDIA-Key bleibt der bestehende
  Human-Ticketbetrieb rueckwaertskompatibel aktiv.
- Button und natuerliche Sprachuebergabe muessen immer dieselbe verriegelte
  `handoffTicketToHuman()`-Operation verwenden. Diese persistiert Human **vor** Discord-Side-Effects.
  Ein fehlgeschlagener Kategorie-Move darf AI niemals reaktivieren; parallele/repetierte Handoffs
  duerfen weder mehrfach verschieben noch mehrfach pingen oder bestaetigen.
- Der AI-Message-Handler prueft den persistenten Modus vor Kontextaufbau und NVIDIA-Aufruf sowie
  erneut vor Tool-/Antwortausgabe. Nur Nachrichten des Ticket-Owners triggern AI; Bots, Webhooks,
  Staff und fremde Mitglieder werden ignoriert. Human-Tickets behalten Close/sonstige Bot-Funktionen,
  aber erzeugen exakt null AI-Aufrufe und null AI-Antworten.
- Nemotron erhaelt ausschliesslich das serverseitige Tool `request_human_support` mit einem festen
  Reason-Enum. Das Modell kann keine Guild-/Channel-/Kategorie-/Rollen-IDs waehlen und erhaelt weder
  generisches HTTP/SQL/Code-Execution noch Panel-Schreibtools. Die vorhandenen Wails-API-Aufrufe
  bleiben feste read-only Slash-Commands und werden nicht automatisch Modell-Tools.
- NVIDIA-Aufrufe verwenden standardmaessig 30 (maximal 100) Discord-Nachrichten Kontext, 8192
  Ausgabetokens inklusive 2048 Reasoning-Tokens und 120 Sekunden Timeout. Ein
  `finish_reason: length` wird hoechstens zweimal mit einer serverseitigen Fortsetzungsanweisung
  weitergefuehrt. Im Ticket wird waehrenddessen eine Platzhalternachricht angelegt und danach
  bearbeitet; laengere Antworten werden begrenzt auf mehrere Discord-Nachrichten aufgeteilt statt
  nach 1900 Zeichen mitten im Satz abgeschnitten.
- Benoetigte Gateway-Intents: Guilds, GuildMembers, GuildMessageReactions, GuildMessages und
  MessageContent. Keine Administrator-Rolle verlangen; `ManageChannels` nur fuer Tickets/Handoff,
  `ManageRoles` nur fuer Verifikation, dazu View/Read/Send/Embed/Attach.
- Bot-Regressionen liegen unter `discord-bot/test/` und muessen Ticket-Erstellung, Close,
  Verifikation, Owner-/Staff-Filter, natürliche Uebergabe, Handoff-Race, Move-Fehler, Prompt-
  Injection und Human-Silence abdecken.

## Arbeiten an `client.lua`: vier bestätigte Fallen

Diese vier haben jeweils schon einmal echten Schaden angerichtet (False-Bans auf jedem Join bzw.
eine Resource, die gar nicht mehr lädt). Vor jeder Änderung an `client.lua` gegenprüfen:

1. **200-aktive-Locals-Grenze pro Function.** Die fusionierte Datei ist aus Compiler-Sicht EINE
   Main Function, also zählt **jedes** Top-Level-`local` in der GESAMTEN Datei gegen dasselbe
   Limit. Überschreiten wirft `"too many local variables (limit is 200) in main function"` – die
   Resource lädt dann überhaupt nicht mehr, das ist kein Lint-Hinweis. Zweimal real passiert
   (2026-07-25). Gegenmittel: zusammengehörige Konstanten von vornherein in EINE Tabelle statt in
   separate Locals, und Helfer, die nur in einem Block gebraucht werden, block-scopen (ein
   Block-Local gibt seinen Slot beim `end` wieder frei, ein Top-Level-Local bleibt für den Rest der
   Datei aktiv). Jede neue Top-Level-Deklaration gegen einen **echten Compile** prüfen (fengari
   `luaL_loadstring`), nicht nur gegen einen IDE-Linter.
2. **Private Referenzen früh genug capturen.** Gemeinsame Wurzel *aller vier* False-Bans vom
   2026-07-25: eine rohe Referenz wurde zu spät aus einer inzwischen bereits gewrappten Tabelle
   gelesen. Konkret: `wrapThreadFunctionForErrorBan` las `debug.getinfo` bei jedem Thread-Start
   frisch, nachdem `protectDebugFunction` diesen Slot absichtlich in eine Tamper-Falle verwandelt
   hatte (→ Tamper-Report bei jedem einzelnen Thread-Start); der Cross-Check griff auf
   `Citizen.InvokeNative` zu, nachdem `initNativeExecValidation()` es bereits in den
   Stack-Validator gewrappt hatte (→ `exec-direct-source`-Fund beim allerersten Tick). Bei jeder
   neuen privaten Capture zuerst beantworten: läuft das garantiert VOR jedem Code, der dieselbe
   Tabelle oder denselben Slot wrappen könnte? Neue Captures gehören in die private
   `Trusted`-Tabelle, sichere öffentliche Helfer nach `Wails.Functions`.
3. **Luraph virtualisiert Closures.** Eine virtualisierte Closure ist auf VM-Ebene Luraphs
   generische Interpreter-Dispatch-Closure – `debug.getupvalue`/`debug.getinfo` berichten dann
   wahrheitsgemäß über etwas ganz anderes als die Closure, die man prüfen wollte. Genau das hat
   auf echten Kunden-Builds jeden Joiner über `library-semantics:debug.getupvalue` gebannt. Jede
   Closure, die sich selbst inspiziert, braucht `LPH_NO_VIRTUALIZE(...)` (so gelöst für
   `debugProbe`, die `string.dump`-Test-Closure und `chunkEnvironmentGuard`). Ebenfalls beachten:
   Luraph deaktiviert `string.dump` funktional – ein Fehlschlag dort ist unter Obfuskation normal
   und darf nur über die Identitätsprüfung der Primitive verziehen werden, nie über ein pauschales
   `if LPH_OBFUSCATED then return true end` (das würde den Check für 100% des Produktionstraffics
   stilllegen).
4. **fengari ist nicht bitgenau Lua 5.4.** Als Test-Orakel meldet es für nativ implementierte
   Funktionen `debug.getinfo(fn,'S').what == 'J'` statt `'C'`. Runtime-Tests deshalb gegen
   `~= 'Lua'` schreiben, nicht gegen exakt `== 'C'`.

## Coding-Konventionen (aus dem Altprojekt übernommen, weiterhin gültig)

- Minimale Kommentare – Code soll durch Naming selbsterklärend sein
- `pcall()`/`xpcall()` um alles, was extern/unsicher sein könnte
- `table.concat(parts)` statt wiederholter String-Konkatenation in Lua (O(n²)-Falle)
- Namespacing: `Wails.*` global, `_*` für private Funktionen, `CAPS_CASE` für Konstanten,
  `camelCase` für Funktionen/Variablen
- Keine externen Framework-Abhängigkeiten im Client (nur FiveM-native APIs)

## Was NICHT ändern ohne Rückfrage

- **Kein dauerhaftes Ingress-Secret wieder einführen.** Das alte HMAC-per-Request-Schema
  (permanentes, AES-256-GCM-verschlüsseltes `License.ingressSecretEncrypted`) wurde bewusst
  durch das Session-Token+WebSocket-Modell ersetzt (siehe oben) – nicht zurückbauen, ohne
  Rückfrage. Falls doch mal ein dauerhaftes Secret nötig wird: verschlüsselt, nie gehasht (HMAC
  braucht den Klartext zurück, ein Passwort-Hash kann das nicht – dieser Fehler wurde in dieser
  Session schon einmal gemacht und korrigiert).
- **Session-Token ist single-use.** `apps/ingress-api/src/ws.ts` löscht den Redis-Eintrag sofort
  beim WS-Connect-Versuch (egal ob er am Ende erfolgreich ist) – kein Wiederverwenden desselben
  Tokens für eine zweite Verbindung.
- **better-auth Passwort-Hashing** läuft über `@wails/crypto`s eigenes `hashPassword`/
  `verifyPassword` (Node-`scrypt`), nicht über betterAuths interne Implementierung – bewusste
  Entscheidung, damit Seed-Skript und Server dieselbe, selbst kontrollierte Hash-Logik nutzen.
- **better-auth-Handler vor `express.json()` mounten** (`apps/server/src/index.ts`) – better-auth
  braucht den rohen Request-Body, `express.json()` würde ihn vorher konsumieren.
- **IP-Pinning bleibt strikt (kein Auto-Bind).** `apps/ingress-api` blockt Auth-Requests, solange
  keine `License` mit passender `serverIp` existiert, statt die erstbeste anfragende IP
  automatisch an irgendeine Lizenz zu binden. Bewusste Entscheidung gegen Auto-Bind (Hijack-Risiko).
  Auch `trust proxy` in `apps/ingress-api/src/index.ts` bewusst nicht auf `true` setzen, siehe oben.
- **`License.serverIp` bleibt `@unique`.** Der komplette Auth-Flow hängt daran, dass die
  IP→Lizenz-Zuordnung eindeutig ist (kein License-Key mehr, der das sonst disambiguieren könnte).

## Build & Obfuscation

- Lua wird mit **Luraph** obfuskiert, JS mit **js-confuser** – beides immer vor Deploy/Test
  anwenden.
- `npm run build:resource` bettet zuerst die exakt gelockte Pure-JS-Implementierung von `ws`
  per esbuild direkt in `ingress.js` ein und obfuskiert danach alle drei JS-Runtimes (`ingress.js`,
  `stuff/shared/shared.js` und `ui.js` – enthält seit 2026-07-22 auch den Secure-Transport-
  Browser-Code, vorher eine eigene `secure-transport.js`) in `dist/Wails`; die drei geschützten
  Lua-Dateien `client.lua`, `server.lua` und `stuff/shared/shared.lua` bleiben für den manuellen
  Luraph-Schritt
  markiert. Optionale lose `bufferutil`/`utf-8-validate`-Module sind im Bundle
  fest deaktiviert und der Build bricht ab, falls irgendeine andere externe Nicht-Node-
  Runtime-Abhängigkeit übrig bleibt. Das Auslieferungsartefakt enthält deshalb bewusst kein
  ausführbares `node_modules` neben `ingress.js`; die MIT-Attribution bleibt separat in
  `THIRD-PARTY-NOTICES.txt` erhalten. `npm run build:resource:dev` bündelt denselben Runtime-Code,
  lässt ihn aber bewusst unobfuskiert.
- `stuff/clientloader/clientloader.lua` bleibt absichtlich als kleiner lesbarer Bootstrap außerhalb
  von Luraph und wird bytegleich ins Artefakt kopiert. Eine pro Zielresource vervielfachte Luraph-VM
  kann bereits den ersten Broker-Request verzögern oder komplett verschlucken und dadurch
  `Awaiting scripts` verursachen. Security- und Payload-Logik liegt zentral in `server.lua`, nicht
  im Bootstrap.
- Der Boot-Updater aktiviert ein signiertes Bundle in zwei Phasen: exakte Snapshots der aktiven
  Dateien, bytegenau gelesene `*.wails-update-stage`-Siblings, danach einzeln byteverifizierte
  Aktivierung mit Rückwärts-Rollback bei jedem Fehler und abschließender Vollsatz-Prüfung.
  `fxmanifest.lua` (und damit die sichtbare Zielversion) wird absichtlich zuletzt geschrieben,
  damit ein Host-Abbruch vor dem Commit beim nächsten Boot erneut ein Update anfordert. Die
  Stage-Dateien sind nicht ausführbar und werden weder committed noch in `dist/` kopiert.
- Der serverseitige Release-Integritätsbericht umfasst den vollständigen ausführbaren/UI-Pfad:
  `fxmanifest.lua`, die vier Lua-Dateien, `stuff/shared/shared.js`, das bereits gebündelte
  `ingress.js`, `web/ui.js` und `web/ui.html`. Neue geladene Resource-Dateien dürfen nicht
  eingeführt werden, ohne sie zugleich in Update-Allowlist, signierten Bundle-Referenz und
  Integritätsdateiliste aufzunehmen. Seit Version `0.2.28` liest `server.lua` diese Dateien weiter
  über den früh gesicherten `LoadResourceFile`-Verweis, lässt ihre exakten UTF-8-Bytes synchron in
  `ingress.js` per SHA-256 hashen und sendet nur `{path, sha256}` mit `protocol: sha256-v1` an das
  Ingress-Backend. Das Backend leitet die erwarteten Digests selbst aus dem unveränderlichen,
  signierten `VersionBundle` ab. Der alte Raw-Content-Payload bleibt dort nur für ein begrenztes
  Backend-first-Rolloutfenster kompatibel; neue Resource-Builds dürfen ihn nicht mehr erzeugen.
- **Hinweis für Agenten:** Nie darauf hinweisen, dass Code "unobfuskiert" sei – das ist im
  Entwicklungsstand erwartet und wird vor Produktivbetrieb automatisch obfuskiert.

## Git-Workflow

- Commit-Stil: Englisch, kurz, ohne Scope-Klammern (z.B. `Add speedhack detection`)
- Sicherheit hat Vorrang vor Features – Reverts bei Sicherheitsbedenken sind normal

## Arbeitsteilung zwischen Agenten

An diesem Repo arbeiten Codex und Claude abwechselnd. Beide lesen dieselbe Datei: `AGENTS.md` ist
die Quelle, `CLAUDE.md` importiert sie nur (siehe Regel Nr. 1 ganz oben). Wer etwas ändert, dokumentiert es in
**dieser** Datei – keine zweite Wahrheit anlegen.

- **Claude soll Codex als Sub-Agent nutzen** (`codex:rescue`-Skill, `gpt-5.6-sol`), statt alles
  allein durchzuarbeiten – ausdrücklich auch für längere/parallelisierbare Implementierungsarbeit,
  nicht nur für Rescue-/Diagnosefälle im engeren Sinn des Skill-Namens. Hintergrund: ein
  eigenständiger Codex-Agent mit SSH-Zugriff auf den Produktionsserver lief bereits parallel und
  hat sich als Modell bewährt. Mit `codex:setup` prüfen, ob die CLI bereit/eingeloggt ist, bevor
  darauf aufgebaut wird.
- Einträge, die eine bestimmte Session/Agent betreffen, mit Datum und ggf. Urheber markieren – die
  bestehenden `(2026-07-22, von Claude)`-Marker sind genau dafür da.

## Was dieses Projekt NICHT ist

- Kein Open-Source-Projekt (kommerziell, lizenzpflichtig)
- Kein Framework wie ESX/QBCore (standalone)
