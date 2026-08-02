# Wails TODOs

Stand: 2026-08-02. `[x]` bedeutet, dass der Quellcode und die dazugehörigen automatischen
Regressionstests vorhanden sind. Ein automatischer Test wird nicht als FXServer-Livetest gewertet.

## `Wails.MenuPerms` – bewusst nicht Teil dieses Arbeitspakets

- [ ] Die ACE-Permission `Wails.MenuPerms` für ein zukünftiges Ingame-Adminmenü implementieren.
- [ ] Vorher exakt festlegen, welche Menüaktionen sie erlaubt und welche serverseitigen Prüfungen
  jede Aktion zusätzlich benötigt.
- [ ] Sicherstellen, dass sie niemals `Wails.Bypass`, Konsolenrechte oder einen Bypass für
  Heartbeat, Anti-Tamper, Anti-Bypass, Transport oder andere interne Schutzpfade erteilt.

`Wails.MenuPerms` bleibt nur reserviert und dokumentiert. Es existiert bewusst noch keine
Laufzeitprüfung und die Permission besitzt keine Laufzeitwirkung.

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
  Angriffspfaden protokollieren.
- [ ] Erst danach Executor-/FXServer-Liveschutz oder fehlerfreie Gameplay-Kompatibilität behaupten.
