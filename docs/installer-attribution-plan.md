# Plan: Script-Herkunft im Installer erkennen und Fehlbans daraus vermeiden

Intern. Kein Kundendokument und keine Kontextdatei: nicht automatisch geladen, nie per `@` importieren.
Stand 2026-11-11, von Claude. Der Owner hat am 2026-11-11 alle Bausteine B1 bis B6 nach Regel Nr. 2
freigegeben („Alles“). Die Arbeitsliste zum Weitermachen steht in
[installer-attribution-todo.md](installer-attribution-todo.md).

**Gebaut (nur Lua-VM-getestet, nie auf einem FXServer, nicht ausgerollt):** B0 Serverteil (Aktions-Trail,
Ban-Kontext), B0.5 (`scripts/analyze-ban-context.mjs`), B1 (txAdmin-Brücke), B2 für die schon gehookten
Natives (Client-Halter) und aus B4 der Textur-Halter für AntiLuaMenu. Maßgeblich für den gebauten Stand sind
die Einträge „Script-Herkunft“ und „Client-Halter für Script-Zustände“ in AGENTS.md; wo dieser Plan davon
abweicht, gilt AGENTS.md. Abweichungen vom Plan beim Bauen:

- B1 entschuldigt **Kategorien** (movement, protection, appearance, camera, vehicle, stamina) an den zwei
  Engstellen `hasActionGrant` und `hasClientReportActionWindow`, nicht eine Liste benannter Detections. Das
  deckt jede Lane ohne Eingriff in die Lanes selbst ab und kann nicht mit ihnen auseinanderlaufen; dafür ist
  es etwas breiter.
- txAdmin-Teleports sind zeit- statt zielgebunden (8 s). Das Wegpunkt-Event trägt die Position vor dem Sprung.
- Der Ban-Kontext geht ohne DevMode nur als Zusammenfassung (Resource und Kategorie, keine Natives) ins
  Panel-Log, weil `emitPanelLog` nur `info`/`warning` kennt und alle Dashboard-Mitglieder diese Zeilen sehen.
- Freeze bekommt keinen Halter (er würde einem bestraften Spieler Deckung geben).
- B2: die Client-Halter haben keine Höchstdauer (eine Frist wäre ein Fehlban nach ihrem Ablauf), die
  bestehenden Halter sind nicht in den neuen Typ umgezogen, und Fahrzeug-Halter entstehen nur für das gerade
  besetzte Fahrzeug. Nicht dabei: `SetPedCanRagdollFromPlayerImpact`, `SetVehicleGravityAmount`,
  `MumbleSetAudioOutputDistance` (keine Client-Lane liest sie).

**Offen:** B0.2 (Halter-Trail aus dem Client), B3 (Halter-Spiegel zum Server), der Rest von B4 (neue Hooks für
Freeze/Collision, Armour, Max-Health, Superjump, Spieler-Schadensmodifier, Reifen, Fuel, Fahrzeug-Godmode,
Attach, Velocity, Farben, Task-Zähler), B5, B6, in B1 „Fahrzeug löschen“ und der Grant-Push an den Client.

## 1. Ziel

Wenn ein Zustand, den eine Detection als Cheat wertet, nachweislich von einem Script des Servers kommt
(txAdmin-Noclip, Godmode, Safezone, Nitro, Sicherheitsgurt, Spectate eines Admin-Menüs), soll Wails das
sehen und für genau diesen Zustand nicht bannen. Wo Wails es heute nicht sehen kann, soll es das lernen.
Und bei jedem Ban soll nachlesbar sein, ob ein Script beteiligt war.

Nicht Ziel: neue Detections, andere Schwellen, Ausnahmen für Selbstschutz.

## 2. Befund: wie Script-Herkunft heute ankommt

Es gibt fünf Wege. Alle anderen Zustände kennt nur die Bypass-Gruppe.

| Weg | Was er trägt | Wer entscheidet |
| --- | --- | --- |
| Server-Export `ObserveInstalledAction` (server.lua 14022) | 3-s-Grant pro Kategorie, Dauerzustand (`installedPersistentNativeRules`), Entity-/Partikel-/Explosions-Intent | Server, beweisbar über `GetInvokingResource` |
| Client-Witness über `wails:installedActionObservation` | Bewegung (zielgebunden), Sprint, `SetPlayerModel`, Waffenvergabe, Heal/Revive | Server, auf Behauptung des Clients, mit Budget |
| Client-Halter (nur lokal, nie zum Server) | Invincible/Undamageable, Combat-Proofs, Recoil, Infinite Ammo, Stamina-Stempel, Outfit-Stempel, Kennzeichen-Stempel, Tutorial-Session, Script-Kameras | Client-Lane selbst |
| txAdmin serverseitig | `txsv:logger:menuEvent` nur für `spawnVehicle` (server.lua 14087), `txAdmin:events:playerHealed` für AntiSelfRevive | Server, `GetInvokingResource() == 'monitor'` |
| Exports mit ACE | `GrantPlayerAction`, `AttributeWeapon` | Server |

Im Client ist `hasGrant()` fest `false` (client.lua 12216): Client-Lanes melden immer, der Server
entscheidet über `hasClientReportActionWindow`. Das ist richtig so und bleibt.

### Die fünf Lücken

