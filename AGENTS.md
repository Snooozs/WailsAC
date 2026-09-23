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
>
> **Ausnahme-Zone `test/test_detections/` (Owner-Entscheidung, 2026-09-01):** Alles unterhalb von
> `test/test_detections/` (inkl. `[Not_Testet]/`) ist reine Scratch-/Vorstufe ohne Anbindung an
> `Wails/stuff/` oder das Panel — nichts davon läuft gegen einen echten Spieler oder erzeugt einen
> Ban. Für diesen Ordner entfällt die Doppelbestätigungspflicht aus Regel Nr. 2; ein Agent darf hier
> ohne Rückfrage Detection-Code (inkl. Natives, Datenerfassung, Checks, Portierungen) schreiben,
> verändern und erweitern. Die Ausnahme endet an der Ordnergrenze: sobald Code von hier nach
> `Wails/stuff/` oder ins Panel übernommen wird, greift Regel Nr. 2 wieder vollständig — dieser
> Schritt selbst braucht also wieder die ausdrückliche Doppelbestätigung.

> **Regel Nr. 3 (Sorgfältig nachdenken und antworten):** Bei jeder Anfrage muss der Agent zuerst
> den konkreten Gesprächskontext, den aktuellen Codezustand und die möglichen Auswirkungen der
> Antwort sorgfältig durchdenken. Besonders bei Anticheat-, Detection-, Ban-, Sicherheits- und
> Deployment-Themen darf er keine vorschnellen Annahmen oder pauschalen Ja-/Nein-Antworten geben.
> Soweit für die Frage relevant, prüft er zuerst den tatsächlichen Quellcode, die aktive
> Konfiguration und den Deployment-Stand. Er unterscheidet klar zwischen belegten Fakten,
> plausiblen Einschätzungen und Dingen, die erst durch einen kontrollierten FXServer-Livetest
> bestätigt werden können. Antworten sollen die konkrete Frage direkt und verständlich
> beantworten, dabei aber wichtige Bedingungen, Risiken, Nebenwirkungen und Grenzen nennen.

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
  - **Selbstheilung bei fehlgeschlagener Auth (Stand 2026-08-27).** Ein harter Auth-Fehler
  (`protocol_upgrade_required`, `policy_schema_upgrade_required`, `auth_protocol_malformed`) sperrt
  nicht mehr sofort das Gate. Die Resource fragt zuerst über den Legacy-Body (`{version,
  serverName?}`, strict) eine `update_only`-Session an — den Pfad unterstützt `routes/auth.ts`
  bereits, und `ws.ts` bedient `getUpdate` auf einer `LEGACY_UPDATE_PROTOCOL_VERSION`-Session. Gibt
  es ein neueres signiertes Bundle, wird es gestaged und der FXServer einmal neu gestartet. Das
  `connected`-Frame einer solchen Session trägt keine Protokollfelder; die Resource validiert es
  entsprechend lockerer und setzt den Sessionmodus selbst auf `update_only`. Beide Fallback-
  Validatoren tolerieren unbekannte Felder bewusst — die Antwort kommt per Definition von einem
  neueren Panel, und ein strikter Key-Check wäre genau der Fehler, den dieser Pfad heilt.
  Vertrauensgrenze bleibt die Signatur des Bundles, nicht die Session. Zwei Bremsen: ein Versuch
  **Die Selbstheilung rettet einen additiven Settings-Schlüssel nicht.** Ist das Panel voraus und
  existiert kein neueres signiertes Bundle, endet sie mit `protocol_upgrade_required` und das Gate
  bleibt zu — genau der Verlauf am 2026-08-30 und 2026-08-31. Der Schutz dagegen ist die
  Allowlist-Invariante im Bypass-Abschnitt weiter unten, nicht dieser Pfad.
  pro Boot (`selfHealAttempted`) und **ein Neustart pro Zielversion**, persistiert in Resource-KVP
  (`wails:selfheal:version`), gelöscht erst nach einer erfolgreichen vollen Session. Ohne die
  zweite Bremse würde ein defektes Bundle die gesamte Flotte in eine Update-Neustart-Schleife
  legen.
- **Control-Plane-Crypto v5 (Stand 2026-09-22, von Claude; noch nie gegen einen echten FXServer
  getestet).** `AUTH_PROTOCOL_VERSION` ist 4→5. Ab v5 sind der `/auth`-Handshake und jeder
  WebSocket-Frame danach zusätzlich TLS-unabhängig verschlüsselt/authentifiziert
  (`Panel/apps/ingress-api/src/control-plane-crypto.ts`, gespiegelt in `ingress.js`). Grund: das
  realistische Bedrohungsmodell hier ist kein Man-in-the-middle auf der Leitung (das deckt TLS
  bereits ab), sondern ein Angreifer, der die FXServer-Box selbst schon kontrolliert (gecrackte/
  gemietete Box, HTTPS-Intercepting-Proxy) und sich dort eine eigene, vom OS als vertrauenswürdig
  akzeptierte Root-CA installiert — TLS gibt so einem Angreifer nichts entgegenzusetzen, er
  mintet sich einfach ein gültiges Zertifikat für `ingress.wailsac.eu` lokal. Das ändert an der
  bestehenden v3-Architektur (kein dauerhaftes Secret, kein License-Key, IP-Pinning als
  Trust-Boundary, Session-Token weiterhin single-use per `GETDEL`) nichts — diese Schicht kommt
  zusätzlich obendrauf, nicht anstelle davon.
  - **Ablauf.** `POST /auth/challenge`: Client erzeugt ein flüchtiges X25519-Schlüsselpaar und
    schickt seinen Public Key + eine `requestId` (32 Hex-Zeichen). `ingress-api` erzeugt ebenfalls
    ein flüchtiges X25519-Paar, berechnet das ECDH-Shared-Secret und signiert seine Exchange-
    Antwort mit einem **separaten** Ed25519-Schlüssel (`CONTROL_PLANE_SIGNING_PRIVATE_KEY`,
    bewusst nicht derselbe wie `UPDATE_SIGNING_PRIVATE_KEY` fürs signierte Bundle — der stärker
    exponierte `ingress-api`-Prozess braucht den Release-Signing-Key nie zu kennen). Der Client
    verifiziert diese Signatur gegen ein fest im ausgelieferten `ingress.js` verdrahtetes
    `CONTROL_PLANE_SIGNING_PUBLIC_KEY`, **bevor** er dem Exchange überhaupt vertraut — das ist der
    Schritt, der die Root-CA-MITM-Lücke schließt: selbst mit vollständig kompromittiertem TLS kann
    der Angreifer keine gültige Ed25519-Signatur fälschen, ohne den Private Key zu besitzen. Beide
    Seiten leiten aus demselben ECDH-Master-Secret per HKDF-SHA256 getrennte Richtungsschlüssel ab:
    je ein Schlüsselpaar für den einen HTTP-`/auth`-Request/Response-Roundtrip
    (`http:request`/`http:response`) und für die laufende WS-Session in beide Richtungen
    (`ws:c2s`/`ws:s2c`, inkl. eigener Nonce-Präfixe).
  - **`/auth` selbst.** Der eigentliche Auth-Body (`version`, `protocolVersion`,
    `policySchemaVersion`, `bootId`, optional `serverName`) wird client-seitig AES-256-GCM-
    verschlüsselt und als Envelope `{version, exchangeId, nonce, ciphertext}` gepostet;
    `handleEncryptedAuth` öffnet ihn serverseitig. Der reale HTTP-Status und Body jeder Antwort —
    Erfolg UND jeder Fehler (`rate_limited`, `no_license_for_ip`, `policy_schema_upgrade_required`,
    ...) — reist INNERHALB desselben verschlüsselten Envelopes; die äußere HTTP-Antwort ist immer
    200, ein passiver Beobachter sieht am Auth-Ausgang nichts. Bewusste Design-Entscheidung
    innerhalb dieser Session (selbst gefundener Fehler, korrigiert): der Status steht im
    verschlüsselten Body, nicht in der AAD — eine AAD ist per Definition ungeschützt lesbar, ein
    Status dort hätte einem Beobachter erlaubt, Erfolg/Fehlerarten allein an der AAD-Struktur zu
    unterscheiden, ohne je zu entschlüsseln.
  - **WS-Frames danach.** Jeder Frame in beide Richtungen läuft durch `controlPlaneSealFrame`/
    `controlPlaneOpenFrame` (Client) bzw. das `ws.ts`-Gegenstück: ein Format-Versionsbyte plus
    rohes AES-256-GCM-Ciphertext+Tag, **binär**, bewusst nicht Base64-in-JSON (der 4/3-Overhead
    hätte die größte Nachricht auf diesem Kanal — das signierte Update-Bundle, s.u. der
    Vier-Zahlen-Vertrag zur Bundle-Größe — an die bestehende Empfangsgrenze gedrückt). Die
    Sequenznummer wird nie übertragen — beide Seiten zählen unabhängig mit, ein Angreifer hat also
    nichts auf der Leitung, worüber er sich auf einen noch gültigen Frame zurückdesynchronisieren
    könnte; ein falscher Zähler auf einer Seite lässt die Entschlüsselung schlicht fehlschlagen.
  - **Downgrade-Schutz.** Ein Klartext-Request, der `protocolVersion === AUTH_PROTOCOL_VERSION`
    (5) behauptet, aber außerhalb des verschlüsselten Envelopes ankommt, gilt als aktiver
    Downgrade-Versuch: `control_plane_required` (400), NICHT der normale 426
    `protocol_upgrade_required`-Pfad, und liefert nie Session-/Policy-Daten. Erst dieser Guard
    macht die Schicht für die aktuelle Protokollversion verpflichtend statt optional für einen
    Build, der den Key-Exchange schlicht überspringt. `protocolError()` allein (ein reiner
    Zahlenvergleich) kann das nicht ausdrücken — genau der Grund, warum der Guard als eigene
    `if`-Verzweigung vor `protocolError()` sitzt statt darin.
  - **Der v3-Legacy-Update-Pfad bleibt unverändert.** `LEGACY_UPDATE_PROTOCOL_VERSION = 3` und der
    strikte `{version, serverName?}`-Body sind von dieser Schicht unberührt — eine echt alte
    (Vor-Crypto-)Resource heilt weiterhin exakt wie oben beschrieben über den Klartextpfad,
    bekommt `protocol_upgrade_required`, lädt das neue signierte Bundle und meldet sich danach mit
    v5. `ingress.js` synthetisiert für diesen Pfad `protocolVersion: AUTH_PROTOCOL_VERSION` in das
    `result`, das an `server.lua` geht, damit dessen Hard-Check unten auch für eine frische
    `update_only`-Session durchläuft.
  - **Kein-Config-Server-Fangnetz, gefunden in dieser Session.** `server.lua`s `connect()`
    validiert hart `result.protocolVersion ~= 5` (vorher `~= 4`) — dieser Literal muss synchron
    mit `AUTH_PROTOCOL_VERSION` in `auth-protocol.ts` UND `ingress.js` bleiben. Ein Auseinanderlaufen
    lässt JEDE Authentifizierung mit `malformed_authenticated_configuration` scheitern und
    `resyncAfterControlPlaneFault` auslösen — dieselbe Fehlerklasse wie die additive-Settings-Key-
    Geschichte im Bypass-Abschnitt weiter unten, nur an einer Protokoll-**Zahl** statt einem
    Settings-Key. Beim nächsten Versionsbump alle drei Stellen grep-prüfen, nicht nur zwei.
  - **Getestet:** Node-Interop-Test `scripts/test-control-plane-crypto.mjs` (simuliert die
    Serverseite in reinem Node-Crypto gegen das echte, per sandboxed `new Function` geladene
    `ingress.js` — Happy Path, falscher Signaturschlüssel, manipuliertes Feld, WS-Sequenz-Replay,
    Bit-Flip) sowie die ingress-api-Vitest-Suite (222 Tests, gemockte Redis/DB) und
    `tsc --noEmit`. **Nie gegen einen echten FXServer gelaufen.** Vor jedem Kundeneinsatz zwingend:
    (1) echter FXServer-Livetest des vollständigen `/auth/challenge` → `/auth` → WS-Handshakes,
    (2) ein echtes `CONTROL_PLANE_SIGNING_PRIVATE_KEY`/`_PUBLIC_KEY`-Paar erzeugen und ausrollen —
    das aktuell im Code/`.env.production.example` hinterlegte Paar ist ein in dieser Session
    generierter Entwicklungs-Platzhalter, ausdrücklich nicht für Produktivbetrieb, (3) danach
    Luraph/js-confuser wie üblich anwenden und die Handshake-Logik am obfuskierten Build erneut
    sanity-prüfen (der Interop-Test selbst läuft nur gegen den unobfuskierten Quellstand).
- **Admin-Update-Ausnahme:**
    Eine absichtlich ältere oder unveröffentlichte lokale Resource erhält nur dann trotzdem eine
    volle Ingress-Session, wenn ihre Lizenz einem in der Datenbank als Admin markierten
    Wails-Account gehört. Diese Ausnahme wird ausschließlich serverseitig in `routes/auth.ts`
    entschieden und entspricht dem bestehenden `ADMIN_EXEMPTED`-Integritätsurteil; sie ist weder
    per Resource, Auth-Payload, Convar noch `server.cfg` anforderbar. Kundenlizenzen bleiben bei
    einer veralteten Version strikt `update_only`. Mit aktiviertem Auto-Update aktualisiert sich
    auch eine Admin-Lizenz weiterhin normal, weil `getUpdate` im vollen Sitzungsmodus verfügbar
    bleibt.
  - **JS-Export-Ergebnisse laufen über Events, nicht über Promise-Rückgabewerte.** FXServers
    Lua↔JS-Bridge verliert async Promise-Ergebnisse aus Exports zuverlässig, sobald sie über
    mehrere Ticks hinweg settlen (bestätigt: nicht nur Rejections, auch erfolgreich resolvte
    Promises). Deshalb gibt `stuff/server/ingress.js` aus Exports keinen Promise zurück, der von
    Lua ge-awaited wird, sondern schickt das Ergebnis per
    `TriggerEvent('wails:internal:result', requestId, json)` zurück. `stuff/server/main.lua`s
    `callIngress()` erzeugt pro Call eine `requestId` + ein eigenes `promise.new()`, wartet per
    `Citizen.Await()` auf dieses EIGENE Promise (nicht das des Exports), mit Timeout-Fallback
    (`{ok=false, error='timeout'}`). Neue Exports/Handler müssen dieses Muster weiterführen
    (requestId-Parameter + `deliver()` in JS, `callIngress()` in Lua), nicht zum "Promise
    zurückgeben"-Muster zurückfallen.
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

  Sichtbare Multistream-Karten bleiben bis zum ersten decodierten Videoframe im Ladezustand;
  ein SDP-Track oder eine verbundene PeerConnection allein beendet den zwölfsekündigen
  Verbindungsversuch nicht. Versteckte Heartbeat-Probes behalten ihren Transport-only-Vertrag.
  Der letzte NUI-Viewer plant eine serialisierte Idle-Freigabe mit erneuter Prüfung der aktiven
  und anlaufenden Streams, statt die Capture-Quelle unnötig auf 720p umzubauen.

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

**Multistream-Live-Aktionen:** Ban, Kick und private Spielernachricht laufen aus der Stream-Karte
über den bestätigten `license:{id}:downstream`-Pfad. Alle drei binden die vollständige Live-
Identität `(serverId, playerLicense, connectionEpoch, resourceBootId)` erneut an den aktuellen
Spieler, bevor `server.lua` handelt; eine alte Browserkarte kann nach Wiederverwendung derselben
numerischen FiveM-ID kein neues Ziel treffen. `player:message` liefert höchstens 300 Zeichen über
die verschlüsselte, spielergebundene S2C-Control-Session an genau diesen Client. `client.lua`
validiert Absender und Text erneut und reicht beides ausschließlich an die lokale NUI weiter;
`web/ui.js` zeigt die Figma-basierte Wails-Nachrichtenkarte drei Sekunden lang an, ohne zusätzliche
Anführungszeichen um den Nachrichtentext. Es gibt weder
`chat:addMessage` noch einen `-1`-/Server-Broadcast.

**Ban-/Kick-Notify für ACE-Admins:** Jeder durch `reportAndBanPlayer` tatsächlich vollzogene Ban,
jeder Kick-only-Fallback dieses Pfads und der verbindungsgebundene Panel-Kick erzeugen eine lokale
NUI-Karte für alle aktuell verbundenen Spieler, die im aktiven Policy-Snapshot von
mindestens einer Detection ausgenommen sind (siehe Bypass-Gruppen unten). Dashboard-Rollen spielen dabei keine Rolle. Die Empfängerliste wird nur im
FXServer gebildet; die Karte reist pro Empfänger als `ban_notify` über dessen verschlüsselte
Server→Client-Control-Session und wird lokal als `wails_ban_notify` gerendert. Technische Drops wie
Bootstrap-/Heartbeat-Fehler erzeugen bewusst keine Moderationskarte. Die UI sitzt unten rechts,
fährt seitlich ein, bleibt drei Sekunden sichtbar und nutzt eine auf acht Einträge begrenzte Queue.

**Ban-Hologramm (Stand 2026-09-22, von Claude; kein Detection-Feature, rein kosmetischer
Ban-Pipeline-Side-Effect, deshalb ohne Doppelbestätigung nach Regel Nr. 2 umgesetzt; nie auf einem
FXServer gelaufen).** Adaptiert aus dem visuell abgenommenen Prototyp in
`test/test_detections/[Not_Testet]/ban_hologram/`: schwebendes Wails-Logo + roter Text
`[WAILS-AC]`/„This Player was banned by our anticheat system" über einem eingesunkenen
Clown-Hologramm (`s_m_y_clown_01`, invincible/frozen/collision aus) mit zwei rotierenden Scan-Ringen,
10s sichtbar, letzte 1,8s faden gemeinsam aus. Anders als `ban_notify` oben geht das an **alle**
verbundenen Spieler in Reichweite, nicht nur an Bypass-Holder.
- **Trigger/Position:** `reportAndBanPlayer` liest direkt nach `placePlayerInSoloSession(...)` per
  `Wails.GetTrustedPlayerState(src)` die server-autoritative OneSync-Position im Isolations-Moment
  (nicht client-reported) und ruft pcall-gewrappt `WailsSessionSecurityPrivate.broadcastBanHologram
  (src, position)` auf — vollständig fire-and-forget, kann Timing/Evidence/Ban-Entscheidung nicht
  beeinflussen.
- **Broadcast:** `broadcastBanHologram` iteriert `GetPlayers()`, verwirft den gebannten Spieler
  selbst, liest für jeden anderen ebenfalls dessen `Wails.GetTrustedPlayerState(...)`-Position und
  sendet bei ≤60m Abstand (Quadratvergleich, kein `sqrt`) per bestehendem `sendSecureControl(...,
  'ban_hologram', {x,y,z})` — neuer Message-Kind-Name über den vorhandenen verschlüsselten
  Dynamic-Carrier, kein neues statisches Event, kein Rate-Bucket (gleiches Muster wie
  `notifyGameplayBypassHolders`, seltenes reines Server-Push).
- **Client:** `secureControlHandlers.ban_hologram` (NUI-Callback-Kontext) validiert nur NaN/Inf auf
  x/y/z (dieselbe Regel wie `readTrustedPlayerState` serverseitig) und schreibt ausschließlich
  `H.pendingPosition` — **keine** Native-Aufrufe. Grund: der NUI-Callback läuft in einer eigenen
  Event-Handler-Coroutine, nicht in einem der über `threadRuntime.create` registrierten
  Wails-Threads; `protectNative`s `native-exec-unisolated`-Check hätte jeden direkten
  `CreatePed`/`DeleteEntity`-Aufruf von dort aus abgelehnt. Der einzige `threadRuntime.create`-Thread
  des Features liest `H.pendingPosition` auf seinem nächsten Tick, löscht den alten Clown, setzt
  `H.active` und spawnt den neuen — alles innerhalb derselben registrierten Coroutine, dadurch
  race-frei (ein während des Model-Ladens eintreffendes zweites `ban_hologram` überschreibt
  `H.pendingPosition` einfach erneut, der Thread verarbeitet es beim übernächsten Tick).
- **Native-Exec-Guard beachtet:** `CreateRuntimeTxd`, `CreatePed`, `SetEntityInvincible`,
  `SetEntityCollision`, `FreezeEntityPosition`, `SetEntityAlpha` und `DeleteEntity` stehen bereits in
  `PROTECTED_EXEC_NATIVES` — jeder Aufruf ist ein **literaler** `privatePinnedNative('Name')(...)`
  auf einer eigenen Zeile (nie `native()`s generischer Pcall-Wrapper, dessen zusätzlicher C-Frame den
  Stack-Source-Gate scheitern ließe, und der dateiinhaltbasierte Call-Site-Check in
  `isCallSiteValid`/`doesLineContainString` braucht den Namen als Klartext exakt auf der aufrufenden
  Zeile — ein generischer `H.guarded(name, ...)`-Helfer wäre daran gescheitert, deshalb bewusst nicht
  gebaut). Alle neuen Natives (auch die reinen Render-Aufrufe wie `DrawMarker`/`DrawSprite`/
  `World3dToScreen2d`/Text-Natives) stehen zusätzlich in `PROTECTED_DYNAMIC_FUNCTION_NAMES` (reine
  Array-Erweiterung, kostet keinen der knappen Top-Level-Locals).
- **200-Locals-Falle real getroffen, nicht nur zitiert:** Der erste Entwurf (6 State- + 7
  Funktions-Locals, alle in einem `do...end` block-gescoped) ließ einen echten fengari-Compile mit
  `too many local variables (limit is 200) in main function` fehlschlagen — die Datei steht schon
  vor dieser Änderung an der Grenze, ein `do...end` reicht allein nicht, wenn der umgebende Stand
  bereits knapp ist. Fix nach AGENTS.md's eigenem Rezept: alles (Konstanten, mutable State, jeder
  Helfer als `function H.name(...)`) auf EIN Feld-Table `H` hinter GENAU EINEM block-gescopten
  Local. `Trusted.math.pi` fehlte zusätzlich im `Trusted`-Capture-Block und musste dort ergänzt
  werden (von `scripts/test-wails-security.mjs` erzwungen: jede `Trusted.math.X`-Referenz im Chunk
  muss einen Boot-Capture haben).
- **Logo-Asset:** `Logos/wails_logo_transparent_weie_schrift.png` 1:1 nach `Wails/web/logo.png`
  kopiert (liegt bewusst neben `ui.html`/`ui.js`, nicht in `stuff/client/`), als `files`-Eintrag in
  `fxmanifest.lua` — reines Bild-Asset, nicht von Luraph angefasst. **Nicht** in `UPDATE_REQUIRED_FILES`/den signierten
  Update-Bundle-Vertrag (`server.lua`) aufgenommen — bewusst außerhalb des mit dem User
  abgestimmten Scopes gelassen. Folge: ein frischer Install/manuelles Redeploy bekommt die Datei,
  eine bereits laufende Installation über den Boot-Self-Update-Pfad (`getUpdate`) **nicht** — dafür
  müssten `UPDATE_REQUIRED_FILES` in `server.lua`, die Panel-seitige Bundle-Validierung
  (`publishRelease`) und der Integritätsbericht synchron erweitert werden, das ist eine eigene,
  hier nicht getroffene Entscheidung.
- **Verifiziert:** `npm run test:security` (voller Lauf, alle Teilskripte grün) plus ein
  eigenständiger fengari-`luaL_loadstring`-Compile beider Chunks. **Nicht verifiziert:** alles, was
  nur ein echter FXServer zeigen kann — ob das Logo-Sprite/die Textur tatsächlich rendert, ob die
  Clown-Ped-Sink-Optik wie im Prototyp aussieht, das 60m-Distanzgefühl in der Praxis, und ob der
  Native-Exec-Guard sich unter echtem Luraph-Obfuskat identisch verhält wie im unobfuskierten
  Quellstand (Regel Nr. 3 — nur statisch/fengari geprüft, kein Livetest).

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
geschlossen** (siehe oben).

