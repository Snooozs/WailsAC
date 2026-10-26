# Wails – Sicherheits-Ledger & Release-Abnahme

Stand: 2026-08-02. `[x]` bedeutet, dass der Quellcode und die dazugehörigen automatischen
Regressionstests vorhanden sind. Ein automatischer Test wird nicht als FXServer-Livetest gewertet.

Diese Datei hält das Sicherheits-Ledger und die Live-Abnahme (ganz unten). Offene Feature-, Ops- und
Clientloader-Punkte stehen in [TODO.md](TODO.md).

## In-game Admin-Panel – Rechte kommen aus dem Panel

- [x] Wer das Menü (F10) öffnen darf, legt das Panel fest: der Owner und jedes Mitglied mit der
  Berechtigung `INGAME_PANEL` (Admins-Seite), im Spiel zugeordnet über den `discord:`-Identifier.
  `ALL` schließt sie nicht ein. Die früher dafür reservierte ACE `Wails.MenuPerms` wird nicht gebaut:
  eine ACE-Prüfung zur Laufzeit hat sich beim Bypass als unzuverlässig erwiesen.
- [x] Jede Aktion prüft `server.lua` erneut gegen diese Liste und die gebundene Live-Identität des
  Ziels (Lizenz, Connection-Epoch). Bannen und Entbannen verlangen zusätzlich `MANAGE_BANS`
  (oder `ALL`), Ban-Gründe und Detection-Logtexte sieht nur die Admin-Stufe (Owner, `MANAGE_ADMINS`).
- [x] Keine Aktion erteilt einen Bypass oder eine Ausnahme vom Selbstschutz. Spectate, Go to, Bring,
  Freeze und Heal laufen über kurze Wails-Action-Grants (höchstens 5 s, beim Spectate alle 2 s
  erneuert), denselben Weg wie eine integrierte Resource.
- [ ] Livetest auf einem FXServer: Öffnen mit und ohne Recht, jede Aktion, Spectate über
  Scope-Grenzen, Ingame-Multistream, Entzug des Rechts bei offenem Menü.

## Automatisch abgeschlossene Sicherheitsarbeiten

### P0 – Event-Vertrauensgrenze

- [x] Gefälschte Lua-Chunk-Namen und nachträglich ersetzte JavaScript-Stacks werden in
  reproduzierbaren negativen Tests abgelehnt.
- [x] `debug.getinfo()` und `Error().stack` sind nur Callsite-Signale. Die Berechtigung benötigt
  zusätzlich Session, Verbindungsepoche, instrumentierte Resource, Inventar, exakten Eventnamen,
  monotone Sequenz, Zielroute und einmaligen Verbrauch.
- [x] Der Child-Process-Installer erzeugt pro Resource ein versioniertes Inventar mit Runtime,
  Event-/RPC-Namen, Quelldatei, Zeile, Source-Hash, Manifest-Hash und stabilem Coverage-Fingerprint.
  Dynamische, ignorierte, Escrow-, fehlerhafte und nicht unterstützte Pfade sind sichtbar markiert.
- [x] Abgelaufene, doppelte, falschen Resources zugeordnete und nicht inventarisierte Intents werden
  serverseitig abgelehnt und selbst rate-limitiert protokolliert.
- [x] Payload-Größe, Argumentanzahl/-tiefe, globale und exakte Raten, Sessionzustand,
  OneSync-Ped-Ownership und Routing-Bucket werden vor kritischen Resource-Callbacks geprüft.
- [x] ESX-/QBCore-artige ausgehende RPCs und Callback-Handler werden separat inventarisiert; ihr
  gemeinsamer Transportname ist kein pauschaler Freibrief für beliebige Callback-Namen.
- [x] Confused-Deputy-Modelltest: Ein legitimer Callsite-Intent allein erfüllt keine fachliche
  Berechtigung, Ownership-, Ziel- oder Distanzprüfung.
