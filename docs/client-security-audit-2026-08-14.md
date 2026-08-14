# Client-/Detection-Sicherheitsaudit vom 14. August 2026

## Umfang und Sicherheitsgrenze

Geprüft wurden der vollständige Client-Chunk `Wails/stuff/client/client.lua`, seine Browser-
Callbacks, die serverseitigen Verbraucher der Clientmeldungen, die installierte Shared-
Integration und die vorhandenen Security-Regressionstests. Die Prüfung erfolgte zweimal: zuerst
pro Schutzfläche/Detection, danach nochmals als Angreiferprüfung der entstandenen Änderungen.

Eine wichtige Grenze bleibt bestehen: Ein FiveM-Client gehört dem Spieler. Lua kann die Kosten
eines Same-VM-Angriffs erhöhen, aber weder Engine-Hooks noch einen Angreifer, der schon vor Wails
echte `debug`-/Scheduler-Referenzen gespeichert hat, kryptographisch ausschließen. Deshalb wurden
Clientaussagen, die Ausnahmen erzeugen, entwertet und vorhandene serverseitige OneSync-Prüfungen
bevorzugt. Ein statischer/Fengari-Test ist ausdrücklich kein FXServer-Livetest.

## Priorisierte Ergebnisse

### Kritisch: Client-Beobachtung erzeugte serverseitige Ausnahmen

**Detection / betroffene Stelle:** `ObserveInstalledAction`, Movement-/Camera-Grants,
Entity-Intents, Weapon-/Texture-Autorisierung.

**Problem:** Jede als integriert markierte Client-Resource konnte den Export direkt aufrufen. Der
Metadata-Marker bewies nur, dass die Resource installiert ist, nicht, dass der behauptete Native
wirklich ausgeführt wurde. Die Meldung erzeugte zuvor lokale Ignore-Zustände und serverseitige
Grants.

**Potentieller Bypass:** Code-Injection in eine markierte Resource konnte wiederholt
`ObserveInstalledAction('SetEntityCoords', ...)` melden. Dadurch ließen sich unter anderem
Teleport, SpeedHack und NoClip während künstlicher Movement-Grace-Fenster unterdrücken.

**Ignore-Condition-Analyse:** Die Ausnahme war für legitime Framework-Teleports gedacht, war aber
zu allgemein und vollständig clientgesteuert. Resource-Name, Native-Name und Detail waren keine
Ausführungsbeweise.

**Empfohlener Fix / verbesserter Code:** Der Clientexport ist nur noch begrenzte Telemetrie.
Clientmeldungen dürfen weder lokale Zustände noch Server-Grants/Intents verändern. Autorität gibt
es ausschließlich über serverseitige Exports, deren `GetInvokingResource()` in der Server-VM
bestimmt wird:

```lua
Trusted.HasInstalledActionObservation = function()
    return false
end

Trusted.HasAnyActionGrace = function(action)
    return Trusted.HasActionGrant(action)
end
```

Der öffentliche Serverhandler validiert und rate-limitiert die Meldung weiterhin, ruft aber weder
`grantPlayerAction`, `recordInstalledPersistentState` noch `recordInstalledEntityIntent` auf.

**False-Positive-Risiko:** Niedrig für Wails selbst, aber mit einer bewussten
Kompatibilitätsgrenze: Integrationen, die bisher nur den Clienthook verwendeten, bekommen keine
Ban-Ausnahme mehr. Legitimation ausschließlich clientseitiger Teleports, Models, Weapons,
Textures oder Voice-Aktionen lässt sich ohne erneute Client-Trust-Lücke nicht automatisch
beweisen. Solche Flows müssen unmittelbar vorher serverseitig über
`GrantPlayerAction`/`ObserveInstalledAction` autorisiert werden; andernfalls müssen die jeweils
betroffenen Detections bis zur Integration deaktiviert bleiben.

### Kritisch: Fail-open während des installierten Event-Bootstraps

**Detection / betroffene Stelle:** `ConsumeInstalledServerEvent` und
`wails:installedServerEventIntent`.

**Problem:** Vor `clientReadyConfirmed` akzeptierte der Consumer früher jedes installierte Event.
Außerdem konnte eine ungültige hohe Sequenz gespeichert werden, bevor die Callsite geprüft war.