**Native-Invoker (`Wails.Native`).** Der erste Block in `Wails/stuff/client/client.lua` (muss
innerhalb des fusionierten Chunks zwingend zuerst laufen) snapshottet alle aufzählbaren globalen
Funktionen/Tabellen in `_G` in `Wails.Native`, eingefroren gegen Überschreiben. Für eine Allowlist
bekannter statischer Stdlib-Tabellen (`string`/`table`/`math`/`os`/`debug`/`json`/`utf8`/
`coroutine`) wird zusätzlich der Inhalt eingefroren (schützt auch gegen In-Place-Manipulation wie
`string.format = ...`). FiveMs dynamische Proxy-Globals (`Entity`/`Player`/`GlobalState`/
`LocalPlayer`) bekommen bewusst nur eine reine Referenz, kein Deep-Freeze (würde ihr
Live-Verhalten kaputt machen). GTA-Game-Natives werden dynamisch über `_G.__index` aufgelöst und
deshalb einzeln per Name zusätzlich gesichert. Der `Native`-Slot selbst ist gegen komplettes
Ersetzen geschützt; der Rest der `Wails`-Tabelle bleibt normal mutable (z.B. wird
`Wails.DetectionConfig` legitim zweimal gesetzt: Platzhalter beim Laden, echte Config bei
`wails:init`). Das schützt gegen Manipulation **innerhalb derselben Lua-Ressourcenumgebung**,
ausdrücklich **nicht** gegen Engine-Ebene-Native-Hooking unterhalb der Lua-VM – dafür gibt es
keine Lua-seitige Lösung, der Gegenzug ist server-autoritative Prüfung (siehe unten). Konsumierender
Code muss durchgängig `Wails.Native.*`/die private `secureSend(...)` nutzen statt bare Globals –
ein Invoker allein schützt nichts, wenn der eigene Code ihn nicht benutzt.

Ein Bootstrap-Selbstcheck ganz am Anfang des Invoker-Blocks prüft, ob
`setmetatable`/`pairs`/`next`/`rawget`/`rawset`/`type`/`tostring`/`ipairs`/`pcall` überhaupt noch
echte Funktionen sind, *bevor* der Snapshot-Loop sie benutzt. Schlägt das fehl, feuert
`TriggerServerEvent('wails:bootstrapCompromised', primitiveName)` (bare Global, da der Snapshot an
dieser Stelle noch nicht existiert). Der Server-Handler weist die Verbindung ohne Session-Token
ab und verlangt einen Reconnect; dieses vor der Authentifizierung gesendete Signal erzeugt keinen
dauerhaften Ban. Die Herkunftsprüfung umfasst auch `Citizen.CreateThreadNow`, den unmittelbaren
Scheduler-Einstieg für Events und Funktionsreferenzen: Ein vor dem Bootstrap eingesetzter
Lua-Forwarder darf nicht als ursprüngliche Runtime-Funktion übernommen werden. Bleibt eine
strukturelle Grenze: läuft die Injection vor unserem Code und verfälscht auch die Introspektion,
kann sich selbst der Invoker nicht mehr korrekt aufbauen.

Die öffentlichen NUI-Registrierungen `RegisterNUICallback` und `RegisterNuiCallback` sind beide
deny-only und aus der `Wails.Native`-Ansicht ausgeschlossen; interne Registrierungen nutzen den
privaten Event-/NUI-Pfad. Der Native-Execution-Stack erfasst weiterhin bis zu 25 Frames frisch,
fordert deren aktive Codezeilen aber nur für den tatsächlich geprüften dritten Frame an.
Der Quellcode-Zeilencache sucht direkt nach Zeilenumbrüchen. Beide Optimierungen betreffen den
Quellcode-Prüfpfad des Entwicklungsbuilds; der Coroutine-Schutz bleibt in beiden Build-Modi aktiv.
`scripts/test-native-execution.mjs` prüft diese Grenzen und bietet mit `--bench <Commit>` einen
lokalen Quellstandvergleich; das ersetzt keine FXServer-/Luraph-Messung.

