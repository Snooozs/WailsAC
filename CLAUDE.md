# Wails Anticheat – CLAUDE.md

Diese Datei ist die **einzige** Quelle der Wahrheit für Architektur & Konventionen in diesem Repo.

> **Regel Nr. 1 dieses Rewrites:** Es gibt genau eine CLAUDE.md pro Repo (diese hier). Keine
> zusätzlichen CLAUDE.md in Unterordnern (`Wails/CLAUDE.md`, `Panel/CLAUDE.md`, ...), die mit der
> Zeit von der Realität abdriften. Das alte Projekt hatte drei CLAUDE.md-Dateien mit drei
> widersprüchlichen Beschreibungen derselben Verzeichnisstruktur — das war einer der Gründe für
> den Verlust des Überblicks. Wenn Panel/Wails so groß werden, dass ein Unterbereich eigene
> Doku braucht: kurzer Abschnitt hier drin verlinken, keine Parallel-Datei.

> **Regel Nr. 2 (Arbeitsteilung, festgelegt 2026-07-14):** Claude baut **KEINE Detections**.
> Sämtliche Detection-Logik (Client- wie server-autoritativ: Teleport/Speed/Health/Weapon/
> Godmode/etc.) schreibt der User selbst. Claudes Aufgabe ist die **Infrastruktur, Architektur
> und Security-Härtung drumherum** (Auth, Transport, Anti-Tamper, Bypass-Analyse, Panel,
> Ingress) — nicht das Erkennen einzelner Cheats. Wenn eine Aufgabe auf „schreib eine
> Detection" hinausläuft: nicht bauen, sondern dem User zurückgeben. Bypass-/Exploit-Analyse
> des bestehenden Codes ist ausdrücklich erwünscht, nur das eigentliche Detection-Bauen nicht.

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
- Verzeichnisstruktur driftete von der eigenen Dokumentation ab (drei verschiedene CLAUDE.md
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
    │                           vom USER geschriebenen Detections (Regel Nr. 2, s.u.)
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
> verworfen – alle Detections kommen jetzt direkt in `client.lua` hinein. Der Ordner (nur ein
> Platzhalter drin) wurde gelöscht, der fxmanifest-Glob-Eintrag entfernt. Keinen
> `detections/`-Ordner oder Glob-Eintrag ohne Rückfrage wieder einführen.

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
  Der Ingress-Endpunkt ist **kein Convar mehr** (Stand 2026-07-17) – Kunden bekommen nur die
  gebuildete/obfuskierte ZIP, `Wails/stuff/server/ingress.js`s `ingressUrl` ist fest auf
  `https://ingress.wailsac.eu` gesetzt (WebSocket: `wss://ingress.wailsac.eu`). Es gibt dadurch
  keinen Ingress-/Lizenz-Convar mehr; `server.cfg` braucht aber zwingend
  `add_ace resource.Wails command allow` und `add_unsafe_child_process_permission "Wails"` vor
  `ensure Wails`. `server.lua` prüft beide Voraussetzungen vor Auth/Update über echte
  Capability-Probes (erlaubnispflichtiger interner `ExecuteCommand` sowie ein harmloser
  `execSync`-Aufruf), hält bei Fehlen das Protection-Gate geschlossen und lässt damit keine Spieler
  ungeschützt joinen. Ablauf:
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
  - **Getestet gegen den echten FiveM-Server** (`C:\Users\Admin\Desktop\FVM\txData\...\resources\Wails`
    — kein Symlink, manuelles Kopieren nach Code-Änderungen an `Wails/` nötig!). Backend-Seite
    (ingress-api, HTTP+WS) ist end-to-end verifiziert über `simulate.ts`. Die FiveM-Lua/JS-Seite
    selbst konnte nur syntax-geprüft werden (`node --check`), nicht tatsächlich durchlaufen —
  - **Kein lokales Config-File (`stuff/shared/config.lua` bewusst entfernt, 2026-07-12).**
    Detection-Toggles kommen ausschließlich aus `License.configuration` übers Panel (Antwort auf
    `/auth`, siehe oben) – `detectionConfig` startet in `main.lua` als leere Tabelle `{}` (nichts
    aktiv) bis der erste `connect()` durchläuft, kein hartkodierter Default-Stand mehr. Die
    Resource-Version wird nicht separat gepflegt, sondern per `GetResourceMetadata(resourceName,
    'version', 0)` direkt aus `fxmanifest.lua`s `version`-Feld gelesen (single source of truth).
    `HEARTBEAT_INTERVAL_MS` ist eine einfache Konstante in `main.lua`, kein Config-Wert. Kein
    neues `stuff/shared/config.lua` (oder Äquivalent) ohne Rückfrage wieder einführen.
  - **Standing rule: nach JEDER Änderung an `Wails/` sofort nach
    `C:\Users\Admin\Desktop\FVM\txData\FiveMBasicServerCFXDefault_52D040.base\resources\Wails\`
    synchen** (`fxmanifest.lua` + `stuff/`, z.B. `cp -r Wails/{fxmanifest.lua,stuff}
    ".../resources/Wails/"`), nicht erst wenn explizit danach gefragt wird — der Ordner dort ist
    eine reine Kopie, kein Symlink, sonst testet der User versehentlich einen veralteten Stand.
    Server selbst nicht neu starten/refreshen (bleibt Sache des Users), nur die Dateien
    bereitstellen und sagen was er ausführen soll.
    offene Frage, ob FiveMs eingebettete Node-Runtime das globale `WebSocket` (Standard seit
    Node 22) hat; falls `WebSocket is not defined` im Server-Log auftaucht, braucht
    `stuff/server/ingress.js` einen handgerollten WS-Client über `net`/`tls`/`crypto` statt.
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
  HTTP-Auth und der rohe WebSocket-Upgrade muessen dabei denselben Resolver aus
  `apps/ingress-api/src/lib/client-ip.ts` benutzen: WebSocket-Upgrades laufen an Express vorbei,
  weshalb `req.socket.remoteAddress` in Produktion nur Caddys Docker-Gateway (`172.28.0.1`)
  liefert. Forwarded-Header werden ausschliesslich hinter `TRUSTED_PROXY_SUBNET` ausgewertet.
- **Standardkonfiguration neuer Lizenzen:** Eine neue Lizenz darf nie mit leerem `{}` starten,
  weil die Resource dann `configLoaded=false` meldet, bis der Benutzer im Dashboard erstmals
  speichert. `apps/server/src/lib/license-configuration.ts` ist die serverseitige Quelle der
  Defaults; Redemption und Payment schreiben sie direkt. Der JSONB-Datenbankdefault dient als
  zusaetzliches Sicherheitsnetz fuer alle weiteren Erstellungswege.
- **Resource-Integritaet / Rollout-Reihenfolge:** `server.lua` meldet beim Boot die drei
  sicherheitskritischen Dateien ueber `reportIntegrity`; ingress vergleicht sie nur dann gegen
  das `VersionBundle` derselben Version. Ohne Bundle wird fail-safe uebersprungen. Ein Release mit
  neuem WS-Nachrichtentyp muss immer Backend zuerst, Resource danach ausrollen. Unbekannte
  Nachrichtentypen sind wegen legitimer Rolling-Deploy-Version-Skews log-only und duerfen niemals
  allein eine Lizenz permanent sperren. Teilberichte, Duplikate und unbekannte Pfade gelten bei
  vorhandener Bundle-Referenz dagegen als Integrity-Mismatch.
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
  **Multistream-Seite umgebaut (2026-07-22):** Spielerliste steht jetzt rechts als eigenes,
  durchsuchbares Panel (`app/dashboard/server/[serverId]/multistream/page.tsx`); Video-Bereich
  links passt sein Grid an die Anzahl aktiver Streams an (1 Stream → große Einzelansicht über
  `StreamViewer`s neuen `large`-Prop, mehr → gestuftes Grid bis 3–4 Spalten). Max. 16 gleichzeitige
  Streams hart begrenzt (`MAX_STREAMS`), weitere Checkboxen werden deaktiviert + Toast statt
  stillem Ignorieren. Nur `tsc --noEmit`/`eslint` geprüft — kein lokaler Dev-Stack (Docker lief
  nicht) für echten Browser-Test verfügbar, visuell noch nicht verifiziert.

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
(`Wails.Native = {}`) geschützt (der Rest der `Wails`-Tabelle bleibt bewusst normal mutable, z.B.
wird `Wails.DetectionConfig` legitim zweimal gesetzt: Platzhalter `{}` beim Laden, dann echte
Config bei `wails:init` – ein Freeze der ganzen Tabelle hätte das kaputt gemacht). Ausführlich im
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

Zusätzlich ein Bootstrap-Selbstcheck ganz am Anfang des Invoker-Blocks: prüft, ob
`setmetatable`/`pairs`/`next`/`rawget`/`rawset`/`type`/`tostring`/`ipairs`/`pcall` überhaupt noch
echte Funktionen sind, *bevor* der Snapshot-Loop versucht sie zu benutzen. Das ist die strukturelle
Grenze aus Punkt 2 oben (`client.lua`-Abschnitt "WHAT THIS DOES NOT PROTECT AGAINST") – falls die
Injection vor unserem Code läuft, kann selbst der Invoker sich nicht mehr korrekt aufbauen.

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

## Architektur-Prinzipien für den Rewrite

1. **Client/Server-Trennung strikt einhalten.** Der Client detektiert und meldet, der Server
   validiert und bestraft. Niemals eine Bann-Entscheidung allein auf Client-Aussage treffen.
2. **Ein Modul, eine Datei, eine Verantwortung – mit zwei bewussten Ausnahmen.** Ausnahme 1 (Stand
   2026-07-17): neue Detektionen kommen NICHT mehr in eine eigene Datei unter
   `stuff/client/detections/<name>.lua` – dieser Ordner wurde auf Nutzer-Entscheidung entfernt,
   alle Detections gehen direkt in `client.lua` (s.o. unter „Verzeichnisstruktur"). Ausnahme 2
   (Stand 2026-07-15, oben unter „Verzeichnisstruktur" dokumentiert): Der Anticheat-Kern selbst
   ist zu `client.lua`/`server.lua` fusioniert, weil die
   Lade-Reihenfolge (Invoker zuerst) sicherheitskritisch ist und ein einziges Chunk sie garantiert
   – die Verantwortungs-Blöcke bleiben innerhalb der Datei sauber getrennt. Der Kern wächst NICHT
   weiter: neue Funktionalität, die kein Detection ist, bekommt trotzdem eine begründete
   Entscheidung, ob sie in den Kern gehört oder eine eigene Datei rechtfertigt.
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
  driften und einen neuen Panel-Typ zum False-Positive-Ban machen würde. Unbekannter Typ mit
  gültigem Token = gefälschtes Protokoll → `AntiCheatTamper`-Ban. **Ausnahme:** ist `detectionConfig`
  noch leer (vor dem ersten `connect()`), wird NICHT gebannt (kein False-Positive im Startfenster).
- **Rate-Limiting pro Event-Klasse.** `allowRequest(src, class)` nutzt getrennte Token-Buckets
  (`detection`: 12/10s, `webrtc`: 60/10s), damit ein WebRTC-Signaling-Burst (Trickle-ICE) keine
  Detection-Reports aushungert und umgekehrt. Ein voller Window refillt auf `burst` (keine
  fraktionale Akkumulation).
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
  (Stand 2026-07-22).** `web/ui.js` hält den Video-Ringbuffer in 500ms-Slices, friert bei der
  serverseitigen Capture-Anforderung die letzten 3 Sekunden ein und ergänzt 2 Sekunden Post-Roll.
  Läuft in 2KB-Chunks über den verschlüsselten `evidence_upload`-Pfad; ein 720p-Bild darf niemals
  wieder als einzelnes Base64-Feld im Finalize-Event landen (dieser frühere Ansatz überschritt
  FiveMs Reliable-Event-Limit und verschwand ohne serverseitigen Handler-Aufruf). Ingress schreibt
  `clip.webm`, hasht ihn und das Ban-Detail zeigt den daraus abgeleiteten Screenshot an.
  **Kein separates Client-Screenshot mehr** — ursprünglich lief das Standbild als zweiter,
  eigenständiger Chunk-Upload-Stream parallel zum Video; das kostete eine komplette zusätzliche
  Upload-Runde, bevor `handleEvidenceFinalize` überhaupt zurückkehren konnte — und genau darauf
  wartet server.lua's `requestBanEvidence` blockierend, bevor der eigentliche Ban+Kick passiert.
  Explizit entfernt, um den Spieler schneller zu bannen: `apps/ingress-api`s
  `extractFirstFrameScreenshot()` zieht nach dem Umbenennen von `clip.webm.part` → `clip.webm`
  per `ffmpeg -i clip.webm -frames:v 1 -q:v 80 screenshot.webp` den ersten Frame des Clips selbst
  — **unawaited im Hintergrund**, damit ein fehlender/fehlgeschlagener ffmpeg-Lauf niemals den Ban
  verzögert oder scheitern lässt (`manifest.json` startet mit `screenshotAvailable:false`, wird
  nachträglich auf `true` gesetzt, sobald die Extraktion durchläuft). Der `evidenceHash` hasht
  jetzt ausschließlich das Video — der Screenshot ist reine Panel-UI-Bequemlichkeit, kein
  eigenständig hochgeladener Beweis mehr. `Panel/apps/ingress-api/Dockerfile` installiert dafür
  `ffmpeg` per `apk add` im Runtime-Image.
  **Regression Nr. 2 (gefunden und gefixt 2026-07-22, nach dem Wails-Chat-Handoff):** die
  4KB-Chunk-Größe war am 2026-07-18 gegen einen DIREKTEN, unverschlüsselten `TriggerServerEvent`
  austariert. Seit Secure Transport v2 (s.u.) läuft aber auch `evidence_upload` durch die
  AES-256-GCM+Base64+Envelope-Verpackung — das bläht jeden Chunk um ~40% auf und schob den
  realen Wire-Frame wieder in Richtung/über dieselbe Ceiling, gegen die der 18.07.-Fix gebaut war.
  Kein Test hier schickt je einen echten Frame über reales FXServer-Networking (die Tests prüfen
  nur Regex-Muster im Quelltext), weshalb das lautlos durchrutschte — exakt dasselbe Bug-Muster
  wie beim ersten Mal, eine Schicht tiefer. Chunk-Größe auf 2KB roh reduziert (ui.js), die davon
  abhängigen Zähl-Obergrenzen in `server.lua` (4200/1100 statt 2100/512) und `handlers.ts`s
  Zod-Schema entsprechend mitgezogen. **Noch nicht vom User auf dem echten Server bestätigt** —
  gleiche Grenze wie immer bei `Wails/`: nur syntax-/regex-geprüft, nicht selbst gegen FXServer
  ausgeführt.
  **Der eigentliche, in Produktions-Logs bestätigte Bug lag aber woanders (gefixt 2026-07-22,
  direkt danach, per SSH auf den echten Server verifiziert):** `apps/ingress-api/src/ws.ts`s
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
  vollständig verarbeitet bevor die nächste startet — behebt das Rennen ohne Head-of-Line-Blocking
  über verschiedene Lizenzen hinweg. 51 Ingress-Tests + `tsc --noEmit` grün. **Noch nicht auf
  Produktion deployed** — braucht einen Container-Rebuild von `ingress-api`, nicht nur einen
  Env-Var-Reload.
  Nebenbefund beim selben Log-Check (noch nicht behoben, niedrigere Priorität): `integrity mismatch
  ... unknown version "0.2.0"` — Resource-Version 0.2.0 wurde nie als `VersionBundle` im Panel
  registriert; aktuell folgenlos, weil die betroffene Lizenz admin-owned ist ("dev testing
  assumed"), aber sollte vor einem echten Kunden-Rollout auf 0.2.0 nachgeholt werden.
  **Dritter Bug in derselben Kette, gefunden nach dem ersten erfolgreichen Live-Upload
  (2026-07-22, direkt danach):** Screenshot kam im Panel korrekt an, das Video ließ sich aber nicht
  abspielen. Ursache: `web/ui.js`s Ring-Buffer hält nur die letzten `EVIDENCE_BUFFER_MS` (3s) an
  MediaRecorder-Chunks — der WebM/EBML-Container-Header (Segment-Info + Track-Metadata) steckt
  aber ausschließlich im ALLERERSTEN `dataavailable`-Blob einer Recorder-Instanz, jeder spätere
  Blob ist nur ein kopfloses Cluster-Fragment. Der Sliding-Window-Filter wirft diesen einen
  Header-Blob also schon nach den ersten paar Sekunden jeder Session weg — jeder danach gebaute
  Clip ist ein WebM ohne gültigen Header und kann von keinem `<video>`-Element geparst werden.
  Fix: der erste Blob pro Recorder-Instanz wird jetzt separat und dauerhaft gehalten
  (`evidenceHeaderChunk`, außerhalb des Sliding-Windows, pro `startEvidenceRecorder()`-Aufruf neu
  gesetzt) und beim Zusammensetzen des Clips immer vorangestellt. Rein clientseitig (`ui.js`),
  kein Server-/Ingress-Change nötig — Transport/Storage/Serving waren zu diesem Zeitpunkt bereits
  bestätigt funktionsfähig (Screenshot lief ja durch).
  **Vierter Bug, direkt danach entdeckt (2026-07-22, live getestet vom User):** der Header-Fix
  oben behob "Video öffnet gar nicht", produzierte aber ein neues Symptom — die ersten ~2 Sekunden
  spielen sauber, danach zerfällt das Bild in Blockartefakte/Rauschen. Ursache: der vorangestellte
  Header-Blob enthält nicht NUR den Container-Header, sondern auch die ersten paar tatsächlichen
  Frames der Session (Timeslice-Output). Direkt dahinter folgten preRoll/postRoll-Chunks von
  Sekunden bis Minuten SPÄTER in der Session — für ein Inter-Frame-codiertes Format (VP8) sind
  spätere Frames gegen Referenzframes prädiziert, die in diesem zusammengestückelten Stream nie
  vorkamen (die dazwischenliegenden Chunks wurden ja absichtlich verworfen). Decoder spielt die
  paar konsistenten Frames aus dem Header-Blob ab, danach kippt das Bild, sobald ein Frame gegen
  eine fehlende Referenz decodiert wird. Echter Fix: kein Sliding-Window aus rohen Chunks mehr,
  sondern Rotation ganzer `MediaRecorder`-Instanzen alle `EVIDENCE_BUFFER_MS`
  (`rotateEvidenceSegment()`/`evidenceSegmentChunks` in `ui.js`) — ein Capture nutzt IMMER genau
  eine einzige, in sich geschlossene Instanz (eigener Header, keine fremden Referenzframes), nie
  eine Mischung. Rotation wird während eines laufenden Captures pausiert (`evidenceCaptureActive`)
  und läuft danach sofort nach, damit das nächste Capture nicht auf einem bereits überlangen
  Segment sitzt. Trade-off bewusst in Kauf genommen: Vorlauf ist jetzt 0–3s (im Schnitt ~1,5s)
  statt garantiert exakt 3s — ein kurzer, aber garantiert abspielbarer Clip schlägt einen
  vollständigen, aber korrupten. Noch nicht vom User erneut getestet.
- **Capture-Qualität dynamisch je nach Multistream-Zuschauern (2026-07-22).** `web/ui.js`s
  gemeinsame Capture (Evidence + Spectate teilen dieselbe Canvas/GameView/`MediaStream`) läuft
  standardmäßig mit 720p15fps. Sobald mindestens ein Multistream-Zuschauer verbunden ist
  (`activeConnections.size > 0`), wird auf 1080p45fps hochgeschaltet; sobald der letzte
  Zuschauer geht, sofort zurück auf 720p15fps. Da die Pixel-Maße der Canvas (nicht nur die
  `captureStream`-Framerate) fest in Canvas-Erzeugung und WebGL-Hook eingebrannt sind, lässt sich
  die Auflösung nicht live ändern — `setCaptureQuality()` reißt bei einem Wechsel Canvas/GameView/
  Stream komplett ab (`teardownCapture()`) und baut sie über `ensureCapturing()` neu auf. Ist ein
  Wechsel ein No-op (bereits in der gewünschten Qualität, z.B. zweiter Zuschauer während schon
  hochgeschaltet ist), wird nichts abgerissen — insbesondere wird die laufende Evidence-Recording-
  Session dadurch nicht gestört. Bei einem echten Wechsel wird der Evidence-Recorder sofort auf
  den neuen Stream umgehängt (`rotateEvidenceSegment()`), außer ein Capture läuft gerade
  (`evidenceCaptureActive`). Noch nicht live getestet.
- **Kein allgemeines Evidence-/Validator-Gate vor Gameplay-Reports.** Ein bekannter, aktivierter
  Detection-Typ mit gültigem Token läuft direkt in `reportAndBanPlayer`. Der am 2026-07-22
  zurückgerollte Versuch mit einer leeren `Wails.DetectionValidators`-Registry unterdrückte sonst
  deterministisch jeden normalen Ban (siehe unten, "Was zuletzt schiefging"). Server-autoritative
  Checks dürfen künftig von der jeweiligen User-Detection gezielt genutzt werden, aber nie als
  implizite globale Vorbedingung für alle Typen.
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
  server-autoritative Zustände zwingend. Dieses Secret ist pro-Player-Session, flüchtig und wird
  beim Disconnect genullt — kein Widerspruch zum "kein dauerhaftes Secret"-Grundsatz unten.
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
  getesteten 7s-Budgets. `transport_ready` beweist dabei nur den C2S-Bootstrap und setzt bei
  Wiederholung keinerlei Miss-Counter zurück. Erst der erste vollständig erfolgreiche
  S2C-Challenge→C2S-ACK-Roundtrip setzt `heartbeatVerified=true` (einmaliger sichtbarer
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
- **`Wails.IsEnabled`/`Wails.DetectionConfig`/`Wails.Report` gegen drei konkrete Bypässe gehärtet
  (Stand 2026-07-22, User-gemeldet).** `IsEnabled` fehlte bis dahin komplett in
  `protectedWailsSlots` — `Wails.IsEnabled = function() return false end` hätte jede User-Detection
  stillgelegt, die brav `if not Wails.IsEnabled(...) then return end` prüft. Jetzt genauso
  geschützt wie `Native`/`Report`/`Transport`: im `__newindex`-Guard (blockt direktes
  Überschreiben) UND vom Watchdog restauriert (fängt `rawset`-Bypass). `Wails.DetectionConfig` war
  zusätzlich eine rohe, komplett ungeschützte Tabelle, aus der `IsEnabled` direkt las — selbst mit
  geschütztem `IsEnabled`-Slot hätte `Wails.DetectionConfig['NoClip'] = false` oder ein kompletter
  Tabellentausch die Prüfung wertlos gemacht. Fix: private lokale `detectionConfig`-Variable (nie
  öffentlich exponiert) ist jetzt die einzige Quelle, die `IsEnabled` liest; `Wails.DetectionConfig`
  ist nur noch eine Readonly-View darüber (`__index` liest durch, `__newindex` blockt + meldet
  Tamper, `__metatable = false` gegen Reference-Leak über `getmetatable`). Bewusst NICHT über den
  einfachen `protectedWailsSlots`-Mechanismus geschützt — `wails:init` ersetzt die Config legitim
  bei jedem Reconnect, ein Freeze-on-first-set hätte genau den Doppel-Schreib-Bug reproduziert, der
  bei `Native` schon einmal gefixt wurde (s.o.). Stattdessen: Watchdog vergleicht gegen ein
  `trustedDetectionConfigView`-Upvalue, exakt das bestehende `Transport`-Muster. Drittens:
  `Wails.Report()` rief bisher `Transport.Send(...)` auf — ein `rawset(Transport, "Send", noop)`
  wird vom Watchdog nur alle `NATIVE_SLOT_GUARD_INTERVAL_MS` (1000ms) entfernt; ein Angreifer, der
  den Shadow exakt um einen Report-Call herum setzt und sofort wieder entfernt, hätte den Report
  lautlos verschluckt, ohne dass der Watchdog je einen bleibenden Mismatch sieht. `Wails.Report`
  (und alle anderen internen Aufrufer — `heartbeat_ack`, `live_state`, `webrtc_client_event`,
  `evidence_upload`, `native_watch`, `transport_ready`) rufen jetzt die private lokale
  `secureSend(...)` direkt auf, nicht mehr über `Transport.Send`. `Wails.Transport`/`Transport.Send`
  bleiben als öffentliche Slots samt Watchdog-Restaurierung bestehen — dienen als Stolperdraht
  (Mismatch fließt weiter in `collectTransportProbeFailures`), sind aber für die eigentliche
  Report-Pipeline funktional irrelevant geworden. `npm run test:security` (inkl. echtem
  VM-Runtime-Test des Browser-Transport-Codes) grün.
- **S2C ist nach dem Bootstrap ebenfalls verschlüsselt.** `wails:init` bleibt als einziger statischer
  Server→Client-Bootstrap. Heartbeat-Challenges, Evidence-Capture, WebRTC-Steuerung und Native-Watch
  laufen als Message-Kinds im AES-GCM-Control-Frame; die früheren statischen Clientevents sind nicht
  mehr registriert.
- **Integritäts-Rollout ist versionsabhängig.** Das Ingress prüft bei 0.1.x weiterhin die drei
  Legacy-Dateien, ab 0.2.0 jedoch zusätzlich `client.lua` und `web/ui.js` (enthält seit 2026-07-22
  auch den vormals separaten Secure-Transport-Code). Dadurch werden
  bestehende Installationen beim Panel-Rollout nicht falsch gesperrt, während der neue Transport
  vollständig Teil des signierten Bundles ist.
- **Zwei konkrete Bypass-Lücken aus einem Codex-Review gefixt (2026-07-25).** Erstens: eine Reihe
  Waffen-/Bewegungs-/Fahrzeug-Cheat-Natives (`GiveWeaponToPed`, `AddAmmoToPed`,
  `SetPedInfiniteAmmo`, `SetRunSprintMultiplierForPlayer`, `SetPedMoveRateOverride`,
  `SetEntityVelocity`, `ApplyForceToEntity`, `SetVehicleCheatPowerIncrease`,
  `NetworkSetInSpectatorMode`, `SetNightvision`, `AddExplosion`) standen weder in
  `PROTECTED_EXEC_NATIVES` noch in `PROTECTED_DYNAMIC_FUNCTION_NAMES` und liefen komplett ungeprüft
  - ergänzt in `PROTECTED_EXEC_NATIVES` nach dem bestehenden Muster. Zweitens:
  `TriggerServerEventInternal`/`TriggerEventInternal`/`TriggerLatentServerEventInternal`/
  `RegisterResourceAsEventHandler` (die Low-Level-Bridges unter den capability-gated
  `TriggerServerEvent`/`AddEventHandler`/`RegisterNetEvent`-Wrappern aus `protectInternalApi`) waren
  nur identitäts-überwacht, nicht call-gated - eine vorab gespeicherte Roh-Referenz konnte damit
  beliebige Server-Events feuern und die `internalApiCapability`-Prüfung komplett umgehen. Neue
  `protectEventBridge()`-Funktion mit **invertierter** Polarität gegenüber `protectNative`: dort wird
  ein direkter citizen:-Caller abgelehnt (anomal für z.B. `SetEntityHealth`), hier ist er der EINZIGE
  legitime Fall (CFX's scheduler.lua implementiert `TriggerServerEvent`/`AddEventHandler` intern über
  genau diese Bridges) - erlaubt daher nur einen direkten `citizen:/scripting/lua/`-Caller, alles
  andere wird abgelehnt und gemeldet. Wails' eigener Versand ist unberührt: die bestehende private
  Fast-Path-Referenz auf `TriggerServerEventInternal` (Zeile ~510, für den `msgpack_pack_args`-Trick)
  wird VOR dem neuen Wrapper aus `protectedDynamicFunctions` gecaptured und berührt danach nie wieder
  den globalen Slot. `npm run test:security` grün, `client.lua` zusätzlich per fengari
  (`lauxlib.luaL_loadstring`) syntaktisch geparst - beides ersetzt kein echtes Live-Testen auf dem
  FXServer, das wie bei jeder client.lua-Änderung in diesem Projekt noch aussteht, insbesondere für
  `protectEventBridge`: falsch verkabelt würde das JEDEN `TriggerServerEvent`/`AddEventHandler`-Aufruf
  brechen (Server-Log beobachten nach Deploy). Bewusst NICHT angefasst: der von Codex ebenfalls
  gemeldete >1000-Zeichen-`_ENV`/`getfenv`-Fallback in `isCallSiteValid` - der validiert bereits gegen
  echten Dateiinhalt an der gemeldeten Zeile (`doesLineContainString` liest über `LoadResourceFile`),
  ein Ausnutzen setzt also voraus, dass `debug.getinfo` für einen fremden Call-Frame `source`/
  `currentline` einer echten Ressourcendatei vortäuscht - das reduziert sich auf dieselbe bereits
  akzeptierte Grenze wie überall sonst (vorab gespeicherte rohe `load`-Referenz vor Wails' eigenem
  `protectLoadFunction`-Wrapper), keine eigenständige neue Lücke.
- **Panel-seitiger Autorisierungs-Bypass bei Ban-Evidence gefixt (2026-07-25, Codex-Review über
  ingress-api/apps/server).** `evidenceRouter` (`Panel/apps/server/src/routes/evidence.ts`) prüfte
  bis dahin nur `getOwnedLicense` (reine Mitgliedschaft, keine Permission) für beide Routen -
  während `bansRouter` fürs bloße Anzeigen der Banliste bereits `MANAGE_BANS` verlangt
  (`getLicenseForPermission`). Der WS-Upgrade in `hub.ts` prüfte ebenfalls nur `getOwnedLicense`,
  und `redactForNonAdmin` nullt beim `ban:created`-Fanout zwar `ban.reason`, ließ `evidenceUrl`
  aber unangetastet durch. Ergebnis: jedes eingeladene Mitglied ganz ohne Permissions bekam per WS
  die volle `evidenceUrl`, konnte darüber `manifest.json` abrufen - und die enthält denselben
  ungeklemmten `reason`-Freitext wie `Ban.reason` (server.lua schreibt ihn 1:1 in den
  `evidenceStart`-Payload, ingress-api spreadet `capture.metadata` roh hinein) - kompletter Bypass
  der extra gebauten, oben dokumentierten MANAGE_ADMINS-Gate für Ban-Reasons, über einen zweiten,
  ungeschützten Pfad. Gefixt: `evidenceRouter` verlangt jetzt `MANAGE_BANS` (gleiche Schwelle wie
  `bansRouter`s Anzeige-Gate), und die Datei-Route redigiert zusätzlich `manifest.json`s
  `reason`-Feld auf `null`, sofern der Aufrufer nicht `isLicenseAdminTier` ist (Owner oder
  `MANAGE_ADMINS`) - exakt dieselbe Schwelle wie `serializeBan`. Frontend liest `reason` aus
  `manifest.json` nirgends (nur `ban.reason` via `serializeBan`), daher keine UI-Regression. Dabei
  gleich mitgefixt, selber Review-Batch: `captureId` (server.lua's `requestBanEvidence`) hatte nur
  ~20 Bit echte Entropie (`math.random(100000, 999999)`, `src`/`GetGameTimer()` tragen kaum
  Entropie bei) - kein aktueller Angriffspfad mehr nach dem Permission-Fix, aber als
  Defense-in-Depth auf ~50 Bit verbreitert. Und `TURN_SECRET`
  (`Panel/apps/server/src/lib/turn-credentials.ts`) fiel bei fehlender Env-Var still auf einen
  hartkodierten String zurück statt wie `getInternalEvidenceToken` in Produktion fail-closed
  `null` zurückzugeben (vergessenes Secret hätte den selbstgehosteten coturn-Relay zum offenen
  Proxy gemacht) - jetzt spiegelt `getTurnSecret()` exakt dasselbe Muster, beide Call-Sites in
  `webrtc.ts` behandeln `null` mit `503 turn_not_configured`. `tsc --noEmit` in `apps/server` grün,
  `npm run test:security` grün, `server.lua` per fengari geparst. **Noch nicht live getestet** -
  insbesondere die MANAGE_BANS-Gate-Änderung sollte gegen einen echten Multi-Rollen-Testfall im
  Dashboard verifiziert werden, bevor sie als bestätigt gilt.
- **False-Positive-Bootstrap-Ban unter echtem Luraph-Build gefixt (2026-07-25, User-gemeldet:
  "Core Lua primitive 'library-semantics' was already compromised", User lehnte den ersten
  Lösungsversuch zurecht ab).** Der `libraryProbeOk`-Block im Bootstrap-Invoker (`client.lua`, um
  Zeile 245) rief `string.dump` auf einer frisch definierten lokalen Closure auf und erwartete
  Erfolg, um zu bestätigen, dass `string.dump` als Provenance-Orakel für den späteren
  `isTrustedRuntimePrimitive`-Check vertrauenswürdig ist. Echtes Luraph deaktiviert `string.dump`s
  FUNKTIONALES Verhalten aber im obfuskierten Build (Bytecode-Extraktion der eigenen geschützten
  Chunk zu verhindern ist der ganze Zweck des Tools) - dieser Selbsttest schlug dadurch auf jedem
  echten Kunden-Build fehl und bannte JEDEN joinenden Spieler sofort über
  `wails:bootstrapCompromised`, ohne dass irgendetwas manipuliert war.
  **Erster Fix verworfen (User-Einwand, berechtigt):** ein `if LPH_OBFUSCATED then return true end`
  hätte diese komplette Prüfung für 100% des Produktionstraffics stillgelegt - `LPH_OBFUSCATED` ist
  in jedem echten Kunden-Build unconditional `true`, also genau die Umgebung, in der der Check am
  meisten zählt. "Skip unter Obfuskation" ist strukturell dasselbe Loch, das diese Datei eigentlich
  schließen soll.
  **Echter Fix:** ein erfolgreicher Dump mit gültigem Bytecode-Header wird weiterhin direkt
  akzeptiert (unobfuskierter Fall). Schlägt Dump stattdessen fehl, ist das allein nicht mehr fatal -
  wird aber nur verziehen, wenn `string.dump` selbst nachweislich noch die echte native Primitive
  ist (`debug.getinfo` meldet echte C-Funktions-Identität, dieselbe Provenance-Technik, die
  `isTrustedRuntimePrimitive` für jede andere Primitive schon nutzt), nie ein Lua-Level-Ersatz. Eine
  hostile `string.dump`-Ersetzung muss diese Identität weiterhin fälschen, um durchzukommen - kann
  sich nicht mehr einfach darauf verlassen, dass `LPH_OBFUSCATED` gesetzt ist.
  `isTrustedRuntimePrimitive` selbst brauchte keine Änderung: der verlangt nur, dass Dump bei einer
  echten C-Primitive FEHLSCHLÄGT (gilt so oder so, ob Luraph Dump global deaktiviert hat oder
  nicht), nie dass er irgendwo erfolgreich ist.
  **Dieser zweite Fix hat den False-Ban auf einem echten Luraph-Build NICHT behoben** (User-Retest,
  gleicher Tag) - `string.dump` ist also entweder nicht die tatsächliche Ursache, oder Luraph nullt
  `string.dump` komplett statt es als C-Funktion zu belassen, die nur beim Aufruf fehlschlägt (dann
  scheitert auch die Identitätsprüfung, da `debug.getinfo(nil, 'S')` selbst einen Fehler wirft).
  Ohne Zugriff auf einen echten Luraph-Build kann das nicht blind weiter geraten werden. Statt eines
  dritten Rate-Versuchs: der komplette `libraryProbeOk`-Block gibt jetzt bei Fehlschlag einen
  konkreten Tag zurück statt nur `false` (`libraryProbeFailure`, z.B. `'string.dump-identity:nil'`,
  `'debug.getinfo:what=nil'`, `'Citizen.SetEventRoutine'`, ...) - fließt unverändert durch die
  bestehende `signalBootstrapCompromise` → `wails:bootstrapCompromised` → `reportAndBanPlayer`-Pipeline
  (schon längen-/UTF-8-geklemmt via `sanitizeReason`, schon nur für Panel-Admins sichtbar über die
  `Ban.reason`-Redaction) - keine neue Exposure, nur ein präziserer Wert in einem Feld, das ohnehin
  schon verschickt wurde. Auch ein Fehlschlag INNERHALB der Probe-Funktion selbst (pcall schlägt
  fehl statt `false` zurückzugeben) wird jetzt separat als `'library-semantics:pcall-error:<lua
  error message>'` gemeldet, statt in der alten Alles-oder-nichts-Prüfung unsichtbar zu verschwinden.
  `npm run test:security` (Testdatei entsprechend nachgezogen, fixiert jetzt die neuen Variablen-/
  Reason-Namen) grün, `client.lua` per fengari geparst. **Nächster Schritt liegt beim Nutzer:** nach
  dem nächsten Luraph-Durchlauf erneut joinen/bannen lassen und den jetzt spezifischen Reason-Text
  im Panel (Ban-Detail, admin-only) mitteilen - erst mit echten Daten aus einem echten Luraph-Build
  lässt sich die tatsächliche Ursache gezielt fixen statt zu raten.
  **Ursache gefunden (User-Retest mit dem diagnostischen Build, gleicher Tag):** Reason kam als
  `library-semantics:debug.getupvalue` zurück. Root Cause: Luraph virtualisiert jede Closure in
  diesem `do...end`-Bootstrap-Block standardmäßig - eine virtualisierte `debugProbe` ist auf Ebene
  der echten Lua-VM Luraphs eigene generische Interpreter-Dispatch-Closure, deren echte Upvalues
  Luraphs Bytecode-/Konstanten-Tabellen sind, nicht das lokale `captured` dieser Datei.
  `debug.getupvalue` berichtete also wahrheitsgemäß über eine andere Closure als die, die der Check
  eigentlich testen wollte - keine Fehlfunktion von `debug.getupvalue` selbst. Fix: `debugProbe`
  wird jetzt mit `LPH_NO_VIRTUALIZE(...)` definiert (exakt dieselbe Technik, die die Datei weiter
  unten schon für `chunkEnvironmentGuard` aus demselben Grund nutzt) - hält diese eine Closure auch
  unter Luraph literal/unvirtualisiert, damit `debug.getupvalue`/`debug.getinfo` wieder das
  bedeuten, was der Check erwartet. Keine Abschwächung: `debugProbe` ist rein lokal/wegwerfbar und
  macht selbst nichts Sicherheitsrelevantes, das Exemptieren von der Virtualisierung kostet also
  nichts. Präventiv dieselbe Technik auf die `string.dump`-Test-Closure angewendet (dort noch nicht
  beobachtet, da der `debug.getupvalue`-Fehlschlag vorher `return`ete - aber derselbe
  Virtualisierungs-Mechanismus hätte dort denselben Effekt: ein erfolgreicher Dump einer
  virtualisierten Closure würde Luraphs Interpreter-Bytecode statt normalem kompiliertem Code
  liefern), um nicht auf eine dritte fehlgeschlagene Testrunde zu warten. `npm run test:security`
  (Testdatei erneut nachgezogen: neue `LPH_NO_VIRTUALIZE`-Wrapper-Patterns fixiert) grün, `client.lua`
  per fengari geparst. **Noch nicht erneut gegen einen echten Luraph-Build bestätigt.**
- **Ban bei jedem unbehandelten Script-Error, sofort (2026-07-25, explizite User-Entscheidung nach
  Rückfrage).** Vor der Umsetzung gezielt nachgefragt, weil genau diese Fehlerklasse (zu breites
  Auto-Ban-Signal) an diesem Tag schon zweimal zu False-Bans geführt hatte: Scope "wirklich alles im
  Resource" (inkl. künftiger, vom User selbst geschriebener Detections, nicht nur meine gehärtete
  Infrastruktur) vs. nur die Infra-Threads, und Timing "sofort beim ersten Error" vs. "erst nach
  2-3 Vorkommen" (wie der bestehende `weak execution anomaly`-Mechanismus). User hat sich bewusst für
  die maximale Variante entschieden: alles, sofort, kein Grace-Fenster.
  **Client (`client.lua`, direkt nach dem Capture von `nativeSnapshot.CreateThread`):** die lokale
  `trustedCreateThread` wird selbst neu definiert (nicht nur die globale Slot), damit JEDER
  bestehende Call-Site in dieser Datei den Wrap automatisch mitbekommt, ohne pro Stelle etwas ändern
  zu müssen - und derselbe Funktions-Wert wird zusätzlich auf den globalen `CreateThread`-Slot sowie
  `Citizen.CreateThread` gesetzt, weil eine künftige, selbst geschriebene Detection mit hoher
  Wahrscheinlichkeit den blanken globalen Namen aufruft, nicht diesen internen lokalen Namen. Jede
  Thread-Funktion läuft jetzt durch `xpcall`; ein unbehandelter Fehler wird über
  `wails:scriptError(sourceLabel, message)` gemeldet (`sourceLabel` = `short_src:linedefined` via
  `debug.getinfo`, Message auf 200 Zeichen geklemmt) statt wie bisher nur ins F8-Fenster gedruckt und
  den Thread lautlos zu beenden. Wichtig: dieser Wrap muss VOR dem allerersten `trustedCreateThread`-
  Aufruf (`chunkEnvironmentGuard`, noch vor `initNativeExecValidation()`) installiert sein - deshalb
  hier platziert und nicht später bei `protectNative`/`protectCitizenNative`, sonst wären genau die
  frühesten Wails-eigenen Threads nicht abgedeckt gewesen. Isoliert per fengari gegen eine echte
  Lua-VM getestet (nicht nur geparst): normaler Rückgabewert-Durchlauf unangetastet, ein Fehler wird
  genau einmal gemeldet und propagiert nicht weiter aus dem Wrapper heraus, kein State-Leak zwischen
  getrennten Aufrufen, `nil`-Input bleibt unverändert durch.
  **Server (`server.lua`, direkt nach dem `wails:nativeTampered`-Handler):** neuer
  `RegisterServerEvent('wails:scriptError')`-Handler nach demselben Muster wie
  `bootstrapCompromised`/`nativeTampered` - kein Session-Token-Check, kein Rate-Limit, kein
  Config-Gate, bannt unconditional. Eigener `detectionType` (`AntiCheatError`, nicht
  `AntiCheatTamper`) bewusst getrennt: das ist kein bestätigtes Tamper-Signat, sondern könnte genauso
  gut ein echter Bug in meinem eigenen oder im User-Code sein - Panel-Admins sollen das beim
  Durchsehen der Bans auf einen Blick unterscheiden können. `detectionType` ist in Prisma ein freies
  `String`-Feld, kein Enum, also unkritisch, aber die Panel-UI hat evtl. noch keine eigene
  Badge/Icon-Zuordnung dafür - rein kosmetisch, nicht blockierend.
  `npm run test:security` grün, beide Lua-Chunks per fengari geparst. **Noch nicht live getestet** -
  und explizit zu erwarten: das ist die aggressivste Ban-Policy in diesem ganzen Projekt, jeder
  einzelne unentdeckte Bug (eigener oder User-Code) bannt ab jetzt sofort jeden Spieler, der ihn
  auslöst, ohne Toleranz. Bewusstes User-Risiko, nicht versehentlich so gebaut.
