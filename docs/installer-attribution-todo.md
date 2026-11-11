# Übergabe: Script-Herkunft im Installer (Stand 2026-11-11)

Intern, keine Kontextdatei (nicht per `@` importieren). Diese Datei ist die Arbeitsliste für den, der
weitermacht. Der Gesamtplan mit Inventar aller Ban-Codes steht in
[installer-attribution-plan.md](installer-attribution-plan.md), der gebaute Stand in AGENTS.md unter
„Script-Herkunft: Aktions-Trail, Ban-Kontext und txAdmin-Brücke“ und „Client-Halter für Script-Zustände“.
Bei Widerspruch gilt AGENTS.md bzw. der Code.

## Ziel in einem Satz

Ein Zustand, den ein integriertes Script oder txAdmin absichtlich setzt (Noclip, Godmode, unsichtbar,
Nachtsicht, Nitro, Menü-Textur …), soll nicht mehr als Cheat gebannt werden. Dafür muss Wails sehen,
woher der Zustand kommt.

## Freigabe

Der Owner hat am 2026-11-11 alle Bausteine B1 bis B6 des Plans nach Regel Nr. 2 freigegeben („Alles“),
nach Risikohinweis. Das gilt für diese Aufgabe. Recherche im Code soll laut Owner ein Sonnet-Subagent
machen. Kein Deploy, kein Release, kein Push ohne ausdrücklichen Auftrag (Regel Nr. 4).

## Stand

Nichts ist committet, nichts lief auf einem FXServer oder echten Client. Alles ist nur in einer Lua-VM
(fengari) getestet. `npm run test:security` ist grün (Stand nach dem letzten Lauf am 2026-11-11).

| Baustein | Stand | Wo |
| --- | --- | --- |
| B0.1 Aktions-Trail pro Spieler | gebaut | `server.lua`, Block `-- BEGIN script action trail` |
| B0.2 Halter-Trail aus dem Client | offen | siehe Aufgabe 3 |
| B0.3 Ban-Kontext (`script context at ban`) | gebaut | `logBanScriptContext` in `reportAndBanPlayer` |
| B0.5 Auswerteskript | gebaut | `scripts/analyze-ban-context.mjs` |
| B1 txAdmin-Brücke | gebaut, scharf | `server.lua`, Block `-- BEGIN txAdmin bridge` |
| B2 Client-Halter (schon gehookte Natives) | gebaut, scharf | `client.lua`, Block `-- BEGIN installed state holders` |
| B4 Textur-Halter für AntiLuaMenu | gebaut | eigener Hook in `shared.lua`/`shared.js` |
| B3 Halter-Spiegel zum Server | offen | Aufgabe 3 |
| B4 übrige neue Hooks | offen | Aufgabe 4 |
| B5 Erzeugungs-Witness vom Client | offen | Aufgabe 5 |
| B6 Fremdziel-Intents | offen | Aufgabe 6 |
| B7 Panel-Doku, Bot-Wissen | offen, erst mit dem Resource-Release | Aufgabe 8 |

Schalter (Quelltext-Konstanten, kein Panel-Schlüssel):

- `WailsSessionSecurityPrivate.ENFORCE_TXADMIN_BRIDGE = true` (`server.lua`). Auf `false` loggt die Brücke nur.
- `Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = true` (`client.lua`). Auf `false` loggt der Client nur.

## Welche Dateien zu dieser Arbeit gehören

Der Arbeitsbaum enthält daneben fremde, nicht committete Änderungen (Reason-Codes V1 bis V295 und anderes).
Beim Committen nur die eigenen Hunks stagen.

Nur von dieser Arbeit:

- `docs/installer-attribution-plan.md`, `docs/installer-attribution-todo.md`
- `scripts/test-txadmin-bridge.mjs`, `scripts/test-installed-state-holders.mjs`, `scripts/analyze-ban-context.mjs`
- `Wails/stuff/shared/shared.lua`, `Wails/stuff/shared/shared.js`
- `scripts/test-invisible-scene.mjs`, `scripts/test-shared-installer.mjs`, `scripts/test-camera-settings.mjs`

Gemischt mit fremden Änderungen (nur die eigenen Stellen stagen):