**L1. Client-only Natives ohne jede Wirkung.** `shared.lua` hookt sie und meldet sie an den Export, der
Export nimmt sie an (`return true`, client.lua 8219) und tut nichts. Die Server-Regeln dafür
(`installedPersistentNativeRules`) werden nur vom Server-Export gefüttert (server.lua 14061), den diese
Natives nie erreichen, weil sie auf dem Server nicht existieren. Betroffen: `SetEntityVisible`,
`SetEntityAlpha`, `SetPedCanRagdoll(FromPlayerImpact)`, `NetworkSetInSpectatorMode(Extended)`,
`SetNightvision`, `SetSeethrough`, `ModifyVehicleTopSpeed`, `SetVehicleEnginePowerMultiplier`,
`SetVehicleCheatPowerIncrease`, `SetVehicleEngineTorqueMultiplier`, `SetVehicleGravityAmount`,
`SetVehicleHandlingFloat`, `SetWeaponDamageModifier`, `MumbleSetTalkerProximity`,
`NetworkSetTalkerProximity`, `MumbleSetAudioOutputDistance`. Ein Client-Script, das unsichtbar macht,
Ragdoll abschaltet (Gurt), Nachtsicht gibt, ein Auto tunt (Nitro) oder die Voice-Reichweite setzt
(pma-voice), hat heute keine Entschuldigung.

**L2. Server-Lanes kennen die Client-Halter nicht.** `AntiInvincible` (Client) schweigt, wenn ein Script
`SetEntityInvincible` hält. `AntiReplicatedPlayerFlags` (Server, V181) liest denselben Zustand aus
OneSync und weiß davon nichts. Gleiches Paar: Script-Kamera (Client zugeordnet) gegen
`AntiReplicatedFreeCam` (V184), Unsichtbarkeit gegen `AntiReplicatedInvisible` (V285/V286),
Fahrzeug-Unverwundbarkeit gegen `AntiReplicatedVehicleGodmode` (V246). Die Fehlbans vom 2026-11-05
(Charakterauswahl, Spawn-Auswahl 1316 m) wurden über Szenen-Ausnahmen (eingefroren, unsichtbar, ohne
Waffe) gelöst, nicht über die Herkunft.

**L3. txAdmin liefert fast nichts.** `monitor` trägt im Client nur den Guard (keine Beobachtungen, mit
Absicht). Serverseitig sendet txAdmin für jede Menü-Aktion nach eigener Rechteprüfung
`TriggerEvent('txsv:logger:menuEvent', src, action, allowed, data)`. Wails wertet davon nur
`spawnVehicle` aus. Noclip, Godmode, Superjump, alle Teleports, Fix, Boost, Spectate, Freeze sind für
Wails unerklärt. Ein Admin ohne Bypass-Gruppe wird für txAdmin-Noclip gebannt, und vier txAdmin-Teleports
in zwei Minuten treffen die Langzeitserie (`teleport-long`).

**L4. Natives, die gar nicht gehookt sind.** Kein Hook, also kein Wissen: `FreezeEntityPosition`,
`SetEntityCollision` (nur im Dynamic Guard, ohne Halter), `SetPedArmour`/`AddArmourToPed`,
`SetPedMaxHealth`/`SetEntityMaxHealth`/`SetPlayerMaxArmour`, `SetSuperJumpThisFrame`,
`SetVehicleTyresCanBurst`, `SetVehicleFuelLevel`, `SetVehicleCanBeVisiblyDamaged`/Fahrzeug-Invincible,
`SetPlayerWeaponDamageModifier` und die vier Geschwister, `AttachEntityToEntity` (nur Injection Guard),
`SetEntityVelocity`/`ApplyForceToEntity`/`SetEntityMaxSpeed`, Task-Natives, die Farb-/Tuning-Natives
(`vehicleTuningGuardEnabled` ist aus).

**L5. Man sieht es nicht.** Ein Ban trägt den Reason-Code und (nur DevMode) `scene at ban`. Nirgends
steht, welche Resource in den Sekunden davor welche Native auf den Spieler gerufen hat, welche
Entschuldigung geprüft wurde und warum sie nicht griff. Abgelehnte Beobachtungen loggt nur der
Waffenpfad.

## 3. Inventar aller Bans (V1 bis V295, 290 aktive Codes)

Klasse je Code: **A** nie script-entschuldbar, **B** Herkunft heute schon abgedeckt, **C** Lücke im
Client-Halter (L1/L4), **D** Lücke in der Server-Lane (L2), **E** txAdmin (L3), **F** Erzeugung oder
fremdes Ziel.

### Klasse A: bleibt, wie es ist

Selbstschutz und Dinge, die kein ehrliches Script tut. Keine Ausnahme, kein Halter, auch nicht für
txAdmin.

- V34, V153 (Honeypot-Events), V36 (DevTools), V37, V59, V114, V164 (Executor-API), V172 (Tamper)
- V57, V58, V61, V154 bis V163, V165 (Code-/Thread-Injection), V60, V140, V143 (Monitor-Injection), V62
- V43, V170 (Export-Hijack), V115, V116, V208 (Hook-Spoof), V117 (Event-Block)
- V63, V64, V176, V177 (State-Bag), V65 (Crasher), V278 (Chat), V295 (Drop-Grund)
- V280 bis V284 (Routing), V149 bis V151 (Internal Cheat)
- Spoof-Lanes V173, V174, V185 bis V191, V193, V194, V206, V207, V209, V210: sie urteilen über einen
  Widerspruch zwischen Client-Behauptung und OneSync, nicht über einen Zustand
- Kill-/Treffer-Lanes V46 bis V54, V234 bis V245, V247, V287, V288: Schaden auf andere Spieler bleibt
  immer beurteilt, auch im txAdmin-Modus (Entscheidung 7.4)
- Listen-/Limiter-Lanes V93, V100, V192, V218, V219, V223 bis V226, V230, V232, V258, V261 bis V263,
  V266 bis V268, V270 bis V272: Owner-Listen, kein Herkunftsthema

### Klasse B: schon abgedeckt, nur Sichtbarkeit fehlt