**Potentieller Bypass:** Kritische Framework-Events konnten während des Join-Fensters ohne Intent
ausgeführt werden. Eine gefälschte hohe Sequenz konnte danach den echten Bridge-Zähler aussperren.

**Ignore-Condition-Analyse:** Das pauschale Pre-ready-Allow sollte Framework-Deadlocks vermeiden,
öffnete aber eine komplette unauthentifizierte Lane. Die Ausnahme ist jetzt auf den bereits
validierten AutoClientLoader-Bootstrap beschränkt.

**Empfohlener Fix / verbesserter Code:** Ein exakter Intent wird zuerst konsumiert. Ohne Intent
darf nur der eng gebundene AutoClientLoader-Bootstrap passieren. Callsite, Event-Destination und
RPC-Destination sind für alle installierten Events fail-closed. Die Sequenz wird erst nach
erfolgreicher Katalog-/Callsite-Prüfung und unmittelbar vor dem Queue-Commit fortgeschrieben.

**False-Positive-Risiko:** Mittel. Fehlerhaft oder unvollständig installierte Shared-Integrationen
werden nun blockiert statt still durchgelassen; die Installer- und Bootstrap-Regressionen decken
den vorgesehenen Startpfad ab, ein echter Framework-Mix muss trotzdem live getestet werden.

### Kritisch: Gleicher-Tick-Replay in installierten Serverevents

**Detection / betroffene Stelle:** `shared.lua`, `shared.js` und der serverseitige Intent-Consumer.

**Problem:** Die alte Instrumentierung cachete eine Freigabe nur mit Sender, Eventname und
`GetGameTimer()`. Zwei getrennte Pakete desselben Events im selben Tick waren deshalb nicht
unterscheidbar: Das erste Paket konsumierte den Intent, das zweite übersprang die Prüfung.

**Potentieller Bypass:** Bei Framework-Multiplexern konnte ein erlaubter RPC-/Callback-Aufruf in
demselben Tick einen zweiten Aufruf mit anderen Argumenten oder anderem RPC-Ziel freischalten.

**Empfohlener Fix / verbesserter Code:** Pro Event existiert nun genau ein zentraler nativer
Dispatcher. Er konsumiert die Freigabe exakt einmal pro tatsächlicher Cfx-Delivery und startet
danach jeden registrierten Geschwisterhandler separat (Lua über `Citizen.CreateThreadNow`).
Frühe Clientevents werden nicht mehr als `pending` durchgelassen, sondern in einer FIFO mit 64
Einträgen und 10 Sekunden TTL gehalten, periodisch erneut autorisiert und nur nach echter
Freigabe in Reihenfolge gesendet. Remove-, Yield-, Same-tick-, Wrap-, Retry-, TTL- und
Überlauf-Vektoren sind ausführbar getestet.

**False-Positive-Risiko:** Mittel. Frühe Events können nach 10 Sekunden verworfen werden, wenn die
Bridge nie bereit wird; das ist ein fail-closed Integrationsfehler und wird nicht als Cheat
gewertet. Beim letzten Callback wird auch der zentrale Handler entfernt, sofern das Artifact einen
echten Handler-Handle geliefert hat; liefert die Cfx-API keinen entfernbaren Handle, bleibt nur die
inaktive, kompakte Dispatcher-Closure bis zum Resource-Neustart bestehen.

### Kritisch/Hoch: Mutable Native-Projektion und legitime Exec-Natives im falschen Callstack

**Detection / betroffene Stelle:** alle Client-Detections mit `privateDetectionNative`, außerdem
`ToggleUsePickupsForPlayer`, `RemoveWeaponFromPed`, `SetEntityAsMissionEntity`, `DeleteVehicle`,
`DeleteEntity`, `DetachEntity`, `SetWeaponDamageModifier`, `ClearPedLastWeaponDamage` und
`ClearEntityLastWeaponDamage`.

**Problem:** Die Proxy-Tabelle konnte nach Upvalue-Leak per Raw-Key überschattet werden. Geschützte
Side-effect-Natives liefen teilweise durch `pcall` oder den generischen `native()`-Helper; der
Native-Exec-Wächter sah dann einen source-losen C-Frame und konnte einen sauberen Client kicken.