- **`Citizen.CreateThread`/`Citizen.Wait` als Tabellen-Mitglieder ungeschützt gefunden und gefixt
  (2026-07-25, echter Live-Vorfall: User meldete, jemand konnte die Anti-Unisolated-Executor-Detection
  umgehen und `CreateThread`/`Wait`/vermutlich State-Bag-Zeug hooken, mit KOMPLETT null Tamper-Signal
  von Wails).** Root Cause verifiziert: `Citizen` ist bewusst nicht deep-frozen (dynamische
  FiveM-Tabelle, siehe `DEEP_FREEZE_TABLE_NAMES`-Kommentar), und die kuratierte
  `wrappedCitizenMembers`-Watchlist (die einzige Stelle, die Citizen-MITGLIEDER überhaupt periodisch
  wiederherstellt) enthielt bis dahin ausschließlich `InvokeNative`/`InvokeNative2`/`GetNative`/
  `LoadNative` plus ein paar Runtime-Setter — nie `CreateThread`/`Wait`. Der generische Watchdog
  beobachtet nur den BLOSSEN globalen Slot (`_G.CreateThread`/`_G.Wait`, über
  `protectedGlobalFunctions`), nicht das Tabellen-Mitglied. Wer gezielt `Citizen.CreateThread`/
  `Citizen.Wait` statt der bloßen Globals hookt, rutscht dadurch komplett am gesamten Watchdog-System
  vorbei — erklärt exakt das gemeldete "null Signal". Mein eigener CreateThread-Fix von früher am
  selben Tag (Script-Error-Ban-Feature) hatte das nur zur Hälfte behoben: einmaliges Pinnen von
  `Citizen.CreateThread` bei Boot, aber nie in `wrappedCitizenMembers` eingetragen, also keine
  periodische Wiederherstellung bei einem Post-Boot-Überschreiben - und `Citizen.Wait` gar nicht
  angefasst. Fix: `Citizen.Wait` wird jetzt genauso wie `Citizen.CreateThread` einmalig bei Boot auf
  die echte Referenz gepinnt (kein eigener Error-Wrapper nötig, `Wait` nimmt keine Funktion als
  Argument entgegen), und BEIDE werden jetzt in `wrappedCitizenMembers` registriert - dieselbe
  bestehende periodische Re-Assert-Schleife, die schon `InvokeNative` & Co. schützt, deckt sie damit
  automatisch mit ab, ohne neue Loop-Logik. Bewusst NICHT mit dem vollen
  `validateNativeCallStack`-Stack-Validator gewrappt (gleiche Hot-Path-Begründung wie bei `pcall`/
  `load`, die aus demselben Grund ausgenommen sind) - nur die günstige Identitäts-Wiederherstellung.
  **State-Bag-Teil noch unbestätigt** (User war sich selbst nicht sicher) - `GlobalState`/
  `Entity(x).state`/`Player(x).state` sind dieselbe Klasse dynamischer, nicht eingefrorener
  Proxy-Tabellen wie `Citizen`, plausibel derselbe strukturelle Lückentyp, aber ohne konkrete
  Bestätigung nicht blind angefasst - bei weiteren Infos gezielt nachziehen. `npm run test:security`
  grün, `client.lua` per fengari geparst. **Noch nicht live gegen einen erneuten Hook-Versuch
  verifiziert.**
  **Nachgezogen, gleicher Tag, direkt danach (User: "dann fix das bitte auch. also ALLES was
  möglich ist wirklich ALLES"):** statt weiter reaktiv nach jedem Vorfall einzeln nachzuziehen, jetzt
  wirklich jedes Citizen-Mitglied abgedeckt, das in FXServers echtem Scripting-Runtime existiert -
  die Liste kommt NICHT aus dem Gedächtnis, sondern aus einem direkten Grep über
  `citizen/scripting/lua/{scheduler,natives_loader,natives_server,graph}.lua` auf dem echten
  lokalen FXServer-Install (`C:\Users\Admin\Desktop\FVM\arts\citizen\scripting\lua\`) - die
  autoritative Quelle, nicht geraten. Neu abgedeckt: `Await`, `AwaitSentinel` (erwartungsgemäß No-op,
  scheduler.lua nullt das selbst nach eigenem Gebrauch), `CanonicalizeRef`, `ClearTimeout`,
  `CreateThreadNow`, `GetFunctionReference`, `Graph`, `InvokeFunctionReference`,
  `PointerValueFloat`/`PointerValueFloatInitialized`/`PointerValueInt`/`PointerValueIntInitialized`/
  `PointerValueVector`, `ResultAsFloat`/`ResultAsInteger`/`ResultAsLong`/`ResultAsObject2`/
  `ResultAsString`/`ResultAsVector`, `ReturnResultAnyway`, `SetTimeout`, `SubmitBoundaryStart`/
  `SubmitBoundaryEnd`, `Trace`. Alle mit derselben günstigen Identitäts-Technik wie `CreateThread`/
  `Wait` (capture-once-at-boot + restore-if-diverged über die bestehende `wrappedCitizenMembers`-
  Schleife), bewusst NICHT mit dem teuren Stack-Validator - das schließt endlich den Satz
  "Citizen.Await/SetTimeout/etc. stay completely untouched" aus dem `protectCitizenNative`-
  Kopfkommentar: die waren nie bewusst von JEDER Beobachtung ausgenommen, nur vom teuren Pfad -
  bis zu diesem Vorfall hatte das nur niemand geschlossen.
- **Pre-Boot-Kompromittierung: zwei neue Bausteine gegen das strukturelle Grundproblem (2026-07-25,
  User explizit: "wirklich alles, was securitymäßig machbar ist... alle Bypasslücken fixen", nach
  Klarstellung dass Kernel-/Treiber-Ansätze kategorisch ausgeschlossen sind - bleibt reine FiveM-
  Ressource).** Das Grundproblem selbst ist nicht lösbar (dokumentiert an mehreren Stellen in dieser
  Datei: wer vor dem allerersten Tick des Invokers da ist, kontrolliert die Werkzeuge, mit denen wir
  uns selbst prüfen würden - kein Lua-Code kann Vertrauen aus einer bereits kompromittierten
  Umgebung bootstrappen). Zwei Bausteine, die trotzdem etwas bringen, weil sie NICHT von einem beim
  Boot gespeicherten Baseline-Vergleich abhängen (der bei einer Pre-Boot-Kompromittierung selbst
  schon vergiftet wäre):
  1. **Periodischer Native-Provenance-Check** (`checkNativeProvenance`, läuft in der bestehenden
     `initNativeExecValidation`-Re-Assert-Schleife mit): fragt für jede in `PROTECTED_DYNAMIC_
     FUNCTION_NAMES`/`PROTECTED_EXEC_NATIVES` gelistete Native direkt `debug.getinfo(fn,'S').what`
     ab - unabhängig davon, ob der gespeicherte Snapshot selbst schon vergiftet war. Bewusst NICHT
     bei `provenancePrimitives` im Bootstrap mit reingezogen (dort steht explizit dokumentiert:
     "Cfx kann Natives über Artifacts unterschiedlich implementieren, ein C-Source-Zwang würde
     False-Bans riskieren" - ein echtes, kein eingebildetes Risiko für Game-Natives). Läuft deshalb
     über denselben `noteWeakExecutionAnomaly`/`WEAK_EXECUTION_ANOMALY_THRESHOLD`-Mechanismus wie
     `verifySecurityCoroutineContext` (3 konsistente Beobachtungen nötig, ein einzelner Ausreißer
     wird bei Erfolg sofort wieder gelöscht) statt eines sofortigen harten Fundes.
  2. **Cross-Check über zwei unabhängige Pfade** für `GetEntityHealth`/`GetPedArmour`/
     `GetSelectedPedWeapon`: vergleicht die benannte Native gegen einen rohen
     `Citizen.InvokeNative(hash, ped, Citizen.ResultAsInteger())`-Aufruf mit demselben echten
     Native-Hash - ein gehookter benannter Global kann den rohen Pfad nicht mit faken, ohne
     zusätzlich `Citizen.InvokeNative` selbst zu hooken (das ist separat identitäts-überwacht).
     Hash-Werte NICHT geraten: gezogen aus `citizen/scripting/v8/natives_server.js` auf dem echten
     lokalen FXServer-Install; die Ein-Argument-Aufrufkonvention (ein 64-Bit-Hash statt wie in JS
     aufgeteilt in High/Low) bestätigt gegen einen echten, funktionierenden rohen `InvokeNative`-Call
     im Vorgängerprojekt (`WailsAC/Wails/stuff/client/main.lua:247`); `Citizen.ResultAsInteger`
     existiert exakt für diesen Zweck im echten `natives_loader.lua`. **Bewusst NUR Log-Only** (neuer
     `native_cross_check`-Message-Typ, `server.lua`s `handleNativeCrossCheck` ruft NIRGENDS
     `reportAndBanPlayer` auf) - die exakte Result-Marker-Konvention für Getter-Natives wurde nie
     end-to-end gegen einen echten laufenden FXServer verifiziert, nur gegen echten Quellcode
     gegengelesen. Eine ungeprüfte Annahme direkt in die Ban-Pipeline zu schicken war exakt der
     Fehler, der heute beim Luraph-Fix schon zweimal gemacht (und rechtzeitig abgefangen) wurde -
     deshalb erstmal nur Panel-Devlog-sichtbar (`logWarn`/`pushDevLog`), bis echte Daten gegen echten
     Spielbetrieb bestätigen, dass es sauber läuft. Erst DANN auf einen echten Weak-Tamper-Signal
     upgraden (gleiches Muster wie `checkNativeProvenance`).
  `npm run test:security` grün, beide Lua-Chunks per fengari geparst. **Beide Bausteine noch nicht
  live gegen einen echten FXServer verifiziert** - Baustein 2 ist ausdrücklich als noch-nicht-scharf
  gekennzeichnet, bis der Nutzer über einige Tage/Sessions bestätigt, dass im Devlog keine
  Fehlalarme bei legitimem Spielbetrieb auftauchen.
  **Selbst verursachter False-Ban gefunden und gefixt, direkt beim ersten Live-Test (2026-07-25,
  User-Report: "Client heartbeat tamper finding: debug-api:getinfo (1 finding(s) latched)" bei
  jedem Join).** Ursache lag im `wrapThreadFunctionForErrorBan`-Wrapper aus der
  Script-Error-Ban-Änderung vom selben Tag, nicht in einer der neuen Pre-Boot-Prüfungen. Der Wrapper
  las `nativeSnapshot.debug.getinfo` bei JEDEM Thread-Start frisch aus - `debug` ist eine der
  `DEEP_FREEZE_TABLE_NAMES`, `nativeSnapshot.debug` also ein Proxy, dessen `__index` aus
  `frozenTableBackings.debug` liest, und `protectDebugFunction('getinfo')`
  (in `initNativeExecValidation`, läuft synchron VOR dem ersten Tick jedes `CreateThread`-Threads)
  überschreibt genau diesen Backing-Eintrag absichtlich mit einem Wrapper, der bedingungslos
  `reportTamper('debug-api', 'getinfo')` feuert und `nil` zurückgibt - by design, weil Wails' eigener
  Code nach dem Bootstrap nie die öffentliche `debug`-Tabelle aufrufen soll. Da jetzt JEDER Thread im
  Resource durch `wrapThreadFunctionForErrorBan` läuft, hat sich der eigene Fehler-Ban-Mechanismus
  bei jedem einzelnen Thread-Start selbst gemeldet - reproduzierbar auf jedem Join, unabhängig von
  Luraph oder echtem Tampering. Fix: die `debug.getinfo`-Referenz wird nur noch EINMAL bei
  Definitionszeit gecaptured (`trustedDebugGetInfoForThreadLabels`, direkt nach
  `trustedCreateThread`/`trustedWait`, weit vor `initNativeExecValidation`) statt bei jedem
  Thread-Start frisch nachzuschlagen - exakt dasselbe "private Referenz vor dem Wrap capturen"-Muster,
  das der Rest der Datei für genau diese Klasse Problem schon durchgängig nutzt. Per fengari-Simulation
  verifiziert (nicht nur Theorie): die alte Version erzeugt exakt einen Tamper-Report bei
  Thread-Start (deckt sich mit der gemeldeten "1 finding(s) latched"), die neue keinen und liefert
  weiterhin ein korrektes Source-Label. `npm run test:security` grün, `client.lua` per fengari
  geparst.
- **Zweiter selbst verursachter False-Ban, direkt danach gefunden (2026-07-25, User-Report:
  "Attempted overwrite of protected client runtime slots... execution-anomaly-threshold:
  native-provenance:AddAmmoToPed,AddExplosion,ApplyForceToEntity,..." bei jedem Join).** Diesmal in
  `checkNativeProvenance` selbst (dem periodischen Native-Provenance-Check von weiter oben).
  `PROTECTED_NATIVE_PROVENANCE_NAMES` war ursprünglich die Vereinigung aus
  `PROTECTED_DYNAMIC_FUNCTION_NAMES` UND `PROTECTED_EXEC_NATIVES` - aber `protectNative` (weiter
  oben in derselben Datei) ersetzt `nativeSnapshot[name]` für JEDEN Namen in
  `PROTECTED_EXEC_NATIVES` absichtlich durch einen Lua-Closure-Wrapper (den
  `validateNativeCallStack`-Validator). Der Provenance-Check hat also genau die Natives, die
  ABSICHTLICH als Lua-Wrapper vorliegen sollen, gegen "muss C sein" geprüft - schlägt garantiert
  jedes Mal fehl, eskaliert nach genau `WEAK_EXECUTION_ANOMALY_THRESHOLD` (3) Ticks, bannt jeden
  Joiner fast sofort. Fix: `PROTECTED_NATIVE_PROVENANCE_NAMES` ist jetzt die Mengendifferenz
  `PROTECTED_DYNAMIC_FUNCTION_NAMES \ PROTECTED_EXEC_NATIVES` (schließt auch das eine bestätigte
  Überlapp-Mitglied `SetStateBagValue` korrekt aus) - bleibt trotzdem wertvoll, weil genau die
  Getter, die ein "verstecke meinen Cheat"-Hook realistisch anfassen würde
  (`GetEntityHealth`/`GetPedArmour`/`GetSelectedPedWeapon`/`GetAmmoInPedWeapon`/etc.), nur in
  `PROTECTED_DYNAMIC_FUNCTION_NAMES` leben, nicht in `PROTECTED_EXEC_NATIVES` (das sind überwiegend
  Setter, die Wails' eigener Code nie aufruft).
  **Zusätzlich, aus Vorsicht nach zwei False-Bans in Folge am selben Tag:** `checkNativeProvenance`
  bannt jetzt genauso wenig direkt wie der Cross-Check - Fund fließt über eine neue
  `nativeProvenanceMismatches`-Tabelle (befüllt lange bevor `secureSend` überhaupt existiert, siehe
  deren Deklarationskommentar für die exakte Ordering-Begründung) in einen neuen Log-Only-Drain-Thread
  neben dem Cross-Check-Thread, gemeldet als `native_provenance_observation` (`server.lua`s
  `handleNativeProvenanceObservation` ruft nirgends `reportAndBanPlayer` auf, nutzt denselben
  `nativecrosscheck`-Rate-Bucket). Kein `reportTamper`/`noteWeakExecutionAnomaly`-Aufruf mehr in
  `checkNativeProvenance` selbst. Erst nach bestätigt sauberem Devlog über echten Spielbetrieb auf
  einen echten Weak-Tamper-Signal hochstufen - genau wie Baustein 2. `npm run test:security` grün,
  beide Lua-Chunks per fengari geparst. **Noch nicht erneut live getestet.**
- **Dritter selbst verursachter False-Ban, direkt danach gefunden (2026-07-25, User-Report:
  "Attempted overwrite of protected client runtime slots... native-exec:exec-direct-source:
  InvokeNative" bei jedem Join).** Diesmal im Cross-Check-Feature selbst: `trustedRawInvokeNative`/
  `trustedResultAsInteger` wurden erst kurz vor dem Cross-Check-Thread gecaptured (nahe
  `secureSend`) - also NACH `initNativeExecValidation()` (Zeile ~2429), das
  `protectCitizenNative('InvokeNative')` enthält. Da `Citizen` (anders als `debug`) nicht
  eingefroren ist, sondern die echte lebende Tabelle bleibt, war `Citizen.InvokeNative` zu diesem
  Zeitpunkt schon durch `protectCitizenNative`s `validateNativeCallStack`-Wrapper ersetzt - der
  Cross-Check hat also nicht die rohe Native aufgerufen, sondern direkt in den Stack-Validator
  hinein. Zusätzlich verschärft durch `trustedPcall(trustedRawInvokeNative, ...)`: `pcall` macht
  sich selbst zum sichtbaren direkten Caller (ein synthetischer `[C]`-Frame) - genau das lässt den
  Validator-Check `exec-direct-source` (die allererste Prüfung, kein Ratenlimit, keine
  Weak-Observation-Schwelle für diese Kategorie) sofort fehlschlagen, beim allerersten
  Cross-Check-Tick nach dem Join. Fix: beide Referenzen werden jetzt GANZ AM ANFANG der Datei
  gecaptured, direkt neben `trustedCreateThread`/`trustedWait`, deutlich vor
  `initNativeExecValidation()` - dieselbe "private Referenz vor dem Wrap sichern"-Technik, die schon
  zweimal heute für genau diese Fehlerklasse gebraucht wurde (`debugProbe`, `wrapThreadFunctionForErrorBan`).
  `npm run test:security` grün, `client.lua` per fengari geparst.
  **Muster über alle drei False-Bans heute (Kontext für künftige Sessions):** jedes Mal dieselbe
  Wurzel - eine private/rohe Referenz wurde nicht früh genug (vor dem jeweiligen Wrap-Schritt)
  gecaptured, sondern zu spät neu aus einer inzwischen schon manipulierten/gewrappten Tabelle
  gelesen. Bei jeder künftigen neuen private-reference-capture in dieser Datei zuerst prüfen:
  läuft das garantiert VOR jedem Code, der dieselbe Tabelle/denselben Slot wrappen könnte?
- **Native-Cross-Check kostete auf echtem Server ~0.12ms pro Tick (2026-07-25, User: "geisteskrank
  viel" - zum Vergleich: der gesamte restliche Anticheat kostete durch den Heartbeat höchstens
  0.05ms).** War 10 echte Native-Aufrufe alle 5s (`PlayerPedId` + für jede der 3 Natives
  benannter Aufruf + roher `InvokeNative` + `ResultAsInteger`) - Native-Calls sind in FiveM
  vergleichsweise teuer, das für ein noch nicht mal scharf geschaltetes Log-Only-Diagnostic ist kein
  vertretbarer Preis. **Jetzt standardmäßig AUS** (`nativeCrossCheckConfig.enabled = false`) und, für
  den Fall dass es später doch gebraucht wird, komplett umgebaut: nur noch EINE Native pro Tick
  (rotierend statt alle drei), Intervall von 5s auf 30s - macht zusammen ~18x weniger Native-Aufrufe
  pro Zeiteinheit, falls jemand `enabled = true` setzt.
  **Dabei einen echten, schwerwiegenderen Bug gefunden, nicht nur Performance:** die ursprüngliche
  Fassung mit vier separaten Top-Level-Locals (`NATIVE_CROSS_CHECK_ENABLED`/`_INTERVAL_MS`/
  `_TARGETS` + Rest der heutigen Ergänzungen) hat die Datei über Luas harte
  200-aktive-lokale-Variablen-Grenze PRO FUNKTION getrieben - und weil diese ganze fusionierte Datei
  aus Lua-Compiler-Sicht EINE einzige "Main Function" ist, zählt JEDES Top-Level-`local` in der
  GESAMTEN Datei gegen dasselbe Limit. Bestätigt per echtem Compile (fengari), nicht nur
  IDE-Hinweis: `"too many local variables (limit is 200) in main function"` - das hätte die
  Ressource beim nächsten Boot komplett am Laden gehindert, nicht nur gebannt. Gefixt durch
  Konsolidierung der vier Cross-Check-Locals in eine einzige `nativeCrossCheckConfig`-Tabelle (3
  Slots gespart, das allein reichte um wieder unter 200 zu kommen). **Wichtig für alle künftigen
  Ergänzungen an dieser Datei:** die Datei ist jetzt vermutlich nah an der 200er-Grenze - jede neue
  Top-Level-`local`-Deklaration (nicht innerhalb einer Funktion) sollte künftig gegen einen echten
  Compile-Check geprüft werden (`fengari`s `luaL_loadstring`, nicht nur ein IDE-Linter), bevor sie
  als fertig gilt, und mehrere zusammengehörige Konstanten sollten von vornherein in eine Tabelle statt
  in separate Locals - dieselbe Technik, die hier schon zur Rettung half.
  `npm run test:security` grün, `client.lua` per fengari sowohl geparst als auch (via
  `luaL_loadstring`) tatsächlich kompiliert.
- **Cross-Check von 3 auf 14 Natives erweitert, Intervall auf 15s (2026-07-25, User: "0.12ms ist
  nicht sooo schlimm aber jede 5 sek ist zu viel" + "wir brauchen die gleiche prot für alle").**
  Alle 14 Ziele haben echte, verifizierte Hashes aus `citizen/scripting/v8/natives_server.js` auf
  dem lokalen FXServer-Install (nicht geraten) UND ein einfaches Entity-/Ped-Handle als einzigem
  Argument (bewusst kein Player-typisiertes Argument mit `_ts()`-String-Konvertierung, keine
  Multi-Argument-Natives - um nicht einen fünften Aufrufkonventions-Bug derselben Klasse wie heute
  einzubauen): `GetEntityHealth`, `GetPedArmour`, `GetSelectedPedWeapon`, `GetEntityModel`,
  `NetworkGetEntityOwner`, `NetworkGetFirstEntityOwner`, `GetEntitySpeed`, `GetEntityVelocity`,
  `GetEntityCoords`, `DoesEntityExist`, `IsPedInAnyVehicle`, `IsPedRagdoll`, `IsPedStrafing`,
  `IsPedOnMount`. Jetzt typ-bewusst statt hartkodiert auf Integer: `result = 'int'|'float'|'vector'|
  'bool'` steuert sowohl den passenden `Citizen.ResultAsX()`/`ReturnResultAnyway()`-Marker als auch
  die Vergleichslogik (exakt für int/bool, kleine Epsilon-Toleranz für float/vector). Der Großteil
  von `PROTECTED_DYNAMIC_FUNCTION_NAMES` (die ganze `IsPedX`-Animations-/Zustands-Liste,
  `IsControlPressed`, `GetGameplayCamRot`, etc.) ist echt client-only und hat keine server-seitige
  JS-Bindung zum Verifizieren - bewusst nicht mit reingenommen statt geraten.
  `PROTECTED_EXEC_NATIVES` (überwiegend Setter, die Wails nie selbst aufruft) eignet sich konzeptionell
  nicht für Cross-Checking: ein Setter hat keinen "aktuellen Wert", mit dem ein roher Aufruf
  uneinig sein könnte, anders als ein Getter-Rückgabewert.
  **Wieder über die 200-Local-Grenze gerutscht beim Erweitern** (bestätigt per echtem Compile, nicht
  nur IDE-Hinweis) - `nativeCrossCheckValuesMatch` und ihre Epsilon-Konstante wandern jetzt bewusst
  IN den `if nativeCrossCheckConfig.enabled...`-Block statt Top-Level-Locals zu sein, weil ein
  Block-gescoptes Local seinen Slot beim `end` wieder freigibt, ein Top-Level-Local aber für den
  Rest der Datei aktiv bleibt. `trustedMathAbs` wurde bewusst nie als eigener Local gecaptured,
  `nativeSnapshot.math.abs` wird stattdessen inline benutzt - derselbe Grund.
  **Weiterhin standardmäßig AUS** (`nativeCrossCheckConfig.enabled = false`) - noch nicht live
  getestet, `npm run test:security` grün, `client.lua` per fengari geparst und kompiliert.
- **Aufräum-Refactor nach den vier Bugs des Tages (2026-07-25, User: "wir machen das mit allen
  natives... sonst ist der ganze code voller müll" - Plan vorher abgestimmt, Details siehe
  `C:\Users\Admin\.claude\plans\woolly-beaming-flamingo.md`).** Bewusst KEIN Big-Bang-Rename der
  ~72 Top-Level-`trustedX`-Locals (davon ~30 reine Primitiven-Shortcuts wie `trustedPairs`/
  `trustedType` mit über 1000 Call-Sites quer durch die Datei) - das Risiko/Nutzen-Verhältnis für
  ein mechanisches Rename dieser Größenordnung ist nach den Bugs des Tages nicht vertretbar, und
  die Locals sind schon an einer Stelle deklariert (kein Duplikate-Problem). Stattdessen zwei
  konkrete, kleine Schritte:
  1. **Echte Duplikation beseitigt:** `trustedDebugGetInfoForThreadLabels` (eigene Capture von
     `wrapThreadFunctionForErrorBan`) und `trustedDebugGetInfo` (für `verifyTrustedDebugReferences`)
     waren buchstäblich derselbe Wert, zweimal gecaptured, nur weil `wrapThreadFunctionForErrorBan`
     früher in der Datei steht als die bestehende Debug-Primitiven-Sektion. Die ganze
     Debug-Primitiven-Sektion (`trustedDebugGetInfo`/`GetUpvalue`/`Setupvalue`/`GetHook`/`SetHook`/
     `GetMetatable`/`SetMetatable`/`trustedGetMetatable`/`trustedCoroutineRunning`/`Status`) ist
     jetzt VOR `wrapThreadFunctionForErrorBan` verschoben (direkt hinter die ursprünglichen
     Primitiven-Captures), beide Stellen teilen sich jetzt dieselbe Referenz. 1 Local-Slot gespart.
  2. **Neue, bewusst schmale `Wails.Functions`-Tabelle** nach dem etablierten `Wails.Report`/
     `Wails.IsEnabled`-Muster (`protectedWailsSlots`-Eintrag, Watchdog-Restore bei Divergenz - siehe
     `trustedFunctions`-Forward-Declaration und die neue Restore-Zeile neben der `IsEnabled`-Zeile).
     Genau EIN Helfer für den Anfang: `Wails.Functions.GetFunctionSource(fn)` → `{ what, short_src,
     linedefined }` oder `nil`, intern über das jetzt einzige `trustedDebugGetInfo` -
     `wrapThreadFunctionForErrorBan` nutzt weiterhin die private Referenz direkt (kein Grund, den
     eigenen internen Call-Pfad über die öffentliche Tabelle umzuleiten), aber künftige eigene
     Detections können jetzt dieselbe Information sicher abrufen, ohne je mit der rohen
     `debug`-Tabelle in Berührung zu kommen (die nach `protectDebugFunction` einen Tamper-Trap für
     genau diesen Fall enthält - siehe den `debug-api:getinfo`-False-Ban von heute).
     **Bewusst NICHT hinzugefügt, mit Begründung direkt im Code-Kommentar:** kein roher
     `InvokeNative`-per-Hash-Zugriff (würde jeden `protectNative`/`protectCitizenNative`-Schutz mit
     einem einzigen öffentlichen Aufruf umgehbar machen - eine neue Lücke, kein Aufräumen), kein
     `debug.setupvalue`/`sethook`/etc. (exakt das, wovor `protectDebugFunction` die öffentliche
     `debug`-Tabelle bewusst sperrt).
  3. **Ein neuer kurzer Kopf-Kommentar** ("One place for new private captures + safe public
     helpers") markiert jetzt explizit, wo künftige neue private Captures/sichere Helfer hingehören,
     damit sich das nicht beim nächsten Fix wieder verstreut.
  **Nebenbefund beim isolierten fengari-Test für `GetFunctionSource`:** fengari (JS-Reimplementierung
  der Lua-VM, als Test-Orakel für praktisch jeden Lua-Test in diesem Projekt benutzt) meldet
  `debug.getinfo(nativeFn, 'S').what` als `'J'`, nicht `'C'` wie echtes Lua 5.4 - eine
  Emulations-Eigenheit fengaris selbst, keine Abweichung im eigentlichen Code. Bisher nirgends direkt
  aufgefallen, weil kein bisheriger Test `info.what == 'C'` tatsächlich zur Laufzeit gegen fengari
  ausgeführt hat (nur als statisches Quelltext-Muster fixiert). Relevant für jeden künftigen
  Runtime-Test, der `what == 'C'`-Verhalten prüfen will - gegen `~= 'Lua'` statt exakt `== 'C'`
  testen, oder explizit als bekannte fengari-Limitation dokumentieren.
  `npm run test:security` grün, `client.lua` per fengari geparst und kompiliert,
  `GetFunctionSource` isoliert gegen eine echte Lua-VM getestet (3 Fälle: echte Lua-Funktion, echte
  nativ implementierte Funktion, ungültige Eingaben).
- **Vollständiger Rename aller ~40 privaten Primitiven-Shortcuts in `client.lua` (2026-07-25, User
  explizit nach Rückfrage: "du sollst ALLES ändern also dass ALLES übersichtlich ist. der rewrite
  sollte ja gemacht werden damit alles übersichtlich ist" - Plan vorher abgestimmt, Details siehe
  `C:\Users\Admin\.claude\plans\woolly-beaming-flamingo.md`).** Die ~40 einzelnen `local trustedX =
  nativeSnapshot.Y`-Locals (`trustedType`, `trustedPcall`, `trustedStringSub`, `trustedDebugGetInfo`,
  ...) sind jetzt eine einzige private Tabelle `Trusted`, strukturiert wie die echte Lua-Stdlib
  (`Trusted.string.sub`, `Trusted.debug.getinfo`, `Trusted.Citizen.CreateThread`) - dieselbe Idee wie
  die öffentliche `Wails.Native`/`Wails.Functions`-Fläche, nur privat (bleibt ein reines Lokal, nie
  exportiert). **Bewusst NICHT umgezogen, mit Begründung im Code:** `trustedTriggerServerEvent`
  (eigene Identitäts-gekoppelte Optimierungs-/Reassignment-Logik, der sicherheitskritischste
  Versandpfad der Datei), die komplette Bootstrap-Phase (`bootstrapType`/`bootstrapPcall`/etc. -
  andere Vertrauenswurzel, muss vor `Trusted` selbst funktionieren), und alle "State-Zellen"
  (`trustedReport`/`trustedTransport`/`trustedWailsTable`/etc. - je ein spezifischer benannter
  Zustands-Halter für den Watchdog, keine austauschbaren Utility-Shortcuts).
  **Mechanik:** kein manuelles Editieren von über 550 Call-Sites - ein Node-Skript hat jeden der ~41
  Namen per Wortgrenzen-Regex durch seinen neuen `Trusted.x`-Pfad ersetzt, über die ganze Datei
  inklusive Kommentare. Danach mehrere echte Lücken gefunden und von Hand gefixt, die das Skript
  selbst nicht lösen konnte: (1) mehrere weitere `local trustedX = ...`-Deklarationen außerhalb des
  ursprünglichen Haupt-Blocks (u.a. function-scoped Shadow-Kopien in `initNativeExecValidation`, plus
  `trustedXpcall`/`trustedJsonDecode`/`trustedMathAbs` an drei verstreuten Stellen) wurden vom Skript
  zu ungültiger Syntax (`local Trusted.x = ...`) verstümmelt - alle entfernt (redundant, da die
  globale `Trusted`-Tabelle bereits als Upvalue erreichbar ist); (2) `trustedTableRemove` fehlte
  komplett in der ursprünglichen Mapping-Liste, nachgezogen (`Trusted.table.remove`); (3)
  `trustedCitizenResultMarkers` (eine eigene Mini-Tabelle mit generischen Feldnamen `.integer`/
  `.float`/etc.) brauchte manuelles Feld-Remapping auf `Trusted.Citizen.ResultAsInteger`/etc., kein
  1:1-Rename möglich.
  **Testdatei-Nacharbeit** (`scripts/test-wails-security.mjs`, `scripts/test-heartbeat-crypto.mjs`):
  dasselbe Skript lief auch über die fixierten Testmuster (~50 Treffer), plus ein zweiter Durchgang,
  der Punkte in Regex-Literalen escaped hat (`Trusted.rawset` → `Trusted\.rawset`, sonst matcht der
  Punkt "irgendein Zeichen" statt eines echten Punkts). Drei Klassen echter Nacharbeit fürs
  Test-Verständnis, nicht nur Namen: ein `doesNotMatch(/\bWait\(/)`-Test (prüft "kein blanker
  globaler Wait()-Aufruf") matchte nach dem Rename fälschlich auch den korrekten
  `Trusted.Citizen.Wait(`-Aufruf (Wortgrenze existiert direkt nach dem Punkt) - gefixt mit
  `(?<!\.)\bWait\(`; zwei Assertions prüften die alte `local trustedX = nativeSnapshot...`-
  Deklarationsform explizit, die es nach dem Rename strukturell gar nicht mehr gibt (Tabellenfeld
  statt eigenes Lokal) - auf die neue Struktur umgeschrieben statt nur umbenannt; und
  `test-heartbeat-crypto.mjs`s gemeinsamer Test-Harness (extrahiert den ECHTEN Poly1305-Code aus
  sowohl `client.lua` als auch `server.lua` in dieselbe isolierte Lua-VM) brauchte BEIDE Stub-Stile
  gleichzeitig, weil `server.lua` bewusst NICHT mit umbenannt wurde (eigene, separate
  `trustedX`-Locals, unberührt von diesem Rename) - Stub-Ergänzung um eine parallele `Trusted`-Tabelle
  neben den bestehenden Einzel-Stubs.
  Nach jedem Fix erneut verifiziert: `npm run test:security` (alle drei Teilskripte: Security-
  Contracts, Secure-Transport, Heartbeat-Crypto) grün, `client.lua` per fengari kompiliert,
  Null-Treffer-Grep für alle 41 alten Namen (roh und escaped) bestätigt vollständigen statt nur
  teilweisen Rename, Stichproben-Diff-Review über Bootstrap-Grenze/Heartbeat/Transport/Evidence-
  Upload/`Wails.Functions` bestätigt keine stille Korruption. **Noch nicht live auf dem echten
  FXServer getestet** - der bisher größte Einzel-Diff des Tages in dieser Datei (593
  Einfügungen/562 Löschungen), ein Live-Test vor endgültiger Bestätigung bleibt sinnvoll.
- **Native-Provenance-Check und Native-Cross-Check bewusst scharf geschaltet (2026-07-25, User:
  "warum nicht bannend? wir können doch auf dem test server testen").** Beide liefen bis dahin
  Log-Only (s.o., aus Vorsicht nach den drei False-Bans desselben Tages) - der eigentliche Grund
  für den Log-Only-Modus war, dass der zugrundeliegende Bug (Provenance-Check gegen absichtlich
  gewrappte Natives; Cross-Check gegen den eigenen Stack-Validator) noch nicht bestätigt gefixt
  war. Beide Root-Causes sind es inzwischen (Mengendifferenz-Fix bzw. Referenz-Capture-Reihenfolge-
  Fix, s.o.), und der Test-Server ist genau die kontrollierte Umgebung, in der ein verbleibender
  False-Ban ohne echten Kundenschaden auffliegt - der Nutzer hat das explizit gegeneinander
  abgewogen und sich für scharf statt für einen weiteren Log-Only-Zyklus entschieden.
  `checkNativeProvenance` ruft wieder `noteWeakExecutionAnomaly('native-provenance', name)`/
  `clearWeakExecutionAnomaly(...)` auf (dieselbe Weak-Anomaly-Eskalation wie der Cross-Check, kein
  Instant-Ban bei einer einzelnen Beobachtung), `nativeCrossCheckConfig.enabled` ist jetzt `true`
  (Intervall bleibt 15s, alle 14 Natives), und der Cross-Check-Mismatch-Zweig ruft zusätzlich zum
  bestehenden `secureSend('native_cross_check', ...)`-Log-Report jetzt ebenfalls
  `noteWeakExecutionAnomaly('native-cross-check', target.name)` auf (Match-Fall ruft
  `clearWeakExecutionAnomaly` - beide Kanäle bleiben parallel bestehen, der Log-Report für
  Devlog-Sichtbarkeit, die Weak-Anomaly-Eskalation für den tatsächlichen Ban-Pfad). Verifiziert:
  `client.lua` per fengari geparst UND kompiliert, `npm run test:security` grün. **Noch nicht live
  auf dem Test-Server bestätigt** - das ist jetzt der nächste Schritt, für den dieser Schärfungs-
  Schritt überhaupt gemacht wurde; ein False-Ban hier wäre nach der bisherigen Erfolgsquote des
  Tages (4 von 4 gemeldeten Vorfällen waren echte Bugs in taggleichem neuem Code) eher
  wahrscheinlich als ein echter Fund.
- **Native-Provenance-Check komplett entfernt, nicht nur zurückgedreht (2026-07-25, direkt nach dem
  Scharfschalten oben, User-Report: sofortiger Ban beim Joinen -
  "execution-anomaly-threshold:native-provenance:CancelEvent,DeleteObject,DeletePed,...", praktisch
  die gesamte `PROTECTED_NATIVE_PROVENANCE_NAMES`-Liste auf einmal).** Anders als die vier
  vorherigen False-Bans desselben Tages war das kein Logik-/Targeting-Bug, sondern eine falsche
  Grundannahme über die Plattform selbst - keine Schwelle, Mengendifferenz oder Log-Only-Phase hätte
  das je fixen können. Verifiziert gegen die echte lokale FXServer-Quelle
  (`citizen/scripting/lua/natives_server.lua` UND `natives_loader.lua`): JEDE benannte Native -
  auch harmlose Framework-Aufrufe wie `GetGameTimer` - ist als generierte LUA-Funktion definiert
  (`function Global.GetGameTimer() return _in(0xa4ea0691, _rl) end`, `_in` = `Citizen.InvokeNative`),
  niemals eine rohe C-Funktion; noch nicht aufgelöste Namen laufen über `_G`s `__index`, das
  `Citizen.LoadNative` + `load(...)` genauso auf eine Lua-Closure abbildet. `debug.getinfo(fn,
  'S').what == 'C'` konnte auf diesem Runtime für KEINE einzige legitime Native jemals wahr sein -
  der Check hatte strukturell keinen möglichen True-Positive-Fall, unabhängig von Tampering. Das ist
  exakt das Risiko, das der ursprüngliche `provenancePrimitives`-Bootstrap-Kommentar für Game-
  Natives schon explizit benannt hatte ("Cfx kann Natives über Artifacts unterschiedlich
  implementieren, ein C-Source-Zwang würde False-Bans riskieren") - dieses Feature hat genau diese
  eigene, früher dokumentierte Warnung ignoriert. Komplett entfernt statt nur wieder auf Log-Only
  zurückgedreht: `checkNativeProvenance`, `PROTECTED_NATIVE_PROVENANCE_NAMES`, das
  `nativeProvenanceMismatches`-Log-Drain, sowie server.lua's `handleNativeProvenanceObservation`/
  `native_provenance_observation`-Handler - nichts davon kann je ein sinnvolles Signal liefern, ein
  Weiterbetrieb (auch nur zum Loggen) wäre reines Rauschen. Der unabhängige Native-Cross-Check
  (vergleicht den Rückgabewert einer benannten Native gegen einen rohen
  `Citizen.InvokeNative`-Aufruf mit demselben Hash, nutzt `debug.getinfo` gar nicht) teilt diese
  Schwäche nicht und bleibt scharf geschaltet - das ist jetzt die einzige verbleibende
  Pre-Boot-Cross-Check-Verteidigung. `npm run test:security` grün, beide Lua-Chunks per fengari
  geparst und kompiliert. **Noch nicht erneut live getestet** - nächster Schritt bleibt derselbe wie
  immer: erneut joinen und beobachten, ob jetzt nur noch der Cross-Check läuft (15s-Intervall, 14
  Natives) und keine weiteren False-Bans mehr auftreten.
- **Native-Cross-Check mismatchte auf dem allerersten Live-Tick, wieder auf Log-Only zurückgedreht
  (2026-07-25, direkt danach, User-Report: `native=GetEntityHealth named=200 raw=0`).** Anders als
  der Provenance-Check oben war das kein unfixbarer Plattform-Irrtum, sondern ein echter, fixbarer
  Bug in der eigenen Aufrufkonvention - `raw=0` ist für einen lebenden Ped kein plausibler echter
  Wert (würde eher auf einen toten Ped hindeuten als auf einen versteckten Cheat, der typischerweise
  einen GEFÄLSCHTEN, plausiblen Wert zeigt, nicht 0), also eher Beweis für einen kaputten Rohpfad als
  für eine echte Manipulation. Root Cause: `marker = target.result == 'int' and
  Trusted.Citizen.ResultAsInteger or ...` wurde als FUNKTIONSREFERENZ gespeichert und dann bei JEDEM
  Tick frisch aufgerufen (`marker()`), um einen neuen Marker-Wert zu erzeugen. Das einzige real
  belegte Referenzmuster für genau diesen Aufruf - `citizen/scripting/lua/natives_loader.lua` auf
  dem echten lokalen FXServer-Install - ruft `Citizen.ResultAsInteger()`/`ResultAsFloat()`/
  `ResultAsVector()`/`ReturnResultAnyway()` dagegen jeweils GENAU EINMAL beim Laden der Datei auf und
  nutzt denselben zurückgegebenen Wert als stabilen Upvalue für JEDE Native-Invocation dieses
  Rückgabetyps für den Rest des Prozesses (`local _i,_f,_v,_r,_ri,_rf,_rl,... =
  Citizen.PointerValueInt(), ..., Citizen.ResultAsInteger(), ...` - nie wieder aufgerufen). Das
  wiederholte Neu-Erzeugen des Markers pro Tick war eine unbegründete Abweichung von diesem einzigen
  belegten Muster. Fix: die vier Marker-Werte werden jetzt genau wie in `natives_loader.lua` GENAU
  EINMAL erzeugt (`crossCheckResultMarkers = { int = Trusted.Citizen.ResultAsInteger(), float =
  Trusted.Citizen.ResultAsFloat(), vector = Trusted.Citizen.ResultAsVector(), bool =
  Trusted.Citizen.ReturnResultAnyway() }`, direkt vor dem Cross-Check-Thread) und pro Tick nur noch
  aus dieser Tabelle gelesen, nie erneut aufgerufen. Zusätzlich stichprobenartig gegen
  `natives_server.lua` verifiziert, dass die Marker-Typ-Zuordnung selbst (int/float/vector/bool pro
  Native) korrekt war (`GetEntityCoords`→`_rv`, `GetEntitySpeed`→`_rf`, `DoesEntityExist`/
  `IsPedRagdoll`/etc.→`_r`, `GetEntityModel`/`NetworkGetEntityOwner`/etc.→`_ri`) - das Mapping selbst
  war nie das Problem, nur die Wiederverwendung der Marker-Werte. **`noteWeakExecutionAnomaly` für
  den Mismatch-Zweig wieder entfernt** (nur noch der bestehende `secureSend('native_cross_check',
  ...)`-Log-Report bleibt) - ein Mismatch beim allerersten jemals ausgeführten Tick hätte binnen
  ~45s (3 Ticks × 15s) zu einem fünften False-Ban desselben Tages eskaliert, bevor überhaupt Zeit
  war, das zu diagnostizieren. Erst nach bestätigt sauberem Devlog über mehrere Ticks und alle 14
  Ziele hinweg wieder auf `noteWeakExecutionAnomaly` hochstufen, nicht vorher. `npm run test:security`
  grün, `client.lua` per fengari geparst und kompiliert. **Noch nicht erneut live getestet** - das
  ist jetzt wieder der nächste Schritt.
- **Regressionstests:** `npm run test:security` parst beide Lua-Chunks und fixiert die Security-
  Verträge; `npm run test:transport` prüft echte WebCrypto↔Node-AES-GCM-Roundtrips, Auth-Tag-
  Manipulation, Replay-Fenster und simulierte CFX-Carrier-Bindings. Der loopback-gesicherte
  `scripts/executor-bypass-payload.lua` enthält isolierte Fälle für Dynamic-Native-Shadows, globale
  Raw-Slots, Library-Slots/-Member, `Wails.Native`-Rawsets, TSE-Blocker, Multi-Finding-Aggregation
  und eine getrennte Environment-Kontrollprobe.
- **Was zuletzt schiefging (2026-07-22):** Ein Versuch ("Security hardening: message IDs, stream
  auth, liveness watchdog", `36fe0d5`) führte eine globale `Wails.DetectionValidators`-Registry vor
  allen Detection-Reports ein — leer zum Zeitpunkt des Commits, hat dadurch deterministisch JEDEN
  normalen Ban unterdrückt. Binnen ~18 Minuten zurückgerollt (`7495e18`). Lehre: ein globales
  Vorbedingungs-Gate vor `reportAndBanPlayer` ist gefährlich, weil ein leeres/unvollständiges
  Registry-Objekt lautlos alles blockt statt laut zu failen — nicht ohne Rückfrage wieder
  einführen, s.o. "Kein allgemeines Evidence-/Validator-Gate".
- **Envelope-Forgery im WebRTC-Relay (Panel-Seite).** `handleWebrtcClientEvent`
  (`apps/ingress-api/src/handlers.ts`) verschachtelt die client-kontrollierte Payload unter `data`
  statt sie top-level zu spreaden – sonst könnte ein Client `type`/`streamId` setzen oder ein
  gefälschtes `ban:deleted`/`log:created`/`players:live`-Event forgen, das der Realtime-Channel als
  echt behandelt. Consumer (`apps/web/lib/webrtc/use-stream-viewer.ts`) liest entsprechend
  `detail.data.answer` / `detail.data.candidate` / `detail.data.reason`. `publishLicenseEvent`
  erzwingt inzwischen strukturell die Signatur `publishLicenseEvent(licenseId, type, data)` und
  baut den Envelope selbst; ein künftiger Handler kann client-kontrollierte Daten dadurch nicht
  mehr in den Routing-Slot spreaden.
- **Offline Mode (2026-07-23, User-Design, `server.lua`).** Ein Ingress-Verbindungsverlust während
  einer bereits laufenden Session (Heartbeat-Fehlschlag, Socket-Drop) führt nicht mehr sofort zum
  harten `lockProtectionGate` (kickt alle Spieler, sperrt neue Joins), sondern zuerst zu bis zu
  `OFFLINE_MODE_GRACE_MS` (2 Minuten) Gnadenfrist über `enterOfflineModeOrLockGate`. `protectionGateOpen`
  bleibt dabei bewusst `true`: bereits verbundene Spieler spielen unbehelligt weiter, und
  `playerConnecting`/`playerJoining`s eigener, unveränderter `ingress():wailsIsConnected()`-Check
  blockt neue Joins weiterhin korrekt, solange die Verbindung tatsächlich unten ist — Offline Mode
  ändert nur, ob bestehende Spieler gekickt werden, nicht ob neue reinkommen. Ein Ban, der während
  dieses Fensters passiert (z.B. ein Tamper-/Bootstrap-Signal), wird sofort lokal durchgesetzt
  (gekickt + in `bannedIdentifiers` gecacht, exakt wie ein normaler Ban) und über `queueOfflineBan`
  gepuffert statt verloren zu gehen — vorher tat ein nicht-garantierter Ban (`dropIfOffline=false`)
  bei fehlender Verbindung gar nichts, und selbst ein garantierter wurde nie irgendwo festgehalten.
  Kommt die Verbindung innerhalb der 2 Minuten zurück (erkannt am selben `refreshBanList`-Erfolg, der
  auch `openProtectionGate()` auslöst), wird die Queue per `flushOfflineBanQueue()` über denselben
  bestehenden Einzel-Ban-Ingress-Pfad nachgereicht (kein neuer ingress-api-Endpunkt nötig) — kein
  eigenständiger Batch-Upload, jeder gepufferte Ban geht als eigener `wailsReportBan`-Call raus.
  Läuft die Frist ab, ohne dass die Verbindung zurückkommt, greift exakt das alte Verhalten (harter
  Lockdown, alle Spieler gekickt). Bewusst NICHT an jeden `lockProtectionGate`-Aufrufer angehängt:
  fehlende `server.cfg`-Permissions (Start-Konfigurationsproblem) und Server-Tamper-Erkennung
  (`reportServerTamper`, Anti-Crack gegen den Lizenzinhaber selbst) bleiben harte Sofort-Lockdowns —
  eine 2-Minuten-Gnadenfrist wäre dort eine echte Sicherheitsregression, keine Resilienz-Verbesserung.
  Regressionstests dafür in `npm run test:security` (Soft- vs. Hart-Pfade, Queue-vor-Flush-Reihenfolge).

## Ban-/Log-Detail nur für Panel-Admins (Stand 2026-07-22)

`Ban.detectionType`/`ServerLog.category`+`severity` (die Kategorie) sind für jeden mit Dashboard-
Zugriff sichtbar; `Ban.reason` und der `message`-Text von `detection`/`critical`-Logs (können
genaue Detection-Werte oder private Staff-Notizen enthalten) nur für die Owner-/`MANAGE_ADMINS`-
Stufe. "Panel-Admin" heißt hier NICHT `User.isAdmin` (das ist die globale Wails-Staff-Rolle, siehe
`/admin`-Bereich) — es ist die bestehende Owner-oder-`MANAGE_ADMINS`-Stufe pro Lizenz
(`Member.permissions`), dieselbe Stufe, die schon die Mitgliederverwaltung gated.

- `isLicenseAdminTier(license, userId)` (sync, für Routen, die `license` bereits über
  `getLicenseForPermission` geladen haben) und `isLicenseAdmin(licenseId, user)` (async, für die
  WS-Upgrade-Handshake) in `apps/server/src/lib/license-access.ts`.
- `serializeBan(ban, canSeeReason)` / `serializeLog(log, canSeeDetail)` in `serialize.ts` nehmen
  den Parameter jetzt zwingend entgegen (kein Default) — jeder Call-Site muss explizit
  entscheiden, nie implizit alles zeigen. `reason: string | null` im `Ban`-Typ.
- **WS-Fanout ist der eigentliche Kniff**: ein Redis-`publish` erreicht alle verbundenen Member
  gleichzeitig, aber mit unterschiedlicher Berechtigung — Redaction kann also nicht beim Publish
  entschieden werden. `apps/server/src/realtime/hub.ts` merkt sich pro `WebSocket` (aufgelöst
  einmal beim Upgrade, nicht pro Nachricht) `canSeeReason` und baut `ban:created`/`log:created`
  vor `client.send()` pro Empfänger um (`redactForNonAdmin`). Manuelle Ban-Erstellung
  (`routes/bans.ts`) published deshalb immer die volle Fassung — die HTTP-Response an den
  Aufrufer selbst respektiert weiterhin dessen eigene Stufe.
- v1-Kunden-API (`routes/v1/index.ts`) und die öffentliche `/public/bans`-Seite (Hall of Shame,
  komplett unauthentifiziert) redigieren immer (`canSeeReason=false`) — API-Keys haben kein
  Member-/Rollenkonzept.
- Live-Console/Logs-Seiten (`console`, `logs`) nutzen beide `useLogs()` → dieselbe
  `GET /licenses/:id/logs`-Route, also automatisch mit abgedeckt.
- **Derselbe Gedanke gilt für den Spieler selbst, direkt danach gefixt (2026-07-22):** Der
  gebannte/gekickte Spieler ist die Person, die am meisten davon profitiert, NICHT genau zu sehen,
  woran die Detection hängt (Cheat-Entwickler lesen die Kick-/Reconnect-Meldung als Feedback für
  Bypass-Versuche). `Wails/stuff/server/server.lua`s `DropPlayer(...)`-Aufrufe in
  `reportAndBanPlayer` sowie die "You are banned"-Meldung in `playerConnecting` zeigten bis dahin
  den vollen `reason`-Text (z.B. "Client integrity probes failed during encrypted heartbeat:
  SendNUIMessage,TriggerServerEvent,..."). Zeigen jetzt nur noch `detectionType` (die Kategorie).
  `bannedIdentifiers` (Cache für sofortige Reconnect-Ablehnung, gefüllt sowohl direkt beim Bannen
  als auch periodisch über `wailsFetchBans`/`handleGetBans`) speichert entsprechend `detectionType`
  statt `reason` — dafür musste `handleGetBans` in `apps/ingress-api/src/handlers.ts` erst
  `detectionType` mit ausliefern (fehlte bisher komplett in dieser Response).
- **Nachgezogen (2026-07-24, User-Feedback):** der volle `reason` stand bis dahin noch im
  FXServer-eigenen Konsolen-Log (`log(...)` in `reportAndBanPlayer`, beide `BANNED`/`BANNED
  (offline, queued)`-Zeilen) — ursprünglich bewusst so belassen ("nur für den Server-Betreiber
  sichtbar", s.o.), aber der Nutzer wollte den vollen Text konsequent NUR noch im Panel für
  Panel-Admins sehen, nirgendwo sonst. Beide `log(...)`-Aufrufe zeigen jetzt ebenfalls nur noch
  `detectionType`. Der volle `reason` bleibt einzig im Ban-Payload ans Ingress (Panel-Anzeige,
  s.o. bereits admin-gated via `serializeBan`) erhalten — keine andere Stelle zeigt ihn mehr an.
- Noch nicht deployed/live getestet — kein lokaler Dev-Stack (Docker) verfügbar für einen echten
  Browser-Check mit zwei Rollen.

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
- `npm run build:resource` obfuskiert beide JS-Runtimes (`ingress.js`, `ui.js` – enthält seit
  2026-07-22 auch den Secure-Transport-Browser-Code, vorher eine eigene `secure-transport.js`) in
  `dist/Wails`; die zwei Lua-Chunks bleiben für den manuellen Luraph-Schritt markiert. `npm run
  build:resource:dev` kopiert bewusst ohne Obfuskation.
- **Hinweis für Claude:** Nie darauf hinweisen, dass Code "unobfuskiert" sei – das ist im
  Entwicklungsstand erwartet und wird vor Produktivbetrieb automatisch obfuskiert.

## Git-Workflow

- Commit-Stil: Englisch, kurz, ohne Scope-Klammern (z.B. `Add speedhack detection`)
- Sicherheit hat Vorrang vor Features – Reverts bei Sicherheitsbedenken sind normal

## Arbeitsweise: Codex/GPT als Sub-Agent (Stand 2026-07-17)

Für zukünftige Tasks soll Claude Codex (`gpt-5.6-sol`, siehe `~/.codex/config.toml`) als
Sub-Agent nutzen (`codex:rescue`-Skill), statt alles allein durchzuarbeiten – gerade für
längere/parallelisierbare Implementierungsarbeit, nicht nur für Rescue-/Diagnose-Fälle im engeren
Sinn des Skill-Namens. Hintergrund: In dieser Session lief parallel bereits ein eigenständiger
Codex-Agent mit SSH-Zugriff auf den Produktionsserver (siehe
[[project_wails_codex_handoff_2026-07-17]]-Memory) – das hat sich als funktionierendes Modell
bewährt. Bei Bedarf `codex:setup` nutzen, um zu prüfen, ob die CLI bereit/eingeloggt ist, bevor
darauf aufgebaut wird.

## Was dieses Projekt NICHT ist

- Kein Open-Source-Projekt (kommerziell, lizenzpflichtig)
- Kein Framework wie ESX/QBCore (standalone)