- [x] Das Panel zeigt riskante Coverage samt Resource-/Eventliste. Eine geänderte riskante Coverage
  blockiert das Speichern, bis exakt ihr aktueller Fingerprint bewusst bestätigt wurde.

### P0 – Action-Grants

- [x] Installierte Grants sind an Spieler, aktive Resource, Kategorie, exakten Native-Namen,
  konkretes Ziel/Entity, maximal fünf Sekunden und begrenzte Nutzungen gebunden.
- [x] Automatische Installer-Grants sind drei Sekunden gültige One-Shot-Grants.
- [x] `GrantPlayerAction` erlaubt höchstens fünf Sekunden.
- [x] Fremdes Ziel, Wiederverwendung, Ablauf, Resource-Stopp/-Wechsel und Reconnect werden in
  negativen Tests abgelehnt.

### P1 – serverautoritative Grundlagen und Low-and-slow

- [x] Kritische Wails-Pfade bestimmen Quelle, Ziel, Spieler, Network Owner, First Owner und
  Routing-Bucket serverseitig; clientgewählte Fremdziele werden nicht als Autorität übernommen.
- [x] Ein separates 60-Sekunden-Aggregat begrenzt verteiltes Entity-, Projectile-, Particle-,
  Explosion-, Damage-, Sound- und Control-Request-Spam zusätzlich zu den Einzel-Buckets.
- [x] Whitelists werden erst nach Rate-/Attributionsprüfungen betrachtet und legitimieren weder
  schädliche Parameter noch fehlende Rollen, Ownership oder Distanz.
- [x] Clientbeschreibbare State-Bags wurden inventarisiert; Gameplay-Autorität wird nicht aus
  `GlobalState` oder einem `AddStateBagChangeHandler` übernommen. Wails setzt nur seinen
  geschützten Identitätszustand selbst.
- [x] Admission verlangt einen konsistenten servergelesenen `license:`-Identifier. Bans behalten
  unveränderliche Ursprungs-Identifier plus Aliase; ein Alias-Treffer oder mindestens zwei
  korrelierende Client-Fingerprints sperren den Reconnect.
- [x] Zu breite `Wails.Bypass`-, `command`-, Installer-, Ban- und Log-ACEs erzeugen beim Start eine
  verständliche Warnung.

### P1 – Detection-Evasion und Native-Invarianten

- [x] NoClip-Abtastung, Legacy-NoClip-Abtastung, serverseitige Bewegungsabfrage und rotierende
  Native-Invarianten verwenden begrenzten Jitter, ohne eine bestehende Ignore-Condition zu ändern.
- [x] Wiederholter horizontaler Positionsversatz bei nahezu null replizierter Geschwindigkeit ist
  ein zusätzlicher serverautoritativ beobachteter NoClip-Widerspruch (drei Treffer/zehn Sekunden,
  weiterhin nur unter dem normalen `NoClip`-Schalter).
- [x] Aktuelle NoClip V1–V15 und sämtliche Legacy-NoClip-Pfade bleiben additiv und unabhängig.
- [x] Whitelist-, Low-and-slow-, schrittweise Speed-/Movement- und Toggle-and-restore-Modellvektoren
  sind als negative/positive Regressionstests vorhanden.
- [x] Die vollständige Alt→Neu-Matrix dokumentiert pro Detection Wirkung (`cancel-and-ban`,
  `report-and-ban`, `config-only`), Autorität, Gameplay-Bypass-Grenze, Ersetzung oder Retirement.
- [x] Ein zentraler Native-Katalog beschreibt Argumentform, Rückgabetyp, verifizierten Hashstatus,
  Stabilität, Kosten, Serververgleichsquelle sowie Getter-/Raw-/Watch-/Invariant-Nutzung.
- [x] Deklarative Regeln unterstützen Gleichheit, Implikation, Ausschluss, Wertebereich, zeitliche
  Folge und Client/Server-Cross-Check mit Entity-, Model-, Vehicle-, Verbindungs- und
  Policy-Generation.
