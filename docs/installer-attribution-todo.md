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
nach Risikohinweis, und das am 2026-11-12 für die offenen Aufgaben dieser Datei erneut bestätigt (samt Commit
und Push auf `main`). Das gilt für diese Aufgabe. Recherche im Code soll laut Owner ein Sonnet-Subagent
machen. Kein Deploy, kein Release, kein Push ohne ausdrücklichen Auftrag (Regel Nr. 4).

## Stand

Stand 2026-11-12: alle Bausteine B0 bis B6 sind gebaut und committet (Branch `main`). Nichts davon lief auf
einem FXServer oder echten Client; alles ist nur in einer Lua-VM (fengari) getestet. `npm run test:security`,
`test:teleport` und `test:detection-settings` sind grün.

| Baustein | Stand | Wo |
| --- | --- | --- |
| B0.1 Aktions-Trail pro Spieler | gebaut | `server.lua`, Block `-- BEGIN script action trail` |
| B0.2 Halter-Trail aus dem Client | gebaut | `noteClientHolder` schreibt Herkunft `client-holder` |
| B0.3 Ban-Kontext (`script context at ban`) | gebaut | `logBanScriptContext` in `reportAndBanPlayer` |
| B0.5 Auswerteskript | gebaut | `scripts/analyze-ban-context.mjs` |
| B1 txAdmin-Brücke | gebaut, scharf | `server.lua`, Block `-- BEGIN txAdmin bridge`; „Fahrzeug löschen“ seit 2026-11-12 |
| B2 Client-Halter (schon gehookte Natives) | gebaut, scharf | `client.lua`, Block `-- BEGIN installed state holders` |
| B3 Halter-Spiegel zum Server | gebaut, scharf | `client.lua` `-- BEGIN holder mirror`, `server.lua` `-- BEGIN client holder mirror` |
| B4 Textur-Halter und 20 neue Hooks | gebaut, scharf | `shared.lua`/`shared.js` (`steady`), `Trusted.InstalledStateRules` |
| B5 Erzeugungs-Witness vom Client | gebaut, **nur Beobachtung** | `shadowClientCreation`, ändert kein Urteil |
| B6 Fremdziel-Intents | gebaut, scharf | `server.lua` `-- BEGIN announced client intents`, Export `AnnounceInstalledIntent` |
| B7 Panel-Doku, Bot-Wissen | offen, erst mit dem Resource-Release | Aufgabe 4 unten |

Schalter (Quelltext-Konstanten, kein Panel-Schlüssel):

- `WailsSessionSecurityPrivate.ENFORCE_TXADMIN_BRIDGE = true` (`server.lua`). Auf `false` loggt die Brücke nur.
- `Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = true` (`client.lua`). Auf `false` loggt der Client nur.
- `WailsSessionSecurityPrivate.ENFORCE_HOLDER_MIRROR = true` (`server.lua`). Auf `false` entschuldigt der Spiegel nichts.
- `WailsSessionSecurityPrivate.ENFORCE_FOREIGN_TARGET_INTENTS = true` (`server.lua`). Auf `false` bannen V211,
  V216 und V217 wieder sofort.

Bei Fehlbans oder verpassten Erkennungen nach dem Release ist das der Rückweg: die betroffene Konstante
umlegen, den Pin im jeweiligen Test anpassen, Resource ausrollen.

## Welche Dateien zu dieser Arbeit gehören

Alles ist committet. `client.lua` und `server.lua` werden seit 2026-11-12 aus `src/client/*.lua` und
`src/server/*.lua` zusammengesetzt (`npm run assemble`): dort editieren, nie in den zusammengesetzten Dateien.

- Client: `src/client/02-detectionconfig.lua` (Halter, Regeln, Export-Zweige, Spiegel),
  `src/client/05-trusted-installedinjectionfi.lua` (Lanes, Export `AnnounceInstalledIntent`), `src/client/06-fc.lua`
  (NoClip-Lanes).
- Server: `src/server/00-prelude.lua` (Trail, txAdmin-Brücke, Spiegel, Ankündigungen), die Lanes in
  `src/server/06-ratewindows.lua`, `07-…` und `08-entityremoved.lua`.
- `Wails/stuff/shared/shared.lua`, `Wails/stuff/shared/shared.js`, `Wails/stuff/server/ingress.js`.
- Tests: `scripts/test-txadmin-bridge.mjs`, `test-installed-state-holders.mjs`, `test-holder-mirror.mjs`,
  `test-announced-intents.mjs`, Fälle in `test-server-lanes.mjs`, `test-secure-transport.mjs`,
  `test-legacy-detection-coverage.mjs`.