| Detection | Codes | Abdeckung heute |
| --- | --- | --- |
| AntiInvincible (Client) | V76, V77 | Protection-Halter |
| AntiNoCombatDamages | V83 | Combat-Proofs-Halter |
| AntiNoRecoil | V101 | Recoil-Halter |
| InfiniteAmmo, AntiNoReload | V55, V56 | Ammo-Halter |
| AntiInfiniteStamina | V87 | Stamina-Stempel |
| AntiChangeOutfit | V171 | Outfit-Stempel |
| AntiVehiclePlateChanger | V134 | Kennzeichen-Stempel, Einsteige-Fenster |
| AntiSoloSession | V118 | Tutorial-Halter |
| AntiFreeCam (Client) | V69 bis V74, V147, V148 | Kamera-Zuordnung, `FreeCamWhitelist` |
| AntiPedModelChange | V89, V90 | Appearance-Witness |
| AntiInfiniteRefill Health, AntiSelfRevive | V80, V180 | Health-Witness, Revive-Witness, txAdmin-Heal |
| AntiWeaponSpawner, AntiAmmoGive | V94 bis V99, V168, V169, V279, V82 | Attribution, Spiegel, Schlichtung |
| Teleport, AntiTeleportInVehicle, AntiBlinkTeleport | V67, V66, V125, V196 bis V199, V178 | Movement-Witness (zielgebunden) |
| AntiReplicatedFastRun | V202 | Sprint-Witness |
| AntiResourceInjection/-Stop | V38 bis V42, V44 | Katalog, `resource`-Grant |
| AntiVehicleRepair | V126 | instrumentierte Reparatur |
| SpawnVehicle/-Ped/-Object, Partikel, Explosion bei serverseitigem Spawn | V255 bis V257, V265, V269, V228, V233 | Entity-Intent |

### Klasse C: Lücke im Client (L1, L4)

| Detection | Codes | Typisches ehrliches Script | Fehlt |
| --- | --- | --- | --- |
| Invisible | V75 | Charakter-Creator, Cutscene, Spectate-Script, Admin-Menü | Halter `SetEntityVisible`/`SetEntityAlpha` |
| AntiNoRagdoll | V84 | Sicherheitsgurt, Motorrad-Scripts | Halter `SetPedCanRagdoll` |
| AntiSpectate | V85 | Lua-Admin-Menüs (EasyAdmin u. a.) | Halter `NetworkSetInSpectatorMode` |
| AntiNightVisions | V88 | Nachtsicht-Item | Halter `SetNightvision`/`SetSeethrough` |
| AntiSuperJump | V86 | Drogen-/Event-Scripts, txAdmin | Hook + Stempel `SetSuperJumpThisFrame` |
| AntiOverrideHealthStats | V79 | Frameworks, die Max-Health setzen | Hook + Stempel Max-Health/Max-Armour |
| AntiInfiniteRefill Armour | V81 | Westen-Item (Client-Script) | Hook + Witness `SetPedArmour`/`AddArmourToPed` |
| AntiInvincible Config-Flag | V78 | selten | prüfen, ob ein Script das Flag setzt |
| AntiWeaponDamagesModifier | V103 bis V112 | PvP-/Arena-Balance | Halter `SetWeaponDamageModifier`, `SetPlayer*DamageModifier`, `SetPlayer*DefenseModifier` |
| AntiAmmoCheating | V102 | Munitions-Items mit `SetPedAmmo` | Stempel über die schon gehookten Ammo-Natives |
| AntiVoiceExploits | V119 | pma-voice, saltychat | Halter Voice-Reichweite |
| AntiVehicleModifications | V120 bis V124 | Nitro, Handling-Editor, Tuner-Chips | Fahrzeug-Halter (an netId gebunden) |
| AntiVehicleGodmode | V127 | Safezone, Showroom | Fahrzeug-Halter Invincible/`SetEntityCanBeDamaged` |
| AntiVehicleFuel | V130 | Fuel-Scripts | Hook + Stempel `SetVehicleFuelLevel` |
| AntiVehicleParachute | V131 | selten | prüfen |
| AntiBulletproofTires | V132 | Job-/Panzerfahrzeuge | Hook + Fahrzeug-Halter `SetVehicleTyresCanBurst` |
| AntiRainbowVehicle | V133 | Tuning-Shop mit Farbwähler | Stempel aus den Farb-Natives (Liste existiert, ruhend) |
| AntiAttachVehicles, Magneto | V135, V137, V141, V142 | Abschlepper, Trailer, Carry | Halter `AttachEntityToEntity` (eigener Ped/eigenes Fahrzeug) |
| NoClip Client | V1 bis V33 außer Retired | Aufzug, Carry, Interior-Scripts, Admin-Noclip in Lua | Halter `FreezeEntityPosition`/`SetEntityCollision`, sonst Movement-Witness |
| NoClip Fahrzeug | V128, V129 | Garage-Vorschau, Admin-Noclip | Fahrzeug-Halter Collision/Freeze |
| SpeedHack | V68 | Jetpack, Katapult, Rutschen | Hook + Stempel `SetEntityVelocity`/`ApplyForceToEntity` auf eigenen Ped |
| AntiInputBox | V92 | Scripts mit Onscreen-Keyboard | Stempel aus dem vorhandenen Hook |
| AntiLuaMenu | V152 | RageUI/NativeUI/WarMenu laden `commonmenu` | Halter pro Textur-Dict aus `RequestStreamedTextureDict` |
| AntiAFKBypass | V91 | selten | prüfen |
| AimBot | V145, V146 | Scripts, die die Kamera drehen | Stempel aus Kamera-Aktion, niedrige Priorität |
| AntiExplosiveBullets | V166, V167 | selten | prüfen |
| AntiHitboxModifier | V113 | selten | prüfen |
| AntiSpawnIsolatedVehicles | V138, V139, V144 | Client-Spawns | hängt an Baustein B5 |

### Klasse D: Lücke in der Server-Lane (L2)