**Potentieller Bypass:** Ein Raw-Shadow konnte Detection-Reads dauerhaft fälschen, ohne globale
Native-Identitäten zu ändern. Umgekehrt verursachten legitime Wails-Aktionen den beobachteten
`exec-direct-source`-Fehlalarm.

**Empfohlener Fix / verbesserter Code:** Die mutable Projektion wurde entfernt. Alle Reads gehen
über `privatePinnedNative(name)`. Geschützte Aktionen haben benannte, direkte Callsite-Helper:

```lua
local function removeWeaponFromPed(ped, weapon)
    local fn = privatePinnedNative('RemoveWeaponFromPed')
    if Trusted.type(fn) == 'function' then fn(ped, weapon) end
end
```

**False-Positive-Risiko:** Niedrig. Die Regression verbietet für diese Natives den generischen
`native()`-/`pcall`-Pfad und kompiliert den kompletten Clientchunk in einer Lua-VM.

### Hoch: Ein ausstehender Report verschluckte alle weiteren Findings

**Detection / betroffene Stelle:** `trustedBanPlayer`, `report`, `confirm`, AntiDevTools.

**Problem:** Obwohl eine Queue mit acht Slots existierte, blockierte ein globales
`reportPending` jeden weiteren Fund. Strikes/One-shot-Flags wurden teilweise schon vor erfolgreichem
Enqueue gelöscht.

**Potentieller Bypass:** Ein absichtlich zuerst ausgelöster oder transportseitig festhängender
Report konnte andere Detections stummschalten.

**Empfohlener Fix / verbesserter Code:** Bis zu acht unterschiedliche Findings bleiben parallel
pending; nur identische normalisierte Findings werden dedupliziert. Bei voller Queue wird nichts
verdrängt. `confirm()` und One-shot-Flags werden erst nach erfolgreichem Enqueue zurückgesetzt.

**False-Positive-Risiko:** Niedrig. Die Serverrate bleibt begrenzt; doppelte Findings werden weiter
zusammengeführt.

### Hoch: Native-Invariant-Detections waren mathematisch unerreichbar

**Detection / betroffene Stelle:** elf Native-Invariant-Regeln und `native_invariant`-Ingress.

**Problem:** Pro 1,1–1,4 Sekunden wurde nur eine Regel round-robin geprüft. Drei Bestätigungen
lagen dadurch frühestens nach etwa 24 Sekunden vor, während die Fenster nur 8–15 Sekunden lang
waren. Zusätzlich fehlte der Nachrichtentyp in den Ingress-Limits.

**Potentieller Bypass:** Die meisten Regeln konnten unabhängig vom Cheatverhalten nie bestätigen;
eine tatsächliche Meldung wurde als nicht unterstützter Typ abgelehnt.

**Empfohlener Fix / verbesserter Code:** Alle aktivierten Regeln werden pro jitterndem Zyklus
gesampelt. Der Ingress akzeptiert den streng begrenzten Typ. Eine Cadence-Simulation beweist, dass
der dritte Max-Jitter-Sample innerhalb des kleinsten Fensters liegt.

**False-Positive-Risiko:** Niedrig bis mittel. Die existierenden Confirmation-Schwellen bleiben
erhalten; die zusätzliche Samplinglast ist durch elf kleine Regeln begrenzt.

### Hoch: Ped-Wechsel löschte Model-/Weapon-Historie

**Detection / betroffene Stelle:** AntiPedModelChange, AntiWeaponSpawner, WeaponBlacklist.

**Problem:** Ein neuer Ped-Handle setzte die Modelbaseline sofort auf das neue Modell und löschte
die Weaponbaseline. Der erste anschließende Scan vertraute dem aktuellen Inventar.

**Potentieller Bypass:** `SetPlayerModel` -> Reset aller Strikes -> Waffe vor dem ersten Scan geben
-> Waffe wurde als neue Baseline akzeptiert.

**Ignore-Condition-Analyse:** Ein Ped-Wechsel ist bei Spawn/Appearance legitim, aber nicht als
pauschales Löschen sicherheitsrelevanter Historie. Die Freemode-Modelle waren außerdem global
ausgenommen.