- `Wails/stuff/server/server.lua`: die zwei `BEGIN`/`END`-Blöcke, die Aufrufe von `noteScriptAction`,
  `txAdminGrants`, `logBanScriptContext`, der umgebaute Handler `txsv:logger:menuEvent`, drei neue
  `AddEventHandler` direkt dahinter, zwei Zeilen im `playerDropped`-Aufräumen.
- `Wails/stuff/client/client.lua`: der Halter-Block, zwei Felder in `trustedSessionState`, die neuen Namen in
  `Trusted.ProvenanceCheckedObservationNatives`, der Regel-Zweig im Export `ObserveInstalledAction`, die
  Schleife in `onClientResourceStop`, acht Lane-Stellen (alle Treffer von `Trusted.installedStateHeld` und
  `Trusted.installedVehiclePowerHeld`).
- `AGENTS.md` (zwei Einträge), `TODO.md` (zwei Livetest-Punkte), `package.json` (zwei Einträge in
  `test:security`), `scripts/test-legacy-detection-coverage.mjs`, `scripts/test-server-authority.mjs`.

## Aufgaben, in dieser Reihenfolge

### 1. Committen (braucht den Owner)

- Nur eigene Hunks stagen, den gestagten Stand prüfen, dann committen. Push läuft über GitHub Desktop.
- Vorschlag: zwei Commits. (a) „Add script action trail, ban context and txAdmin bridge“ (Server, Test,
  Auswerteskript). (b) „Hold script-set client states instead of reporting them“ (Client, shared, Tests).
- Begründung in den Commit-Body (AGENTS.md, Git-Workflow). Die Prod-Zahlen dazu stehen im Plan, Abschnitt 3.

### 2. Livetest auf der Testbox (vor jedem Release zwingend)

Beide Checklisten stehen in `TODO.md` ganz oben: „Livetest txAdmin-Brücke und Script-Kontext am Ban“ und
„Livetest Client-Halter für Script-Zustände“. Die drei Fragen, an denen alles hängt:

1. Kommt `txsv:logger:menuEvent` mit `GetInvokingResource() == 'monitor'` an? Im Dev-Log muss
   `txAdmin player mode none -> noclip` stehen. Fehlt die Zeile, greift die ganze Brücke nicht.
2. Erscheint beim Setzen eines Zustands aus einer integrierten Resource `script state held: <Gruppe> by
   <Resource>` im Dev-Log? Fehlt sie, ist der Hook oder die Herkunftsprüfung das Problem.
3. Lädt der mit dem Wails Obfuscator gebaute `shared.lua` in jeder Kundenresource wie vorher? Der Test
   `test-shared-obfuscated.mjs` ist grün, ein FXServer-Lauf fehlt.

Dazu noch nicht gelaufen: `npm run bench:client`, `npm run bench:server`,
`node scripts/diff-shared-real-lua.mjs git:HEAD Wails/stuff/shared/shared.lua` (dort sind Abweichungen bei den
18 neu gehookten Natives erwartet, überall sonst nicht) und `node scripts/trace-natives-diff.mjs`.

### 3. B3: Halter-Spiegel zum Server (und B0.2 in einem Zug)

Problem: Die Client-Halter helfen nur gegen Client-Reports. Die Server-Lanes derselben Zustände bannen
weiter: V181 (replizierte Unverwundbarkeit), V184 (replizierte Freecam), V285/V286 (repliziert unsichtbar),
V289 (Anti-Invincible V2), V246 (Fahrzeug-Godmode), V203 (eingefroren/ohne Kollision). In Prod waren das in
30 Tagen u. a. 14 AntiReplicatedPlayerFlags- und 7 AntiReplicatedFreeCam-Bans, fast alle aufgehoben.

Was die Recherche dazu ergeben hat (Zeilennummern ungefähr, sie verschieben sich):