- [x] Regeln sind als `stable`, `transitional` oder `telemetry-only` klassifiziert und besitzen
  eigene Bestätigungszahl, Zeitfenster und Resetgrund.
- [x] Native-Gruppen rotieren innerhalb eines begrenzten Zeitbudgets; neue Invarianten melden nur
  redigierte Diagnosewerte. Sie bannen noch nicht.
- [x] Konsistente und inkonsistente Native-Fälschungen sind getestet: Einzel-Hooks werden erkannt,
  vollständig konsistente Client-Fälschungen benötigen ausdrücklich serverautoritative Signale.
- [x] Die zusätzlichen Wave/KUHFS-Kandidaten sind einzeln bewertet: Höhe `0.0` ist ein normaler
  Bodenzustand; Welt-Z über `40` zusammen mit Ragdoll beschreibt keinen NoClip-Beweis. Beide
  Bedingungen wurden deshalb bewusst nicht als Detection übernommen.
- [x] `JFBDH V1` ist dem bereits vorhandenen, dreifach bestätigten Legacy-NoClip-Pfad
  `fall-config-bypass` zugeordnet. Es gibt keinen zweiten parallelen Ban-Zähler für dasselbe Signal.
- [x] `LFJAD V1` wurde semantisch korrigiert: `IsPedArmed(ped, 7)` wird als Boolean ausgewertet und
  gegen einen gültigen `GetSelectedPedWeapon`-Hash geprüft. Der Widerspruch startet ausschließlich
  als immer aktive, dreifach bestätigte Anti-Bypass-Telemetrie; Wails entfernt dabei keine Waffen.

### P1 – Report-, Heartbeat-, Evidence- und Thread-Resilienz

- [x] Detection-Reports bleiben bis zur exakten, sessiongebundenen ACK in einer begrenzten Queue.
  Der authentifizierte Heartbeat bezeugt überfällige Reports; doppelte ACKs sind idempotent und
  dauerhaft blockierte ACK-Verarbeitung führt fail-closed zum Reconnect.
- [x] Die Basis-Banakte wird vor Report-ACK, Evidence-Anfrage oder Remote-I/O dauerhaft lokal
  gespeichert. Fehlende, korrupte oder verspätete Evidence kann den Ban nicht zurücknehmen.
- [x] Heartbeat-, Gameplay-, Native-Watch- und Transport-Liveness besitzen getrennte Pulse und
  getrennte serverseitige Reaktionen; ein lebender Thread kann einen beendeten anderen nicht
  pauschal ersetzen.
- [x] Heartbeat ist im Code und in der Doku nur Liveness-/Korrelationssignal, niemals alleiniger
  Beweis für einen sauberen Clientprozess.
- [x] Transport-Replay, Mutation, Reihenfolge, Heartbeat-Paketverlust, Policy-Drift und
  Evidence-Durable-Boundary werden automatisch getestet.

### P2 – Produktgrenze

- [x] Produktentscheidung: Wails bleibt derzeit reines Lua/JavaScript ohne native Attestation.
- [x] Panel-Doku und Quellcode dokumentieren klar, dass DLL-, Prozess-, Native-Dispatcher-, Engine-
  und Kernel-Hooks aus reinem Lua/JavaScript nicht vollständig beweisbar sind.
- [x] Native-Invariant-Funde starten deshalb als Telemetrie; neue Raw-Hashes werden erst nach
  korrekter Argument-/Result-Marker-Prüfung und echtem FXServer-Livetest aufgenommen.

## Bewusst offene Integrations- und Live-Abnahmen

Diese Punkte lassen sich nicht seriös durch einen Quelltest ersetzen.

### Resource-spezifische Fachautorisierung