**Empfohlener Fix / verbesserter Code:** Alive-to-alive-Generationswechsel behalten einen
`pendingModelTransition` mit altem und neuem Modell und prüfen den stabilen Folgesample. Weapon-
Autorisierungen überleben den Ped-Reset; Blacklist-Waffen werden vor jeder Baseline geprüft. Eine
vollständig vertrauenswürdige Erstbaseline muss zukünftig aus einem serverautorisierten Inventar
kommen.

**False-Positive-Risiko:** Mittel. Legitime Appearance-Systeme müssen den vorhandenen
serverseitigen Appearance-Grant verwenden. Spawn/Respawn behält eine eigene kurze Grace.

### Hoch: AntiResourceStop prüfte nur markierte Ressourcen

**Problem:** Der periodische `GetResourceState`-Scan lag hinter
`wails_shared_integration == '1'`. Ein einzelnes Stop-Event reichte zugleich nicht zur
Bestätigung.

**Potentieller Bypass:** Eine erwartete, aber nicht instrumentierte Resource konnte einmalig
gestoppt werden und blieb unentdeckt.

**Empfohlener Fix / verbesserter Code:** `GetResourceState` wird für jede erwartete Resource
geprüft. Nur der optionale `WailsIsAlive`-Export hängt am Marker. Stop und fehlender Heartbeat
haben getrennte, über Event/Poll bestätigbare Strike-Keys.

**False-Positive-Risiko:** Niedrig bis mittel; zwei Beobachtungen in 15 Sekunden verhindern einen
Ban durch einen einzelnen Restart-Übergang.

### Hoch: AntiSpoofedBullets bestätigte den falschen Zustand

**Problem:** Der Client meldete nur, wenn die aktuelle Waffe weder der serverseitig selektierten
noch der Payload-Waffe entsprach. Lokaler Waffenbesitz galt zusätzlich als Whitelist.

**Potentieller Bypass:** Im stabilen echten Mismatch war `current == selectedServerWeapon`; genau
dann war die alte Bedingung falsch. Ein Cheat konnte sich die Payload-Waffe lokal geben.

**Empfohlener Fix / verbesserter Code:** Bestätigung verlangt jetzt
`currentWeapon == selectedServerWeapon` und `spoofedWeapon ~= selectedServerWeapon`, zweimal in
2,5 Sekunden. Der Server berücksichtigt eine kurze, eigene Weapon-switch-Historie und fordert die
Clientbestätigung nur bei stabilem Mismatch an. Jede Anforderung trägt eine serverseitig monotone
`challengeId`; die frühere Freshness-Entscheidung über das clientgelieferte `damageTime` wurde
entfernt. Die alte rein clientseitige Besitz-Heuristik und `HasPedGotWeapon` sind keine Autorität
mehr. Erst die Kombination aus Server-Kandidat und zwei streng fortlaufenden Client-
Bestätigungen erreicht den Report-/Banpfad.

**False-Positive-Risiko:** Niedrig bis mittel; 750 ms Switch-Grace plus mehrere Server-/Client-
Samples schützen normale Waffenwechsel.

### Weitere direkt behobene Detection-Fehler