## Aufgaben, in dieser Reihenfolge

### 1. Livetest auf der Testbox (vor jedem Release zwingend)

Die Checklisten stehen in `TODO.md` ganz oben: „Livetest Halter-Spiegel, neue Hooks und angekündigte Intents“,
„Livetest txAdmin-Brücke und Script-Kontext am Ban“ und „Livetest Client-Halter für Script-Zustände“. Die
Fragen, an denen alles hängt:

1. Läuft ein Join mit den zwei neuen Nachrichtenarten (`installed_holder`, `installed_intent`) durch? Ein
   Fehler dort wäre „Secure client transport failed“ für jeden Spieler.
2. Kommt `txsv:logger:menuEvent` mit `GetInvokingResource() == 'monitor'` an (Dev-Log `txAdmin player mode none
   -> noclip`)?
3. Erscheint beim Setzen eines Zustands aus einer integrierten Resource `script state held: <Gruppe> by
   <Resource>` im Client-Dev-Log und `client holder held: …` im Server-Dev-Log?
4. Kommt eine Fremdziel-Ankündigung vor oder nach dem Net-Event an, und um wie viele Millisekunden kommt ein
   Erzeugungs-Witness zu spät (`creation witness arrived N ms late`)?
5. Lädt der mit dem Wails Obfuscator gebaute `shared.lua` in jeder Kundenresource wie vorher?

Gelaufen am 2026-11-12: `diff-shared-real-lua.mjs` (identisch, auch nach den neuen Hooks),
`trace-natives-diff.mjs`, und `bench:client`/`bench:server` gegen den Stand vor B3 (`f912d56b`, 60 s, 32 Spieler
am Server, kein Ban, kein Kick): virtualisierte Instruktionen pro Sekunde Client 36.724 → 36.923 (+0,5 %), Server
258.315 → 257.927 (−0,2 %), beides im Rauschen. Der Bench sieht `shared.lua` im Client nicht: die Kosten der 22
neuen Hooks und der zehn Ankündigungs-Wrapper pro Resource sind ohne echten Client nicht messbar.

### 2. Entscheidungen nach dem Livetest

- **B5 scharf stellen oder nicht.** Heute nur Beobachtung. Erst wenn der Livetest zeigt, dass die Ankündigung
  rechtzeitig (oder in einem festen kleinen Abstand) kommt, lohnt ein Entwurf. Größte Einzelentscheidung des
  Plans (Abschnitt B5): das Spawn-Trio bannt heute jedes client-erzeugte Netz-Entity.
- **Fremdziel: Event während der Wartezeit durchlassen?** Heute wird das Event sofort gecancelt und nur der Ban
  wartet. Kommt die Ankündigung regelmäßig zu spät, wirkt der erste Aufruf eines legitimen Scripts nicht.
- **Grant-Push an den Client für txAdmin-Zustände**, falls die Client-Rücksetzer einen Admin im Noclip stören.

### 3. Nicht gebaut, mit Grund

- V137 (Magneto): das Lösen bräuchte das Wissen, was getragen wird. Bleibt beim `entity`-Grant.
- Serverseitiger Hook für `SetPedArmour` und die übrigen neuen Natives: jeder Aufruf wäre ein neues Grant-Fenster.
- Nachreichen von Aufrufen, bevor Wails bereit ist (außer Tutorial und Textur).
- Hooks für Fremdziel und Erzeugung in `shared.js`: JS hat keine Herkunftsprüfung.
- Freeze durch txAdmin bekommt bewusst keinen Halter.

### 4. Mit dem Resource-Release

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
- Nicht abgedeckt im Client: V105, V112, V137, `SetPedCanRagdollFromPlayerImpact`, `SetVehicleGravityAmount`.
- Der Halter-Spiegel und die Ankündigungen sind Client-Aussagen: wer Frames auf dem Secure-Transport senden
  kann, trägt sich selbst ein. Begrenzt durch zwei Plausibilitätsgrenzen (Unverwundbarkeit nie für jemanden, der
  gerade Spieler trifft; Unsichtbarkeit nur ohne Waffe); Treffer-, Spawn- und Injection-Lanes lesen nichts davon.
- Die Bans V211, V216 und V217 kommen 1,5 s später als vorher (das Event wird weiter sofort gecancelt).
- Ein Script, das die Ped-Kollision dauerhaft abschaltet oder den Ped jeden Frame per Velocity schiebt, nimmt die
  zugehörigen Client-Lanes für diesen Spieler heraus (Server-Raten-Lanes bleiben).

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