| Detection | Codes | Gegenstück im Client | Fehlt |
| --- | --- | --- | --- |
| AntiReplicatedPlayerFlags | V181, V182, V183 | Protection-Halter, Superjump, Damage-Modifier | Halter-Spiegel |
| AntiReplicatedFreeCam | V184 | Kamera-Zuordnung | Kamera-Spiegel |
| AntiReplicatedInvisible | V285, V286 | Sichtbarkeits-Halter (neu) | Halter-Spiegel |
| AntiReplicatedVehicleGodmode | V246 | Fahrzeug-Halter (neu) | Halter-Spiegel mit netId |
| Anti-Invincible V2 | V289 | Protection-Halter | Halter-Spiegel |
| NoClip Server | V201, V203, V204, V205 | Freeze-/Collision-Halter (neu) | Halter-Spiegel |
| SpeedHack Server | V200 | Velocity-Stempel (neu) | Witness wie Sprint |
| AntiTaskSpam | V179 | Emote-/Animations-Scripts | Task-Witness (nur gelesen) |
| AntiVehicleTelekinesis, AntiRemoteVehicleControl | V248, V249, V250 | Garage/Impound setzt leere Autos per Koordinate | Movement-Witness für Fahrzeug-netId |
| AntiThrowVehicles | V259, V264 | selten | über B5 |

### Klasse E: txAdmin (L3)

| txAdmin-Aktion | menuEvent | Heute | Trifft |
| --- | --- | --- | --- |
| Noclip | `playerModeChanged`, `noclip` | nichts | V1 bis V33, V128, V129, V75, V76, V77, V69 bis V74, V147, V148, V67, V68, V181, V184, V196 bis V205, V178, V285, V286 |
| Godmode | `playerModeChanged`, `godmode` | nichts | V76, V77, V181, V289 |
| Superjump | `playerModeChanged`, `superjump` | nichts | V86, V182, V87, V68, V200, V202 |
| TP Koordinaten/Wegpunkt/zu Spieler | `teleportCoords`, `teleportWaypoint`, `teleportPlayer` | nichts | V67, V196 bis V199, V178, V195, V290 |
| Bring | `summonPlayer` (Ziel = anderer Spieler) | nichts | dieselben, beim Ziel |
| Heal | `healSelf`, `healPlayer` | nur AntiSelfRevive | V80, V81, V210 |
| Fahrzeug Fix | `vehicleRepair` | nichts | V126 |
| Fahrzeug Boost | `vehicleBoost` | nichts | V120 bis V124 |
| Fahrzeug Spawn | `spawnVehicle` | Intent + Grant | abgedeckt; `txcl:seatInVehicle` der Mitfahrer prüfen |
| Fahrzeug löschen | `deleteVehicle` | nichts | V294 (trifft den Owner des Autos) |
| Spectate | `spectatePlayer` | nichts | V85, V75, V76, V184, V285, V286, Teleport-Lanes, Bucket-Wechsel |
| Freeze | `freezePlayer` (Ziel) | nichts | NoClip-Varianten für eingefrorene Peds beim Ziel |
| Troll | `drunkEffect`, `setOnFire`, `wildAttack` | Wild-Attack-Tiere erlaubt | `setOnFire` gegen V229 prüfen |

Quelle: txAdmin `resource/menu/server/sv_*.lua` (master, gelesen 2026-11-11) und der Client-Code in einer
lokalen `monitor`-Kopie. `healAll` loggt `allowed` als festes `true`, auch ohne Recht; deshalb nie aus
dem menuEvent nehmen, dafür bleibt `txAdmin:events:playerHealed`. `spectate:end` hat kein menuEvent.

### Klasse F: Erzeugung und fremde Ziele

| Detection | Codes | Problem |
| --- | --- | --- |
| SpawnVehicle/-Ped/-Object | V255 bis V257, V265, V269 | Client-Spawns (`ESX.Game.SpawnVehicle`) haben nie einen Intent; deshalb bei neuen Lizenzen aus |
| SpawnParticle, SpawnExplosion | V233, V228 | Partikel- und Explosions-Natives gibt es nur im Client, ein Server-Intent kann nie entstehen |
| AntiRemoteSpawn, AntiFrameworkSpawnAbuse | V175, V222 | folgt aus dem Intent |
| AntiClearTasks | V211 | Handschellen-/Carry-Scripts rufen `ClearPedTasksImmediately` auf einen anderen Spieler |
| AntiPedTaskHijack | V212, V213 | Scripts geben fremden Peds Tasks |
| GiveWeapon, AntiRemoveWeapons | V215, V216, V217 | Scripts entwaffnen/bewaffnen andere Spieler vom Client aus |
| AntiAttachToPlayer, AntiPedClipping | V251 bis V254 | Carry/Piggyback, bewusst ohne Witness gebaut |
| AntiVehicleHijack | V290 bis V294 | Polizei „ins Auto setzen“, txAdmin löschen |
| AntiBurnPlayer, AntiRemoteDetonation, AntiRemoteExplosions | V229, V221, V227 | kaum Script-Ursprung, nicht anfassen |
| AntiPickupSpawn, AntiRequestControl, Sound, Bomb, Ragdoll | V260, V273 bis V277 | Engine-Filter, kein Herkunftsthema |

### Ban-Zahlen aus Prod (gelesen 2026-11-11, nur Aggregate)

30 Tage (2026-10-12 bis 2026-11-11): 210 Bans auf 17 Servern, davon 201 wieder aufgehoben. Ein
aufgehobener Ban ist kein Beweis für einen Fehlban (Testserver und Bypass-Tester sind dabei), aber fast
kein Ban blieb stehen. Die häufigsten Typen (Bans / aufgehoben / Server):