| Detection / Stelle | Problem und Bypass | Änderung | FP-Risiko |
|---|---|---|---|
| Teleport | Die Weltursprungs-Ausnahme (`>100 m`) und invalidierbare Zustände erlaubten Zwei-Hop-/Baseline-Bypasses; ungecappte beobachtete Geschwindigkeit konnte die neue Distanzhülle selbst vergrößern. | Räumliche/Animations-Skip-Lanes entfernt; finite kontinuierliche Historie; Client-Speed auf 30 m/s on-foot bzw. 120 m/s im Fahrzeug und 1,5 s Hüllzeit gedeckelt. Clientfund ist nur Kandidat, Enforcement braucht zwei serverseitige OneSync-Deltas >50 m/8 s außerhalb eines Grants. | Mittel; Cutscene, Interior, Framework-Teleport und schnelle Fahrzeuge live prüfen. Teleport bleibt standardmäßig aus. |
| AntiPickupSpawn | Beim Ausschalten blieben Pickups bis zum Restart deaktiviert. | Applied-State; alle Pickup-Typen werden bei Toggle-off wieder `true` gesetzt. | Niedrig. |
| AntiWeaponComponentModifier | Ein Damage-Fund brach den Loop auch bei deaktivierter Damage-Detection ab. | Damage-Zweig nur aktiv, wenn `AntiWeaponDamagesModifier` aktiv ist. | Niedrig. |
| AntiHitboxModifier | `native('vector3')` konnte nie auflösen; die Detection war inert. | Komponenten werden endlich/numerisch gegen feste Bounds verglichen. | Mittel, Modell-Artefakte live prüfen. |
| AntiInfiniteStamina | Erschöpfte Stamina wurde als unendliche Stamina interpretiert. | Semantisch invertierte Route entfernt; nur die anhaltend volle Route bleibt. | Niedrig. |
| AntiSpeedModifier | Modelllimits wurden nach einem generischen 1.25-Fund geprüft; `floor()` erkannte Power erst ab 2.0. | Erst Modelllimit wählen, dann 3/6-s-Bestätigung; rohe Power-Grenze 1.1001. | Mittel, Tuning-/Boost-Matrix testen. |
| StateBagCrashPayload | `#table` übersah sparse/maps und tiefe Payloads. | Grenzen: 10 Top-level-Einträge, 64 Nodes, Tiefe 4, 8192 Stringbytes, Cycle-Schutz. | Mittel; bleibt standardmäßig aus. |
| Magneto | Luftige/upside-down, lokal besessene Fahrzeuge wurden ohne Attachment-Beweis gelöscht. | Destruktiver Pfad entfernt; die mehrfache echte Attachment-Detection bleibt. | Niedrig, verhindert legitimen Fahrzeugverlust. |
| NoClip predecessor | `height < 0.05 && speed > 0.5` entsprach normalem Laufen. | Route vollständig entfernt. | Niedrig. |
| AntiDevTools | Jeder NUI-POST konnte den einmaligen Report auslösen; die frühere Bootstrap-Challenge war vor der Sitzung vorhersagbar. | Signal und Config benötigen eine bestätigte, sitzungsgebundene 64-Hex-Browser-Capability; vor Init geschlossen, TTL 2 s, höchstens drei Fehlversuche. WebRTC wartet zusätzlich auf die Transport-Capability. | Niedrig; Probe wartet auf Browser-Handshake. Same-VM-Geheimhaltung bleibt keine harte Grenze. |
| AntiWeaponSpawner | Ped-Swap/Toggle löschte die erlaubte Historie; Blacklist konnte initial gebaselined werden. | Sicherheitsbaseline bleibt über Ped-Wechsel erhalten; Blacklist wird zuerst ausgewertet. | Mittel; serverautoritatives Inventar bleibt empfohlen. |
| AntiResourceStop | Rohe Timerdeadline war nicht wrap-sicher. | Modulo-sichere Deadline und getrennte Zustände. | Niedrig. |
| AntiPickup/Weapon/Delete | Geschützte Exec-Natives liefen durch source-lose `pcall`-Frames. | Direkte benannte Callsite-Helper. | Niedrig; behebt den gemeldeten Clean-client-Kick. |

## Detection-für-Detection-Abdeckungsmatrix

Legende: **S** = primär serverseitig/OneSync gespiegelt, **H** = in dieser Runde konkret
gehärtet, **D** = standardmäßig deaktiviert und vor Aktivierung live zu validieren, **R** =
verbleibendes Risiko/Empfehlung im nächsten Abschnitt. Mehrfachmarkierungen sind beabsichtigt.

