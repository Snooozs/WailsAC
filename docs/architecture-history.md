# Wails Anticheat – Architektur-Historie (Archiv)

> **Archiv, nicht maßgeblich.** Diese Datei ist keine Kontextdatei, wird nicht automatisch geladen
> und darf nie per `@` importiert werden. Sie enthält wortgleich die Passagen, die am 2026-09-23 aus
> `AGENTS.md` (Stand Commit `29a390c`) gekürzt oder entfernt wurden — Begründungen, Messreihen und
> Postmortems. Einzelne Aussagen darin waren schon zu diesem Zeitpunkt überholt (z.B. 10 s Gnadenfrist
> und Liveness-Gate der Waffen-Arbitration, Entwicklungs-Platzhalter-Schlüssel der Control-Plane).
> **Bei jedem Widerspruch gilt `AGENTS.md` bzw. der Code.** Weitere Historie: `git log -- AGENTS.md`.

## Warum Rewrite

_Ursprünglich `AGENTS.md` Zeilen 69–83._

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

## Selbstheilung bei fehlgeschlagener Auth (Stand 2026-08-27). Ein harter Auth-Fehler

_Ursprünglich `AGENTS.md` Zeilen 202–220._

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

## Control-Plane-Crypto v5 (Stand 2026-09-22, von Claude; noch nie gegen einen echten FXServe

_Ursprünglich `AGENTS.md` Zeilen 221–298._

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

## Players (Live-Tab), Map: ebenfalls echt (seit 2026-07-12) – `Wails/stuff/server/live-state

_Ursprünglich `AGENTS.md` Zeilen 356–403._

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

## Ban-Hologramm (Stand 2026-09-22, von Claude; kein Detection-Feature, rein kosmetischer

_Ursprünglich `AGENTS.md` Zeilen 444–507._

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

## Admin-Bereich – Funktionsparität mit dem Altprojekt (2026-07-13): Redemption-Key-Generieru

_Ursprünglich `AGENTS.md` Zeilen 518–527._

**Admin-Bereich – Funktionsparität mit dem Altprojekt (2026-07-13):** Redemption-Key-Generierung
(`/dashboard/admin/redemption-keys`, eigene Seite – die alte "Lizenzen"-Seite im Altprojekt meinte
Redemption-Keys, nicht License-Datensätze, eine Namenskollision zwischen alt und neu), Nutzer-
Rollenwechsel + Hard-Delete (mit Selbstschutz-Guards und einer Blockade, falls der Nutzer noch
Lizenzen besitzt – `License.ownerId` hat keinen echten FK/Cascade), Lizenz-Sperren+Grund/
IP-Reset/Laufzeit-Anpassung (auf der "Lizenzen"-Tabellenseite, nicht der Karten-basierten
"Server"-Seite), Coupon- und Versions-Erstellen/Löschen (beide hatten bereits UI-Buttons, die nur
an einen `toast.info(...)`-Stub gebunden waren), echtes Live-System-Metrics-Panel (`os`-Modul,
CPU/RAM/Disk/Netzwerk) und ein Quick-Actions-Card auf dem Admin-Dashboard.

## Stand (2026-07-13): Payment-Integration, echte TOTP-2FA und Remote-Konsolenbefehle sind

_Ursprünglich `AGENTS.md` Zeilen 535–537._

**Stand (2026-07-13): Payment-Integration, echte TOTP-2FA und Remote-Konsolenbefehle sind
geschlossen** (siehe oben).

## FiveMs `debug.getmetatable` IST `getmetatable` — gemessen, nicht angenommen (2026-09-04).

_Ursprünglich `AGENTS.md` Zeilen 812–856._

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

## Regressionstests: `npm run test:security` fährt inzwischen elf Teilskripte aus `scripts/`

_Ursprünglich `AGENTS.md` Zeilen 932–943._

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

## Die Waffen-Ausnahme ist qualitativ schwächer als die einmaligen Ausnahmen — das ist bekann

_Ursprünglich `AGENTS.md` Zeilen 1267–1650._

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

## Vier neue NoClip-/Tamper-Checks (Stand 2026-09-22, von Claude, Owner-Freigabe nach Regel N

_Ursprünglich `AGENTS.md` Zeilen 1651–1715._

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

## Die Whitelists sind auch bei WaveShield leer - das ist geprueft, nicht geschlossen.

_Ursprünglich `AGENTS.md` Zeilen 1859–1874._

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

## Die client-seitige NoClip-Lane (`noClipV1V15`) urteilt nur im eingeschwungenen Zustand. Di

_Ursprünglich `AGENTS.md` Zeilen 1915–1957._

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

## `Wails.Bypass` als FXServer-ACE ist entfernt — kein Objektname mehr im Code, keine

_Ursprünglich `AGENTS.md` Zeilen 2001–2013._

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

## 3. Luraph virtualisiert Closures. Eine virtualisierte Closure ist auf VM-Ebene Luraphs

_Ursprünglich `AGENTS.md` Zeilen 2144–2414._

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

## 4. fengari ist nicht bitgenau Lua 5.4. Als Test-Orakel meldet es für nativ implementierte

_Ursprünglich `AGENTS.md` Zeilen 2415–2438._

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