| Detection | Bans | aufgehoben | Server | Baustein |
| --- | --- | --- | --- | --- |
| Teleport | 25 | 24 | 10 | B1, B0 |
| NoClip | 18 | 17 | 10 | B1, B2/B4 (Freeze, Collision) |
| AntiLuaMenu | 18 | 18 | 8 | B4 (Textur-Halter) |
| AntiCodeInjection | 14 | 13 | 6 | Klasse A, eigene Untersuchung über B0 |
| AntiReplicatedPlayerFlags | 14 | 14 | 8 | B1, B3 |
| AntiResourceStop | 10 | 10 | 4 | Klasse B, eigene Untersuchung über B0 |
| AntiFreeCam | 9 | 9 | 6 | B1, B0 |
| AntiInvincible | 7 | 7 | 3 | B1 |
| AntiReplicatedFreeCam | 7 | 7 | 2 | B1, B3 |
| AntiTriggerServerEvent | 6 | 6 | 3 | Klasse A |
| AntiVehicleModifications | 6 | 6 | 5 | B2 (Fahrzeug-Halter) |
| SpawnObject | 5 | 5 | 3 | B5 |
| AntiWeaponSpawner | 5 | 4 | 4 | Klasse B |
| Invisible, AntiNativeHookSpoof | je 4 | je 4 | 3, 4 | B2 bzw. Klasse A |

Alle übrigen Typen liegen bei 1 bis 3 Bans. Reihenfolge daraus: B1 zuerst (Teleport, NoClip,
Invincible, FreeCam und ihre Server-Gegenstücke sind zusammen 80 der 210), dann der Textur-Halter aus
B4, dann die Fahrzeug-Halter aus B2.

## 4. Bausteine

Reihenfolge = empfohlene Baureihenfolge. Jeder Baustein ist einzeln freigebbar und einzeln abschaltbar.

### B0. Sichtbarkeit zuerst (ändert kein Urteil)

1. **Aktions-Trail pro Spieler (Server).** Ringpuffer der letzten 32 Einträge, 60 s: Zeit, Resource,
   Native, Kategorie, Quelle (`server-export`, `client-witness`, `client-holder`, `txadmin`), angenommen
   oder abgelehnt mit Grund (kein Marker, `unmanaged`, Budget, Ziel passt nicht, Rate-Limit). Geschrieben
   an den Stellen, die es schon gibt: Export 14022, Handler 11769, `grantPlayerAction`, menuEvent-Handler.
   An die Connection-Epoch gebunden, mit ihr gelöscht.
2. **Halter-Trail aus dem Client.** Der Client schickt Setzen und Lösen seiner lokalen Halter als
   Beobachtung mit (über den bestehenden Event, eigene Rate-Klasse, höchstens ein Paket pro Halter und
   Wechsel). In B0 nur für den Trail, ohne Wirkung auf ein Urteil.
3. **Ban-Kontext.** `reportAndBanPlayer` schreibt direkt neben `describeBanScene` eine Zeile
   `script context at ban`: die Trail-Einträge der letzten 15 s, die zur Kategorie der Detection passen,
   und jede geprüfte Entschuldigung mit Ergebnis. Im Dev-Log wie bisher. Zusätzlich ohne DevMode als
   Panel-Log über `emitPanelLog`, Schweregrad `detection` (sehen nur Owner und `MANAGE_ADMINS`), mit der
   Ban-ID. Kein neues Protokollfeld, kein Panel-Deploy nötig.
4. **Schatten-Urteil.** Jeder neue Halter und Spiegel aus B1 bis B6 läuft zuerst hinter einer
   `ENFORCE_`-Konstante auf `false` und loggt nur `would be excused by <resource>/<native>`. Damit zeigen
   Kundenlogs, welche Bans ein Script erklärt hätte, bevor irgendetwas scharf ist.
5. **Auswertung.** Skript `scripts/analyze-ban-context.mjs`, das diese Zeilen aus exportierten Logs
   zählt: Ban-Typ, Anteil mit Script-Kontext, häufigste Resource/Native.

Ergebnis von B0: die Frage „welche Bans kommen aus Scripts“ ist ab dann mit Daten beantwortet, nicht
geschätzt. Offen in Abschnitt 7.1: einmal die Ban-Zahlen pro Detection aus der Prod-DB lesen.

### B1. txAdmin-Brücke (serverautoritativ)

Erweitert den vorhandenen Handler `txsv:logger:menuEvent`. Bedingungen wie heute: aufrufende Resource
ist `monitor`, `monitor` läuft, `allowed == true`, Ziel ist ein verbundener Spieler. Der Client behauptet
nichts; ein Cheater ohne txAdmin-Recht bekommt `allowed == false` und keinen Halter, und lokal
ausgelöste `txcl:`-Events fängt `AntiTxAdminSpoof` weiter.

- **Modus-Halter** `txAdminModes[src] = { mode, since, epoch }`, gesetzt bei `playerModeChanged`.
  `none` löst ihn, mit Nachlauf von 20 s für Unverwundbarkeit und Fall (txAdmin hält den Ped nach dem
  Noclip unverwundbar, bis er gelandet ist, und drückt ihn mit Kraft nach unten). Gelöscht bei
  Disconnect, Stopp von `monitor`, `adminAuth` mit `isAdmin == false`.
- **Feste Tabelle Modus zu Detections** (keine Kategorie-Freigabe, kein `allDetections`):
  `noclip` deckt NoClip, Invisible, AntiInvincible, AntiFreeCam, Teleport, SpeedHack,
  AntiTeleportInVehicle, AntiBlinkTeleport, AntiReplicatedPlayerFlags (nur Invincible),
  AntiReplicatedFreeCam, AntiReplicatedInvisible; `godmode` deckt AntiInvincible,
  AntiReplicatedPlayerFlags (nur Invincible), Anti-Invincible V2; `superjump` deckt AntiSuperJump,
  AntiReplicatedPlayerFlags (nur Superjump), AntiInfiniteStamina, AntiReplicatedFastRun, SpeedHack.