| Familie | Detections | Ergebnis |
|---|---|---|
| Main | Teleport, NoClip, SpeedHack | S/H/D/R |
| Main | Invisible, AntiFreeCam, AntiNoRagdoll, AntiSpectate, AntiSuperJump | D/R |
| Main | AntiLuaMenu, AntiNightVisions, AntiAFKBypass, AntiInputBox, AntiInfiniteRefill, AntiOverrideHealthStats | D/R |
| Main | AntiInfiniteStamina, AntiPedModelChange, AntiResourceStop | H/D |
| Main | AntiInvincible, AntiNoCombatDamages, AntiClearTasks, AntiVoiceExploits | S/D/R |
| Main | AntiResourceInjection | H (private natives/event trust), D |
| Weapons | GiveWeapon, InfiniteAmmo, ExplosiveBullets, AntiKill, AntiRemoveWeapons, AntiSuperPunch | S/D/R |
| Weapons | AimBot, SilentAim, AntiNoRecoil, AntiNoReload, AntiAmmoCheating | D/R |
| Weapons | AntiWeaponSpawner, WeaponBlacklist, AntiSpoofedBullets | H/S/D/R |
| Weapons | AntiWeaponComponentModifier, AntiWeaponDamagesModifier, AntiHitboxModifier | H/D |
| Weapons | ProjectileWhitelist, ProjectileLimiter | S/D |
| Entities | SpawnVehicle, SpawnPed, SpawnObject, Black-/White-/Limiter-Familien | S/D |
| Entities | AntiSpawnIsolatedVehicles, AntiRequestControl, AntiThrowVehicles, AntiBombVehicles | S/D/R |
| Entities | AntiTeleportInVehicle, AntiSpeedModifier, AntiHandlingModifier, AntiVehiclePlateChanger | H/S/D/R |
| Entities | AntiPickupSpawn, Magneto, AntiAttachVehicles | H/S/D |
| Entities | AntiSoundExploits, AntiRagdollExploit | S/D/R |
| Explosion/Particles | SpawnExplosion, InvisibleExplosion, InaudibleExplosion, ExplosionBlacklist, ExplosionLimiter | S/D |
| Explosion/Particles | SpawnParticle, ParticleWhitelist, AttachedParticle, ParticleScale | S/D |
| Payload/UI | ChatCrashPayload, StateBagCrashPayload, AntiDevTools | H/D |
| Executor/Beta | E1, E2, E3, E4, E5, E6, Anti-Invincible V2 | D/R |
| Always-on trust | AntiVanity, AntiTriggerClientEvent, AntiCheatTamper | H/S |

Die Regression `scripts/test-legacy-detection-coverage.mjs` hält zusätzlich fest, dass jede
konfigurierbare Alt-Detection in Schema, Shared-Types und Implementierung abgedeckt bleibt und
neue/übernommene Detections standardmäßig deaktiviert sind.

## Verbleibende Risiken nach dem Zweitaudit

### Kritisch

1. **Preboot-/Same-VM-Debug-Gegner:** Wer vor Wails echte `debug.getupvalue`-, Scheduler- oder
   Higher-order-Referenzen speichert, kann Handler-Closures und darin enthaltene Sessiondaten
   untersuchen. `xpcall`, `Citizen.CreateThread` und Coroutine-Identitäten bleiben besonders
   sensible Closure-Grenzen. Reines Lua kann gegen denselben bereits kompromittierten Prozess
   keine vollständige Geheimhaltung garantieren. Empfehlung: keine Client-Sessiondaten als
   alleinigen Ausführungsbeweis behandeln; kritische Konsequenzen serverseitig korrelieren.
2. **Statische Client-Event-Lane:** Init/Refill muss den Client erreichen und ist damit für einen
   ausreichend frühen Same-VM-Angreifer beobachtbar. Kryptographie schützt Transportintegrität,
   nicht einen kompromittierten Endpunkt.

### Hoch

1. **Installed-Event-Payloadbindung:** Eventname, Callsite, Destination und RPC-Ziel werden
   fail-closed gebunden, der Intent enthält aber noch keinen kanonischen Digest der tatsächlichen
   Argumente. Ein ausreichend kompromittierter Client kann damit zwischen Intent und Delivery
   Werte wie Menge/Preis/Item verändern. Empfehlung: kanonischen, typisierten Payload-Digest in
   Intent und zentralem Dispatcher vergleichen. Unabhängig davon muss jeder wirtschaftlich
   relevante Zielhandler Argumente, Besitz, Rolle, Entfernung und Zustandsübergang weiterhin
   vollständig serverseitig validieren; ein Client-Digest ist dafür kein Ersatz.