- [ ] Economy-, Inventar-, Job-, Admin- und Fahrzeugevents jeder installierten Drittresource
  einzeln prüfen. Wails kann Transport, Herkunft, Rate, Schema und OneSync-Zustand generisch
  absichern, aber nicht automatisch wissen, ob ein Spieler laut fremder Datenbank einen Gegenstand,
  Jobrang, Kontostand oder Fahrzeugschlüssel besitzen darf. Kritische unbekannte Coverage bleibt
  deshalb im Panel bestätigungspflichtig und muss in der jeweiligen Serverresource fachlich
  serverautoritativ validiert werden.

### Vollständiger FXServer-Angriffstest

- [ ] FXServer vollständig neu starten; Resource-Restart allein gilt nicht als Abnahme.
- [ ] Lua und JavaScript mit normalen, latenten, lokalen, verschachtelten und vorab gespeicherten
  `TriggerEventInternal`-, `TriggerServerEventInternal`-, `TriggerLatentServerEventInternal`- und
  High-Level-Aufrufen aus einer echten Executor-Testumgebung prüfen.
- [ ] Mehrere Handler/Resources, spät gestartete Resources, Server→Client, Client→Server und lokale
  `source = 0`-Pfade getrennt prüfen.
- [ ] Raw-Native-/Dispatcher-Aufrufe, manipulierte Chunk-Quellen, künstliche JS-Stacks sowie
  OneSync-Owner-/First-Owner-/Routing-Bucket-Wechsel live prüfen.
- [ ] Framework-, Inventar-, Garage-, Reparatur-, Teleport- und Spawn-Abläufe als positive
  Kompatibilitätsmatrix ausführen.
- [ ] Micro-Teleport, sehr kurzes NoClip, Speed-/Handling-Stufen und Wiederherstellen zwischen
  Samples live gegen die jitternden Client- und Serversampler testen.
- [ ] Aim-Assist/Silent-Aim erst mit aufgezeichneten legitimen Vergleichsdaten für Maus/Controller,
  hohe/niedrige FPS, Ping, Fahrzeuge und Waffen bewerten; Enforcement bis dahin nicht verschärfen.
- [ ] Report-/Heartbeat-/ACK-/Evidence-Nachrichten live blockieren, verzögern, neu ordnen und
  duplizieren; Thread-, NUI-, Screenshot-, MediaRecorder- und WebRTC-Ausfälle getrennt simulieren.
- [ ] Reconnects mit fehlenden, neu auftauchenden und wechselnden verfügbaren FiveM-Identifiern
  gegen Ban-Aliase und Deferrals testen.
- [ ] Native-Legitimitätsmatrix für Spawn, Tod/Respawn, Klettern/Vaulting, Ragdoll, Fallschirm,
  Schwimmen/Tauchen, Fahrzeugwechsel, Waffenwechsel/Entwaffnung, Cutscene, Interior und hohe Latenz
  aufzeichnen. Erst danach darf eine Invariant-Regel Enforcement erhalten.

### Finale Abnahme

- [ ] Einen echten FXServer-Livetest mit Version, exaktem Resource-Hash und allen getesteten
  Angriffspfaden protokollieren (Vorlage unten).
- [ ] Erst danach Executor-/FXServer-Liveschutz oder fehlerfreie Gameplay-Kompatibilität behaupten.

#### Abnahmeprotokoll (Vorlage — pro Release-Candidate hier eintragen, ältere Läufe stehen in `git log`)

Ein Release-Candidate ist ein Commit, auf dem `npm run test:security`, `npm run test:teleport` und
`npm run test:detection-settings` grün sind und der **obfuskiert** gebaut wurde (`npm run
build:resource`, danach Luraph v14 mit Disable Line Information). Abgenommen wird das obfuskierte
Artefakt, nie der Quellstand — die Fehlbans vom 2026-08-27 und 2026-09-04 traten erst dort bzw. erst
am echten Client auf. **Erst nach bestandener Abnahme wird das `VersionBundle` im Panel
registriert**, denn ein veröffentlichtes Bundle trifft die ganze Flotte auf einmal.