- **Transport.** Der Client schickt Beobachtungen als einfaches Net-Event `wails:installedActionObservation`
  (Handler `server.lua` ~12128), nicht als verschlüsselte Nachrichtenart. Der Handler ist eng gepinnt
  (`test-wails-security.mjs` ~13453 bis 13518): er darf nie `grantPlayerAction`,
  `recordInstalledPersistentState` oder `recordInstalledEntityIntent` rufen, die Zweigkette ist wörtlich
  festgelegt (Health-Zweig direkt vor `end`), jedes `nativeName == 'X'` im Handler muss in
  `Trusted.ServerConsumedObservationNatives` stehen, und `action == 'appearance'|'weapon'|'protection'` ist
  verboten. Empfehlung deshalb: **eine eigene Nachrichtenart** `installed_holder` nach dem Vorbild von
  `installed_drop`. Das ist der Vierstellenvertrag: `secureSend('installed_holder')` in `client.lua`,
  `KIND_LIMITS` in `ingress.js` (Form `        installed_holder: Object.freeze(` mit acht Leerzeichen, sonst
  findet `test-secure-transport.mjs` sie nicht), `secureMessageHandlers` und eine `RATE_LIMITS`-Klasse in
  `server.lua`. Fehlt der `KIND_LIMITS`-Eintrag, endet jeder Join in „Secure client transport failed“.
- **Was gesendet wird.** Setzen und Lösen pro Halter, höchstens ein Paket pro Wechsel: Resource, Gruppe,
  aktiv ja/nein. Die alten Halter (`installedProtectionHolders`: invincible, undamageable, combat-proofs)
  werden heute gar nicht gesendet; für V181 und V289 müssen genau die mit.
- **Server-Speicher.** `clientHolderMirror[src]` auf `WailsSessionSecurityPrivate`, an die Connection-Epoch
  gebunden, Resource muss integriert sein und laufen (`isInstalledIntegrationResource`), Budget pro Spieler
  (Plan: 30 Wechsel pro Minute). Aufräumen an zwei Stellen: im Disconnect-Aufräumen (~9514 bis 9534) und in
  `clearPlayerState` (~18870). Vorbild für Aufbau und Aufräumen ist der Sprint-Witness (`clientSprintWitnesses`,
  ~1796).
- **Wo gelesen wird.** `judgeReplicatedPlayerState` (~19363) nutzt `exempt(detection)` = `bypassed(...)` oder
  `P.hasClientReportActionWindow(src, detection)`. V181 fragt `exempt('AntiInvincible')`, V184
  `exempt('AntiFreeCam')`/`exempt('AntiSpectate')`, V285/V286 `exempt('Invisible')`. V246 fragt
  `hasClientReportActionWindow(driver, 'AntiVehicleGodmode')`. V289 (~21702) fragt nur
  `hasActionGrant(target, 'protection')` und braucht eine eigene Abfrage. V203 sitzt in
  `serverLaneState.slowNoClipSignal`.
- **Sichtbarkeit.** Die Lanes liegen in einer IIFE (~17602 bis 23768); `serverLaneState` ist von außen nicht
  erreichbar. Neue Leser gehören auf `WailsSessionSecurityPrivate`.
- **Plausibilität laut Plan.** Ein Unsichtbarkeits-Halter entschuldigt V286 nur ohne gehaltene Waffe (wie
  `serverLaneState.sceneHeld`). Ein Unverwundbarkeits-Halter entschuldigt V181/V289 nie für einen Spieler, der
  in den letzten 10 s selbst Spieler getroffen hat. JS-Resources haben keine Herkunftsprüfung: ob ihre Halter
  gespiegelt werden, ist Owner-Entscheidung 7.3 im Plan.
- **Trail.** Der Server-Handler der neuen Nachricht ruft `noteScriptAction(src, 'client-holder', …)`; damit
  ist B0.2 erledigt und der Ban-Kontext zeigt Halter.
- **Tests.** `test-server-lanes.mjs` schneidet Blöcke über wörtliche Anker. Nichts zwischen
  `WailsSessionSecurityPrivate.clientSprintWitnesses = {}` und
  `function WailsSessionSecurityPrivate.consumeClientMovementWitness(` einfügen, sonst ändert sich ein
  extrahierter Block. Ein eigener Test nach dem Muster von `test-txadmin-bridge.mjs`.

Das ist eine neue Ausnahme vom Grundsatz „Client-Beobachtungen erzeugen keine Freigabe“. Sie gehört mit
Restrisiko in AGENTS.md.

### 4. Rest von B4: Natives, die noch gar nicht gehookt sind

Tabelle im Plan, Abschnitt B4. Nach Nutzen sortiert:

1. `FreezeEntityPosition`, `SetEntityCollision` auf den eigenen Ped oder das eigene Fahrzeug (NoClip-Varianten,
   V128, V129; Server V203 braucht dafür Aufgabe 3).