- **Anschluss:** `hasClientReportActionWindow` fragt den Modus-Halter mit ab (deckt alle Client-Reports
  und die Server-Lanes, die die Funktion schon nutzen). Die Server-Lanes, die heute nur Grant oder
  Witness lesen (`sampleMovement`, Blink, Slow-Noclip, Fahrzeug-Noclip), bekommen dieselbe Abfrage.
- **Client-Nebenwirkungen:** V13/V14 setzen den Ped zurück, der Outfit-Lauf setzt zurück, der
  Fahrzeug-Reset greift. Solange ein Modus hält, erneuert der Server alle 2 s kurze Grants
  (`movement`, `appearance`, `protection`, `camera`), wie das In-game-Panel es beim Spectate tut. Zu
  prüfen: ob die Client-Resets überhaupt an einem Grant hängen (heute ist `hasGrant` fest `false`),
  sonst braucht es dafür ein eigenes kleines S2C-Signal.
- **Teleports:** `teleportCoords` und `teleportPlayer` tragen das Ziel; daraus entsteht ein
  serverseitiger, zielgebundener Movement-Witness (12 m, 5 s, einmal). `summonPlayer` gibt ihn dem
  gebrachten Spieler an der Position des Admins. `teleportWaypoint` kommt erst 250 ms nach dem Sprung:
  Wails hört zusätzlich auf den Netz-Event `txsv:req:tpToWaypoint` und stellt das Teleport-Urteil für
  diesen Spieler 2 s zurück; bestätigt das menuEvent, ist der Sprung erklärt, sonst wird normal
  geurteilt. Das ist Aufschub, keine Freigabe.
- **Fahrzeug:** `vehicleRepair` öffnet das `vehicle`-Fenster, `vehicleBoost` setzt einen Dauerzustand
  für die netId des aktuellen Fahrzeugs, `deleteVehicle` markiert 1 s lang „txAdmin löscht“ für Lane 3
  von AntiVehicleHijack.
- **Spectate:** Halter bei `spectatePlayer`, gelöst über den Netz-Event `txsv:req:spectate:end` (ein
  Ende engt nur ein, deshalb ohne Rechteprüfung zulässig), spätestens nach 30 min oder sobald der Server
  den Ped wieder sichtbar und nicht eingefroren liest.
- **Freeze:** Halter beim Ziel, bis zum nächsten `freezePlayer` für dasselbe Ziel.

Grenzen: `txsv:logger:menuEvent` ist ein internes txAdmin-Event, kein dokumentiertes API. Ein
Artifact-Update kann es ändern; dann greift die Brücke nicht mehr und alles ist wie heute (Bypass-Gruppe).
Ein Test pinnt die erwarteten Aktionsnamen, und die Brücke loggt unbekannte Aktionen einmal pro Boot.

### B2. Client-Halter verallgemeinern (schließt L1)

Ein Halter-Typ statt sieben Sonderfälle: `Trusted.installedStateHolders[resource .. '\0' .. group]` mit
`group`, `resource`, `ped` oder `vehicle`, `setAt`. Die bestehenden Halter (Protection, Combat-Proofs,
Recoil, Ammo, Tutorial) ziehen um, ihr Verhalten bleibt, die Tests laufen unverändert weiter.

Neue Gruppen aus Natives, die schon gehookt sind: `visibility`, `alpha`, `ragdoll`, `ragdoll-impact`,
`spectator`, `nightvision`, `seethrough`, `voice-range`, `weapon-damage`, und fahrzeuggebunden
`top-speed`, `engine-power`, `cheat-power`, `engine-torque`, `gravity`, `handling-float`. Die
Auswertung „hält der Wert einen Cheat-Zustand“ gibt es schon als `evaluateInstalledPersistentState`
auf dem Server; sie wird in den Client gespiegelt, ein Test hält beide gleich.

Regeln für jeden Halter, wie bei den bestehenden:
- nur `managedObservationResource` (Marker `6`, läuft, nie `unmanaged`, nie Wails, nie `monitor`)
- jede Native kommt in `provenanceCheckedNatives` (Lua) und `clientObservedNatives` (JS), sonst
  installiert der Client keinen Hook und der Halter bleibt tot
- an Ped bzw. Fahrzeug-Handle gebunden, gelöst durch Gegenwert derselben Resource, Resource-Stopp,
  Ped-Wechsel
- gilt nur für die eine Teilprüfung seiner Gruppe
- Höchstdauer pro Gruppe (Vorschlag: 30 min, Unsichtbarkeit 10 min), danach muss das Script neu setzen

### B3. Halter-Spiegel zum Server (schließt L2)

Der Client meldet Setzen und Lösen eines Halters (Transport aus B0.2). Der Server führt
`clientHolderMirror[src]` und liest ihn in den Lanes der Klasse D, nur lesend, nie als Grant. Bauart wie
der Sprint-Witness.

Das ist eine neue Ausnahme vom Grundsatz „Client-Beobachtungen erzeugen keine Freigabe“. Deshalb eng:
- nur die Gruppen aus B2, je Gruppe genau eine Server-Lane
- Budget pro Spieler (Vorschlag 30 Wechsel pro Minute), Epoch-gebunden, Resource muss integriert sein und
  laufen, Höchstdauer wie in B2
- der Server prüft Plausibilität, wo er kann: ein Unsichtbarkeits-Halter entschuldigt V286 nur, solange
  der Ped keine Waffe hält (wie `sceneHeld`); ein Invincible-Halter entschuldigt V181 und V289 nie für
  einen Spieler, der in den letzten 10 s selbst Schaden an Spielern gemacht hat
- JS-Resources haben keine Herkunftsprüfung; ob ihre Halter gespiegelt werden, ist Entscheidung 7.3

Mit B3 können die Szenen-Ausnahmen vom 2026-11-05 später durch Herkunft ersetzt werden. Sie bleiben
vorerst zusätzlich bestehen.

### B4. Fehlende Hooks (schließt L4)