Kopf: Version (`fxmanifest.lua`) ___ · Commit ___ · SHA-256 von `client.lua`, `server.lua`,
`web/ui.js`, `stuff/server/ingress.js` aus dem Artefakt (`Get-FileHash`) ___ · FXServer-/Client-Build
___ · Frameworks und Escrow-Scripts auf dem Testserver ___ · Datum/Tester ___

Rahmen: eigener Testserver, eigene Lizenz, die zu testenden Detections im Panel eingeschaltet,
`EnableBans=true` (ein Fehlalarm soll als Ban sichtbar werden; jeden Ban per `wails unban`
aufheben). **Abschnitt A ohne Bypass-Gruppe und ohne Bridge-Resource spielen** — ein Bypass würde
genau die Fehlalarme verstecken, die hier gesucht werden. Das Rig (`test/MCP`) startet/joint und
liest dann nur die Konsole (`fivem_launch`/`fivem_join`/`fivem_console`/`fivem_screenshot`); gespielt
wird von Hand.

A. Sauberer Betrieb — Erwartung überall: kein Ban, kein Kick, keine `AntiCheatTamper`-Meldung in
der Panel-Konsole. Ein ❌ in A blockt den Release.

| # | Test | Ergebnis | Beobachtung |
|---|------|----------|-------------|
| A1 | Join mit obfuskiertem Build (Client und Server), 10 Min idle, `heartbeatVerified` im Serverlog | | |
| A2 | Serverneustart mit Spielern online, Reconnect | | |
| A3 | ESX: Spawn/Charakterwahl, Character-Creator (Modell-/Geschlechtswechsel), Garage rein/raus, Fahrzeugshop + Probefahrt, Waffenkauf, Tod/Revive, Teleport per Job-Marker/Interior, Heli-Absprung + Fallschirm, Schwimmen/Tauchen, Klettern, Fahrzeugwechsel (Boot/Heli/Motorrad), Cutscene, Tuning, NUI-Menüs | | |
| A4 | Dasselbe mit QBCore | | |
| A5 | A3 verkürzt bei 150 ms Ping und 5 % Paketverlust (z. B. `clumsy`) | | |
| A6 | Nie live gelaufene Server-Lanes (AGENTS.md): Heli-Absprung/Gleitflug/Sturz ohne Fund (Teleport-/Speed-Fallhülle); Granate, Molotov, Raketenwerfer zu Fuß und Projektil aus Fahrzeug ohne Cancel/Meldung (`AntiSpoofedBullets`); gelistete Waffe ziehen meldet nur, bannt nicht (`WeaponBlacklist`); Autohaus-/Garagen-/Tuning-Vorschau bleibt bestehen (`AntiSpawnIsolatedVehicles`) | | |
| A7 | `wails ban <id>`: Ban, Evidence-Clip (3 s Vorlauf + 2 s Nachlauf) und Screenshot im Ban-Detail, Reconnect blockiert, `wails unban <banId>` gibt frei | | |
| A8 | Nach A7 mit geändertem Identifier-Set reconnecten (Alias-Treffer, ≥2 Fingerprints) — bleibt gesperrt | | |
| A9 | Ingress-Ausfall, **nur lokaler/Staging-Stack, nie Produktion**: Ingress stoppen → Offline-Modus, nach 2 Min werden alle gedroppt; Ingress zurück → Rejoin klappt, ein währenddessen vollzogener Ban wird nachgereicht | | |
| A10 | Multistream: 1/4/16 Streams, Qualitätswechsel 720p↔1080p, letzter Viewer geht, Evidence während laufendem Stream | | |
| A11 | Update-Pfad: ältere Resource gegen aktuelles Panel → Selbstheilung mit genau einem Neustart, zweiter Fehlversuch löst **keinen** weiteren aus („Already restarted once for version …“). Danach Roll-forward-Probe (Panel → Versionen → „Roll forward“ auf eine ältere Version) **nur auf einem lokalen Panel-Stack, nie in Prod** — dort ist jedes Roll-forward und jeder Hotfix ein echtes Release für die ganze Flotte: ein Server auf der neueren Version zieht das neue Bundle, kein `UPDATE_REQUIRED`-Lock | | |
| A12 | Auto Clientloader bleibt aus (Default) — eigene 9-Punkte-Liste in `TODO.md` | | |
| A13 | Char-Creator mit `AntiInvincible` an: ≥ 60 s im Creator (NUI-Fokus, Modell-/Geschlechtswechsel, Ped unverwundbar durch `esx_skin`/`esx_identity`/Multichar) — kein Ban. Danach Creator schließen und 30 s spielen — kein Ban (Strike-Reset). Gegenprobe: Executor setzt `SetPlayerInvincible(true)` ohne NUI-Fokus — wird weiter gemeldet | | |
| A14 | `SpawnPed` an auf einem Server mit NPC-Population: ≥ 5 Min in der Stadt **und** in Innenräumen (Polizeiwache, Umkleide, Fahrstuhl-Teleport), mehr als 180 s nach dem Join — kein Ban. Gegenprobe: Menü spawnt einen Ped direkt am Spieler (≤ 10 m) und gibt ihn frei — wird weiter gebannt; ≥ 10 m entfernt nur Dev-Log (`too far from the player`) | | |
| A15 | Neue Lizenz: Konfigurationsseite zeigt `SpawnVehicle`/`SpawnObject`/`SpawnPed` und alle Beta-Detections aus, bestehende Lizenzen unverändert. Garage und Fahrzeugshop mit `SpawnVehicles = 'client'` (`ESX.Game.SpawnVehicle`) funktionieren ohne Cancel/Ban | | |
| A16 | ESX-Resource (z. B. `esx_policejob`, Garage) in `server.cfg` **vor** `ensure Wails`: Server neu starten, Umkleide/Garage/Funk/Türen funktionieren (Client→Server-Events kommen an), kein `AntiTriggerServerEvent`-Ban. Dann `restart Wails` mit verbundenem Spieler: dieselben Menüs funktionieren nach dem Reconnect weiter, Dev-Log zeigt `protected server routes were registered for a new routing seed`. Gegenprobe: Executor sendet das Event im Klartext — wird weiter als `plaintext_route` gebannt | | |
| A17 | `AntiInvincible` an: neuen Charakter im Creator anlegen, spawnen und 60 s spielen, während Multichar/Spawnschutz den Spieler noch unverwundbar hält — kein Ban. Gegenprobe: Executor setzt `SetPlayerInvincible(true)` aus injiziertem Code bzw. ohne Script — wird weiter gemeldet | | |
| A19 | Server mit einer gestarteten Resource, deren Ordnername ein Leerzeichen, Klammern, `+` oder Umlaute enthält: Spieler joinen und bleiben verbunden, kein `invalid-resource-catalog` in der Konsole | | |
| A18 | `AntiTeleportInVehicle` an: in einem Auto ohne Fahrer mit einem Sitzwechsel-Script 10× schnell den Sitz wechseln — kein Ban. Gegenprobe: Menü warpt dreimal in 10 s in fremde Autos — wird weiter gemeldet | | |

B. Positive Kontrollen — eigener Test-Executor, nur Testserver, Test-Account **ohne** Bypass:
NoClip, Teleport, Speedhack (auch als Gegenprobe zu A6), Godmode, Waffen-Spawn,
Explosions-/Entity-Spam, Native-Hook (`scripts/executor-bypass-payload.lua`, loopback-gesichert).
Jeder Fall muss die in AGENTS.md dokumentierte Reaktion auslösen; ein ausbleibender Fund ist ein
Befund, kein Randvermerk. Ein ❌ in B blockt nur dann, wenn die Detection beworben wird.

| # | Kontrolle | Erwartete Reaktion | Ergebnis |
|---|-----------|--------------------|----------|
| B1 | | | |