2. `SetPlayerWeaponDamageModifier` und Geschwister (V107 bis V111, Server V183).
3. `SetPedArmour`/`AddArmourToPed` (V81), `SetPedMaxHealth`/`SetEntityMaxHealth`/`SetPlayerMaxArmour` (V79).
4. `SetSuperJumpThisFrame` (V86, V182): läuft jeden Frame, braucht die Vordrossel wie die Frame-Fahrzeug-Natives.
5. Fahrzeug: `SetEntityInvincible`/`SetEntityCanBeDamaged` auf das Fahrzeug (V127), `SetVehicleTyresCanBurst`
   (V132), `SetVehicleFuelLevel` (V130), Farb-Natives (V133), `AttachEntityToEntity` (V135, V137).
6. `SetEntityVelocity`/`ApplyForceToEntity` auf den eigenen Ped (V68).

Pro neuem Native ändern sich immer dieselben Stellen (der Test `test-installed-state-holders.mjs` prüft die
ersten vier):

1. `provenanceCheckedNatives` in `shared.lua`, `clientObservedNatives` in `shared.js` und
   `Trusted.ProvenanceCheckedObservationNatives` in `client.lua` (müssen gleich sein).
2. `Trusted.installedActionNativeCategories` in `client.lua` und die Server-Tabelle gleichen Namens, mit
   einer Kategorie aus `allowedActionGrants`.
3. Ein `installHook(...)` in `shared.lua` und ein `wrap(...)` in `shared.js` mit Ziel-Prädikat (nur eigener
   Ped, eigenes Fahrzeug) und Detail.
4. Eine Zeile in `Trusted.InstalledStateRules` (Gruppe, Modus, Bindung) und die Abfrage in der Lane.
5. In `test-legacy-detection-coverage.mjs`: jeder gehookte Native muss in der Injection-Guard-Liste stehen
   oder in `perFrame`; jeder herkunftsgeprüfte Native muss in `Trusted.InstalledInjectionNativeNames` stehen
   oder in der Ausnahmeliste.

### 5. B5: Erzeugungs-Witness vom Client

Größte Einzelentscheidung im Plan (Abschnitt B5). Das Spawn-Trio bannt heute jedes client-erzeugte
Netz-Entity; der Vorschlag meldet `CreateVehicle`/`CreatePed`/`CreateObject` mit Modell und Ort als
einmaligen Intent. Standard aus, eigener Livetest. Vorher mit dem Owner klären, ob das vor oder nach dem
ersten Release der Bausteine oben kommt.

### 6. B6: Fremdziel-Intents

`ClearPedTasksImmediately`, `RemoveWeaponFromPed`, `GiveWeaponToPed` auf einen fremden Spieler (Plan,
Abschnitt B6). Carry/Attach bleibt bewusst ohne Witness.

### 7. Reste in B1

- txAdmin „Fahrzeug löschen“ gegen `AntiVehicleHijack` Lane 3 (`entityRemoved`).
- Stören die Client-Rücksetzer (V13/V14 setzt die Position zurück, Outfit setzt Kleidung zurück) einen Admin
  im txAdmin-Noclip? Wenn ja, braucht der Client den txAdmin-Zustand (ein Push vom Server).
- Freeze bekommt bewusst keinen Halter.

### 8. Mit dem Resource-Release

- Docs-Seite (`Panel/apps/web/app/docs/page.tsx`) und `discord-bot/src/support-knowledge.js`: ein Absatz
  „txAdmin-Modi werden erkannt, Staff gehört für alles andere weiter in eine Bypass-Gruppe“. Ohne Mechanik
  (Owner-Vorgabe 2026-10-07) und nie vor der Resource.
- Nach dem Release: `scripts/analyze-ban-context.mjs` über exportierte Dev-Logs laufen lassen. Es zeigt pro
  Ban-Typ, wie oft ein Script in den 15 s davor beteiligt war.

## Bekannte Lücken im gebauten Stand

- txAdmin-Zustände sind breiter als eine Liste benannter Detections: ein Admin im Godmode ist von allen
  `protection`-Prüfungen ausgenommen. Treffer-, Spawn- und Injection-Lanes bleiben scharf.
- `txsv:logger:menuEvent` ist ein internes txAdmin-Event (gelesen an 8.1.1 und master). Ändert ein Artifact
  es, greift die Brücke still nicht mehr.