2. **Client-only Integrationsaktionen:** Automatische Client-Beobachtungen sind absichtlich nur
   Telemetrie. Ohne serverseitigen Grant können legitime client-only Teleports/Models/Weapons/
   Textures/Voice-Aktionen mit den zugehörigen aktivierten Detections kollidieren. Empfehlung:
   explizite target-scoped Server-Grants in Frameworkpfade einbauen und bis dahin betroffene
   Detections deaktiviert lassen.
3. **NoClip V1–V15:** Mehrere Varianten beruhen weiterhin auf einzelnen, artefaktabhängigen
   Client-Native-Widersprüchen. NoClip wurde deshalb für bestehende und neue Lizenzen per Migration
   deaktiviert; die problematische Ground-route wurde entfernt. Vor Reaktivierung ist eine echte
   Matrix für Laufen, Fallen, Ragdoll, Wasser, Streaming, Interior, Cutscene und Fahrzeuge nötig.
   Danach sollten Varianten einen gemeinsamen Confidence-Score und OneSync-Korrelation erhalten.
4. **Worker-Fehler:** Mehrere große Detector-Bodies laufen in einem `pcall`; ein früher Fehler kann
   spätere Checks dieses Ticks überspringen, während der Worker grundsätzlich weiterlebt.
   Empfehlung: Gruppen isolieren, erfolgreiche Completion separat pulsen und wiederholte interne
   Fehler als AntiCheatTamper-Protokollfehler behandeln.
5. **Weapon-Erstbaseline:** Unbekannte Addon-Hashes und das komplette aktuelle Inventar sind noch
   nicht vollständig serverautoritativ. Empfehlung: serverseitiger Weapon-Katalog plus
   kurzlebige, konsumierbare Acquisition-Intents; nie Clientinventar als alleinige Autorität.
6. **AntiFreeCam-Ausnahmen:** Spectator, NUI-Focus, Player-switch und Cutscene skippen breite
   Teile. Diese Zustände sind legitime FP-Gates, aber clientmanipulierbar. Empfehlung:
   serverautorisierte Camera/UI-Fenster und weiterhin Telemetrie statt vollständigem Early-return.
7. **E1/E5:** Beide konfigurierbaren Beta-Schalter haben bewusst keine aktive Heuristik. Sie dürfen
   nicht als funktionierende Detection beworben werden; entweder aus der UI entfernen oder erst
   mit einer telemetry-only, live validierten Heuristik wieder anbieten.
8. **Client-Fingerprints:** Hardware-/Client-Fingerprints sind Angreifereingaben. Abweichungen
   dürfen nur als Corroboration dienen, nie allein als permanenter Ban-Grund.
9. **Legacy Gunshot-Eventform:** Der generische `gameEventTriggered`-Pfad braucht einen echten
   FXServer-Fixture-Test für lokale versus fremde Shooter, bevor darauf Bans gestützt werden.

### Mittel

1. Nicht alle langen Client-Cooldowns benutzen bereits einen zentralen wrap-sicheren Timerhelper.
2. Viele Samplingintervalle sind trotz Jitter einzelner Worker vorhersehbar; per-Detector-
   Scheduling würde Toggle-and-restore-Fenster weiter verkleinern.
3. Engine-Hooks können auch gepinnte Lua-Funktionsreferenzen unterhalb der VM belügen. Die
   bestehenden OneSync-Spiegel sind der richtige Gegenzug, sollten aber auf weitere banrelevante
   Client-only Detections ausgedehnt werden.

## Verifikation

Die vollständige Security-Suite kompiliert `client.lua` und `server.lua` zusätzlich zum Parser in
einer echten Lua-VM (inklusive 200-Locals-Grenze) und enthält gezielte Vektoren für Queueing,
Tailcalls, native Exec-Callsites, Intent-Sequenzen, Bootstrap, Native-Invariants, Timerwrap und
Detection-Evasion. Außerdem werden `ui.js` und `ingress.js` syntaxgeprüft und der Dev-Resource-
Build ausgeführt.

Noch nicht behauptet wird: ein erfolgreicher FXServer-Livetest, Verhalten unter Luraph/js-confuser
oder eine vollständige Framework-/Artifact-Matrix. Diese drei Prüfungen sind vor dem Aktivieren
der standardmäßig ausgeschalteten Detections weiterhin erforderlich.