**Server-autoritative Trusted-State (`Wails.GetTrustedPlayerState`).** Die meisten echten Cheats
(Teleport/SpeedHack/Invincibility/InfiniteAmmo) ändern den *echten* Spielzustand über legitime
Native-Calls, und dieser wird über OneSync repliziert – ein client-seitiger Native-Hook kann nur
belügen, was der eigene Client über sich selbst abfragt, nicht was tatsächlich übers Netzwerk an
den Server repliziert wird. `stuff/server/server.lua`s `readTrustedPlayerState()` liest Position/
Health/Armor/Heading/Ping/Status/Speed/Weapon/Ammo/Vehicle ausschließlich über OneSync (für ein
Mod-Menü unerreichbar, da anderer Prozess) und trifft dabei bewusst kein Cheat-Urteil – nur die
vertrauenswürdige Lesefunktion, exportiert für künftige serverseitige Checks. Getrennt davon:
`readPlayerState()` für reine Panel-Anzeige darf fehlende OneSync-Werte durch begrenzte
client-gemeldete Display-Telemetrie ergänzen – dieser Fallback fließt NIE in
`Wails.GetTrustedPlayerState` und darf nie für Detections/Bans verwendet werden. Einzige Ausnahme
(2026-09-21): der Held-Weapon-Abgleich (`observeHeldWeaponClaim`/`judgeHeldWeaponMismatch`, siehe
„Held-Weapon-Abgleich“ im Waffen-Abschnitt) liest `live_state.weapon`; zählen kann nur der
Widerspruch des Claims durch die eigenen Server-Reads, der Claim selbst nie. Rein
lokaler, nie replizierter Zustand (z.B. `GetGameplayCamRot`) hat strukturell keinen
server-autoritativen Gegencheck.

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
  `server.lua` ist die einzige Quelle der Werte und umfasst inzwischen zwölf Klassen (u.a.
  `detection` 12/10s, `webrtc` 32/10s, `nativewatch` 60/10s, `livestate` 12/10s, `heartbeat`
  15/10s, `evidence` 264/10s, `init` 2/10s, `nativeinvariant` 12/60s, `installedweapon` 48/10s —
  nur für `GiveWeaponToPed`/`GiveDelayedWeaponToPed`, damit andere Beobachtungen eine Attribution
  nicht verdrängen) – beim Hinzufügen eines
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
- **Ban-Evidence: 3s Vorlauf + 2s Nachlauf, Video; Screenshot serverseitig aus Frame 1.**
  `web/ui.js` hält den Video-Ringbuffer in 500ms-Slices, friert bei der serverseitigen
  Capture-Anforderung die letzten 3 Sekunden ein und ergänzt 2 Sekunden Post-Roll. Läuft in
  2KB-Chunks über den verschlüsselten `evidence_upload`-Pfad (bewusst klein gehalten wegen des
  ~40%-Overheads der AES-256-GCM+Base64-Envelope-Verpackung, in die auch Evidence-Chunks laufen).
  Ingress schreibt `clip.webm`, hasht ihn und das Ban-Detail zeigt den daraus abgeleiteten
  Screenshot an. Kein separates Client-Screenshot mehr (kostete eine komplette zusätzliche
  Upload-Runde vor dem eigentlichen Ban+Kick): `extractFirstFrameScreenshot()` zieht per
  `ffmpeg -i clip.webm -frames:v 1 -q:v 80 screenshot.webp` den ersten Frame serverseitig,
  unawaited im Hintergrund, damit ein fehlender/fehlgeschlagener ffmpeg-Lauf nie den Ban verzögert
  (`manifest.json` startet mit `screenshotAvailable:false`, wird nachträglich auf `true` gesetzt).
  `evidenceHash` hasht nur noch das Video. `Dockerfile` installiert `ffmpeg` per `apk add`.
  Nachrichten pro Socket laufen in `ws.ts` strikt sequenziell durch eine Promise-Queue
  (`messageQueue`) – Node's EventEmitter wartet sonst nicht darauf, dass ein vorheriger
  async-Listener fertig ist, bevor der nächste losläuft, wodurch `evidenceChunk` (synchroner
  Map-Lookup) gegen `evidenceStart`s Filesystem-I/O gewinnen und mit `invalid_capture_state`
  fälschlich abgelehnt werden könnte. Der Video-Recorder rotiert ganze `MediaRecorder`-Instanzen
  alle `EVIDENCE_BUFFER_MS` statt aus rohen Chunks zu slicen (`rotateEvidenceSegment()`/
  `evidenceSegmentChunks`, Rotation pausiert während eines laufenden Captures) – ein
  Sliding-Window aus rohen Chunks verliert sonst entweder den WebM/EBML-Header (steckt nur im
  allerersten `dataavailable`-Blob einer Instanz) oder die VP8-Referenzframes zwischen Pre-/
  Post-Roll-Chunks aus unterschiedlichen Segmenten. Trade-off: Vorlauf ist dadurch 0–3s
  (Schnitt ~1,5s) statt garantiert exakt 3s.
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
- **Evidence-Ablage ist umschaltbar (`EVIDENCE_BACKEND`, Stand 2026-08-26).** `local` (Default, CI
  und Dev) verhält sich unverändert: Captures liegen auf der ingress-Platte. `drive` schreibt
  denselben lokalen Pfad, übergibt die fertige Capture danach im Hintergrund an Google Drive
  (`apps/ingress-api/src/evidence-store/`) und löscht die lokale Kopie erst nach bestätigtem
  Upload. Das lokale Capture-Verzeichnis IST dabei die Warteschlange — kein zweiter Queue-Store,
  Neustart-Recovery per Verzeichnis-Scan, Backlog begrenzt durch `EVIDENCE_PENDING_MAX_BYTES`.
  `Ban.evidenceUrl` bleibt in beiden Fällen die Panel-URL hinter dem authentifizierten Proxy; ein
  Speicherort taucht nie in Browser, Discord-Embeds oder Logs auf. Drive-Auth ist ein Refresh-Token
  eines echten Kontos mit Scope `drive.file` (Service-Accounts haben seit Juni 2023 0 GB
  Drive-Quota und können außerhalb eines Workspace-Shared-Drive keine Dateien besitzen). Retention
  ist an den Ban gekoppelt, nicht an eine Frist; verwaiste Captures löscht ein stündlicher Sweep in
  `maintenance.ts`.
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
- **FiveMs `debug.getmetatable` IST `getmetatable` — gemessen, nicht angenommen (2026-09-04).**
  Am echten Client (`fivem_exec`, LuaGLM 5.4):

  ```
  _VERSION                            = LuaGLM 5.4
  debug.getmetatable == getmetatable  = true      -- die einfache Variante, respektiert __metatable
  debug.getmetatable(vergiftet)       = false     -- der Poison-Wert, nicht die Metatable
  debug.setmetatable(vergiftet, m)    = error "cannot change a protected metatable"
  getmetatable(obj) mit Sentinel-Table = liefert exakt das Sentinel zurück
  ```

  Fünfzehn Objekte tragen ein absichtlich vergiftetes `__metatable` — die Metatable von `_G`, die
  `Wails`-Tabelle, der `Native`-Proxy, Transport- und DetectionConfig-View und alle zehn
  tiefgefrorenen Stdlib-Proxies — und wurden über `debug.getmetatable(obj) == <private Referenz>`
  verifiziert. Auf FiveM schlägt dieser Vergleich also **immer** fehl, auf jedem sauberen Client,
  jeden Sweep. Jeder dieser Kontexte steht in `provenClientTamperContexts`: das war der gemeldete
  Fehlban (`global-environment-metatable:identity` — der erste der fünfzehn, den der Sweep erreicht
  und der einzige, der `identity` statt `repair-failed` meldet, weil er den Repair-Rückgabewert
  ignoriert; zwölf Findings tief beim zwölften Heartbeat). Gleiche Klasse wie der
  Luraph-`debug.getupvalue`-Massenfehlban in Falle Nr. 3: eine Introspektions-Primitive, die sich
  anders verhält als angenommen.

  Zwei Konsequenzen, beide gemessen:
  1. **Der Identity-Check bewachte etwas, das die Runtime ohnehin verbietet.** Weder `setmetatable`
     noch `debug.setmetatable` können eine geschützte Metatable tauschen — der `__metatable`-Poison
     selbst ist hier der Schutz. Der Check wird deshalb ersatzlos übersprungen, wenn ein
     Boot-Probe auf einer Wegwerf-Tabelle (`Trusted.metatableIntrospectionTrusted`) feststellt, dass
     die Runtime die Frage nicht beantworten kann. Kein Sentinel-Umbau: er würde nichts abwehren.
     In diesem Fall entfällt auch der unbrauchbare `pcall(debug.getmetatable)` selbst; die
     Feldprüfungen über die privaten Metatable-Referenzen laufen unverändert weiter.
  2. **Der Feld-Walk lief auf FiveM noch nie.** Ein Identity-Mismatch kehrte früh zurück und nahm
     die `extra:`/`field:`-Läufe mit — also genau die Prüfungen, die ein ersetztes `__index`
     erkennen und reparieren, die über die private Referenz laufen und die `__metatable` nie
     berührt hat. Am echten Client verifiziert: Angriff wird erkannt, repariert, Wirkung
     wiederhergestellt. Der Mismatch-Zweig greift jetzt nur noch bei **beantworteter** Frage, sonst
     fällt die Funktion in den Feld-Walk durch.

  Ein fehlgeschlagener **Lesevorgang** (`not mtOk`) ist zusätzlich vom **beobachteten Tausch**
  getrennt — beide liefen vorher in dasselbe `identity`-Finding, eine nicht verfügbare Primitive
  beschuldigte den Spieler also, seine Runtime umgeschrieben zu haben. In einer transparenten
  Runtime wird ein echter Tausch unverändert sofort gemeldet und gebannt; liefert FiveM je ein
  echtes `debug.getmetatable`, schaltet der Probe von selbst zurück, ohne Codeänderung. Die
  Beziehung ist in `test-wails-security.mjs` als Verhaltensvektor gepinnt (echte Lua-VM,
  ausgelieferte Quelle, beide Runtime-Arten, inkl. „blinde Runtime + echtes `__index`-Tampering →
  Fund"), nicht als Textsuche.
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
  **Folge für die Versionsverwaltung im Panel (2026-09-20):** Ein Server zieht per `getUpdate` nur
  eine strikt neuere Version, und ein Server auf einer nicht-aktuellen Version ist per
  `UPDATE_REQUIRED` hart gesperrt. „Rollback“ (`POST /admin/versions/:version/rollback`) ist deshalb
  ein **Roll-forward**: die Dateien der Zielversion werden unter der nächsten Patch-Nummer über der
  höchsten je veröffentlichten Version neu signiert und veröffentlicht, nichts wird (de)aktiviert —
  ein älteres Release zu reaktivieren ließe jeden Server, der die neuere Version schon hat, ohne
  angebotenes Update im Lock stehen. Eine veröffentlichte Version ist nicht löschbar: ein Server,
  der sie noch fährt, würde ohne ihre Zeile als „unknown version“ gemeldet und seine Lizenz gesperrt.
  Hotfix (`POST /admin/versions/hotfix/files`) und Roll-forward teilen `publishNextPatch`; die
  Hotfix-Route muss vor `/admin/versions/:version/files` registriert bleiben, sonst wird `hotfix`
  als Versionsnummer gelesen (404). Abgesichert durch
  `Panel/apps/server/src/routes/admin-versions.test.ts`.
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
- **Ein lokaler Ban ist keine Verbindungsstörung.** `queueOfflineBan` setzt bei **jedem** Ban
  `OFFLINE_STATE.active` (Admission zu, bis Snapshot + Queue-Flush durch sind) — das ist Absicht und
  bleibt so. Was daraus keine Störung machen darf: (1) `cacheBannedIdentifier` zählt auf
  `banCacheAdditiveRevision`, **nicht** auf die Supersession-Guard `banCacheMutationRevision` —
  additive lokale Bans trägt bereits `mergeReconciliationOverlay` über jeden Snapshot, und sie als
  Konflikt zu werten ließ jeden Ban seinen eigenen laufenden Refresh entwerten. (2)
  `banRefreshAuthorityLost` trennt `fault` (Socket/Epoch/Auth verloren → Offline-Mode) von `stale`
  (nur ein neuerer Cache-Publish → stiller Retry). (3) `refreshBanListSafely(force)` hat einen
  Mindestabstand von 5s für alle wiederkehrenden Aufrufer; nur Boot-Load und Operator-Unban
  forcieren. Ohne (3) wird aus `OFFLINE_STATE.active` über den 250ms-Recovery-Backoff ein
  getBans+heartbeat-Burst, den das Panel mit `ws.close(1008, "message_work_rate_exceeded")`
  beantwortet — sichtbar als „License server connection lost" plus Reconnect bei jedem Ban.
  Passend dazu stehen die Panel-Budgets in `work-rate-limits.ts` auf `getBans` 16/min und
  `heartbeat` 10/min; sie müssen über dem Worst Case der Resource bleiben, sonst ist ein Ban
  wieder ein Verbindungsabbruch.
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

- `AntiFreeCam` hat einen Stift für `FreeCamWhitelist`: standardmäßig leer, maximal 512 exakte
  `resource:kameratyp`-Paare (ASCII, höchstens 128 Zeichen, ohne Wildcards, Vergleich ohne
  Groß-/Kleinschreibung). Die aktualisierte Lua-/JS-Instrumentierung ordnet die Rückgabewerte
  der vier Kamera-Konstruktoren ihrer aufrufenden Resource und ihrem Typ/Hash zu. Nur der aktuell
  rendernde, noch existierende Handle einer laufenden integrierten Resource darf bei einem
  passenden Policy-Eintrag alle Freecam-Zweige ausnehmen. Zerstören/Resource-Stop entfernt die
  Zuordnung; Wechsel der Kamera oder Entfernen des Eintrags beendet die Ausnahme. Es entsteht
  kein allgemeiner Camera-Grant und keine Ausnahme für andere Detections oder Selbstschutz.
  Dies ist eine ausdrückliche lokale Opt-in-Vertrauensausnahme, kein serverautoritativ bewiesener
  Kamera-Ursprung: Code innerhalb einer freigegebenen Resource kann die Zuordnung deklarieren.
  Deshalb nur eigene vertrauenswürdige Resources eintragen. Alte Installer bzw. nicht instrumentierte
  Kameras erhalten keine Ausnahme; nach dem Resource-Release die Integration aktualisieren.
- `WailsConnectionLogs` steht unter System settings und ist auch bei fehlendem gespeicherten
  Wert eingeschaltet. `false` versteckt ausschließlich den oberen NUI-Join-Hinweis über die
  kosmetische `session_gate`-Phase `hidden`; Admission, Schutz und echte Logs bleiben unverändert.
  Dieser Runtime-Schlüssel und `FreeCamWhitelist` werden erst ab authentifizierter Resource-Version
  `0.2.49` übertragen. Ältere Verbindungen bekommen die neuen Schlüssel nicht.
- `Teleport` hat neben dem Info-Symbol einen Stift für `TeleportDetectionThreshold`:
  1–5 serverbestätigte Treffer bis zum Ban, Standard 2 im bestehenden 8-Sekunden-Fenster.
  Der Wert wird mit den übrigen Einstellungen gespeichert und ab Resource `0.2.47` über den
  authentifizierten Policy-Snapshot angewandt. Ingress lässt ihn für ältere Verbindungen auf
  allen Snapshot-Pfaden weg; deren bisheriger Schwellwert bleibt erhalten. Die Distanzprüfung,
  Aktionsfreigaben, Bypässe und Schwellwerte anderer Detections sind davon unberührt.
- `AntiLuaMenu` und `AntiVehicleModifications` haben ebenfalls einen Stift. Ihre Optionen laufen
  im bestehenden `LegacyDetectionPolicy`-Snapshot erst ab Resource `0.2.48`; ältere Versionen
  erhalten beide Schlüssel nicht. `LuaMenuWhitelist` enthält maximal 512 exakte Textur-Namen
  (je 1–128 ASCII-Zeichen, ohne Wildcards, Vergleich ohne Groß-/Kleinschreibung), standardmäßig
  leer. Sie nimmt nur die Anti-Lua-Menü-Texturprüfung aus, nicht den Selbstschutz.
  `VehicleSpeedToleranceKmh` erlaubt 0–500 zusätzliche km/h über dem Modellmaximum; `-1` bzw.
  ein leeres Panel-Feld behält den bisherigen Faktor 1,5. Beschleunigungsgrenze, Fahrfilter,
  Boost-Behandlung und Installer-Freigaben bleiben erhalten. Speichern/Abbrechen/Reset nutzen
  den bestehenden Policy-Editor. Der Teleport-Select nutzt das rote Panel-Design; sein Pfeil
  zeigt geschlossen nach rechts und geöffnet nach unten.
- Es gibt keinen Legacy-Rollout-Master mehr. Jede Gameplay-/Cheat-Detection wird ausschließlich
  durch ihren eigenen Config-Schalter gesteuert; bestehende und übernommene NoClip-Pfade laufen
  additiv über denselben `NoClip`-Schalter.
- `AntiSoloSession` prüft `NetworkIsInTutorialSession` über den privaten Native-Verweis im
  `legacyMain`-Worker, frühestens alle fünf Sekunden. `true` und `1` melden denselben Eintritt;
  erst ein angenommener Report setzt den privaten Merker. Negative Messungen, Ped-/Policy-Wechsel
  und Workerfehler setzen ihn zurück. Der Panel-Schalter startet deaktiviert; die Migration
  deaktiviert auch zuvor eingeschaltete Platzhalter. Lua-/JS-Installer beobachten Start/Ende der
  Tutorial-Session. Dauerhafte Ausnahmen entstehen ausschließlich über serverseitiges
  `ObserveInstalledAction` für die installierte Resource; `NetworkEndTutorialSession` widerruft
  deren Zustand. Zeitlich begrenzte Freigaben verwenden die eigene Aktion `tutorial`, keine
  allgemeine Bewegungsfreigabe. Client-Beobachtungen erteilen keine Ausnahme.
- `AntiVehicleModifications` ersetzt die drei alten Speed-/Handling-Schalter. Der vorhandene
  `legacyMain`-Worker prüft den vom Owner gelieferten Geschwindigkeits-/Beschleunigungsvergleich
  im 950–1050ms-Takt, mit dessen Rocket-Boost-, Fahrzeugtyp-, Fahrer-, Kollisions- und Pitch-Filtern.
  Fahrzeugstatus, Bodenkontakt und Rocket-Boost akzeptieren positive Native-BOOLs auch als Zahl
  `1`; der gemeinsame `inVehicle`-Wert wird dafür in einen echten Lua-Boolean umgewandelt.
  Der Sample-Kontext bleibt privat; Ped-/Policy-Wechsel, ungültige Messungen und Workerfehler
  unterbrechen die Messbaseline. Persistente Installer-Freigaben bleiben serverautoritativ und
  fahrzeuggebunden; kurze Fahrzeug-Aktionsfenster bleiben erhalten. Client-Beobachtungen erzeugen
  dafür keine neue Ausnahme. Bei aktiviertem Native Watch protokolliert
  derselbe Messdurchlauf seine Native-Ergebnisse, Baseline und Report-Annahme als `vehicle-probe`
  über den vorhandenen Devlog-Pfad; ohne Native Watch gibt es keine Zusatzmessungen oder Logs.
  Die Diagnose verändert keine Detection-Entscheidung. Die neue Detection startet deaktiviert;
  alte Schalter und ihre expliziten Bypass-Einträge werden entfernt, nicht automatisch übernommen.
- Der Selbstschutz des Anticheats ist niemals Kunden-Policy: Bootstrap-/Native-/Upvalue-Tamper,
  Native-Execution-Guards, Heartbeat/Liveness, Transport/Auth/Replay-Schutz, Policy-/Artefakt-
  Integrität, Protection-Gate, Anti-Crack sowie Report-/Ban-Pipeline-Härtung laufen permanent,
  haben keinen Panel-/Config-Schalter und dürfen auch für Admins nicht deaktiviert werden.
  `AntiVanity` ist ebenfalls permanent aktiv und wird nicht einmal als erzwungenes `true` im
  Policy-Snapshot transportiert. Alte/gefälschte Config-Schlüssel für diese Schutzpfade werden
  beim Normalisieren verworfen.
- Die Gameplay-Detection-Ausnahme kommt aus `RuntimeLicenseSettings.BypassGroups` im
  authentifizierten Policy-Snapshot und wird pro Detection ausgewertet. Sie verhindert
  Client-Report-Bans, serverautoritative Gameplay-Detection-Bans und zugehörige
  `CancelEvent()`-Eingriffe, gilt aber ausdrücklich **nicht** für Heartbeat/Liveness, Anti-Tamper,
  Anti-Vanity, Anti-Bypass, Transport/Auth/Replay, Policy-/Artefakt-Integrität, Protection-Gate,
  manuelle Bans oder autorisierte Bans anderer Server-Resources. Lizenz-Owner, Plattform-Admins,
  Panel-Member und deren `ALL`-Dashboardrecht erhalten nie automatisch einen Runtime-Bypass.
  Zuweisung erfolgt im Panel unter „Bypass"; die frühere FXServer-ACE `Wails.Bypass` ist
  entfernt, weil sie nachweislich unzuverlässig war — Details im eigenen Abschnitt weiter unten.
  Der Ausschluss ist nicht nur strukturell: `hasGameplayBypass` führt eine Deny-Liste und lehnt
  diese Typen ab, bevor überhaupt eine Gruppe gelesen wird — `allDetections` bedeutet damit genau
  das, was das Label sagt.
- Listenabhängige Legacy-Toggles dürfen nicht mit leerer zugehöriger Liste als
  Policy gespeichert oder von der Resource akzeptiert werden. Disruptive Verhaltensoptionen
  (`DeleteVehicleOnDestroy`, `NoCarKill`, `CancelAllExplosions`, `CancelAllFires`) starten aus.
- Legitimes Teleportieren, Model-/Schutz-/Vehicle-/Entity-/Resource-/Weapon-Umschalten wird nicht
  durch clientseitige Ignore-Events freigegeben. Eine vertrauenswürdige Server-Resource kann vorher
  `exports.Wails:GrantPlayerAction(serverId, action, durationMs)` aufrufen. Dafür ist ausdrücklich
  `add_ace resource.<name> wails.integration.grace allow` nötig. Zulässige Aktionen sind
  `movement`, `appearance`, `protection`, `vehicle`, `entity`, `resource`, `weapon`, `camera`,
  `stamina`, `ui`, `voice`, `tutorial`; maximal 60s, ziel- und Connection-Epoch-gebunden. Es existiert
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
  zurückgebaut.
- **Abdeckung ist abgeleitet, nicht namentlich (Stand 2026-08-26).** Außer den oben genannten
  strukturellen Ausnahmen wird jede instrumentierte Resource konvertiert. Der Owner steuert
  Ausnahmen über `RuntimeLicenseSettings.ClientLoaderBlacklist` (Panel-Konfigurationsseite, gleiche
  Form wie `IgnoredScripts`). `es_extended` steht nicht mehr auf einer hartkodierten Liste.
  Stattdessen sammelt der Installer beim Manifest-Scan jede `@resource/...`-Referenz ein: wessen
  Dateien in fremde Resource-Kontexte geladen werden, wird nur **teilkonvertiert** — der Prefix bis
  einschließlich der letzten Datei, die per `exports(...)` einen Export registriert, bleibt im
  nativen Loader, der Rest wandert hinter den Clientloader. Grund: der konsumierende Shim läuft in
  den `shared_scripts` der fremden Resource, die FiveM vor jedem `client_script` derselben Datei
  ausführt — also auch vor unserem Bootstrap. Diese Resources erscheinen im Installer-Report als
  `partially_converted_shim_provider`. Die Regel deckt damit auch `ox_lib`, `oxmysql` und künftige
  Shim-Anbieter ab.
- **Zustellung ist eine geordnete Queue pro Spieler (Stand 2026-08-26).** Es gibt keine
  Größen-Abkürzung mehr (`wails_clientloader_threshold` und der Direktversand sind entfernt): jedes
  Payload läuft durch `state.transferQueue` in Request-Reihenfolge, und der Worker rückt erst weiter,
  wenn der Client den Ausführungs-ACK gemeldet hat — Chunk-ACKs allein beweisen nur Zustellung. Die
  Request-Reihenfolge ist FiveMs eigene Resource-Startreihenfolge und damit Abhängigkeitsreihenfolge;
  genau die zu erhalten ist der Grund, warum ein abhängiges Script nicht mehr vor seinem Framework-
  Core laufen kann. Ein abgelaufenes Delivery-Deadline setzt `deadlineExpired` und gibt die Queue
  frei, damit ein stummer Client den Worker nicht dauerhaft blockiert. Der kleine installierte Client-Bootstrap fragt ausschließlich den zentralen
  Broker in Wails ab; dieser liest und cached die manifest-deklarierten Lua-Dateien serverseitig.
  Payloads werden erst nach offenem Protection-Gate und gültiger Wails-Session geliefert.
  Chunk-Prüfsummen werden am privaten, unveränderlichen Datei-Snapshot geteilt und nur beim ersten
  Senden berechnet, nicht erneut pro Spieler oder Wiederholung. Resource-Start/-Stop verwerfen
  sie mit dem bestehenden Payload-Cache; Chunkgröße, ACK-Reihenfolge und Client-Prüfungen bleiben
  unverändert. Ein Resource-Neustart beendet nur die alte Delivery: Chunk-, Resend- und
  Ausführungs-ACK-Wartepfade prüfen ihre Identität erneut, sodass der gemeinsame Spieler-Worker
  die übrige Queue und die neue Generation weiter abarbeitet.
  Fehlt die Bereitschaft, der erste Request oder der Load-ACK 60s,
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
- **Client-Beobachtungen erzeugen weiterhin keinen Action-Grant — mit genau vier Ausnahmen, jede
  einzeln vom Owner freigegeben.** Nur eine serverseitige `ObserveInstalledAction`
  erzeugt einen Grant; der Client-Pfad (`wails:installedActionObservation`) bleibt Telemetrie und
  darf nach wie vor weder `grantPlayerAction`, `recordInstalledPersistentState` noch
  `recordInstalledEntityIntent` aufrufen. Für die Kategorie `movement` hinterlegt er zusätzlich
  einen **Client-Movement-Witness**: einmalig verbrauchbar, 5s TTL, maximal 4 pro 60s pro Spieler,
  an Connection-Epoch und lebenden Installer-Marker gebunden. Verbrauchen darf ihn ausschließlich
  die serverseitige OneSync-**Teleport**-Lane; SpeedHack und NoClip behalten den Server-Grant als
  einzige Autorität, und ein verbrauchter Witness löscht keinen bereits gesetzten Strike (Zwei-Hop
  bleibt erkennbar). Grund: client-seitige Framework-Teleports (Spawn, Job-Marker, Interior) haben
  serverseitig keinen beobachtbaren Native-Call und erzeugten deshalb reihenweise Fehlbans.
  Bewusst akzeptierter Restwert: wer Code in einer instrumentierten Resource ausführt, kann einen
  Witness fälschen und damit **niedrigfrequent** teleportieren; dieselbe Bewegung läuft weiterhin
  durch die unveränderten SpeedHack-/NoClip-Lanes. Das lockert bewusst einen Teil des am 2026-08-14
  geschlossenen Client-Observation-Bypasses — nicht ohne Rückfrage weiter aufweichen (Budget
  erhöhen, TTL verlängern, weitere Kategorien oder Lanes anschließen).
  Zwei weitere Ausnahmen derselben Bauart, beide an das **exakte Native** gebunden statt an dessen
  Kategorie: `SetPlayerModel` hinterlegt einen Appearance-Witness (9s TTL, 3 pro 60s, nur von
  AntiPedModelChange konsumierbar) — `SetPlayerModel` ist client-only, der serverseitige Wrapper
  kann es also nie sehen. Und `GiveWeaponToPed` stellt die Waffen-Attribution aus, die sonst nur
  der serverseitige Export erzeugt (6 pro 60s pro Spieler, Epoch-gebunden, jede Ausstellung mit
  Resource im Dev-Log). Bei beiden wäre eine kategorieweite Ausnahme der stille Fehler: an
  `appearance` hängen `SetEntityVisible`/`SetEntityAlpha`/`SetPedCanRagdoll`/die Plate-Setter, an
  `weapon` `AddAmmoToPed`/`SetPedAmmo`/`RefillAmmoInstantly` — alle laufen im Normalbetrieb
  dauernd.
- Die vierte Ausnahme gilt ausschließlich für Health-Refill: `SetEntityHealth`, `ResurrectPed`,
  `ReviveInjuredPed` und `NetworkResurrectLocalPlayer` hinterlegen einen Health-Witness (8s TTL,
  höchstens sechs unterdrückte Reports pro 60s und Spieler, einmal verbrauchbar). Wiederholte
  Beobachtungen aktualisieren den wartenden Witness, ohne Freigaben anzusammeln. Connection-Epoch
  und lebender Installer-Marker werden beim Verbrauch geprüft. Nur der exakt passende Health-
  Grund von `AntiInfiniteRefill` darf ihn verbrauchen; Armour, Godmode und allgemeine `protection`-
  Grants bleiben davon unabhängig. Beide Reportträger binden die Health-Bestätigung an Report-ID,
  normalisierten Grund und Policy-Revision innerhalb des vorhandenen begrenzten ACK-Ledgers.
  Der Witness ist bewusst kein Beweis einer konkreten Heilung: eine gefälschte oder zeitlich
  benachbarte Client-Beobachtung kann innerhalb dieser Grenzen einen Health-Report unterdrücken.
  Client-Samples, Schwellen und Strike-Zähler werden durch die Ausnahme nicht verändert.
- **Die Waffen-Ausnahme ist qualitativ schwächer als die einmaligen Ausnahmen — das ist bekannt und
  akzeptiert (2026-09-04, vom Owner freigegeben).** Movement und Appearance unterdrücken je genau
  eine Bewertung und sind danach weg; ein gefälschter Witness kauft einen Sprung. Die Waffen-Variante
  stellt dagegen eine **dauerhafte** Attribution aus, weil die Waffe dauerhaft im Inventar bleibt —
  eine zeitlich begrenzte Attribution würde den Fehlban nur auf ihren Ablauf verschieben. Das Budget
  begrenzt damit Spam, nicht einen Angreifer: wer das Event senden kann, nennt einen Waffen-Hash und
  behält ihn. Die AntiWeaponSpawner-**Inventory**-Lane ist dadurch faktisch beratend; sie erkennt
  weiterhin jedes Menü, das das Event nicht sendet, und bannt keine Spieler mehr für ihr eigenes
  Loadout. Hart bleiben zwei Dinge: `WeaponBlacklist` wird in `client.lua` **vor** jeder Attribution
  entschieden, ein Witness kann also keine gelistete Waffe legitimieren, und die Weapon-State-
  Contradiction-Checks derselben Detection sind davon unberührt.
  Besitz-Widersprüche `#2`/`#8` brauchen zwei aufeinanderfolgende gültige Worker-Samples desselben
  Ped-/Current-Weapon-/Selected-Weapon-/Policy-Kontexts. Native-Fehler sind kein negativer
  Besitznachweis. Der Kontext bleibt privat in der Worker-Coroutine; saubere/ungültige Samples,
  frühe Rückkehr und Tickfehler verwerfen nur diesen Verdacht. Es gibt keine zusätzliche
  Client-Grant-Ausnahme oder pauschale Fade-/Kauf-Schonzeit.
  Grund für die Ausnahme: Frameworks, die Waffen **client-seitig** vergeben (QBCore-Inventory/
  -Weapons, Teile von ESX), erreichen den serverseitigen Attributionspfad nie. Für sie war jede
  Waffe per Konstruktion unattributiert.
- **Zwei Natives dürfen attribuieren, nicht eines (Stand 2026-09-18).** `GiveDelayedWeaponToPed` hat
  dieselben ersten zwei Parameter und dieselbe Bedeutung wie `GiveWeaponToPed` und wird von
  Framework-Spawn-Loadouts (besonders ESX-Jobscripts) genauso oft benutzt. Ohne Hook war jede so
  übergebene Waffe **per Konstruktion** unattributiert, der Spieler wurde also für sein eigenes
  Loadout gebannt. Beide Natives laufen in `shared.lua`/`shared.js`, in `server.lua`s
  `installedActionNativeCategories` und im Witness-Zweig; der Server normalisiert vor dem Push auf
  `GiveWeaponToPed`, der Client braucht deshalb keine zweite Fallunterscheidung. **Ungenau war diese
  Zeile für `client.lua`s eigene, gleichnamige Tabelle** — die hatte die Delayed-Native nie, ein am
  2026-09-22 vom Review gefundener und behobener Fehler (siehe „Adversariales Review" im
  Waffen-Abschnitt). Die stille
  Fehlerrichtung ist ein Native, das dieser Liste **beitritt** — `AddAmmoToPed`, `SetPedAmmo` und
  `RefillAmmoInstantly` teilen sich die Kategorie `weapon` und laufen im Normalbetrieb dauernd, ein
  kategorieweiter Mint wäre eine stehende Quelle. Der Test liest die Menge deshalb **aus der
  Quelle** und vergleicht sie gegen genau diese zwei Namen.
- **Wer Waffen attribuiert, ist ohne DevMode sichtbar (Stand 2026-09-18).** Die Client-Attribution
  ist der eine client-getriebene Pfad, der eine Waffe dauerhaft legitimieren kann — ein Menü, das
  ihn missbraucht, sieht sonst exakt aus wie ein Framework. `emitPanelLog` schreibt deshalb über
  denselben `wailsReportLogs`-Pfad wie Remote-Konsole und Command-Output in die Panel-Konsole:
  **eine Zeile pro Resource pro Boot** (`Weapon attribution`, info) und eine **Warnung pro Fenster**
  bei erschöpftem Budget. Bewusst nicht pro Waffe — bei 24/60s pro Spieler wäre das eine Flut, und
  eine Flut ist genau das, was eine missbrauchende Resource unsichtbar macht. `emitPanelLog` ist
  non-blocking (`CreateThread`), weil `callIngress` yieldet und kein Detection-Pfad auf das Panel
  warten darf; eine verlorene Zeile ist Diagnostik, kein Enforcement.
- **`AntiSpawnIsolatedVehicles` hatte zwei bauartbedingte blinde Flecken (Stand 2026-09-18).** Der
  urspruengliche Zweig braucht einen nicht-leeren Scriptnamen, um ihn gegen den Resource-Katalog
  zu pruefen - ein Fahrzeug, das ausserhalb jedes Resource-Kontexts erzeugt wurde, fiel also
  komplett durch. Zweitens wurde nie geprueft, ob das Fahrzeug ueberhaupt am Netzwerk registriert
  ist. Beide neuen Pfade **melden nur**, der alte Ban-Pfad bleibt unveraendert:
  * **Kein besitzendes Script** (Population-Type 6/7): geloescht und geloggt, kein Ban. Nichts
    Legitimes beansprucht diese Kombination, aber der Pfad ist ungelaufen.
  * **Nicht networked**: ausdruecklich **nicht** geloescht. Autohaus-, Garagen- und
    Tuning-Vorschauen haben exakt diese Form, und eine escrowte Resource hinterlaesst keinen
    Entity-Intent, an dem sie zu unterscheiden waere. Ein geloeschtes Preview ist sichtbarer
    Schaden bei einem zahlenden Kunden; Beobachten kostet nichts. Hochstufen erst mit Livedaten.
  **Serverseitig loeschen ist strukturell unmoeglich**: ein nicht repliziertes Fahrzeug existiert
  fuer den Server nicht - kein Handle, keine NetId. Die Detection sitzt deshalb clientseitig und
  hat die bekannte Grenze; sie faengt jedes Menue, das unseren Chunk mitlaufen laesst.
- **`Invisible` ueberspringt NUI-Fokus und Uebergaenge (Stand 2026-09-18).** Die Lane hatte als
  einzige Ausnahme den `appearance`-Action-Grant mit 3000ms, waehrend ein Character-Creator Minuten
  dauert - der erste Sample ueberlebte, der zweite zehn Sekunden spaeter bannte. Von einem
  Livesystem gemeldet. `IsNuiFocused` ist derselbe Skip, den `AntiFreeCam` schon nutzt; das
  Restrisiko ist bekannt und selbstbegrenzend: wer NUI-Fokus haelt, bekommt seine Eingaben in die
  NUI geroutet und kann sich nicht bewegen. Unsichtbar **und** spielunfaehig ist kein kaufenswerter
  Zustand. Der `resetStrike` im Skip ist tragend, nicht kosmetisch: ohne ihn ueberlebt ein vor dem
  Menue gesetzter Strike das Menue, und das erste Sample nach dem Schliessen ist der zweite - der
  Ban wuerde nur auf den Moment des Verlassens verschoben.
- **`AntiPedModelChange`: Witness-Budget 3 -> 20, plus die zwei Freemode-Modelle als Seed.** Der
  alte Kommentar nannte drei Wechsel pro Minute weit oberhalb jedes legitimen Skin-Flows - das war
  falsch und hat auf einem Livesystem gebannt: ein Character-Creator **ist** ein Fluss von
  Modellwechseln (Geschlecht, Heritage, Vorschau) und ueberschreitet drei binnen Sekunden; jeder
  weitere kam unattributiert an. Da `SetPlayerModel` client-only ist, ist der `appearance`-Grant
  strukturell unerreichbar, der Witness war also die einzige verbliebene Ausnahme. Wie beim
  Waffen-Witness begrenzt dieses Budget Spam und nie einen Angreifer, wird also am ehrlichen
  Worst Case bemessen.
  Zusaetzlich seedet `isAllowedPedModel` unbedingt `mp_m_freemode_01`/`mp_f_freemode_01`: die
  Owner-Liste `AllowedPedModels` startet leer, womit der Client-Witness die ganze Last trug. Das
  kostet keine Abdeckung - Freemode **ist** der Normalzustand eines Spielers, ein Wechsel dorthin
  ist nicht das, wonach die Detection sucht; ein Wechsel zu Tier, NPC oder Prop wird unveraendert
  geurteilt. Der Seed steht vor dem Owner-Loop, der erste Schreiber gewinnt.
- **Jede in der Doku gezeigte `add_ace`-Zeile wird gegen die Quelle geprueft**, nicht gegen eine
  zweite Liste im Test. Eine hartkodierte Roster-Liste muss bei jeder neuen ACE mitgepflegt werden,
  und die vergessene Pflege laesst den Test fehlschlagen, obwohl die Doku korrekt war - genau das
  ist beim Strict-Schalter passiert.
- **Owner-sichtbare Integrations-Doku lebt in `Panel/apps/web/app/docs/page.tsx`.** Wer einen
  ACE-geschützten Export hinzufügt, trägt ihn dort ein — sonst weiß kein Kunde, dass es ihn gibt,
  und der Pfad liegt brach. `AttributeWeapon` und `wails.strict.weapon-attribution` stehen dort
  inklusive der **Reihenfolge** (erst migrieren, Live-Konsole leerlaufen lassen, dann ACE setzen);
  die umgekehrte Reihenfolge bannt jeden Spieler für ein Loadout, das der Server selbst vergeben
  hat.
- **Zwei server-autoritative Waffenpfade, beide an bestehenden Schaltern (Stand 2026-09-18).**
  Bewusst **kein** neuer Config-Key: beide sind derselbe Detection-Gedanke auf einem zweiten Pfad,
  und ein additiver Schlüssel wäre ein Schema-Rollout ohne semantischen Gewinn. Damit starten sie
  automatisch deaktiviert — beide Trägerschalter tun das schon.
  * **Projektil-Carrier an `AntiSpoofedBullets`.** `startProjectileEvent` verglich bisher nichts
    mit dem replizierten Waffenzustand; ein Menü, das Raketen spawnt während der Ped eine Pistole
    hält, war serverseitig unsichtbar. Drei Guards sind tragend, nicht defensiv: **Fahrzeuge**
    (ein Jet erzeugt Projektile, während der Ped gar keine Waffe hält — ohne den Guard scheitert
    jeder Insasse bei jedem Schuss), die **750ms-`weaponHistory`** der Bullet-Lane (Wurfwaffen
    schalten direkt nach dem Wurf zurück, die replizierte Waffe ist zum Urteilszeitpunkt also
    regelmäßig die *nächste*), und der **Action-Grant**. `projectileOwnerLimits` hält Cancel- und
    Ban-Schwelle zusammen; der Test pinnt `banStrikes > cancelStrikes` als Beziehung, damit die
    Eskalation nicht umkippt, und ein Fenster, das mehrere Würfe überspannt.
  * **`WeaponBlacklist` auf der replizierten Waffe.** Die Liste lief ausschließlich clientseitig,
    ein unterhalb der Lua-VM stummgeschalteter Chunk trug also jede gelistete Waffe unbehelligt.
    Derselbe owner-kuratierte `BlackListedWeapons`-Satz, jetzt zusätzlich dort durchgesetzt, wo ein
    Mod-Menü im anderen Prozess nicht hinkommt. Drei Treffer in 15s, weil Replikation kurzzeitig
    eine nicht mehr gehaltene Waffe melden kann; ein sauberes Sample löscht die Serie. **Nur
    Gehaltenes ist hier sichtbar** — eine gelistete Waffe, die im Inventar liegt und nie gezogen
    wird, sieht dieser Pfad nicht, und das ist akzeptiert.
  **Beide Lanes praevenieren, aber bannen (noch) nicht (Stand 2026-09-18).** Der Projektil-Pfad
  cancelt ab `cancelStrikes` und meldet ab `banStrikes` eine Panel-Warnung statt zu bannen; der
  Blacklist-Pfad meldet nur. Grund: keine der beiden ist je auf einem FXServer gelaufen, und ein
  veroeffentlichtes Bundle erreicht die gesamte Flotte gleichzeitig - eine falsche Annahme waere
  also ein zeitgleicher Massen-Fehlban statt eines verpassten Cheats. Das Cancel entfernt die
  Wirkung ohnehin (das Projektil entsteht nicht), Praevention kostet der Aufschub also nichts.
  Dieselbe Behandlung, die der Ownership-Zweig von `AntiRequestControl` fuer sein eigenes
  mehrdeutiges repliziertes Signal dokumentiert. Hochstufen auf Ban, sobald Livedaten zeigen, dass
  die Warnungen nur auf echte Traeger feuern - das ist je eine Zeile, und der Test pinnt aktuell
  ausdruecklich die Abwesenheit des Bans.
  **Die Fahrzeugpruefung nutzt zwei Natives und kennt ein explizites Unbekannt.**
  `GetVehiclePedIsIn` allein liefert waehrend Teilen einer Ein-/Ausstiegsanimation 0, obwohl der
  Ped im Fahrzeug sitzt - deshalb zusaetzlich `IsPedInAnyVehicle`, dasselbe Paar, das
  `readTrustedPlayerState` serverseitig seit Langem liest. Die tragende Haelfte ist das Unbekannt:
  ein fehlgeschlagener Read ist **kein** Nachweis, zu Fuss zu sein. Die erste Fassung setzte dort
  `inVehicle = false` und urteilte - das ist der Unterschied zwischen einer verpassten Detection
  und dem Bannen jedes Piloten auf einem Server, dessen Natives anders antworten als angenommen.
  Beides ist **nicht auf einem echten FXServer verifiziert**: zu prüfen sind Granate/Molotov/
  Raketenwerfer zu Fuß, ein Projektil aus einem Fahrzeug, und ein echter Gegentest.
- **`wails:installedActionObservation` ist nicht fälschungssicher zu machen — der Ausweg ist ein
  zweiter, beweisbarer Pfad (Stand 2026-09-18).** FiveM gibt einem Server keine Möglichkeit, die
  aufrufende **Client**-Resource eines Netzwerk-Events zu ermitteln; `GetInvokingResource` gilt nur
  für Exports und serverseitige Events. `originResource` ist dort also eine Behauptung, und eine
  Signatur hilft nicht, weil `shared.lua` in derselben Client-VM läuft wie der Angreifer. Nicht
  erneut versuchen, das Event selbst abzusichern.
  Stattdessen `exports.Wails:AttributeWeapon(serverId, weaponHash)` hinter
  `add_ace resource.<name> wails.integration.weapon allow`: dort läuft `GetInvokingResource` im
  Server-VM, ist also beweisbar. Der Export allein härtet nichts, er ist die Alternative.
  Geschlossen wird der Client-Pfad durch `add_ace resource.Wails wails.strict.weapon-attribution
  allow`: dann lehnt `recordClientWeaponWitness` **vor jedem Budget-Zugriff** ab. Standard ist aus,
  weil Einschalten ohne migrierte Loadouts jeden Spieler für sein eigenes Loadout bannt.
  Bewusst eine ACE und **kein** `RuntimeLicenseSettings`-Schlüssel: ein additiver Settings-Key ist
  der Vier-Stellen-Vertrag aus dem Bypass-Abschnitt, der zweimal ein Kunden-Protection-Gate
  geschlossen hat. Dieser Schalter ist lokal zu einem Server, muss also nicht reisen und darf keine
  Flotte brechen können. Er wird **einmal** aufgelöst und gecacht — eine Laufzeit-ACE-Prüfung ist
  laut demselben Abschnitt nicht verlässlich, und ein mitten in der Session kippender Schalter wäre
  genau der Fall, der ehrliche Loadouts zu bannen beginnt.
- **Ein Test-Fixture darf keinen Produktionszustand erfinden.** `announcedWeaponAttributionResources`
  wurde indiziert, aber nie deklariert; der Vektor setzte das Feld auf seiner eigenen Fixture-Tabelle
  und lief grün, während ein echter Server `attempt to index a nil value` geworfen hätte. Die
  Deklarationen werden deshalb jetzt zusätzlich **in der Quelle** geprüft, nicht nur im Fixture.
- **Die Inventory-Lane urteilt über zwei Samples, und das Erstsample entwaffnet statt zu entfernen
  (Stand 2026-09-17).** Der alte Pfad bannte auf einem einzigen Sample — er konnte gar nicht anders,
  weil er die Waffe im selben Schritt vom Ped nahm und damit die eigene Evidenz löschte. Jetzt nimmt
  die erste Sichtung nur die Munition (`state.suspectWeaponAmmo`, getrennt vom Settle-Disarm in
  `disarmedWeaponAmmo`, weil der auf einem Timer ausläuft und dieser auf einem Ergebnis), und erst
  die zweite unattributierte Sichtung innerhalb von `weaponBaselineLimits.confirmWindowMs` meldet
  (seit 2026-09-21 entfernt der Client die Waffe dabei nicht mehr; der Server urteilt, siehe nächster
  Punkt). Das Fenster dazwischen ist genau das, was der Attributions-Round-Trip (Client-
  Beobachtung → Server → Push zurück) braucht. Verschwindet die Waffe, werden Verdacht **und Strike**
  gelöscht — ohne das würde dieselbe Waffe bei legitimer Rückkehr auf ihrer ersten Sichtung
  verurteilt, also genau der Einzel-Sample-Ban auf dem Drop-and-Restore-Pfad.
- **Ursache der Loadout-Fehlbans war die Client-Drossel (Stand 2026-09-21, von Claude; behoben, nicht
  live verifiziert).** `Trusted.InstalledPersistentObservationNatives` in `client.lua` enthielt
  `GiveWeaponToPed`/`GiveDelayedWeaponToPed` nicht, der Satz `persistentObservationNatives` in
  `shared.lua` schon. Der Client drosselt Beobachtungen pro (Kategorie, Native) auf 500 ms **ohne
  Rücksicht auf die Waffe**: ein Loadout mit N Waffen in einer Schleife (ESX vergibt es so) erreichte
  den Server als EINE Beobachtung, die Waffen 2..N kamen unattribuiert beim Inventory-Lane an und
  wurden gebannt. Beide Natives stehen jetzt im Client-Satz; `test-weapon-arbitration.mjs` hält das als
  Relation fest (jede Native aus dem `shared.lua`-Satz muss im Client-Satz stehen, bis auf drei
  dokumentierte Ausnahmen: `RemoveWeaponFromPed`/`RemoveAllPedWeapons` — der Server ignoriert
  Client-Remove-Beobachtungen — und `SetWeaponDamageModifierThisFrame`, das jeden Frame läuft).
  Zusätzlich hat der Server für die beiden Natives einen eigenen Rate-Bucket (`installedweapon`,
  48/10 s), und jede Ablehnung einer Waffen-Beobachtung steht im Dev-Log des Spielers (vorher
  verschwand sie lautlos). Das ist der einzige gefundene *deterministische* Verlustpunkt; ob weitere
  existieren, zeigt erst ein Live-Lauf. **Falle bei der Ursachenforschung:** `server_logs` in der
  Produktions-DB speichert nur die Kategorien „Wails Command“, „Remote-Konsole“ und „ADMIN“ — dass
  dort keine „Weapon attribution“-Zeile steht, beweist nicht, dass nie attribuiert wurde.
- **Die Liveness-Gate (`weaponAttributionSeenAt` als Ban-Bedingung) ist entfernt (Stand 2026-09-22,
  von Claude, nach Regel Nr. 2 zweifach vom Owner autorisiert; nur statisch/fengari verifiziert,
  nie auf einem FXServer).** Weder `arbitrateWeaponInventoryReport`/`decideWeaponSuspicion` noch
  `judgeHeldWeaponMismatch` prüfen noch, ob seit Boot überhaupt eine Waffe attribuiert wurde — ein
  unattribuierter Waffen-Report bannt jetzt auch auf einem Server, der die Attributionsstrecke nie
  bewiesen hat. Bewusst in Kauf genommener Trade-off (Risikoabwägung im Detail: Git-Log dieses
  Commits): ein Server, dessen waffenvergebende Resources nicht Wails-integriert sind
  (`wails install` / `exports.Wails:AttributeWeapon`), bannt dort künftig auch legitime
  Framework-Loadouts. `noteUnprovenWeaponReport` und die zugehörige Panel-Warnung sind entfernt
  (keine Aufrufstelle mehr). Die folgenden Absätze beschreiben zusätzlich den historischen Zustand
  MIT Gate (Kontext, warum das ursprünglich so gebaut wurde) — jede Erwähnung von „Liveness-Gate“ /
  `weaponAttributionSeenAt` darin als Ban-Bedingung ist überholt. `weaponAttributionSeenAt` selbst
  existiert weiterhin, aber nur noch für die Wails-Platzhalter-Gültigkeitsfrage in
  `weaponAttributedFor` (unverändert, siehe Fund 4 im Review unten).
- **Der Client-Report der Inventory-Lane ist ein Kandidat, den der Server urteilt (Stand 2026-09-21,
  von Claude, Owner-Freigabe nach Regel Nr. 2 für genau diese Aufgabe; nicht live getestet).**
  Vorher bannte der Server auf das Wort des Clients: zwei Scans im Abstand von 1,5 s in dessen
  eigenen Frames, kürzer als der Attributions-Round-Trip auf einem langsamen Rechner. Der Ablauf:
  * **Server-Spiegel.** `pushInstalledWeaponUpdate` ist die einzige Stelle, die
    `wails:installed-weapon:update` an einen Client sendet, und schreibt jede Attribution zuerst in
    `weaponAttributionMirror` (pro Session/Connection-Epoch, Semantik wie das Client-Set: Owner pro
    Waffe, zählt solange die Resource `started` ist, `RemoveWeaponFromPed`/`RemoveAllPedWeapons`
    entfernen den Owner). Der Spiegel ist ausschließlich eine **Ausnahmequelle**: er kann einen
    Report entschärfen, nie einen erzeugen. Ein Fehler dort blockiert die Zustellung an den Client nie.
  * **`arbitrateWeaponInventoryReport`** sitzt in beiden Report-Lanes (verschlüsselt und
    Heartbeat-Fallback) vor der Bypass-Prüfung, weil es die Ausnahmen selbst anwendet. Behandelt wird
    nur der Grund `Unattributed weapon appeared: <name>` (`[^%z\r\n]+`, ≤ 64 Zeichen — nur
    Steuerbytes ausgeschlossen, siehe „Adversariales Review" unten für den Grund); jede andere
    AntiWeaponSpawner-Form und ein unerwartetes Format laufen unverändert den alten Pfad.
    Reihenfolge: Attribution im Spiegel → Bypass-Gruppe/offenes Grant-Fenster → sonst zehn Sekunden
    Gnadenfrist auf der **Server-Uhr** ab dem ersten Report derselben Waffe
    (`weaponArbitration.graceMs`, wrap-sicher über `timerElapsed`/`timerReached`, an die
    Connection-Epoch gebunden, höchstens 16 offene Waffen pro Spieler — der Überlauf wird sofort
    geurteilt statt zu warten, durchläuft dabei aber weiterhin das Liveness-Gate, siehe unten). Nach
    Ablauf (`decideWeaponSuspicion`) werden Attribution, Ausnahme und Config erneut geprüft, dann das
    Liveness-Gate, erst dann folgt `reportAndBanPlayer` mit dem Zusatz „(server arbitration: …)“.
    Jeder Ausgang außer „weiter warten“ schickt dem Client eine synthetische Attribution
    (`resolveWeaponSuspicionOnClient`, unter Wails' eigenem Resourcennamen), weil dieser die Munition
    der Waffe genommen hat: erst die Attribution lässt ihn sie zurückgeben und aufhören zu melden.
    Der Report wird sofort ACKed, damit der Client nicht neu sendet.
  * **Liveness-Gate `weaponAttributionSeenAt`, angewandt zum Entscheidungszeitpunkt, nicht beim
    Eintreffen.** Gesetzt, sobald irgendeine Resource **außer Wails selbst** seit dem Boot eine
    Waffe attribuiert hat. Es ist ein Schutz gegen einen **fehlenden oder defekten
    Integrationszustand**, kein Betriebsmodus: auf einem Server, auf dem die Attributionsstrecke nie
    etwas geliefert hat, ist ein unattribuierter Report nicht von einem Framework-Loadout zu
    unterscheiden, und Bannen würde die Loadouts bannen. Dort wird nicht durchgesetzt und der Owner
    bekommt höchstens alle zehn Minuten eine Panel-Warnung, die Integration zu reparieren. Die erste
    echte Attribution öffnet das Gate für den Rest des Boots — auch für Reports, die schon warten
    (der erste Spieler nach einem Neustart wird also nicht durchgewunken). Die synthetischen
    Attributionen zählen bewusst nicht, sonst würde der erste unbewiesene Report das Gate selbst
    öffnen.
  * **Client.** Entfernt die gemeldete Waffe nicht mehr und meldet dieselbe Waffe erst nach
    `weaponBaselineLimits.reportRepeatMs` (20 s) erneut. Diese Zahl muss die Server-Gnadenfrist
    übertreffen; `test-legacy-detection-coverage.mjs` pinnt die Beziehung, nicht die Zahlen, sonst
    beantwortet der Client ein nur langsames Urteil mit einem zweiten Report.
  * **Grenzen.** Ein Loadout, das eine nicht instrumentierbare Resource (escrow, ignoriert, dynamisch
    geladen) auf einem sonst funktionierenden Server vergibt, bleibt nach der Gnadenfrist bannbar:
    gleiche Art wie vorher, nur später. Abhilfe für den Owner sind Bypass-Gruppe oder
    `exports.Wails:AttributeWeapon`. Die übrigen Waffenpfade (WeaponBlacklist client- und
    serverseitig, Projektil-Carrier, Weapon-State-Widersprüche) sind unberührt. Tests:
    `scripts/test-weapon-arbitration.mjs` fährt den ausgelieferten Server-Code in einer echten Lua-VM
    (Mutationen inklusive), aber kein FXServer.
- **Held-Weapon-Abgleich bannt nur über den Widerspruch der Server-Reads (Stand 2026-09-21).**
  `observeHeldWeaponClaim` vergleicht die per `live_state` gemeldete Waffe (`GetSelectedPedWeapon`,
  dieselbe Native wie beim Server) mit der OneSync-replizierten des Peds und meldet nur einen
  **anhaltenden** Widerspruch (beide Seiten drei Sekunden stabil, Unterschied sechs Sekunden
  ununterbrochen, Claim jünger als 3,5 s, laut Client nicht im Fahrzeug, zehn Sekunden Ruhe nach einer
  Attribution). Der Beobachter hat keinen Ban-Pfad — der Test scannt ihn darauf. Das Urteil
  (`judgeHeldWeaponMismatch`) bannt (`AntiWeaponSpawner`) nur, wenn **alle** Bedingungen aus den
  eigenen Server-Reads stammen und halten: Spieler laut Server am Leben (Health > 101) und zu Fuß,
  die vom Server gesehene Waffe ist nicht `WEAPON_UNARMED`, im Spiegel **nicht** attribuiert, der
  Spieler nicht ausgenommen und das Liveness-Gate offen. Genau eine Richtung kann bannen: „der Server
  sieht eine unattribuierte Waffe gehalten, der Client meldet etwas anderes“. Die Gegenrichtung
  (Client meldet eine Waffe, die der Server nicht sieht) ist das, was Replikationsverzug aussieht, und
  wird nie beurteilt. Jede übersprungene Beurteilung steht mit Grund im Dev-Log; dasselbe Urteil pro
  Spieler höchstens einmal pro Minute. Läuft im 250-ms-`weaponHistory`-Sampler unter demselben
  Schalter (`AntiWeaponSpawner`, Standard aus), denselben Bypass-Gruppen und ohne neuen Config-Key
  (additive Settings-Schlüssel sind der Vier-Stellen-Vertrag). Sichtbar wird damit ein Client, dessen
  Natives eine andere Waffe melden, als OneSync sieht; unsichtbar bleiben ein Client, der nichts
  meldet, und eine Waffe, die niemand hält. Nie auf einem FXServer gelaufen.
- **Adversariales Review der Waffen-Arbitration, fünf bestätigte Funde behoben (Stand 2026-09-22,
  von Claude; ausschließlich statisch/fengari verifiziert).** Vor dem Livetest hat ein
  Multi-Agent-Review (vier unabhängige Lesarten: Fehlban, Cheater, Lua-Korrektheit, echter
  ESX-Ablauf; je Fund zwei unabhängige Skeptiker) den obigen Entwurf gegen den Diff seit `b7c9fa8`
  geprüft. Nur Funde, die **beide** Skeptiker nachvollzogen haben, wurden umgesetzt; Funde mit
  geteiltem Urteil (z.B. eine Behauptung über ESX-Ped-Caching, die shared.lua betrifft – unverändert
  seit `b7c9fa8` – und nie am echten es_extended-Quellcode verifiziert werden konnte) blieben
  bewusst unangetastet.
  1. **`GiveDelayedWeaponToPed` fehlte in der Client-eigenen `installedActionNativeCategories`
     (`client.lua`).** Der neue Eintrag im ungedrosselten Beobachtungssatz
     (`InstalledPersistentObservationNatives`) war wirkungslos, weil der Export
     `ObserveInstalledAction` selbst die Native zuerst gegen `installedActionNativeCategories`
     nachschlägt und bei `nil` sofort ablehnt — genau die Native, die Framework-Jobscripts laut
     Commit-Body am häufigsten benutzen, blieb also weiterhin für jeden Aufrufer unattribuierbar.
     Serverseitig normalisiert `pushInstalledWeaponUpdate` jetzt zusätzlich am zentralen
     Übergabepunkt `GiveDelayedWeaponToPed` → `GiveWeaponToPed` (bevor die Namens-Allowlist prüft),
     damit auch ein direkter Server-VM-Aufruf über `ObserveInstalledAction` (nicht nur der
     Client-Witness-Pfad) korrekt attribuiert — der Client kennt beim Empfang ohnehin nur noch
     `GiveWeaponToPed`.
  2. **Warteschlangen-Überlauf (>16 gleichzeitig offene Waffen) fiel auf den alten,
     ungeschützten Ban-Pfad zurück — genau die Fehlerklasse, die dieser Umbau schließen sollte.**
     `arbitrateWeaponInventoryReport` gab bei vollem `pendingWeaponSuspicions`-Slot einfach `false`
     zurück, der Aufrufer landete dadurch ohne Gnadenfrist **und ohne Liveness-Gate** direkt bei
     `reportAndBanPlayer`. Ein Admin-„gib alle Waffen"-Kommando oder ein SWAT-Loadout mit mehr als
     16 unterschiedlichen Waffentypen auf einem frisch gestarteten, noch unbewiesenen Server hätte
     also trotz aller neuen Schutzmechanismen sofort gebannt. Fix: der Überlauf-Zweig prüft jetzt
     dasselbe Liveness-Gate sofort (statt der 10s-Gnadenfrist — genau das ist der Sinn von
     `maxPending`, sofort zu urteilen statt zu warten) und löst bei unbewiesenem Kanal genauso auf
     wie jeder andere unbewiesene Report.
  3. **`processWeaponSuspicions` konnte den einzigen treibenden Thread dauerhaft töten.** Die
     Funktion lief mit `for src, pending in pairs(...)`/`for hash, entry in pairs(pending.byHash)`,
     während `decideWeaponSuspicion` → `reportAndBanPlayer` bei aktivierter Evidence-Capture
     mehrere Sekunden yieldet. Ein währenddessen eintreffender Report (andere Coroutine) schreibt
     direkt in dieselbe, gerade traversierte Tabelle — ein Insert während einer `pairs()`/`next()`-
     Traversierung ist in Lua 5.4 undefiniert und wirft in der Praxis `"invalid key to 'next'"`
     **außerhalb** des `pcall` um `decideWeaponSuspicion`, was den einzigen `CreateThread`
     permanent beendet: keine Waffen-Inventory- oder Held-Weapon-Urteile mehr, für niemanden, bis
     zum nächsten Resource-Neustart. **In fengari reproduziert** (mit numerischen Hash-Keys, nicht
     mit den String-Keys aus einem ersten Handtest — Tabellen behandeln beide Kinds intern
     unterschiedlich): `scripts/test-weapon-arbitration.mjs` löst den echten `"invalid key to
     'next'"`-Fehler aus und pinnt zusätzlich die VM-unabhängige Eigenschaft „ein während eines
     Durchlaufs eingefügter Eintrag wird in diesem Durchlauf nie geurteilt, aber unbeschädigt beim
     nächsten". Fix: beide Ebenen (Spieler-Liste, Waffen-Liste pro Spieler) werden vor jedem
     möglichen Yield-Punkt in eine flache Array-Snapshot kopiert und per `ipairs` durchlaufen;
     ein `next()`-Aufruf auf der lebenden Tabelle passiert dadurch nie mehr, nachdem potenziell
     yield-fähiger Code lief. Ergänzt um eine Identitätsprüfung vor dem Aufräumen
     (`P.pendingWeaponSuspicions[src] == pending`), damit ein während des Yields neu angelegter
     Eintrag (Reconnect mit neuer Connection-Epoch) nicht versehentlich mitgelöscht wird.
  4. **Eine während geschlossenem Gate aufgelöste Waffe blieb dauerhaft „attribuiert" — auch
     nachdem das Gate öffnete, entgegen dem eigenen Kommentar „die erste echte Attribution öffnet
     es für immer".** `decideWeaponSuspicion`s Fail-open-Pfad schreibt über `recordWeaponAttribution`
     einen normalen Spiegel-Eintrag unter Wails' eigenem Resourcennamen, und `weaponAttributedFor`
     behandelte diesen wie jeden echten Eintrag als dauerhaft `'started'`. Fix: `weaponAttributedFor`
     wertet einen Wails-eigenen Eintrag nur noch als gültig, solange `weaponAttributionSeenAt == nil`
     ist — sobald das Gate öffnet, zählt er nicht mehr, und der Held-Weapon-Abgleich (der den Client
     nie fragt) kann dieselbe Waffe wieder beurteilen. **Bekannte, akzeptierte Restlücke:** die
     Client-seitige Inventory-Lane bleibt für dieses eine Waffe/Spieler-Paar dennoch für den Rest der
     Verbindung still, weil der Client seine eigene `installedAllowedWeapons`-Kopie über denselben
     Resourcennamen-Trick (`GetResourceState('Wails')` ist immer `'started'`) ebenfalls nie verfällt
     und deshalb nie erneut scannt/meldet. Ein vollständiger Fix bräuchte eine neue
     Server→Client-„Attribution widerrufen"-Nachricht — ein neues Protokoll-Element mit genau der Art
     Risiko, vor der der Vier-Stellen-Vertrag-Abschnitt warnt. Bewusst nicht gebaut, bis Livedaten
     zeigen, dass das Zeitfenster (muss als Erster nach einem Neustart eine Waffe halten, bevor
     irgendwo sonst attribuiert wurde) real ausgenutzt wird — Session-gebunden, nicht persistent.
  5. **`decideWeaponSuspicion` löste den Client bei abgeschalteter Detection nicht auf.** Der Zweig
     `if detectionConfig['AntiWeaponSpawner'] ~= true then return end` kehrte anders als seine beiden
     Nachbarzweige (attribuiert/ausgenommen, Gate geschlossen) ohne `resolveWeaponSuspicionOnClient`
     zurück. Der Client hatte die Munition der Waffe beim Report bereits auf 0 gesetzt — ohne den
     Push blieb sie **dauerhaft** entwaffnet, auch nach erneutem Einschalten der Detection (kein
     Code-Pfad meldet die Waffe rückwirkend erneut). Fix: derselbe Resolve-Call wie in den
     Nachbarzweigen.
  Alle fünf Fixes sind in `scripts/test-weapon-arbitration.mjs` als eigene Vektor-Fälle plus
  Mutationstests gepinnt (138 Fälle, 21 Mutationen). `npm run test:security` grün. Nichts davon lief
  auf einem FXServer — vor dem ersten Kundeneinsatz gilt weiterhin der Livetest-Punkt in TODO.md.
- **Die Baseline-Latch wartet auf die serverseitig bestätigte Admission, nicht auf „Welt sieht
  ruhig aus".** `session_gate` trägt dafür ein eigenes Feld `admitted`; die kosmetische `phase`
  kann das nicht leisten, weil sie bei `WailsConnectionLogs == false` an beiden Sendestellen
  `hidden` ist. Der Client setzt `trustedSessionState.sessionAdmittedAt` genau einmal pro Session.
  Markiert wird erst nach `weaponBaselineLimits.admitGraceMs`, und ein toter Ped markiert nie (sein
  leeres Inventar war die zweite Hälfte des Join-Bans: ein Wails-Restart, während der Spieler tot
  war, latchte eine leere Baseline). Ein Client, der das Frame zurückhält, wird von
  `weaponBaselineLimits.deadlineMs` gedeckelt; `state.weaponBaselineDeadlineAt` gehört deshalb
  **nicht** in `resetRuntimeState` — sonst verlängert jeder Ped-/Tod-/Policy-Reset den Deckel
  beliebig, was die Latch durch die Hintertür wieder öffnet.
- **Eine gültige Attribution wird in die lokale Baseline gepinnt.** `IsInstalledWeaponAllowed`
  verwirft Owner, deren Resource nicht mehr `started` ist, und ein `RemoveAllPedWeapons` derselben
  Resource löscht deren gesamtes Set — beides sagt nichts darüber, ob die Waffe legitim war. Ohne
  den Pin war ein `restart ox_inventory` ein Massenban über alle, die eine Waffe trugen. Ablaufen
  tut der Pin über die Miss-Streak-Eviction, die auf `weaponBaselineLimits.evictionMisses`
  angehoben wurde: zwei verpasste Beobachtungen (~3 s) liegen innerhalb ganz normaler Transienten
  (Weapon-Asset-Streaming, Holster-/Safezone-Script, und vor allem ein Downed-but-not-dead-
  Revive-Zustand, bei dem `IsPedDeadOrDying` false bleibt und der `not dead`-Guard nie greift).
- **Ein abgebrochener Katalog-Walk trifft keine Entscheidung mehr über den Rest.** Der urteilende
  Blacklist-Zweig `break`t aus dem Walk (der Inventory-Zweig seit 2026-09-21 nicht mehr, er meldet
  nur), womit `observedWeapons` nur noch ein Teilbild ist —
  und sowohl die Eviction als auch der einmalige Latch-Mark lesen es als „alles, was hier nicht
  drinsteht, ist nicht besessen". Am teuersten war das dort, wo dem `break` kein Kick folgt: ein
  abgelehnter Report (Bypass-Gruppe, Rate-Bucket, laufende Ban-Pipeline) bricht trotzdem ab, also
  verlor ein Spieler mit `WeaponBlacklist`-Bypass, der eine gelistete Waffe trug, bei **jedem**
  Scan den Rest seiner Baseline. `scanInterrupted` überspringt jetzt Eviction und Mark; jeder
  `break` im Walk muss ihn setzen, was der Test als Zählung über alle `break`s pinnt.
- **Zwei Fehlban-Pfade sind bekannt und bewusst NICHT gefixt (2026-09-17).** Beide sind
  owner-ausgelöste Einmalereignisse, und beide Fixes kosten mehr, als sie wert sind:
  (1) Ein neuer Eintrag in `AddonWeapons`/`BlackListedWeapons` vergrößert den Katalog; die Waffe
  stand nie in der Baseline und wird bei allen, die sie tragen, sofort geurteilt. Ein Fix bräuchte
  einen vertrauenswürdigen Speicher „welche Katalogeinträge existierten beim Latch-Mark" — als rohe
  Tabelle wäre das ein Admissions-Gate, das ein Angreifer leeren kann, also müsste es eine sechste
  5-Mirror-Authority werden. (2) `AntiWeaponSpawner` aus- und wieder einschalten: während der
  Aus-Phase läuft der Scan nicht, also wächst die Baseline nicht mit, und beim Einschalten urteilt
  ein veralteter Stand. Der Fix wäre ein Latch-Reset im Disable-Block — den verbietet
  `test-wails-security.mjs` ausdrücklich, weil die Latch einmalig pro Session sein muss. Wer einen
  dieser beiden angeht, kippt eine bewusste Entscheidung und muss den jeweiligen Pin mit ändern.
- **Die OneSync-Teleport-Lane urteilt über eine Geschwindigkeits-/Zeit-Hülle statt über eine feste
  Distanz.** Ein fallender Ped behält Status `ON_FOOT` und legt pro Sekunden-Sample 50–60 m zurück;
  die alte `distance > 50`-Regel stufte damit jeden Fallschirmsprung als Teleport ein. Die Hülle
  wird ausschließlich aus replizierter OneSync-Geschwindigkeit gebildet (auf 90 m/s und 2 s
  gedeckelt, Untergrenze 50 m), nie aus Client-Telemetrie. **Die SpeedHack-Lane hat dieselbe
  Fall-Behandlung, aber als angehobene Decke statt als Ausnahme:** bei beobachtetem oder unklarem
  Sinkflug (dieselben `fallVelocityObserved`/`descentVelocityInconclusive` wie der NoClip-Zweig
  darunter) steigt die Skalar-Grenze von 15 auf 60 m/s — exakt das `maxSpeed`, das der
  Client-Detektor für `Falling`/`Parachute` schon führt. Serverseitig existieren `IsPedFalling` und
  `GetPedParachuteState` nicht, replizierte Velocity ist also das einzige verfügbare Signal, und ein
  Gleitflug unter der Kappe ist daraus nicht von einem Bergab-Speedhack zu trennen. Bewusst
  akzeptierter Restwert: on-foot zwischen 15 und 60 m/s bei `dz < -1.5` urteilt serverseitig
  niemand mehr, nur noch der Client-Detektor. Oberhalb von 60 m/s greift die Lane weiter — das
  pinnt `scripts/test-detection-evasion.mjs` als Beziehung, damit aus der Decke kein Skip wird.
  **Noch nicht auf einem echten FXServer verifiziert** (Heli-Absprung, Gleitflug, Sturz, danach ein
  echter Speedhack-Gegentest).
- **Vier neue NoClip-/Tamper-Checks (Stand 2026-09-22, von Claude, Owner-Freigabe nach Regel Nr. 2;
  nur statisch/fengari getestet, nie auf einem FXServer).** Umgesetzt in einem isolierten Git-
  Worktree (`worktree-noclip-detections`, Basis `main`@`023cb6b`) parallel zur damals pausierten,
  uncommitteten Waffen-Arbitration-Session — beide Arbeitsstände sind unabhängig und wurden separat
  gemerged. Alle vier laufen ausschließlich unter bereits vorhandenen Schaltern (`NoClip`,
  `SpeedHack`, `Teleport`, `AntiInfiniteRefill`) — kein neuer Config-Key, also auch keine
  Vier-Stellen-Vertrag-Änderung. Tests: `scripts/test-noclip-and-telemetry.mjs` (echte Lua-VM für
  `observeTelemetryDivergence`, strukturelle Regressionsanker für die übrigen drei), Teil von
  `npm run test:security`.
  1. **Server-seitiger Akkumulator gegen langsames NoClip — entfernt (2026-09-22).** Bannte über
     eine akkumulierte Pro-Sample-Distanz, die weder `verticalNoClipCandidate`/
     `horizontalNoClipCandidate` noch Speed≈Distanz-Übereinstimmung erklärten. Produzierte trotz
     eines Post-Incident-Fixes (10s Admission-Grace, siehe unten) einen zweiten bestätigten Fehlban
     auf einem sauberen Spieler und wurde ersatzlos gestrichen statt erneut nachjustiert.
     `noClipDriftDistance`/`noClipDriftMs`/`noClipDriftCandidate`/der Strike-Key `noclip-drift`
     existieren nicht mehr. Die 10s-Admission-Grace (`noClipStableOnFoot`) bleibt bestehen — sie
     gate weiterhin `verticalNoClipCandidate`/`horizontalNoClipCandidate`.
  2. **Client-seitiger Wall-Probe, „V16" — entfernt (2026-09-22).** Castete zwischen dem letzten
     und dem aktuellen Sample (demselben Paar, aus dem V15 schon seine Geschwindigkeit ableitet)
     einen `StartShapeTestCapsule`-Test gegen feste Geometrie. Nie an einem echten FXServer
     verifiziert (Regel Nr. 3) und ersatzlos rausgenommen, bevor die Native-Annahme je geprüft
     wurde. `StartShapeTestCapsule`/`GetShapeTestResult` sind aus
     `PROTECTED_DYNAMIC_FUNCTION_NAMES` entfernt, `state.wallProbeRun` existiert nicht mehr. Die
     übrigen V1–V15-Signaturen (Kollisions-/Ragdoll-/Fall-Flags, Envelope-Vergleiche) sind
     unverändert; die Lücke, die V16 schließen sollte — ein Menü, das den Ped ausschließlich über
     einen rohen Koordinaten-Teleport-Native versetzt, ohne Kollision oder einen Task-/Ragdoll-Flag
     anzufassen — bleibt offen.
  3. **Vehicle-NoClip.** Bisher wurde `GetEntityCollisionDisabled` nur je auf dem Ped geprüft;
     `AntiVehicleModifications` deckt Top-Speed/Beschleunigung/Rocket-Boost ab, nie Kollision — ein
     Fahrzeug, dessen eigene Kollision deaktiviert wird, um damit durch Geometrie zu fahren, war
     komplett unabgedeckt. Client: neuer Check im bestehenden besetzten-Fahrzeug-Sampler
     (`client.lua`, dieselbe Stelle wie `AntiVehicleGodmode`/`AntiVehicleRepair`), gebunden an
     Fahrersitz + `vehicle`-Grant, `confirm('NoClip', 'vehicle-noclip', 3, 10000, ...)`. Server:
     `readTrustedPlayerState()` liefert jetzt zusätzlich `vehicle.position` (rein additiv, gleiches
     NaN/Inf-Guard-Muster wie die Ped-Position; ein fehlgeschlagener Read lässt nur dieses eine
     Feld `nil`, nicht den ganzen Datensatz), und der `sampleMovement`-Block bekommt eine zur
     Ped-Korrelation parallele (nicht darin verschachtelte) Vehicle-Korrelation mit eigenem
     Stabilitäts-Latch (`vehicleNoClipStableSince`) und eigenem Strike-Key (`vehicle-noclip`,
     3/10s) — bewusst NICHT in das bestehende ON_FOOT-only if/else eingebaut, um dessen
     Bedingungen/Reset-Semantik nicht anzufassen.
  4. **Client-Telemetrie vs. OneSync (Speed/Position/Health).** `live_state` trug bisher nur
     `speed`/`weapon`/`ammo`/`vehicle{model,speed,health}` — kein Ped-`position`, kein Ped-`health`;
     beides wurde für diese Aufgabe ergänzt (Client: `client.lua`s 2s-Live-State-Sampler;
     Sanitizer: `sanitizeClientLiveState`, gleiches NaN/Inf-Guard-Muster). Neuer generischer
     Baustein `WailsSessionSecurityPrivate.observeTelemetryDivergence(src, kind, isDifferent, now)`
     neben dem Held-Weapon-Vergleich: verwaltet nur noch Settle-Span-Rejudge-Bookkeeping
     (`spanMs=8000`, `rejudgeMs=60000`) für einen vom Aufrufer bereits entschiedenen
     `isDifferent`-Boolean — Position (Vektordistanz) und Speed/Health (Skalarschwelle) haben
     grundverschiedene Vorstellungen von „unterschiedlich", die deshalb bewusst NICHT in eine
     gemeinsame Vergleichsfunktion gezwungen wurden. Vier Aufrufstellen im `sampleMovement`-Block
     (läuft jetzt auch bei alleinigem `AntiInfiniteRefill`, dafür wurde das äußere Gate erweitert):
     - `speed`/`vehicleSpeed` unter `SpeedHack`: bannt nur, wenn OneSync hohes Tempo repliziert
       (`>8m/s`) UND der Client selbst niedriges Tempo behauptet (`<2m/s`) — die Gegenrichtung ist
       gewöhnlicher Replikationsvorlauf und wird nie bewertet.
     - `position` unter `Teleport`: nur bewertet, während der Server den Spieler selbst als nahezu
       stationär sieht (`current.speed < 2.0`) — sonst sähe ein schneller, aber ehrlicher Spieler
       mit einem nur wenige Sekunden alten Client-Claim identisch aus wie eine Lüge. Bannt nur, wenn
       der Client-Claim stabil bleibt, während OneSync über 40m wegbewegt und dort bleibt.
     - `health` unter `AntiInfiniteRefill`: `live.health` ist roh (0-200ish) und wird vor dem
       Vergleich über dieselbe `max(0, raw-100)`-Regel wie `readTrustedPlayerState` normalisiert.
       Bannt nur, wenn OneSync kritischen Schaden zeigt (`<30`) UND der Client sich selbst als
       gesund meldet (`>70` normalisiert).
     Alle vier respektieren ein offenes Action-Grant-Fenster (`movement` bzw. `protection`) und
     bannen über `ban(...)`, das Bypass-Gruppen/Enabled-Status bereits zentral prüft — keine
     zusätzliche Bypass-Prüfung an den Aufrufstellen nötig.
- Der Anti-Backdoor-Wrapper gibt `mysql_connection_string` nicht pauschal fuer Framework-Namen
  frei. Der Installer inventarisiert stattdessen bytegenau bekannte, eingebettete oxmysql-Builds.
  Zur Bootstrap-Zeit verifiziert der isolierte Node-Layer denselben SHA-256 erneut, verlangt den
  Provider als ersten lokalen JS-Serverloader und lehnt Resources mit eigenen Shared-JS-Dateien
  ab. Pro Resource-Start ist dann genau ein Zugriff aus dem JS-Wrapper erlaubt; jeder weitere
  Zugriff bleibt ein normaler Anti-Backdoor-Fund. Damit kann ein legitimer eingebetteter Provider
  seine Pool-Konfiguration lesen, ohne die gesamte Resource dauerhaft fuer SQL-Secrets zu whitelisten.
- Anti-Backdoor-Interception ist nur nach einem authentifizierten Policy-Snapshot und nur bei
  `EnableAntiBackdoors == true` aktiv; der leere Bootstrap-Stand darf nie als aktiviert gelten.
  Die reine Net-Game-Event-Beobachtung bleibt immer an. Die FXServer-Schutzschalter sind seit dem WaveShield-Abgleich dagegen **exakt an den
  authentifizierten Detection-Schalter gebunden**: `AntiRequestControl` verwaltet
  `sv_filterRequestControl=4` und deaktiviert Network-Script-Entity-States,
  `AntiSoundExploits` deaktiviert Network-Sounds, `AntiBombVehicles` Network-Phone-Explosions und
  `AntiRagdollExploit` aktiviert den Ragdoll-Sanitizer. Alle Detections bleiben standardmaessig
  aus; vor dem ersten gueltigen Snapshot wird nichts davon veraendert. Wails merkt sich die beim
  Resource-Start wirksamen Werte und stellt nur selbst verwaltete Werte beim Abschalten/Stop wieder
  her, ohne spaetere **abweichende** Admin-Aenderungen zu ueberschreiben. Hat Wails wegen einer
  solchen Aenderung die Ownership abgegeben, wird der aktuelle Admin-Wert bei einer spaeteren
  erneuten Uebernahme zur neuen Restore-Basis; der alte Boot-Wert darf danach nicht zurueckkehren.
  Jeder Schreibvorgang wird
  zurueckgelesen und bei einem voruebergehenden Fehler begrenzt wiederholt; bleibt der Engine-Zustand
  widerspruechlich, schliesst das Protection-Gate fail-closed. Solange ein solcher Retry aussteht,
  bleiben Erststart, neue Admissions und erneute Client-Initialisierung gesperrt; ein nachweislich
  erfolgreicher Readback versucht das Gate erneut zu oeffnen. Bereits verbundene Spieler werden bei
  einem bloss voruebergehenden Hot-Policy-Fehler nicht sofort getrennt, der endgueltig fehlgeschlagene
  Retry setzt dagegen weiterhin den harten Lock. Ein identisches erneutes Schreiben
  desselben Zielwerts durch eine andere Resource ist ueber die FXServer-Convar-API nicht als eigener
  Besitzerwechsel beobachtbar. Diese Engine-Filter gelten technisch
  serverweit und koennen deshalb keine spielerbezogenen Bypass-Gruppen oder One-Shot-Grants kennen;
  die beobachtbaren Lua-Handler bleiben dagegen strikt am exakten Detection-Scope ausnehmbar.
  Gemeinsame Entity-Grants und installierte Entity-Intents werden bei `explosionEvent` bzw.
  `ptFxEvent` nur verbraucht, wenn fuer genau diesen Sender auch `SpawnExplosion` bzw.
  `SpawnParticle` aktiv ist. Beide One-Shot-Quellen werden dann unabhaengig konsumiert; ein
  deaktivierter/ausgenommener Spawn-Pfad oder eine andere Explosion-/Partikel-Regel darf die
  Freigabe des naechsten legitimen Entity-Spawns nicht stehlen.
  Beim Lua-Zusatzpfad von `AntiRequestControl` bleibt eine bekannte Animation-/Kamera-Signatur
  bannbar. Abweichende aktuelle Network-Ownership eines Ped/Vehicle ist wegen legitimer Migration
  dagegen auch nach Wiederholung keine Creator-/Malice-Evidenz: drei Treffer in fuenf Sekunden
  werden nur gecancelt und im DEV-Log sichtbar gemacht, niemals allein permanent gebannt.
  `AntiThrowVehicles` bindet seine verzoegerten vier Speed-Samples und die letzte Enforcement-
  Pruefung zusaetzlich an die `connectionEpoch` des Senders. Eine inzwischen neu belegte numerische
  FiveM-Source-ID darf weder das alte Entity loeschen noch den neuen Spieler mit alter Evidenz bannen.
  Die policyweiten Alt-Schalter `CancelAllExplosions`, `CancelAllFires` und
  `DisableNPCPopulation` verwenden interne Scope-Namen; nur eine bewusste `allDetections`-Gruppe
  nimmt sie aus, eine Freigabe fuer irgendeine einzelne Detection dagegen nie.
  Die allgemeinen `entityCreating`-Sanitizer greifen ebenfalls erst, wenn mindestens eine fuer den
  Sender aktive Schutzoption des konkreten Entity-Typs (oder bewusst `DisableNPCPopulation`) gilt.
  `SpawnVehicleAI` und `SpawnPedAI` sind wie WaveShields AIv2-Schalter **nicht** von
  `DisableNPCPopulation` abhaengig, aber Population-Type 5 allein ist niemals Cheat-Evidenz. Der
  eigenstaendige Prevention-Pfad verlangt stabile aktuelle/erste Owner-Bindung sowie ein erfolgreich
  gelesenes `HasEntityBeenMarkedAsNoLongerNeeded`. Fahrzeuge brauchen zusaetzlich
  `HasVehicleBeenOwnedByPlayer`; WaveShields alternativer `train`-Fallback wird wegen normaler
  Ambient-Zuege bewusst nicht uebernommen. WaveShields **zweiter** AIv2-Fahrzeugzweig ist dagegen
  portiert (`hasStagedVehicleSpawnEvidence`): released, nie player-owned, Speed 0, Motor aus,
  `DoorLockStatus == 0` und innerhalb von `releasedVehicleLimits.stagedSpawnRadius` um den
  Spawner-Ped. Jede dieser Bedingungen ist tragend - faellt eine weg, erfuellt ein normal
  danebenstehendes Auto die Signatur. Bei Peds muss der Marker sechsmal innerhalb einer
  Sekunde fuer denselben stabil gebundenen Spieler auftreten. WaveShields Task-Fallback entfaellt
  komplett: 531 ist dokumentiert auch "kein/ungueltiger Task", und WaveShield selbst markiert den
  weiteren 221/Weapon-Zweig als noisy. Fehlende/fehlernde Natives lassen das Entity unangetastet.
  Unmittelbar vor jeder Cancellation wird der Owner nochmals gebunden. Auch ein Treffer cancelt nur
  und erzeugt aus diesen mehrdeutigen replizierten Flags **keinen permanenten Ban**.
  `DisableNPCPopulation` bleibt eine getrennte, ausdrueckliche Sperre: Clientseitig werden normale
  Ambient-Erzeugung/Dichte abgeschaltet, serverseitig werden einem gueltigen Player-Owner
  zugerechnete Population-Types 1-5 gecancelt. Ownerlose oder rein servererzeugte Entities werden
  bewusst nicht pauschal geloescht. Type 5 laeuft nicht in den allgemeinen Model-Sanitizer, die
  Grants oder die exakten Entity-Intents; mit ausschliesslich aktivem AIv2-Schalter tun das auch
  Type 6/7 nicht. Dadurch darf Ambient-AI weder Whitelist/Limiter erreichen noch die Freigabe eines
  folgenden legitimen Script-Spawns verbrauchen.
  **Ein released Fahrzeug (Type 5) hat aber seine eigene Lane** (`handleReleasedVehicleCreation`),
  weil WaveShield dort drei Dinge beurteilt und nicht nur den AIv2-Schalter. Spawnen und sofort
  `SetEntityAsNoLongerNeeded` ist der Standardweg, ein gelistetes Modell an einer Pruefung
  vorbeizubekommen, die nur Type 6/7 ansieht - also erreicht `VehicleBlacklist` diese Lane, und
  `AntiThrowVehicles` bekommt hier seine Einzelprobe fuer ein Fahrzeug, das schon bei der Erzeugung
  unmoeglich schnell ist. Nur diese beiden owner-kuratierten, nicht-heuristischen Urteile duerfen
  auf der Lane bannen; die beiden AIv2-Signaturen bleiben Cancel plus DEV-Log. Der Einzelproben-Ban
  traegt dieselben Guards wie die verzoegerte Lane (leer, stabil zugeordnet) und seine Schwelle
  liegt ueber der Vier-Sample-Schwelle - `releasedVehicleLimits` haelt beide zusammen, damit die
  Beziehung nicht driftet. Der Test pinnt die Beziehung, nicht die Zahlen.
  Persistente Bans und IP-Aufnahme verlangen ebenfalls den exakten Wert `true`; ein fehlender
  Bootstrap-Wert darf weder einen Ban erzeugen noch eine IP in dessen Identifier aufnehmen.
- **`block_net_game_event` ist die eine Einweg-Schicht.** WaveShields sieben Events werden ebenfalls
  geblockt, aber je an einen Detection-Schalter gebunden: `AntiRagdollExploit` ->
  `RAGDOLL_REQUEST_EVENT`, `AntiPickupSpawn` -> die beiden Pickup-Reward-Events, und der neue
  Schalter `AntiNetEventAbuse` -> `PLAYER_TAUNT_EVENT`, `NETWORK_PLAY_AIRDEFENSE_FIRE_EVENT`,
  `BLOCK_WEAPON_SELECTION`, `NETWORK_SPECIAL_FIRE_EQUIPPED_WEAPON`. Fuer diese vier hat Wails
  ueberhaupt keinen Lua-Handler, ohne den Block gibt es also gar keine Abdeckung. Bewusst **nicht**
  in `fxServerDetectionProtections`: FXServer hat kein Unblock-Kommando und keinen Weg, das aktuelle
  Block-Set zurueckzulesen. Nichts davon laesst sich also reconcilen, beim Resource-Stop
  restaurieren oder per Readback verifizieren. Daraus folgt beides: pro Boot wird jedes Event
  hoechstens einmal ausgestellt, und ein Fehlschlag darf das Protection-Gate **nicht** schliessen -
  eine unverifizierbare Schicht kann nicht sinnvoll fail-closed sein und loggt stattdessen laut.
  Wird ein solcher Schalter spaeter ausgeschaltet, bleibt das Event bis zum naechsten Serverstart
  geblockt; das Panel sagt das an der Schaltflaeche, der Server pro Event in der Konsole.
  Versionsabhaengig: unter FXServer-Build 16276 existiert das Kommando nicht, ab 16563 erwartet es
  den Event-**Namen** statt des Hashes. Beides falsch zu treffen heisst, dass der Block still nie
  passiert - die Fehlerart ohne Symptom.
  Zu `RAGDOLL_REQUEST_EVENT`: Wails' `WS_wails_ragdollRequestEvent`-Handler feuert nur auf einem
  Custom-FXServer-Build (WaveShield gated sein Gegenstueck hinter
  `GlobalState.WaveShieldCustomServerBuild`). Auf Stock-Builds ist dieser Block die einzige
  Ragdoll-Abdeckung, die es gibt; auf einem Custom-Build tauscht er dessen Ban gegen Prevention.
  Dasselbe gilt fuer `WS_wails_requestPhoneExplosionEvent` und
  `WS_wails_scriptEntityStateChangeEvent` - auch die sind auf Stock-Builds tote Handler, und ihre
  Abdeckung kommt dort allein aus den Convars.
- **Die serverweiten Nebenwirkungen stehen sichtbar am Panel-Schalter, nicht im Tooltip.**
  `AntiRequestControl` schaltet `sv_enableNetworkedScriptEntityStates` ab und trifft damit jedes
  Script, das Entity-Statebags repliziert; das ist aus dem Schalternamen nicht ableitbar. Solche
  Schalter tragen deshalb ein `Server-wide`-Badge und eine sichtbare Warnzeile
  (`DETECTION_WARNINGS` in der Konfigurationsseite). Wer einen neuen Schalter mit Convar- oder
  Engine-Wirkung hinzufuegt, traegt ihn dort ein.
- **Der Aggregat-Guard ist eine Arbeitsgrenze, kein Urteil - und darf deshalb kein Urteil
  ueberholen.** `aggregateRateExceeded` lief in `startProjectileEvent`, `ptFxEvent`,
  `explosionEvent`, `weaponDamageEvent` und `startNetworkSyncedSceneEvent` vor der jeweiligen
  Signatur-/Allowlist-Entscheidung. Wer den Bucket mit voellig harmlosem Traffic fuellte, bekam den
  Rest des Fensters fuer **jedes** spaetere Event nur noch ein `CancelEvent()` - auch fuer das
  eigene Cheat-Payload. Reihenfolge jetzt: konstantzeitige Payload-/Allowlist-Urteile zuerst, danach
  der Guard, danach die zustandsbehaftete und Native-lesende Arbeit, die er begrenzen soll.
  `entityCreating` ist die bewusste Ausnahme (Guard vor den Modellurteilen): 240 Entity-Creations
  pro Minute sind kein harmloser Traffic, und mit aktiven Family-Limitern bannt das den Spieler
  laengst, bevor der Bucket voll ist.
- **One-Shot-Provenance wird erst dort aufgeloest, wo sie tatsaechlich entscheidet.**
  `hasActionGrant` und `consumeInstalledEntityIntent` liefen in `explosionEvent`/`ptFxEvent` vor den
  harmlosen Early-Returns und in `entityCreating` vor dem Rate-Guard. Ein Event, das nie beurteilt
  wurde, verbrauchte damit den Intent des naechsten legitimen Spawns - genau der Diebstahl, den die
  exakte Zuordnung verhindern soll. `entityCreating` nutzt dafuer einen memoisierten
  `resolveEntityProvenance()`; die Blacklist braucht den Intent wirklich und kann deshalb nicht
  einfach ueber den Guard wandern, der Resolver loest beides zugleich.
- **Modell-Listen: kuratierte Defaults resource-seitig geseedet.** WaveShields `autoWhiteList.lua`
  stand in keiner Migrations-Matrix und war die letzte echte Luecke. Zwei getrennte Sachen:
  - `autoBlackListTable` (212 bekannte Crasher-/Griefing-Props) ist jetzt der **Default** von
    `BlackListedObjects`. WaveShield prueft diese Liste als `PreBlackListedObjects` unconditional,
    also am eigenen Schalter vorbei. Wails macht das bewusst **nicht**: jede Gameplay-Detection
    haengt hier an genau einem Panel-Schalter, und ein unbedingter Ban-Pfad waere die eine
    Ausnahme davon. Als Default ist die Wirkung fuer eine frische Lizenz dieselbe, der Owner kann
    sie weiter kuratieren - und ohne sie liesse sich `ObjectBlacklist` gar nicht erst einschalten,
    weil eine leere Liste den Schalter per `LEGACY_LIST_REQUIREMENTS` entwaffnet.
  - `autoWhiteListTable` liegt als `RESOURCE_MODEL_ALLOWLIST_SEED` in `server.lua`, **nicht** in der
    Policy: `ox_inventory` (612) und `rcore_casino` (646) sprengen die 512-Eintraege-Wire-Grenze aus
    `validateLegacyDetectionPolicy` jeweils allein. Ein Set wird nur gemerged, solange genau diese
    Resource `started` ist; die Resource steuert also ausschliesslich ihre Anwesenheit bei, nie ein
    Modell eigener Wahl - deshalb ist das keine neue Vertrauensgrenze. Nur Allowlists duerfen
    geseedet werden: einen Blacklist-Seed haette die blosse Anwesenheit einer fremden Resource
    verbreitert, also in die falsche Richtung. WaveShields eigenes `WaveAdmin` ist nicht uebernommen.
  - **Die Whitelists sind auch bei WaveShield leer - das ist geprueft, nicht geschlossen.**
    `WaveShieldV4` enthaelt ueberhaupt keine Default-Config: `initializer.lua` setzt
    `WaveShield.Config` vollstaendig aus `API.GetServerConfig()`
    (`GET /api/license/<key>/config`), und `autoWhiteList.lua` ist nur der Aufsatz darauf. Die
    Antwort auf die Frage liegt deshalb in den Panel-Repos, nicht im Resource-Repo:
    `waveshield-v3/packages/config/src/defaultConfig.ts` und
    `WaveShield_Panel_API_v2/src/defaultConfig.json`. Beide Generationen stimmen ueberein und
    erklaeren zugleich, woher unsere eigenen Defaults stammen - sie sind 1:1 von dort:
    `BlackListedWeapons` 18, `WhiteListedProjectiles` 3, `BlackListedVehicles` 146,
    `BlackListedExplosions` 59, und `WhiteListedVehicles`/`WhiteListedPeds`/`WhiteListedObjects`/
    `WhiteListedParticles`/`BlackListedPeds`/`BlackListedObjects` jeweils **leer**.
    `VehicleWhitelist`, `PedWhitelist` und `ParticleWhitelist` sind dort also genauso unbenutzbar
    wie hier, und `BlackListedObjects` deckt WaveShield ausschliesslich ueber den immer-an
    `PreBlackListedObjects`-Pfad ab - genau die 212 Props oben. Wer die Whitelists schliessen will,
    muss die Daten selbst erheben; es gibt keine Vorlage. **Nicht aus `WaveShieldV4` allein
    schliessen**, was WaveShield an Listen mitbringt - dort steht davon nichts.
- **Ein numerischer Listeneintrag ist ein roher Hash, kein Name.** `policyHashSet`s `add()`
  unterscheidet das wie WaveShields `transformTableValuesInHashKeys`. Vorher lief jeder Eintrag
  durch `GetHashKey`, ein eingetragener Hash wurde also ein zweites Mal gehasht und matchte
  lautlos nichts - obwohl beide Panel-Generationen dem Owner ausdruecklich sagen, er koenne Hashes
  einsetzen, und unser Listenfeld dasselbe anbietet.
- **`policyHashContains` haelt memoisierte Hash-Sets.** Vorher lief `GetHashKey` pro Eintrag und pro
  Aufruf; mit 212 Default-Objekten plus 146 Default-Fahrzeugen waeren das hunderte Native-Calls pro
  Entity-Creation gewesen. Der Cache haengt an der **Tabellen-Identitaet** von
  `legacyDetectionPolicy` (nicht an einer Revisionsnummer - `applyPolicySnapshot` ersetzt die
  Tabelle auch bei Commits, die keine Revision hochzaehlen) und an
  `startedResourceGeneration`, das `onResourceStart`/`onResourceStop` hochzaehlen. Beim Aufbau
  gewinnt der erste Schreiber, damit ein Owner-Eintrag seinen Namen in der Ban-Reason behaelt, auch
  wenn ein Seed dasselbe Modell fuehrt.
- Das Panel zeigt keine wirkungslosen Evidence-/Command-Prefix-Schalter. Evidence bleibt an der
  Resource-Grenze bewusst hart deaktiviert, bis sie durch eine spaetere Source-Aenderung wieder
  freigegeben wird. `ShowIpAddress` steuert dagegen wirklich sowohl die Server-IP als auch
  Player-IP-Identifier in allen erzeugten Discord-Embeds. `EnableBans` wird als Ban-vs.-Kick und
  `StopServerWhenDetected` ausdrücklich als Anti-Backdoor-Verhalten beschriftet.
- **Anti-Crack ist staff-only und hat genau eine Ausnahme (2026-08-30).** Es gibt keinen
  per-Lizenz-`AntiCrackWebhook` mehr — weder in der Panel-Konfiguration noch als Ziel im
  Webhook-Dispatcher. Anti-Crack meldet, dass die Installation des Kunden manipuliert wurde; der
  Kunde ist Gegenstand des Reports, nicht sein Empfänger, und eine von ihm konfigurierbare Senke
  würde ihm zusätzlich den exakten Grund liefern, an dem sein Crack aufgefallen ist. Einziges Ziel
  ist `DISCORD_WEBHOOK_ANTI_CRACK` aus der Umgebung; ein noch gespeicherter Alt-Wert im
  Settings-JSON ist wirkungslos. Ein echtes Anti-Crack-Urteil bannt die Lizenz
  (`isBanned`/`banReason`) und `ws.ts` beendet die authentifizierte Session mit
  `anti_crack_violation`. Die einzige Ausnahme ist `RuntimeLicenseSettings.DevMode` — **nicht**
  mehr Admin-Besitz der Lizenz: eine Staff-Lizenz ist trotzdem eine laufende Installation, und
  Besitz als pauschale Immunität zu werten machte jeden admin-eigenen Server dauerhaft
  nicht durchsetzbar. DevMode ist ausschließlich von Plattform-Admins setzbar und muss bewusst für
  genau diese Lizenz aktiviert werden. Der Wire-Wert des Urteils bleibt `ADMIN_EXEMPTED`, weil
  `server.lua` genau diesen String matcht und eine ausgerollte Flotte bei einem neuen Token
  fail-closed in eine Resync-Schleife liefe. Die Admin-Ausnahme für `REFERENCE_MISSING`/
  `UPDATE_REQUIRED` bleibt unverändert an der Besitzerrolle — „nicht verifizierbar" ist kein
  Crack-Signal.
- Entity-/Particle-Hooks erzeugen keine pauschale Drei-Sekunden-Freigabe. Sie hinterlegen pro
  Aufruf eine höchstens 3000ms gültige, einmalig verbrauchbare Absicht für den exakten Entity-Typ
  plus Modell-Hash beziehungsweise Particle-Hash. `entityCreating`/`ptFxEvent` verbrauchen nur
  einen exakt passenden Eintrag; fremde Modelle, Typen und weitere Spawns laufen normal durch die
  Detection-Policy.
- **Die client-seitige NoClip-Lane (`noClipV1V15`) urteilt nur im eingeschwungenen Zustand.** Die
  Varianten V1-V15 bannen bewusst auf einem einzigen Sample ohne Strike-Serie (so 2026-08-10
  entschieden und in `test-wails-security.mjs`/`test-legacy-detection-coverage.mjs` festgepinnt) —
  das ist nur haltbar, solange der Ped nicht gerade durch eine Übergangsphase läuft. Spawn,
  Respawn, Character-Switch, Fahrzeugausstieg und ein framework-eingefrorener Ped erzeugen exakt
  die Task-/Flag-Kombinationen, die hier als Cheat-Signatur gelten (ein landender Ped ist
  `IsPedFalling` + `IsPedRunningRagdollTask` + `not IsPedRagdoll`, ein eingefrorener Spawn-Ped ist
  `IsPedFalling` mit Velocity 0). Deshalb: `IsEntityPositionFrozen` gehört zur Skip-Menge, und jedes
  Verlassen des eingeschwungenen Zustands — inkl. Ped-Wechsel und dem ersten Zyklus nach dem
  Policy-Snapshot — armiert ein 8s-Settle-Fenster, in dem nur die Kontinuitäts-Baselines
  mitgeführt und keine Variante bewertet wird. Die Fix-Richtung ist bewusst „Übergänge ausschließen"
  statt „Prädikate aufweichen"; wer hier Strikes wieder einführen will, kippt eine dokumentierte
  Entscheidung und muss die beiden Test-Pins mit ändern.
- **V6 entfernt, V10 bestaetigt jetzt (Stand 2026-09-20).** Die Einzel-Sample-Entscheidung vom
  2026-08-10 gilt weiter fuer V1/V2/V4/V5/V7/V8/V9/V11/V13/V15 - fuer diese zwei wurde sie
  bewusst gekippt, weil ihre Signaturen normales Spielverhalten beschreiben statt eines
  unmoeglichen Zustands. Beide Test-Pins sind entsprechend mitgeaendert.
  * **V6 ist geloescht.** Es bannte auf `IsPedFalling and not GetIsTaskActive(ped, 423)`. Task 423
    ist `CTaskNMHighFall`, der Natural-Motion-Task fuer einen **hohen** Sturz; ein normaler
    Sprung, ein Schritt von der Bordsteinkante, ein Sturz aus dem Fahrzeug und ein Fallschirm-
    sprung setzen `IsPedFalling` ohne 423. Die Signatur war also schlicht Springen, und sie traf
    nur gelegentlich, weil die meisten Spruenge zwischen zwei Samples des ~1s-Workers liegen -
    daher wirkte der Fehlban zufaellig. Keine Abdeckung verloren: `noClipLegacy` laeuft am selben
    `NoClip`-Schalter und macht denselben Vergleich als `fall-bypass`, mit zwei Absicherungen,
    die V6 nie hatte - Ragdoll-Ausschluss und eine Bestaetigungsserie.
  * **V10 zaehlt aufeinanderfolgende Samples** (`NOCLIP_RAGDOLL_MOTION_SAMPLES`), kein
    Zeitfenster. `CanPedRagdoll` ist bei jedem normalen Spieler `true` und filtert nichts; was
    bleibt - bewegt sich UND faellt UND ragdollt - ist exakt ein Stolpern (angefahren, gegen
    Geometrie gelaufen, getasert, Explosionsdruck), bei dem der Bewegungstask noch laeuft waehrend
    der Ragdoll schon uebernommen hat. Die **Lauflaenge** ist dabei tragend und kein Detail: ein
    Zeitfenster liesse zwei getrennte Stolperer Minuten auseinander zusammenzaehlen, und ein
    Fenster in der Groessenordnung des eigenen ~1s-Polls wird von Scheduler-Drift lautlos
    ausgehebelt. Der `else`-Reset ist deshalb Teil des Vertrags und gepinnt.
- **Die direkten `legacyNcStrike`-Fenster haengen an der Poll-Rate, nicht an einer Zahl.**
  `LEGACY_NC_CONFIRM_WINDOW_MS` ersetzt die frueheren 8-10s fuer die neun Checks, bei denen jeder
  Sample-Treffer direkt zaehlt. Hergeleitet: `noClipLegacy` pollt 850-1150ms, die hoechste
  Schwelle (3) braucht zwei Intervalle, also bis zu 2300ms bis zum entscheidenden Treffer - ein
  Fenster nahe dieser Zahl setzt den Zaehler bei einem einzigen langen Tick jedes Mal knapp vor
  der Schwelle zurueck, und die Detection feuert dann nie mehr, ohne dass irgendetwas das sagt.
  Der Test pinnt genau diese Ungleichung, nicht den Wert.
  **Ausdruecklich ausgenommen** sind `displacement-mismatch`, `universal-height` und
  `universal-envelope`: die gaten vorher auf einen inneren Zaehler bzw. auf eine akkumulierte
  Zeitspanne, ein kurzes Fenster wuerde deren Serie mitten in der Bestaetigung abschneiden.
- NoClip-Proben dürfen den Spielerzustand nicht verändern. Insbesondere kein `SetEntityCoords` als
  Detection-Test. Einzelne Client-Native-Mismatches brauchen zeitliche Bestätigung; Teleport,
  Speed und der replizierte NoClip-Movement-Mismatch werden bei aktivem Legacy-Rollout zusätzlich
  rein serverseitig über `readTrustedPlayerState()` korreliert.


### Identifier-Limit ist ein Dreiervertrag (Stand 2026-08-31)

`WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS` (server.lua), die Obergrenze in
`validateAdmissionIdentifiers` und `MAX_PLAYER_IDENTIFIERS` in `Panel/apps/ingress-api/src/
handlers.ts` sind **eine** Zahl (64) an drei Stellen. Sie waren es nicht: Admission ließ 64 zu,
das Panel akzeptierte 32. Ein Spieler mit genug Hardware-Tokens (bis 8 Account-Identifier + ein
`hwid:` pro Token + 3 Client-Fingerprints, also ab 21 Tokens) joint normal und scheitert danach an
**jedem** Payload über sich selbst mit `invalid_body` — auch an seinem eigenen Ban. Der Ban wird
lokal trotzdem durchgesetzt, das Reconciliation-Overlay löst sich aber nur auf, wenn ein
autoritativer Snapshot den Identifier enthält, und der tut es nie. Ein Unban im Panel hilft nicht,
weil dort kein Ban existiert; die A/B-Spool überlebt Neustarts. **Ergebnis war eine dauerhafte,
unsichtbare Aussperrung.** `GetPlayerSecurityIdentifiers` deckelt jetzt selbst und stellt
Account-Identifier plus Fingerprints voran, Hardware-Tokens sortiert ans Ende — abgeschnitten wird
also das Zahlreiche und am wenigsten Identifizierende, nie die License, auf die der Ban schlüsselt.
Sortiert, weil ein Offline-Replay desselben Bans sonst zum `ban_id_conflict` wird.

**Ein `pending`-Overlay hat jetzt zwei Grenzen.** Es hat bewusst keine normale Ablaufzeit — „wir
konnten das Panel noch nicht fragen" darf keinen Cheater zurücklassen. Das gilt aber nur, solange
der Upload noch gelingen *kann*. Eine definitive Ablehnung (`invalid_body`, `ban_id_conflict`) ist
kein Verbindungsproblem: das Panel hat geantwortet, ein identisches Payload erneut zu senden ändert
nichts, und das Panel ist die Autorität über Bans — einen, den es ablehnt, darf die Resource nicht
weiter lokal durchsetzen, wo der Betreiber ihn weder sieht noch aufheben kann. Unbekannte Fehler
bleiben retrybar, die Fail-Safe-Richtung ist also weiterhin Durchsetzung. Dahinter ein
6-Stunden-Backstop. Beide Pfade loggen laut; ein verlorener Ban darf nie still sein.

### E1–E6 entfernt (2026-08-31, Owner-Entscheidung)

Die Executor-/Overlay-Familie (Cursor-Warp per `SetCursorLocation` auf die Bildschirmmitte, plus
Insert/PageUp/PageDown-Fenster) ist vollständig raus — Worker, die drei Helfer, ihre fünfzehn
Fence-Autoritäten, State und Panel-Toggles. E1 und E5 waren schon im geerbten WaveShield-V4-Port
auskommentiert und konnten nie auslösen; E2/E3/E4/E6 waren aktiv, diese Abdeckung entfällt bewusst.
Nicht teilweise entfernen: der Worker hielt drei Einträge in der Legacy-Authority-Fence, und ein
übrig gebliebener Eintrag für einen Worker, der nie läuft, lässt dessen eigene Abstimmung
fehlschlagen. Die Suite pinnt, dass keiner der Namen zurückkommt.

### Gameplay-Bypass kommt aus dem Panel, nicht aus einer ACE (Stand 2026-09-01)

`Wails.Bypass` als FXServer-ACE ist **entfernt** — kein Objektname mehr im Code, keine
Startwarnung. Grund ist kein Geschmacksurteil: Auf einem realen Kundenserver antwortete
`IsPrincipalAceAllowed` zur Laufzeit `no` auf `resource.Wails`/`command` — genau die ACE, die
`server.lua` beim Boot prüft und ohne die es sich sofort stoppt. Sie war also Minuten vorher
nachweislich `true`. Alle anderen Formen (Spieler-ACE numerisch und als String, Direktabfrage des
Principals nach einem gerade gesetzten `add_ace`) sagten ebenfalls `no`. Ein Grant, der beim Boot
gilt und später nicht mehr, kann keine Enforcement-Ausnahme tragen; innerhalb von Wails ist das
nicht reparierbar. **Nicht erneut auf ACEs umstellen**, ohne diesen Befund zu widerlegen.

WaveShield V4, das laut Owner funktionierte, hing ebenfalls nicht daran: `doesPlayerHavePerms`
prüft zuerst `Player(src).state["WS:isBypass"]` aus der `/checkPlayer`-Antwort des Backends und
fällt erst danach auf `IsPlayerAceAllowed` zurück.

Mitgliedschaft steht in `RuntimeLicenseSettings.BypassGroups` und reist im authentifizierten
Policy-Snapshot. Live-Aktualisierung ist dadurch geschenkt: `policyRevision` steigt bei jeder
Änderung, jeder Heartbeat trägt den DB-Stand — eine Gruppe zu ändern wirkt ohne Neustart und ohne
`server.cfg`. Gepflegt wird sie auf der eigenen Panel-Seite **Bypass** (Sidebar, über „Admins"),
nicht in der Konfigurationsseite: eine Ausnahmeliste ist das eine Stück Konfiguration, bei dem
niemand an zwanzig fremden Schaltern vorbeiscrollen sollte, um zu sehen, wer wovon befreit ist.

Ein Eintrag hat Name, Enabled-Flag, Identifier, optionale ACE-Objekte und entweder eine
Detection-Liste oder `allDetections`. Dazu ein reines Panel-Feld `kind` (`player`/`group`), das nur
festhält, ob der Eintrag als eine Person oder als benannte Gruppe angelegt wurde; es wird
**vor dem Policy-Snapshot entfernt**, weil die Resource beides identisch behandelt und alles
Unerwartete auf der Leitung ablehnt (siehe Rollout unten).

Fünf Eigenschaften sind im Laufzeit-Vektor festgehalten und dürfen nicht aufgeweicht werden:

1. **Selbstschutz ist nie ausnehmbar.** `hasGameplayBypass` lehnt `AntiCheatTamper`, `AntiVanity`,
   `AntiTriggerClientEvent`, `AntiTriggerServerEvent` und `Manuell` ab, **bevor** eine Gruppe
   angeschaut wird. Die Durchsetzung war auch vorher strukturell sicher — beide Report-Lanes kehren
   bei `AntiCheatTamper` vor dem Gate zurück —, aber der Helfer sagte für jeden String „ja", den
   eine Gruppe abdeckte, und `allDetections` deckt alles ab. Das machte die Diagnose zur Lüge
   (`AntiCheatTamper exempt` für einen Spieler, der gebannt worden wäre) und den Helfer zur Falle
   für den nächsten Aufrufer. Der Test liest die Liste **aus der Quelle**, nicht als zweite Kopie:
   die stille Fehlerrichtung ist ein Typ, der die Liste verlässt und ausnehmbar wird, ohne dass
   etwas fehlschlägt.
2. **Scope vor Mitgliedschaft.** Eine NoClip-Gruppe macht keinen AimBot-Report still.
3. **Deaktiviert behält die Mitglieder** und nimmt niemanden aus — so lässt sich eine Gruppe zum
   Testen parken, ohne die Liste zu verlieren.
4. **Ohne Scope nimmt eine Gruppe gar nichts aus**, auch nicht bei der schwachen „von irgendwas
   ausgenommen"-Frage (`detectionType == nil`), die Connection-Policy und Moderations-
   Benachrichtigung stellen. Ein halb ausgefülltes Formular darf niemanden freistellen.
5. **Eine kaputte Gruppe reißt die übrigen nicht mit.**

**Ein additiver Settings-Schlüssel ist ein Vier-Stellen-Vertrag, und drei davon lehnen fail-closed
ab.** Das ist die teuerste Lektion dieses Features und hat das Protection-Gate eines Kundenservers
geschlossen:

- `ROLLING_RUNTIME_SETTING_KEYS` in **`ingress.js`** ist die erste und wichtigste Stelle.
  `validRuntimeSettings` verwirft dort jeden unbekannten Schlüssel, `validPolicySnapshot` fällt
  darauf, der `connected`-Frame wird als `auth_protocol_malformed` abgelehnt — **bevor Lua den
  Snapshot je sieht**. Ein unbekannter Schlüssel ist hier kein tolerierter Extrawert, sondern
  totaler Auth-Ausfall. Genau das passierte am 2026-08-30 mit `DevMode`/`AutoUpdate` und am
  2026-08-31 mit `BypassGroups`, als nur der Lua-Validator angepasst wurde.
- `validateRuntimeSettings` in **`server.lua`** verwirft bei unbekanntem Schlüssel den gesamten
  Policy-Snapshot und schickt die Installation auf den `policy_schema_upgrade_required`-Pfad; mit
  `AutoUpdate = false` hängt sie dort bis zu einem manuellen Update.
- Die Zod-Grenzen in **`routes/licenses.ts`** müssen die Lua-Grenzen exakt spiegeln — was das Panel
  speichert, die Resource aber ablehnt, kostet einen Server seine ganze Policy, nicht nur eine
  Gruppe.
- `SETTINGS_DEFAULTS` in **`license-configuration.ts`** ist die *Storage*-Registry (Schreib-
  Allowlist **und** Lesefilter) und erbt `RUNTIME_LICENSE_SETTINGS_DEFAULTS` per Spread. Die beiden
  wollen Gegensätzliches: `BypassGroups` fehlt bewusst in den Runtime-Defaults, damit eine leere
  Liste nie auf die Leitung geht — es aus der einen zu nehmen hat es still aus der anderen
  mitgenommen, und jede gespeicherte Gruppe wurde beim Schreiben und beim Lesen verworfen. Der
  Schlüssel muss für Storage **explizit** deklariert sein.

`scripts/test-secure-transport.mjs` hält die Invariante jetzt dateiübergreifend: es liest den
Settings-Vertrag des Panels und die Allowlists aus `ingress.js` und schlägt fehl, sobald das Panel
etwas senden kann, das `ingress.js` ablehnen würde. **Das Weglassen bei leerer Liste ist keine
Absicherung, sondern eine Verzögerung** — der Schlüssel erscheint erst, wenn jemand die erste
Gruppe anlegt, also im Produktivbetrieb statt beim Deploy.

`wails bypass` (Serverkonsole, nur `source == 0`) zeigt die Gruppen des aktiven Snapshots, pro
Spieler die Antwort für `NoClip`/`AimBot`/`AntiCheatTamper` und dessen Identifier. Es druckt
niemals IPs und schickt Identifier nie über `writeCommandOutput` in die Panel-Konsole.
`wails.integration.grace` + `GrantPlayerAction` bleiben davon unberührt: das ist der Weg für ein
**Script**, das gleich etwas tut, das wie ein Cheat aussieht — der Bypass ist für einen Menschen.
`add_ace resource.<name> Wails.Bypass allow` war immer wirkungslos, weil dort ein Spieler geprüft
wird und nie die aufrufende Resource.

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

## Arbeiten an `client.lua`: fünf bestätigte Fallen

Diese haben jeweils schon einmal echten Schaden angerichtet (False-Bans auf jedem Join, eine
Resource, die gar nicht mehr lädt, bzw. eine Detection, die lautlos nie wieder auslöst). Vor jeder
Änderung an `client.lua` gegenprüfen:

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
   Closure, die sich selbst inspiziert, muss unvirtualisiert bleiben (so gelöst für
   `debugProbe`, die `string.dump`-Test-Closure und `chunkEnvironmentGuard`).
   **Das Repo steht auf Luraph v14, und das ist eine gemessene Entscheidung (2026-08-30):**
   Syntax sind Makros, keine Attribute – `LPH_NO_VIRTUALIZE(function(...) ... end)` und
   `LPH_JIT_MAX(function(...) ... end)`. v15 hat beide durch
   `function(...) LPH_ATTRIBUTES(VM(NONE)) ... end` bzw. `PRESET(FAST)` ersetzt; die Nodes sind
   wechselseitig inkompatibel (v15 bricht mit `Unknown macro` ab, v14 kennt die Attributsyntax
   nicht). Beim Obfuskieren zusätzlich **Disable Line Information einschalten**.
   Der Grund für v14 ist Performance: dieselben drei Chunks kosteten unter v15 Spitzen von 2,8ms
   im resmon, unter v14 0,64ms. Das Gegenargument (v14 hat mehr öffentliche
   Devirtualizer-/String-Dumper-Abdeckung, und nur v15 lässt sich pro Funktion steuern) wurde
   gegen den Faktor 4 abgewogen und verworfen. Wer zurück auf v15 will, braucht erst eine neue
   Messung – nicht umgekehrt.
   Zwei Folgefallen, beide bereits behoben, aber beim nächsten Umbau wieder relevant: der
   Makroaufruf ist im **unobfuskierten** Build ein echter Global-Zugriff, die Funktion trägt
   dadurch ein zusätzliches `_ENV`-Upvalue. `debugProbe` darf deshalb nicht auf Index 1 prüfen
   (Wert-Identität statt Position), und `blockerHasUpvalues` toleriert genau diese eine
   `_ENV`-Zelle, sonst schlägt der fail-closed Bootstrap-Check im Dev-Build an.
   Upvalue-**Namen** werden ohnehin gestrippt – nichts darf Zellen über ihren Namen identifizieren
   (siehe die positionsgebundene Bindung der `callbackA/B/C`-Zellen in `internalAddEventHandler`).
   **Und der Call-Stack ist unter Virtualisierung ebenfalls nicht beobachtbar:** `debug.getinfo(2)`
   liefert Luraphs Dispatcher-Closure, nie die aufrufende Wails-Funktion. Der Gameplay-Cycle-Fence
   verglich damit die Worker-Identität und wies dadurch auf v15 **jeden** Worker ab; er ist seit
   2026-08-29 auf die Coroutine als Autorität umgestellt (`ownerThread == runningThread`, Owner-Slot
   muss weiterhin eine echte registrierte Funktion halten) und bleibt es auch auf v14 – das ist
   kein v15-Sonderfall, sondern eine Eigenschaft jeder virtualisierten VM. Bewusst aufgegeben: zu
   bemerken, dass eine *andere Funktion innerhalb des bereits besessenen Coroutine* den Fence
   betritt. Ein `if LPH_OBFUSCATED then überspringen` wurde ausdrücklich verworfen – das legt die
   Schicht für 100% des Produktivtraffics still. Vor jedem neuen Stack- oder
   Closure-Introspektions-Check: dieselbe Frage stellen, sonst ist es der nächste Massen-Fehlalarm.
   **Drei Blöcke tragen `LPH_JIT_MAX`** (2026-08-30): Gameplay-Cycle-Fence, Native-Exec-Watchdog
   und der globale Integritäts-Watchdog. Alle drei sind hochfrequente, geteilte
   Sicherheitsinfrastruktur ohne Detection-Semantik; der Gameplay-Cycle-Fence ist die am häufigsten
   ausgeführte gemeinsame Maschinerie (`aimBot` und `executorDetection` je 75–135ms, solange ihre
   Policy an ist; die übrigen Gameplay-Worker laufen seit 2026-08-30 auf ~2s), der letzte der
   größte Sweep im Client
   (Public-Native-Baseline/-Backing, 272 `PROTECTED_DYNAMIC_FUNCTION_NAMES`, vier Member-Walks pro
   tiefgefrorener Stdlib-Tabelle). JIT lässt den Block in der VM und senkt nur die
   Bytecode-Security-Passes; `LPH_NO_VIRTUALIZE` gehört dort nicht hin. Der Native-Slot-Sweep läuft
   zusätzlich über vier Teiltakte à 250ms statt in einem Burst — Abdeckung unverändert (jeder Slot
   einmal pro `NATIVE_SLOT_GUARD_INTERVAL_MS`), aber die Frame-Spitze fällt auf ein Viertel. Die
   Cursor-Resumption per `next` ist zulässig, weil `wrappedNativeWrappers` nach dem synchronen
   Bootstrap nie wieder beschrieben wird; `scripts/test-wails-security.mjs` beweist die vollständige
   Abdeckung für neun Größen in einer echten Lua-VM.
   **Dasselbe Muster gilt inzwischen für drei weitere Sweeps (2026-08-31), jeweils gemessen statt
   geraten:** Das Record-Audit des Protected-Event-Ledgers (2,94 ms) läuft über dieselben vier
   Teiltakte; sein Cross-Check löscht jeden Handler, den kein Record deckt, und ist deshalb an den
   **vollständigen** Durchlauf gebunden — gegen einen Teil-Akkumulator würde er lebende Handler
   entfernen. Eine Ledger-Größenänderung startet den Pass neu statt zwei Generationen zu mischen.
   Der `globalIntegrityWatchdog` (2,14 ms) schneidet seine drei index-adressierbaren Listen
   (272 Dynamic-Names, 122 Protected-Globals, 10 Deep-Freeze-Tabellen) per **Phase statt Cursor** —
   ein Cursor über eine Liste veränderlicher Länge kann eine Lücke lassen, und eine Lücke heißt hier
   stillschweigend unbewachte Native-Slots. Die zwei Hash-Walks über die Public-Native-Tabellen
   behalten bewusst die alte Kadenz, weil sie beim Iterieren Einträge löschen und ein später
   fortgesetzter `next`-Cursor auf einem entfernten Key sitzen könnte. Für beide Slicings beweist die
   Suite die exakte Partition bzw. „jeder Record genau einmal pro abgeschlossenem Durchlauf, nie ein
   Cross-Check auf unvollständigem Satz, voller Durchlauf immer innerhalb einer Periode" in einer
   echten Lua-VM — das Letzte ist das, was Verteilen von Seltener-Machen unterscheidet.
   Zwei wiederkehrende Shapes sind mit `npm run bench:shapes` reproduzierbar gegeneinander gemessen
   (fengari, also nur das Verhältnis aussagekräftig – unter Luraph fällt es eher größer aus, weil
   genau das Weggefallene virtualisiert am teuersten ist): ein `native()`-Aufruf pro Schleifen-
   iteration gegen eine einmal gehobene Referenz **3,6×**, und ein Authority-Aufruf pro Key gegen
   einen Batch über 115 Keys **2,0×**. Beide Muster tauchen im Client mehrfach auf; der Benchmark
   existiert, damit eine künftige Änderung an diesen Stellen nicht wieder nach Bauchgefühl bewertet
   wird.
   Beim `nativeExecWatchdog` fiel dabei auf, dass das alte Gate für **einen** Abschnitt existierte:
   `libraries` 0,028 ms, `privateApi` 0,018 ms, `ledgerAuthority` 0,110 ms und `caches` 0,021 ms
   gegen `records` 2,94 ms. Die billigen laufen jetzt jeden Teiltakt, also **vier Mal so oft** statt
   seltener; nur Cache-Trim und Tamper-Flush bleiben periodisch, damit die Report-Kadenz gleich
   bleibt. **Nicht angefasst und bewusst so:** die
   Detection-**Bodies** bleiben voll virtualisiert und ohne JIT – sie sind das, was ein Angreifer
   am ehesten lesen will.
   **`LPH_JIT_MAX` reicht bei engen Rechenschleifen nicht** (gemessen 2026-08-30 mit FiveMs
   Profiler auf einem echten obfuskierten Build): JIT lässt den Block in der VM, also bleibt jede
   Elementaroperation ein VM-Dispatch. `detectionConfigFingerprint` kostete damit **7,783 ms pro
   Heartbeat** – 78 % des gesamten Heartbeats und der größte Einzelposten im Client – für rund 2780
   Folds, also ~2,8 µs pro `h = (h*131 + b) % M`. Clientseitig stehen deshalb auf
   `LPH_NO_VIRTUALIZE`: `detectionConfigFingerprint`, die Ledger-`validateSequence` und die sieben
   Poly1305-Funktionen (`polyBytesToLimbs`, `polyLimbsToBytes16`, `polyClampR`, `polyBlock`,
   `polyLimbsGE`, `polyLimbsSub`, `poly1305Mac`). Kriterium für diese Ausnahme ist **kein Geheimnis
   und keine Detection-Semantik** – ein ungeschlüsselter Hash über Policy, die der Server ohnehin
   selbst hält; ein struktureller Sequenz-/Seal-Walk; RFC-8439-Arithmetik, deren Sicherheit
   vollständig im serverseitig ausgestellten Einmalschlüssel liegt und damit in Daten, nicht im
   Code. Virtualisiert bleibt alles, was *entscheidet*: Tamper-Witnesses, Enforcement-Pfade und die
   Detection-Bodies. **Serverseitig** stehen dieselben sieben Poly1305-Funktionen auf
   `LPH_NO_VIRTUALIZE` – der MAC läuft dort pro Heartbeat **pro Spieler** und lässt sich nicht
   cachen, weil er für jeden Spieler und Counter ein anderes Plaintext abdeckt. Der
   **Server-Fingerprint bleibt dagegen `LPH_JIT_MAX`**, weil er das grundsätzlichere Problem anders
   löst: `WailsSessionSecurityPrivate.cachedDetectionConfigFingerprint` cacht ihn, sodass er nur
   noch bei einem Policy-Wechsel läuft statt 32×/s auf einem 64-Slot-Server. Der Client kann das
   nicht – dort **ist** der Fingerprint der Witness, und ein Cache ließe eine manipulierte Tabelle
   weiterhin den ehrlichen Wert melden. Auf dem Server ist die Tabelle die vertrauenswürdige
   Referenz, es gibt also nichts zu bezeugen.
   Der Cache hängt an **beiden Tabellen-Identitäten und der Revision**. Die Revision allein reicht
   nicht: `applyPolicySnapshot` ersetzt beide Tabellen, kehrt bei `broadcast == false` aber vor dem
   Hochzählen von `detectionConfigRevision` zurück – ein reiner Revisions-Key würde für die neue
   Policy einen veralteten Fingerprint liefern und jeden Client mit „fingerprint mismatched"
   trennen.
   **Gemessene Wirkung (2026-08-30, gleicher Client, obfuskiert):** `heartbeat:config`
   7,783 → 0,589 ms (−92 %), `nativeExec:ledgerAuthority` 1,638 → 0,110 ms (−93 %), Heartbeat
   gesamt 10,015 → 3,056 ms, schlechtester Frame 27,16 → 19,75 ms. Wer eine dieser Funktionen
   zurück auf `JIT_MAX` stellt, holt sich Faktor 13–15 auf dieser Strecke zurück.
   Ebenfalls beachten:
   Luraph deaktiviert `string.dump` funktional – ein Fehlschlag dort ist unter Obfuskation normal
   und darf nur über die Identitätsprüfung der Primitive verziehen werden, nie über ein pauschales
   `if LPH_OBFUSCATED then return true end` (das würde den Check für 100% des Produktionstraffics
   stilllegen).

   **Obfuskierte Performance ist ein eigenes Problem (Stand 2026-08-31).** Der Owner hat gemeldet,
   dass derselbe Client unobfuskiert gut läuft und obfuskiert nicht akzeptabel ist. Daraus folgt
   die Reihenfolge, in der optimiert wird: nicht Algorithmen, sondern **wie viele virtualisierte
   Operationen überhaupt ausgeführt werden** und welche davon die volle Behandlung brauchen.
   Vier Hebel, in absteigender Wirkung:

   1. **Lua-Schleifen über Strings durch einen C-Aufruf ersetzen.** Das ist der größte Einzelhebel,
      weil unter Luraph der Schleifenkörper virtualisiert ist, die C-Funktion aber nicht. Konkreter
      Fund: `hexToBytes` dekodierte den 320-Schlüssel-Batch (10240 Byte) Byte für Byte mit
      `string.sub`+`tonumber`+`string.char`+Table-Append — ~150k virtualisierte Operationen **in
      einem Frame**, bei `wails:init` und danach alle ~10 Minuten, serverseitig zusätzlich **pro
      Spieler**. Jetzt `string.gsub` mit einer 1024-Einträge-Paartabelle als Ersetzung: ein C-Aufruf
      pro Schlüssel, gar keine Lua-Schleife mehr (4,7× in fengari, unter Luraph mehr).
      Die Validierung ist **äquivalent, nicht ähnlich**: `gsub`-Treffer sind überlappungsfrei und
      von links, also können exakt `#hex/2` Zwei-Zeichen-Treffer den String nur lückenlos kacheln —
      das sind genau die ausgerichteten Paare der alten Schleife. Deshalb prüft der Code die
      Trefferzahl, und `test-heartbeat-crypto.mjs` fährt **beide ausgelieferten Kopien** gegen die
      ersetzte Implementierung über 532 Eingaben. Ohne die Zählprüfung akzeptiert der Dekoder `"zz"`.
   2. **`LPH_JIT_MAX` auf hochfrequente geteilte Infrastruktur.** Neu dazugekommen:
      `privatePinnedNative` (114 direkte Aufrufstellen plus jeder `native()`-Aufruf) und `native`
      (337 Aufrufstellen). Beide entscheiden nichts, sie lösen einen Namen auf und `pcall`en ihn.
      **Ausdrücklich nicht `LPH_NO_VIRTUALIZE`:** ein devirtualisierter Native-Dispatcher ist das
      Wertvollste im Chunk zum Auffinden und Stubben, ein Patch dort legt alle Detections auf
      einmal still.
      `native` und `legacyNcNative` lesen direkt dieselbe private `protectedDynamicFunctions`-
      Tabelle mit Typprüfung und `pcall`, ohne einen zusätzlichen Aufruf in `privatePinnedNative`.
      `verifyTrustedPublicClosures` und `restoreNamedUpvalue` bleiben ebenfalls per `LPH_JIT_MAX`
      virtualisiert. Ihre Namenssuche teilt sich nur innerhalb eines synchronen Prüfdurchlaufs
      einen Index pro Closure; Werte werden frisch gelesen, der Index verfällt vor dem nächsten
      Tick. Pro Closure entsteht nur eine Indextabelle; ihre Suchposition liegt getrennt von
      den Upvalue-Namen in der passlokalen Registry. Prüftakte, Reparaturen und die
      positionsgebundenen Callback-Prüfungen bleiben erhalten.
      Der Gameplay-Cycle-Fence vergleicht die drei frisch gelesenen Kapseln ohne zusätzliche
      Vergleichs-Closure. Reihenfolge und Wiederholung der Vergleiche bleiben unverändert,
      einschließlich fehlerhafter Werte mit zustandsabhängigem `__eq`.
      Die Cycle-/Progress-Reader dekodieren ihre drei Kapseln direkt, weiterhin mit drei
      unabhängigen `pcall`-Grenzen und unveränderter Validierung. Watchdog-Phasengrenzen werden
      direkt berechnet; Prüfumfang und Kadenz bleiben gleich. Worker-Source-Metadaten dienen
      nur der Fehlerdiagnose und werden erst im Fehlerpfad gelesen; die Referenzen stammen
      aus demselben Aufrufbeginn. Die laufenden Caller- und Herkunftsprüfungen bleiben frisch.
      Die gesunde Coroutine-Kontextprüfung löscht ihre drei alten Anomalieeinträge direkt;
      Fehlerpfade, aufeinanderfolgende Fehlbeobachtungen und Meldeschwelle bleiben unverändert.
      Die beiden nachgeschalteten Legacy-Fences melden Fehler direkt im jeweiligen Fehlerzweig;
      ein gesunder Durchlauf erzeugt dafür keine Hilfs-Closures mehr.
      Der Gameplay-Roster erzeugt seine Capture-Closure nur bei einem fälligen Walk und greift
      direkt auf seine wiederverwendeten Snapshot-Slots zu. Die heißen Ledger-Operationen
      `record`/`active` dekodieren direkt; jede Kapsel behält ihren frischen `pcall`, die bisherige
      Validierung und die Reihenfolge bis zum ersten Treffer bzw. beschädigten Eintrag.
      Der optionale Native-Watch ruft seine 57 Getter direkt aus derselben privaten Tabelle auf,
      ohne die bisherige Wrapper-Kette; nur die Waffen-ID-Konvertierung behält ihren Lua-Callback.
      Nur sein aktiver Mess-Tick trägt zusätzlich `LPH_JIT_MAX`;
      Signaturen, Fehlergrenzen, Prüftakt und Aktivierung bleiben gleich.
   3. **Temporäre Instrumentierung darf nicht mitlaufen.** Die 51 Profiler-Scopes hängen jetzt an
      `Trusted.PROFILER_SCOPES` (ausgeliefert `false`). Vorher kostete jeder Scope einen Aufruf in
      `resolveProfilerScopeNatives`, einen `Trusted`-Index, einen `pcall` in die Native, ein
      `coroutine.running()` und einen Weak-Table-Zugriff — rund 200×/s, dauerhaft, um nichts
      aufzuzeichnen. Für einen Messbuild die Flagge auf `true` setzen, obfuskieren, profilen,
      zurücksetzen. Beides ist gepinnt (Flagge muss `false` ausliefern, kein Scope-Aufruf darf
      außerhalb des Gates stehen).
      Bei aktiven Scopes lesen Begin/End den vorhandenen Native-Cache direkt; auch ein fehlendes
      Native-Paar bleibt als `false` gecacht. Tiefenzähler, Coroutine-Zuordnung und End-Latch ändern
      sich nicht. Die fünf Diagnose-`record`-Aufrufe für Heartbeat/Live-State prüfen den
      Native-Watch-Schalter bereits am Aufrufort; Scope-End und der Heartbeat-Abschlusszeitpunkt
      bleiben davon unabhängig. Aktive Diagnose-Samples berechnen beide Zeitdifferenzen direkt;
      Timer-Überlauf, Fenster-Reset und die Reihenfolge der Sample-Schreibzugriffe bleiben gleich.
      Die installierte `shared.lua` ersetzt Zeichen beim
      Event-Tokenisieren ebenfalls mit einer `gsub`-Ersetzungstabelle statt einer Lua-Byte-Schleife;
      das Datenformat bleibt bytegleich und die Funktion liefert weiterhin genau einen Wert.
      Der Event-Namenskonverter führt Bereitschaftsprüfung und Ersetzung direkt aus; beide
      `tostring`-Aufrufe und der dazwischen gelesene Substitution-Snapshot bleiben erhalten.
      Der Legacy-Report-Wrapper hat wie `enabled` einen Agreement-Fastpath über seine fünf
      Funktionszellen; der gewählte Report-Target bleibt vor dem Toggle-Aufruf lokal gebunden.
      Serverseitige Heartbeat-Key-Batches verwenden je einen frischen CSPRNG-Puffer mit disjunkten
      32-Byte-Sichten, die beim bisherigen Key-Wipe vollständig gelöscht werden. Die Poly1305-
      Berechnung tauscht pro Block ihre zwei aufruflokalen Limb-Puffer statt zehn Werte zu kopieren;
      die Ausgabe packt alle 16 Bytes mit einem `string.char`-Aufruf. Arithmetik, Schlüssel und
      Authentifizierungsformat bleiben unverändert. Die Block-Multiplikation faltet dieselben
      100 Teilprodukte direkt in zehn Akkumulatoren. Die 13-Bit-Float-Limbs und die Carry-Kette bleiben erhalten;
      ein BigInt-Test prüft alle 100 Limb-Paare sowie Randwerte und wiederverwendete Puffer.
      `scripts/bench-heartbeat-mac.mjs <Commit>`
      vergleicht beide Quellstände in Fengari; das ersetzt keine FXServer-Messung. Der Lua-Refill hängt
      Schlüssel über einen einmal gelesenen Offset an die private dichte Liste an. Der NUI-Evidence-
      Uploader hält nur einen 32-KiB-Restpuffer; vollständige Recorder-Chunks werden bis zum ACK als
      Sichten übertragen. Byte-Limit, Slice-Grenzen, Capture-Qualität und Übertragungsreihenfolge
      bleiben gleich. Bei geänderter Config-Schlüsselmenge endet ein ungültiger Sortierplan sofort;
      der Neuaufbau validiert weiterhin alle Schlüssel und liest die Werte frisch.
      `shared.js` verwirft bereits gedrosselte Duplikate vor der Cfx-Export-Auflösung und verwendet
      seinen privaten Observation-Eintrag erneut. Schlüssel, Zielspieler und Zeitgrenzen bleiben
      unverändert; ein fehlender Export verbraucht weiterhin keinen Drossel-Slot.
      Der Lua-Event-Authorizer übernimmt ausschließlich Status und erstes Ergebnis aus `pcall`
      direkt. Die RPC-Namensprüfung liest nur das erste Argument der privaten Argumenttabelle;
      der eigentliche Event-Dispatch bewahrt weiterhin sämtliche Argumente und Rückgabewerte.
      Ohne ein für die jeweilige Resource-VM freigeschaltetes Callback-Protokoll entfällt der
      Framework-Ignore-Helfer; Namensvalidierung, Ignore-Regeln und aktive Herkunftsprüfungen bleiben.
      Der serverseitige `timerElapsed` berechnet dieselbe vorzeichenbehaftete Zeitdifferenz direkt,
      ohne einen weiteren Lua-Aufruf; alle Timer-Feldzugriffe und Zeitgrenzen bleiben erhalten.
      Die sieben privaten Heartbeat-Pulse-Felder werden numerisch durchlaufen; Validierung,
      Zustandsfortschreibung und Readiness-Prüfung bleiben getrennt und in derselben Reihenfolge.
      Live-State-Identifier-Signaturen verketten die drei bereits validierten und sortierten
      Strings direkt, ohne zusätzliche Hilfstabelle; Prüfung und Sortierung bleiben unverändert.
      Der vertrauenswürdige Player-State-Reader liest seinen bestehenden optionalen Native-Cache
      direkt; First-Use-Auflösung und Fehlergrenzen bleiben unverändert.
   4. **Offen und noch nicht gemessen: `LPH_JIT_MAX` auf Detection-Bodies.** Der Satz „Bodies
      bleiben voll virtualisiert und ohne JIT" wurde für `executorDetection` und `aimBot` in der
      Hälfte aufgeweicht, die seine eigene Begründung trägt — der genannte Grund ist, dass ein Body
      das ist, was ein Angreifer am ehesten *lesen* will, und JIT devirtualisiert nicht. Bewusst
      nur diese zwei, weil **das Verhältnis JIT_MAX zu voller Virtualisierung in diesem Repo nie
      gemessen wurde** (gemessen ist nur NO_VIRTUALIZE gegen JIT_MAX mit 13–15×). Zahlt es sich im
      obfuskierten Profil nicht aus, ist der Commit einzeln revertierbar.

   **Der verbleibende Spike waren die zwei Watchdogs (Stand 2026-08-31, obfuskiert gemessen).**
   `tick (Wails)` lag bei 38,1 ms/s, aber ungleich verteilt: über 15,6s und 365 Thread-Resumes
   kosteten **1,73 Resumes pro Sekunde je 6–14ms und trugen 35% der gesamten Wails-Zeit**. Die
   Zuordnung läuft über die Raten, nicht über den Namen — Luraph legt den Chunk auf drei Zeilen,
   deshalb bleibt es auch mit eingeschalteter Line Information `client.lua[3..3]` (die kostet
   übrigens: 38,1 → 67,1 ms/s). Beide Watchdogs takten 4×/s mit einem teuren Teiltakt von vier, das
   ergibt 6/s billig + 2/s teuer — beobachtet 6,60/s und 1,73/s. Zusammen 27,5 der 38 ms/s.
   Das Falten der schweren Läufe modulo 250/500/1000/2000ms clustert **nicht**, weil FiveMs
   Thread-Aufwachzeiten driften; die Ableitung stützt sich also auf die Raten.

   Beide Bursts sind zerlegt, ohne Abdeckung oder Latenz zu ändern:
   - **Integritäts-Watchdog:** die zwei Hash-Walks über die Public-Native-Tabellen liefen ganz in
     Phase 0. Ein `next`-Cursor ging nicht, weil der zweite Walk beim Iterieren löscht. Jetzt
     Key-**Snapshot** in Phase 0, danach per Phase indiziert — ein Array-Index kann durch eine
     spätere Löschung nicht ungültig werden.
   - **`nativeExecWatchdog`:** Record-Pass und Cross-Check teilten sich einen Teiltakt. Jetzt Pass
     auf Phase 0–1, Cross-Check auf Phase 2–3 gegen den in Phase 1 eingefrorenen Satz. Periode und
     Erkennungslatenz unverändert.

   **Die Regel dahinter:** der Cross-Check löscht Handler, die kein Record deckt. Er darf deshalb
   nur einen Satz sehen, der **vollständig UND aktuell** ist. Die eingefrorene Menge wird bei
   *jeder* Hälfte erneut gegen den Ledger-Stand geprüft, nicht einmal beim Einfrieren, und ein
   unbrauchbarer Ledger-Root verwirft sie mit. Überspringen findet nichts, ein veralteter Lauf
   löscht lebende Handler — die Fail-Safe-Richtung ist damit keine Ermessensfrage.
   Der zugehörige Vektor prüft zusätzlich, dass die Stale-Absicherung von den Resize-Fällen
   **erreicht** wird. Die erste Fassung dieser Messung war eine Tautologie hinter genau der
   Bedingung, die sie testen sollte, und bestand auch ohne Absicherung. Eine unerreichbare
   Absicherung macht jede andere Zusicherung darüber wertlos.

   **Profiler-Scopes hängen an DevMode (2026-08-31).** `Trusted.PROFILER_SCOPES_BUILD` bleibt der
   Build-Schalter (ausgeliefert `false`), zusätzlich schaltet eine Lizenz mit DevMode die Scopes
   selbst ein — aus dem authentifizierten Envelope und dem Policy-Snapshot, an **beiden**
   `clientDevMode`-Zuweisungen. Zwei Flaggen, nicht eine: mehrere Worker halten einen Scope über
   ihr `Citizen.Wait` offen, ein gemeinsamer Schalter würde beim Live-Umschalten ein `End` zu einem
   bereits erfolgten `Begin` verschlucken und die Verschachtelung für den Rest der Sitzung
   zerstören — also genau dann, wenn jemand DevMode zum Hinschauen eingeschaltet hat.
   `PROFILER_SCOPES_ANY` wird beim ersten tatsächlich geöffneten Scope gesetzt und nie gelöscht.

   **Konstruktoren für Autoritäts-Capsules bleiben per Call.** `readProgress`' Kommentar dagegen
   („a persistent shared constructor would itself be a one-cell authority") hat recht und gilt
   genauso für `materializeCycle`: ein Per-Call-Local ist ein Stack-Slot und braucht zum Vergiften
   einen Hook, der bei **jedem** Übergang im nicht-yieldenden Body aktiv ist; ein geteiltes Upvalue
   braucht einen Schreibzugriff und hält dann dauerhaft. `debug.setupvalue` und
   `debug.setlocal`/`sethook` stehen zwar beide auf `PROTECTED_DEBUG_FUNCTIONS`, aber gegen ein
   vorab gesichertes echtes Primitiv sind die zwei Formen nicht gleichwertig. Der Hoist brachte
   gemessen **1,01×** (`npm run bench:shapes`) — es gab also nichts abzuwägen. Der Fünf-Wege-Vote
   bleibt gehoben: er ist ein reiner Vergleich über Werte, die der Aufrufer schon hält, kein
   Konstruktor für etwas, dem der Fence vertraut.

4. **fengari ist nicht bitgenau Lua 5.4.** Als Test-Orakel meldet es für nativ implementierte
   Funktionen `debug.getinfo(fn,'S').what == 'J'` statt `'C'`. Runtime-Tests deshalb gegen
   `~= 'Lua'` schreiben, nicht gegen exakt `== 'C'`.

   **fengari hat keinen echten 64-Bit-Integer-Subtyp — und das begrenzt, was in Lua-Krypto
   überhaupt shippbar ist (gemessen 2026-09-02).** `local a = 11783960160246919` ergibt dort
   `math.type(a) == 'float'`; alles über 2⁵³ verliert still Präzision. Konkreter Anlass: Poly1305
   auf 26-Bit-Limbs in Lua-5.4-Integern umzustellen (5 statt 10 Limbs, **25 statt 100
   Teilprodukten pro Block**, also Faktor 4 auf dem größten Serverposten, weil der MAC pro Spieler
   pro Heartbeat läuft und nicht cachebar ist). Die Umstellung wurde gebaut und gegen eine
   BigInt-RFC-8439-Referenz als **rechnerisch korrekt bewiesen** — und trotzdem zurückgerollt:
   `polyBlock`s gefalteter Akkumulator erreicht ~2⁵³·⁴, und genau dort kippt fengari auf Double.
   Das Repo könnte die Client/Server-Übereinstimmung also nicht mehr prüfen, und ein Fehler dort
   bricht jeden Heartbeat der gesamten Flotte gleichzeitig.

   Daraus folgt die allgemeine Regel: **die 13-Bit-Float-Limbs bleiben, und die Begründung in
   ihrem Kommentar ist zu präzisieren** — nicht „Lua kann das nicht" (Lua 5.4 kann es), sondern
   „das Orakel kann es nicht nachrechnen". Wer den Faktor 4 haben will, braucht zuerst ein
   zweites, integer-exaktes Lua-Orakel; ohne das nicht erneut versuchen. Dieselbe Grenze gilt für
   den ebenfalls verworfenen Closed-Form-Fold in `detectionConfigFingerprint`: der ließe sich mit
   einer aufgespaltenen `mulmod` unter 2⁵³ halten und wäre damit prüfbar, wurde aber gegen seinen
   Ertrag verworfen — nach dem `LPH_NO_VIRTUALIZE`-Fix kostet die Funktion noch 0,589 ms pro
   Heartbeat, also ~0,3 ms/s von ~38 ms/s, und dafür lohnt das Risiko einer Fingerprint-Abweichung
   („fingerprint mismatched" trennt jede Sitzung) nicht.
5. **Ein Sample-Intervall ist nie allein änderbar.** Mehrere Worker koppeln stillschweigend
   Schwellen und Fenster an ihre Poll-Rate, und beide Fehlerrichtungen sind lautlos: ein Fenster,
   das kleiner wird als zwei Polls, macht die Detection **unerreichbar** (`antiPlayerCrasher`s
   Reset-Fenster – der Kommentar dort dokumentiert den Fall), und eine Zeit-/Distanzhülle, die
   unter die Poll-Dauer fällt, erzeugt **Fehlbans** (`legacyMain`s Teleport-Hülle war auf 1500ms
   gedeckelt und hätte bei 2s Poll jedes schnelle Fahrzeug gebannt). Ebenso ist eine
   Per-Sample-Distanz wie NoClip V15s `movement >= 1.0` in Wahrheit eine Geschwindigkeit und muss
   auch so geschrieben sein. Vor jeder Intervalländerung den Body nach `now -`, `elapsed`,
   `windowMs` und rohen Distanzvergleichen absuchen und die Kopplung im Test als **Beziehung**
   festhalten, nicht als zweite Magic-Number.

   **Adaptive Taktrate ist der einzige zulässige Weg, einen Worker seltener laufen zu lassen
   (Stand 2026-08-31, `aimBot`).** Wenn ein Worker nur in einem beobachtbaren Zustand überhaupt
   etwas finden kann, darf er außerhalb dieses Zustands langsam takten – aber drei Dinge gehören
   untrennbar dazu, sonst ist die Sparmaßnahme ein Erkennungsloch: (1) ein Sample nach einem
   langsamen Wait wird **nie** bewertet, weil jede Per-Sample-Differenz (`delta > 12.0`) über das
   längere Intervall etwas anderes bedeutet; (2) die Bewertung setzt erst nach einem vollen
   Suppression-Fenster ununterbrochen schnellen Taktens wieder ein, weil die Suppression-Evidenz
   (Rückstoß-Task, Kollisionsnormale, Waffenwechsel) **vom Worker selbst** erhoben wird und eine
   in der langsamen Phase verpasste Transiente nachträglich nichts mehr unterdrücken kann;
   (3) alle Streak-Akkumulatoren werden über die Lücke gelöscht. Die Suppression-Zeitstempel selbst
   laufen in beiden Taktraten weiter. Im Test wird die Beziehung `Aufwärmzeit >= breitestes
   Suppression-Fenster` festgehalten, nicht die beiden Zahlen einzeln.

   **`executorDetection` lässt sich so ausdrücklich nicht behandeln** und bleibt bei 75–135ms:
   jeder seiner Flag-Zweige verlangt Insert/PageUp/PageDown innerhalb der letzten 2,5–10s, und
   diese Zeitstempel entstehen aus `GetControlNormal` – also aus dem *momentanen* Tastenzustand.
   Ein Tastendruck von 80–200ms wird bei 500ms Takt regelmäßig verpasst. Das wäre eine messbare
   Verschlechterung, keine Optimierung.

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
- **ABSOLUTE SPERRZONE – Discord-Profilbilder nie wieder ändern.** Die Implementierung sämtlicher
  Discord-Profilbilder, insbesondere des Profilbilds unten links in der Sidebar, darf nicht mehr
  angefasst, refaktoriert, verschoben, ersetzt, „optimiert“, separat gecacht oder umgangen werden.
  Sie muss unverändert über den gemeinsamen `UserAvatar` aus `session.user.image` laufen; keine
  lokale Upload-Quelle, statische URL oder separate Kopie dazwischenschalten. Der Discord-Provider
  muss mit `overrideUserInfoOnSignIn: true` bei jedem neuen OAuth-Login Name, Handle und Profilbild
  aus dem frischen Discord-Profil übernehmen.

  Nur eine neue, ausdrücklich genau auf diesen geschützten Profilbild-Pfad bezogene Anweisung des
  Users kann diese Sperre für die konkret verlangte Änderung aufheben. Bevor ein Agent dann auch
  nur die erste betroffene Datei editiert, muss er dem User unübersehbar mitteilen, dass er jetzt
  ausdrücklich die geschützte Discord-Profilbild-Implementierung ändern würde, die betroffenen
  Dateien und das konkrete Verhalten nennen und eine erneute eindeutige Bestätigung abwarten. Ohne
  diese zweite Bestätigung bleibt jede Änderung verboten. Das gilt für alle Agenten; `CLAUDE.md`
  übernimmt die Regel automatisch über `@AGENTS.md` und erhält keine duplizierte Fassung.
- **Admin-ID-Fallback nicht entfernen.** Beim Hinzufügen eines Server-Admins ist eine syntaktisch
  gültige Discord-ID selbst die Berechtigungsgrenze und muss auch dann hinzufügbar bleiben, wenn
  der rein kosmetische Profil-Lookup bei Discord ausfällt; nur die Username-Suche braucht einen
  verifizierten Discord-/Guild-Treffer. Plattform-Admins, die bereits ausdrücklich als Mitglied
  mit mindestens einer Berechtigung auf einem Server eingetragen sind, dürfen dessen Mitglieder
  verwalten; der globale Adminstatus allein bleibt weiterhin unzureichend. Diese Regeln nicht
  wieder auf CDN-Erreichbarkeit, einen zwingenden Bot-Lookup oder unbeschränkten Plattform-Admin-
  Zugriff zurückbauen. `CLAUDE.md` importiert diese Einträge über `@AGENTS.md` und bekommt weiterhin
  keinen duplizierten Inhalt.
- **IP-Pinning bleibt strikt (kein Auto-Bind).** `apps/ingress-api` blockt Auth-Requests, solange
  keine `License` mit passender `serverIp` existiert, statt die erstbeste anfragende IP
  automatisch an irgendeine Lizenz zu binden. Bewusste Entscheidung gegen Auto-Bind (Hijack-Risiko).
  Auch `trust proxy` in `apps/ingress-api/src/index.ts` bewusst nicht auf `true` setzen, siehe oben.
- **`License.serverIp` bleibt `@unique`.** Der komplette Auth-Flow hängt daran, dass die
  IP→Lizenz-Zuordnung eindeutig ist (kein License-Key mehr, der das sonst disambiguieren könnte).
- **Keine Besitznachweis-Prüfung für `serverIp` — bewusst akzeptiert (Owner-Entscheidung
  2026-08-25).** Ein Security-Review hat aufgezeigt: Da sich ein FXServer beim Ingress
  ausschließlich über seine Absender-IP ausweist (`findLicenseByCallerIp`, kein Key/Secret) und
  jeder Lizenz-Owner im Panel eine beliebige IP eintragen darf, kann ein Lizenzinhaber die
  noch nicht vergebene IP eines fremden FiveM-Servers auf seine eigene Lizenz pinnen. Verbindet
  sich dieser Server danach, läuft er unter der fremden Lizenz — inklusive Remote-Konsole
  (`ExecuteCommand`), Live-Spielerdaten, Bans/Logs und Multistream. Begrenzt auf IPs, die noch
  keine Lizenz beansprucht hat (`@unique`). Der User hat entschieden, dass das **so bleibt**:
  kein Challenge-Token in `server.cfg`, keine sonstige IP-Verifikation. Nicht erneut vorschlagen
  und nicht eigenmächtig „fixen“.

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
  im Bootstrap. Panel und Release-API verwenden deshalb dieselbe Obfuskationsregel: Nur
  `fxmanifest.lua` und der exakte Pfad `stuff/clientloader/clientloader.lua` sind ausgenommen;
  alle anderen Lua-Dateien brauchen weiterhin den erkannten Luraph-Output.
- Der Boot-Updater aktiviert ein signiertes Bundle in zwei Phasen: exakte Snapshots der aktiven
  Dateien, bytegenau gelesene `*.wails-update-stage`-Siblings, danach einzeln byteverifizierte
  Aktivierung mit Rückwärts-Rollback bei jedem Fehler und abschließender Vollsatz-Prüfung.
  `fxmanifest.lua` (und damit die sichtbare Zielversion) wird absichtlich zuletzt geschrieben,
  damit ein Host-Abbruch vor dem Commit beim nächsten Boot erneut ein Update anfordert. Die
  Stage-Dateien sind nicht ausführbar und werden weder committed noch in `dist/` kopiert.
- **Die Größe des signierten Bundles ist ein Vertrag zwischen vier Stellen.** Das komplette
  obfuskierte Resource-Set reist in genau einer WebSocket-Nachricht, und drei Resource-Konstanten
  entscheiden, ob sie ankommt: `MAX_INGRESS_WS_MESSAGE_BYTES` (32 MiB, zugleich `maxPayload` des
  ws-Clients), `MAX_UPDATE_BUNDLE_BASE64_BYTES` (24 MiB, exakt die Base64-Expansion der nächsten
  Zahl) und `UPDATE_LIMITS.maxTotalBytes` in `server.lua` (18 MiB dekodiert, 12 MiB pro Datei).
  Die vierte Stelle ist `publishRelease` in `Panel/apps/server/src/routes/admin.ts`: sie spiegelt
  dieselben drei Zahlen und lehnt ein zu großes Release mit `bundle_exceeds_resource_limits` ab,
  **bevor** signiert und gespeichert wird. Das ist die eigentliche Schutzschicht — ein einmal
  veröffentlichtes Übergroß-Bundle ist nicht mehr reparierbar, weil der Fix nur über denselben
  Update-Pfad reisen könnte; jede bereits ausgelieferte Installation bräuchte dann eine manuelle
  Neuinstallation. Die vier Zahlen deshalb nur gemeinsam ändern; `scripts/test-wails-security.mjs`
  pinnt die Beziehungen und verlangt zusätzlich Faktor-4-Luft über den unobfuskierten Quellen.
  Ebenso gekoppelt sind die drei Deadlines dieses Transfers, die von innen nach außen wachsen
  müssen (`CRITICAL_ACK_TIMEOUT_MS.getUpdate` 120s → `wailsGetUpdate`s `withTimeout` 125s →
  `checkForUpdate`s `callIngress` 130s): ein noch laufender Download darf nicht als
  „signed update preflight unavailable" enden.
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

- Commit-Stil: Englisch, kurze Subject-Zeile, ohne Scope-Klammern (z.B. `Add speedhack detection`)
- **Begründung/Kontext gehört in den Commit-Body, nicht in AGENTS.md (Stand 2026-08-24).** Frühere
  Praxis war, längere "was ist passiert und warum" Absätze mit Datum in diese Datei zu schreiben –
  das dupliziert, was ein Commit sowieso schon zeitgestempelt trägt. Ab jetzt: nicht-triviale
  Changes bekommen einen mehrzeiligen Commit-Body (`git commit -m "Subject" -m "Body..."`) mit der
  Begründung; `git log`/`git show` ist dafür die Quelle, nicht diese Datei. AGENTS.md dokumentiert
  nur noch zwei Dinge: (1) den aktuellen Architektur-/Verhaltensstand, (2) Entscheidungen, die
  keinem Code-Commit zugeordnet sind (reine Scope-/Policy-Entscheidungen ohne Diff). Keine neuen
  "am 2026-xx-xx gefunden, dreimal gefixt"-Postmortems mehr hier rein – das gehört in den Commit,
  der die Änderung tatsächlich macht.
- **Standardziel ist `main` (2026-08-25, Owner-Vorgabe).** Solange der Owner für eine Aufgabe
  nichts anderes sagt, wird direkt auf `main` committet und gepusht – kein Feature-Branch, kein
  PR-Umweg. Cloud-Sessions bekommen von der Ausführungsumgebung automatisch einen
  `claude/...`-Branch zugewiesen; diese Vorgabe des Owners geht vor. Feature-Branch nur, wenn er
  ihn ausdrücklich verlangt.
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
- **Jeder Commit wird zusätzlich in Google Drive gespiegelt (2026-08-25, Owner-Vorgabe).**
  Läuft ein Agent unter dem Konto `0randale196@gmail.com` in einem Cloud-Container, ist dessen
  Dateisystem ephemer – Repo wird beim Start frisch geklont, der Container nach Inaktivität
  eingezogen. Primär bleibt deshalb: committen und auf den zugewiesenen Branch pushen. Direkt nach
  jedem Push wird jeder neue Commit als vollständiger `git format-patch`-Auszug in den
  Drive-Ordner `WailsAC-Backups` hochgeladen, benannt `<Datum>_<kurzer SHA>_<Subject>.patch`. Ein
  Patch enthält Commit-Message, Autor, Datum und den kompletten Diff und lässt sich mit `git am`
  zurückspielen. Ebenso dorthin gehören Arbeitsergebnisse, die den Container nicht überleben und
  nicht ins Git gehören (Build-/Obfuskations-Artefakte, größere Reports und Logs). Alles privat
  ablegen, keine Freigabelinks erzeugen – das Repo ist kommerziell und nicht öffentlich.
- **Grenze des Drive-Connectors:** Uploads laufen ausschließlich inline durch den Tool-Aufruf, es
  gibt keinen Datei-Stream. Ein vollständiges Repo-Archiv oder `git bundle --all` (aktuell ~117 MB,
  davon 318 MB Worktree allein durch `Panel/apps/web/public/map-tiles`) ist darüber nicht
  übertragbar; Patches (KB-Bereich) dagegen problemlos. Ein echtes Voll-Backup des Repos braucht
  deshalb einen anderen Weg (Drive-Client auf einer Maschine mit Checkout, oder ein zweites
  Git-Remote), nicht diesen Connector.

## Was dieses Projekt NICHT ist

- Kein Open-Source-Projekt (kommerziell, lizenzpflichtig)
- Kein Framework wie ESX/QBCore (standalone)