- Client-Halter haben keine Höchstdauer. Ein Script, das ohne Gegenwert abbricht, lässt seinen Halter bis zum
  Resource-Stopp stehen.
- Fahrzeug-Halter entstehen nur für das besetzte Fahrzeug. Ein Modifier, den eine Garage vor dem Einsteigen
  setzt, bekommt keinen.
- Ein Menü, das `commonmenu` lädt, bleibt unsichtbar, solange ein ehrliches Script dasselbe Dictionary
  angefragt hat.
- JS-Resources haben keine Herkunftsprüfung.
- Nicht abgedeckt im Client: V105, V107 bis V112, `SetPedCanRagdollFromPlayerImpact`,
  `SetVehicleGravityAmount`.

## Fallen, die Zeit gekostet haben

- **Bash-Heredocs verschlucken Backslashes.** `\n` und `\\(` kommen im Skript falsch an. Patch-Skripte in
  eine Datei schreiben oder das Edit-Werkzeug nehmen.
- **CRLF.** `client.lua`, `shared.lua`, `shared.js` und viele Tests haben CRLF. Ein Node-Skript mit
  `\n`-Ankern findet nichts, wenn es nicht vorher normalisiert.
- **Die Kette bricht beim ersten Fehler ab.** Bei mehreren kaputten Pins spart es Zeit, jeden Schritt aus
  `test:security` einzeln laufen zu lassen und alle Fehler auf einmal zu sehen.
- **Drei Tests liegen außerhalb der Kette und sind kaputt:** `test-camera-settings.mjs`
  (`foreignNuiFocusExcuses` fehlt im Stub), `test-detection-settings.mjs` (`PRESET` fehlt im Stub),
  `test-teleport-settings.mjs` (Regex auf einen alten Ban-Text). Die Fehler stammen laut Meldung nicht aus
  dieser Arbeit; gegen `HEAD` geprüft ist das nicht. Wer `test-detection-settings.mjs` repariert, braucht dort
  zusätzlich einen Stub für `Trusted.installedStateHeld` (die AntiLuaMenu-Lane ruft es jetzt).
- **`server.lua`:** `logDev` ist erst weit unten deklariert, weiter oben nur `logPlayerDev` benutzen
  (`test-declaration-order.mjs`). Die Datei steht an der 200-Locals-Grenze: neuer Zustand gehört als Feld auf
  `WailsSessionSecurityPrivate`. Test-Harnesses führen ausgeschnittene Stücke mit einem kleinen `P` aus, neue
  Aufrufe an solchen Stellen deshalb in `pcall` oder nil-sicher.
- **`client.lua`:** Zwischen `Trusted.TUTORIAL_END_GRACE_MS = 10000` und dem Export `ObserveInstalledAction`
  führt `test-tutorial-holder.mjs` den Text in einem Stub aus. Neue Tabellen und Funktionen davor einfügen.
  Neue Kopfzweige im Export gehören hinter den Tutorial-Zweig (mehrere Tests prüfen Zeichenfenster am Anfang).
- **Boolesche Details im Lua-Client:** `sendObservation` schickt `detail ~= nil and detail or target`; ein
  `false` wird so zum Ziel. Boolesche Natives schicken 1/0 über `hookArgument.toggle` oder `hookArgument.flag`.
- **Ein generischer Hook pro Frame ist teuer:** `observe()` hält nur einen letzten Wert pro Native; wechselnde
  Argumente laufen jedes Mal bis in die Herkunftsprüfung und den Export. Für solche Natives einen eigenen Hook
  mit Vorfilter bauen (so beim Textur-Hook und bei den zwei Frame-Fahrzeug-Natives).

## Prod-Zahlen als Begründung der Reihenfolge

Gelesen am 2026-11-11, 30 Tage, nur Aggregate: 210 Bans auf 17 Servern, 201 aufgehoben. Teleport 25,
NoClip 18, AntiLuaMenu 18, AntiCodeInjection 14, AntiReplicatedPlayerFlags 14, AntiResourceStop 10,
AntiFreeCam 9, AntiInvincible 7, AntiReplicatedFreeCam 7, AntiVehicleModifications 6. Die volle Tabelle steht
im Plan, Abschnitt 3.