Neue Client-Hooks in `shared.lua`/`shared.js`, nur auf eigenen Ped oder eigenes Fahrzeug, alle mit
Herkunftsprüfung:

| Native | Wirkung | Detection |
| --- | --- | --- |
| `FreezeEntityPosition`, `SetEntityCollision` | Halter `frozen`, `collision-off` | NoClip-Varianten für eingefrorene/kollisionslose Peds, V128, V129, V203 |
| `SetPedArmour`, `AddArmourToPed` | Armour-Witness wie Health (8 s, Budget) | V81 |
| `SetPedMaxHealth`, `SetEntityMaxHealth`, `SetPlayerMaxArmour` | Stempel 5 s | V79 |
| `SetSuperJumpThisFrame` | Stempel 5 s, gedrosselt (läuft jeden Frame) | V86, V182 |
| `SetPlayerWeaponDamageModifier` und Geschwister | Halter `player-damage` | V107 bis V111, V183 |
| `SetVehicleTyresCanBurst`, `SetVehicleFuelLevel` | Fahrzeug-Halter bzw. Stempel | V132, V130 |
| Fahrzeug `SetEntityInvincible`/`SetEntityCanBeDamaged` | Fahrzeug-Halter | V127, V246 |
| `AttachEntityToEntity(Physically)` mit eigenem Ped/Fahrzeug | Halter bis `DetachEntity` | V135, V137 |
| `SetEntityVelocity`, `ApplyForceToEntity` auf eigenen Ped | Stempel 5 s | V68, V200 |
| Farb-Natives (Liste liegt in `shared.lua`) | Stempel 10 s | V133 |
| `RequestStreamedTextureDict` | Halter pro Dict, solange die Resource läuft | V152 |
| Task-Natives (`TaskPlayAnim`, Szenarien) | Zähler, nur gelesen | V179 |

Kosten: jeder Hook kostet pro Aufruf in jeder Resource. Frame-Natives werden wie `SetPedMoveRateOverride`
gedrosselt und bleiben außerhalb der Injection-Guard-Liste. Vor der Freigabe `bench:client` und der
Vergleich `diff-shared-real-lua.mjs`.

### B5. Erzeugungs-Witness vom Client (Klasse F, größte Entscheidung)

Heute cancelt und bannt das Spawn-Trio jedes client-erzeugte Netz-Entity. Vorschlag: `shared.lua` meldet
im Client `CreateVehicle`, `CreatePed`, `CreateObject(NoOffset)`, `AddExplosion`, die
`StartNetworkedParticleFx…`-Familie mit Modell bzw. Typ und Koordinaten; der Server legt daraus einen
einmaligen Intent an (Typ + Modell-Hash + Ort ≤ 15 m + 3 s + Budget pro Spieler und Resource).
`entityCreating`, `ptFxEvent`, `explosionEvent` verbrauchen ihn wie einen Server-Intent.

Nutzen: Spawn-Trio, SpawnParticle, SpawnExplosion werden auf normalen ESX-/QBCore-Servern benutzbar.
Preis: Code, der in einer integrierten Resource läuft, kann sich Spawns erlauben; Listen, Limiter und
AntiRemoteSpawn bleiben davor. Rennen: der Witness muss vor `entityCreating` beim Server sein, sonst
einmaliger Cancel statt Ban (dafür die bestehende Nähe-Regel als Auffangnetz). Eigene Freigabe, eigener
Livetest, Standard aus.

### B6. Fremdziel-Intents

Für Natives, die ein Script legitim auf einen anderen Spieler ruft: `ClearPedTasksImmediately`,
`ClearPedTasks`, `RemoveWeaponFromPed`, `RemoveAllPedWeapons`, `GiveWeaponToPed` mit fremdem Ped.
`shared.lua` meldet (Resource, Native, Ziel-Server-ID), der Server legt einen einmaligen Intent
(Sender, Ziel, Art, 3 s) an; `clearPedTasksEvent`, `removeWeaponEvent`, `giveWeaponEvent` verbrauchen
ihn. Budget pro Sender. Carry/Attach (V251 bis V254) bleibt bewusst ohne Witness, wie am 2026-10-08
entschieden.

### B7. Panel und Doku

- Docs-Seite: ein Absatz „txAdmin-Modi werden erkannt“ und der Hinweis, dass Staff für alles andere
  weiter in eine Bypass-Gruppe gehört. Ohne Mechanik (Owner-Vorgabe 2026-10-07).
- Kein neuer Settings-Schlüssel in Phase 1 bis 3. Ein Schalter „txAdmin-Modi erkennen“ wäre der
  Vier-Stellen-Vertrag; nur bauen, wenn der Owner ihn will (7.2).
- `support-knowledge.js` erst mit dem Release nachziehen.
- AGENTS.md pro Baustein im selben Commit.

## 5. Regeln für jede neue Entschuldigung

1. Server-Beweis schlägt Client-Behauptung. txAdmin läuft nur über den Server.
2. Eine Entschuldigung gilt für eine benannte Teilprüfung, nie für eine Kategorie und nie für
   `allDetections`.
3. Jede ist gebunden: Resource (integriert, läuft), Ziel (Ped, Fahrzeug-netId, Ort), Zeit, Budget,
   Connection-Epoch.
4. Herkunftsprüfung vor jeder Annahme; `unmanaged` wird verworfen und im Trail vermerkt.
5. Selbstschutz, Injection, Spoof-Lanes und Schaden an anderen Spielern sind nie entschuldbar.
6. Ein Fehler in der Entschuldigungslogik heißt „nicht entschuldigt“ (bisheriges Urteil), nie Absturz
   der Lane.
7. Erst Schatten-Urteil und Log, dann scharf. Jede hat ihre eigene `ENFORCE_`-Konstante.
8. Jede steht mit Restrisiko in AGENTS.md.

Gemeinsames Restrisiko, unverändert: Code, der innerhalb einer integrierten Resource läuft, kann jede
client-seitige Entschuldigung erzeugen. Die Server-Lanes für Schaden, Spawns neben anderen und
Fremdziele bleiben deshalb ohne Client-Entschuldigung.

## 6. Dateien, Verträge, Tests

| Baustein | Dateien | Verträge |
| --- | --- | --- |
| B0 | `server.lua`, `client.lua`, neues `scripts/analyze-ban-context.mjs` | Rate-Klasse für Halter-Meldungen in `RATE_LIMITS`; kein neues Message-Kind (bestehender Event) |
| B1 | `server.lua` | kein Client-, Panel- oder Protokollteil; nur bei S2C-Signal `AUTHORITATIVE_CLIENT_EVENTS` |
| B2 | `client.lua`, `shared.lua`, `shared.js` | `provenanceCheckedNatives` = `clientObservedNatives` = `ProvenanceCheckedObservationNatives`; 200-Locals-Grenze (alles an `Trusted`) |
| B3 | `client.lua`, `server.lua` | `ServerConsumedObservationNatives` gegen den Server-Handler (Test leitet es ab) |
| B4 | `shared.lua`, `shared.js`, `client.lua` | Injection-Guard-Liste gegen `InstalledInjectionNativeNames`; Frame-Natives ausgenommen |
| B5, B6 | `shared.lua`, `shared.js`, `client.lua`, `server.lua` | Intent-Verbrauch erst dort, wo er entscheidet (bestehende Regel) |

Neue Tests, je mit Mutationen in echter Lua-VM: `test-action-trail.mjs`, `test-txadmin-bridge.mjs`
(jede Aktion, `allowed == false`, falsche aufrufende Resource, Epoch-Wechsel, `none` mit Nachlauf,
Stopp von `monitor`, unbekannte Aktion), `test-state-holders.mjs` (Differenz gegen die heutigen Halter,
jede neue Gruppe mit Setzen, Lösen, Stopp, Ped-Wechsel, `unmanaged`), `test-holder-mirror.mjs`.
Anzupassen: `test-wails-security.mjs`, `test-shared-installer.mjs`, `test-legacy-detection-coverage.mjs`,
`test-server-lanes.mjs`, `test-server-authority.mjs`. Nach jedem Baustein `npm run test:security`,
`bench:client`, `bench:server`, `trace-natives-diff.mjs`.

Livetest pro Baustein auf der Testbox (TODO.md): txAdmin Noclip, Godmode, Superjump, jeder Teleport,
Spectate, Boost mit eingeschalteten Detections und ohne Bypass-Gruppe; danach dieselben Aktionen von
einem Spieler ohne txAdmin-Recht (muss weiter gemeldet werden).

## 7. Offene Entscheidungen für den Owner

1. **Ban-Zahlen aus Prod lesen?** Einmal lesend `detectionType` gegen Anzahl der letzten 30 Tage, um die
   Reihenfolge in B2/B4 nach echten Fehlbans zu sortieren. Braucht deine Freigabe (Kundendaten).
2. **txAdmin-Brücke immer an oder Panel-Schalter?** Empfehlung: immer an, ohne Schalter. Sie kann nur
   Bans entfernen, und nur für Spieler, denen txAdmin das Recht gegeben hat.
3. **JS-Resources im Halter-Spiegel (B3)?** Empfehlung: lokal ja (wie heute), zum Server gespiegelt
   nein, bis Daten aus B0 zeigen, dass es gebraucht wird.
4. **Darf ein Admin im txAdmin-Noclip oder -Godmode schießen, ohne beurteilt zu werden?** Empfehlung:
   nein, Treffer-Lanes bleiben aktiv.
5. **B5 (Client-Spawn-Witness) überhaupt?** Größter Nutzen, größtes Risiko. Empfehlung: erst nach B0
   bis B3 entscheiden, mit Daten.
6. **Höchstdauern der Halter** (30 min, Unsichtbarkeit 10 min): Schätzung, nicht gemessen.
7. **Alternative, bewusst nicht empfohlen:** jeden txAdmin-Admin über `txAdmin:events:adminAuth`
   pauschal ausnehmen. Einfach, aber dann ist ein Admin-Konto ein Freifahrtschein für alle Detections.

## 8. Reihenfolge und Rollout

| Phase | Inhalt | Wirkung auf Urteile | Release |
| --- | --- | --- | --- |
| 1 | B0 komplett | keine | Resource |
| 2 | B1 txAdmin-Brücke | nur weniger Bans für txAdmin-Admins | Resource, kein Panel |
| 3 | B2 Halter für schon gehookte Natives, im Schatten | keine, nur Log | Resource |
| 4 | B2 scharf, Gruppe für Gruppe nach Logdaten | weniger Client-Bans | Resource |
| 5 | B3 Spiegel, erst Schatten, dann scharf | weniger Server-Bans | Resource |
| 6 | B4 neue Hooks, erst Schatten | wie 3 bis 5 | Resource, vorher Bench |
| 7 | B6, danach Entscheidung über B5 | eigene Freigabe | Resource |

Nichts davon braucht einen Panel-Deploy, eine Migration oder einen neuen Settings-Schlüssel. Jede Phase
ist ein eigenes Release mit `ACCEPTANCE.md`. Rückweg je Baustein: die `ENFORCE_`-Konstante zurück auf
`false`.

## 9. Bewusst nicht im Plan

- Ausnahmen pro Resource-Name (Root cause statt Symptom)
- Client-seitiges Vertrauen in `monitor` (bleibt Guard-only)
- Änderungen an Schwellen oder Takten
- C#-Resources (nicht instrumentierbar; vMenu-Staff bleibt Bypass-Gruppe)
- Escrow-Sonderwege über das hinaus, was der Installer schon kann
