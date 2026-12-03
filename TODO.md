# TODO

- [ ] **Livetest Teleport: erster unerklärter Sprung bannt (Stand 2026-12-03, nur Lua-VM, nicht ausgerollt).**
      Testbox, `Teleport` an, Bans an, DevMode an, mit einem zweiten Account: (1) Respawn im Krankenhaus,
      Charakterauswahl, Aufzug/Interior, Garage, Impound, jeweils mit den Scripts des Servers: kein `Teleport
      (V196/V198)`; kommt einer, steht im Dev-Log `movement witness refused: …` mit dem Grund. (2) Ein C#- oder in
      `IgnoredScripts` stehendes Teleport-Script bannt jetzt beim ersten Mal: das ist gewollt, Owner vorher
      informieren. (3) V13/V14-Rücksetzer (Hochflug beim Gehen) zieht keinen Teleport-Ban nach sich (weder V67 noch
      V198); im Dev-Log steht `jump of …m back to where the player stood moments ago, not judged`. (4) Ein integriertes
      Client-Script, das teleportiert, löst kein V67 aus. (5) Lag-Test (Paketverlust, kurzer Freeze): kein Ban.
      (6) Gegentest: Menü-Teleport bannt beim ersten Sprung. (7) Panel-Text am Teleport-Stift und Bot-Wissen sind
      angepasst (erst Resource, dann Panel und Bot ausrollen).

- [ ] **Livetest Script-Teleport-Rebase und V181-Holder (Stand 2026-12-03, nur Lua-VM).** Testbox, `NoClip`,
      `AntiTeleportInVehicle` und `AntiReplicatedPlayerFlags` an, DevMode an: (1) ein integriertes Client- und ein
      Server-Script setzen den Spieler zweimal im Abstand von 4 bis 9 s per `SetEntityCoords(NoOffset)` 300 m weit
      und einmal hoch in die Luft: kein V31, kein V13/V14 und kein Zurücksetzen auf die alte Position. (2) txAdmin
      `teleportCoords`, `teleportPlayer`, `summonPlayer` und Waypoint je zweimal in 10 s: kein NoClip-Report, der
      Waypoint läuft nur über das 8-s-Fenster. (3) Garagen-/Impound-Script mit `SetPedIntoVehicle` bzw. Versetzen des
      besetzten Fahrzeugs: kein V66/V125. (4) Ein Spawn-Script, das vor der Bereitschaft von Wails
      `SetEntityInvincible(ped, true)` setzt (Crimelife-Fall vom 2026-12-02): kein V181, im Dev-Log steht der
      Holder; nach Respawn ohne erneutes Setzen muss V181 wieder greifen. (5) Kommt der Rebase-Event vor oder nach
      dem Sprung an (Dev-Log)? Kommt er danach, entschuldigt nur der Report-Grant des Servers.

- [ ] **Livetest V195 nach dem Fix vom 2026-11-12 (Teleport, Warp in fremdes Fahrzeug).** Zu zweit auf der
      Testbox, `Teleport` an, DevMode an: (1) Fahrer aus einem rollenden Auto ziehen (NPC und Mitspieler) und
      als Beifahrer in ein langsam fahrendes Auto steigen: kein `Teleport (V195)`, im Dev-Log steht stattdessen
      `boarded a moving vehicle of player …` oder nichts. (2) Gegentest: per Menü oder `SetPedIntoVehicle` aus
      über 20 m in das Auto des Mitspielers warpen: V195 muss weiter kommen. (3) Steht im Dev-Log
      `vehicle warp of …m not judged (sample gap)`, hing die Server-Schleife über 3 s: Ursache suchen.
      (4) Kommt beim Einsteigen jetzt `Player tried to hijack vehicle (V290)`, hat `AntiVehicleHijack` denselben
      Fehlalarm (dort bewusst nicht geändert) und braucht dieselbe Ausnahme.

- [ ] **Panel-Sprachen im echten Dashboard ansehen (Stand 2026-11-12, vor dem Deploy).** Gesehen wurden nur `/login`
      und `/docs` (Deutsch, Russisch, zurück auf Englisch) und das Account-Menü im Komponententest; das Dashboard
      selbst nie mit Session und echten Daten. Eingeloggt prüfen, je einmal auf Deutsch und in einer Sprache mit
      längeren Wörtern (Russisch, Polnisch): (1) Menü unten links → Language → Sprache wählen: schaltet die Seite
      sofort um, bleibt die Wahl nach Neuladen, geht „Automatic“ zurück auf die Browsersprache? (2) Configuration,
      Bans, Players (Live und History), Console, Logs, Multistream, Map, Globe, Admins, Bypass: laufen Texte aus
      Knöpfen, Tabs oder Tabellenköpfen heraus? (3) **Daten bleiben unberührt:** Spielernamen, Konsolenzeilen,
      Logtexte, Ban-Gründe, Notizen und Servernamen dürfen nie übersetzt erscheinen; ein Bereich, der doch getroffen
      wird, bekommt `translate="no"`. (4) Speichern auf der Configuration-Seite in einer anderen Sprache: werden die
      englischen Werte gespeichert (Listen, Ban-Nachricht), nicht die übersetzten Anzeigetexte? (5) Toasts und
      Dialoge übersetzt? (6) Lange Sitzung auf Players-Live und Map: bleibt die Seite flüssig (der Observer läuft
      bei jeder DOM-Änderung mit)? (7) Übersetzungen von einem Muttersprachler gegenlesen lassen, mindestens die
      Configuration-Seite; holprige Satzteile und falsch verstandene Begriffe direkt im Wörterbuch ändern.

- [ ] **Livetest Setup-Hilfe und neue Download-ZIP (Stand 2026-11-12, vor dem Release).** Nur in einer Lua-VM und
      per Vitest geprüft (`test-setup-guidance.mjs`, `versions.test.ts`), nie auf einem FXServer. Auf der Testbox:
      (1) Ordner in `wails` und in `Wails-v0.5.00` umbenennen, je mit und ohne die drei `server.cfg`-Zeilen: steht
      der Umbenennen-Hinweis in der Konsole, kommt die Erinnerung nach einer Minute? (2) Nur die `add_ace`-Zeile
      entfernen, dann nur die Worker-Zeile: richtige Zeilen genannt, Erinnerung läuft, nach dem Beheben still?
      (3) IP der Lizenz im Panel leeren: Schritte mit der richtigen IP; IP eintragen **ohne** Neustart: verbindet
      sich Wails wirklich von selbst, und wie lange dauert es (der Text verspricht „a few seconds“)? (4) Lizenz im
      Panel sperren bzw. ablaufen lassen, während der Server läuft: erscheint die Erklärung in der Konsole?
      (5) `wails status` in jedem dieser Zustände und im gesunden Zustand; taucht die Ausgabe in der Panel-Konsole
      auf, und steht dort nie eine IP? (6) Als Spieler joinen, während ein Blocker besteht: Zusatzzeile für den
      Owner sichtbar? (7) OneSync ausschalten und ein altes Artifact nehmen: genauen FXServer-Wortlaut notieren und
      Docs, `customer-setup.md` und Bot-Wissen damit abgleichen. (8) Neue ZIP mit Windows-Explorer, 7-Zip und
      WinRAR je auf „Hier entpacken“ und „Entpacken nach …“: kommt immer ein Ordner `Wails` heraus, und zeigt
      Notepad auf einem alten Windows Server die Umlaute der Anleitung richtig? (9) Reihenfolge: erst Resource
      veröffentlichen, dann `deploy.bat server web`, dann Bot neu starten.

- [ ] **Livetest Halter-Spiegel, neue Hooks und angekündigte Intents (Stand 2026-11-12, vor dem Release zwingend).**
      B3, der Rest von B4, B6, B5 (nur Beobachtung) und der Rest von B1 sind gebaut und nur in einer Lua-VM geprüft
      (`test-holder-mirror.mjs`, `test-installed-state-holders.mjs`, `test-announced-intents.mjs`), nie auf einem
      FXServer oder Client und nicht unter dem Wails Obfuscator. Auf der Testbox mit DevMode, allen Detections an,
      **ohne** Bypass-Gruppe, mit einer integrierten Lua-Test-Resource: (1) **Join zuerst:** zwei neue
      Nachrichtenarten (`installed_holder`, `installed_intent`); ein Join darf nie in „Secure client transport
      failed“ enden. (2) Spiegel: nach `SetEntityInvincible(ped, true)` aus der Test-Resource steht im Server-Dev-Log
      `client holder held: invincible by <Resource>`, nach `false` `released`; fünf Minuten unverwundbar stehen ohne
      V181/V289. Dasselbe für `SetEntityVisible(ped, false)` ohne Waffe (V285/V286), eine Script-Kamera 200 m vom Ped
      (V184), `FreezeEntityPosition` plus `SetEntityCoords`-Fahrt (V19, V203), `SetEntityCollision(ped, false)` mit
      Bewegung (V1/V15, V203), `SetSuperJumpThisFrame` jeden Frame (V86, V182), `SetPlayerWeaponDamageModifier(pid,
      6.0)` (V107, V183), `SetEntityCanBeDamaged(vehicle, false)` während zwei Spieler auf das Auto schießen (V127,
      V246). (3) Gegenproben: derselbe Zustand aus einer nicht integrierten Resource und aus einem Menü wird weiter
      gebannt; unverwundbar **und** auf einen Spieler schießen bannt trotz Halter; unsichtbar mit Waffe in der Hand
      bannt trotz Halter. (4) Übrige neue Halter im Client-Dev-Log (`script state held: <Gruppe>`): Rüstung
      (`SetPedArmour` von 0 auf 100, V81), Max-Health 300 (V79), Tyres, Fuel 200, Farbwechsel-Schleife (V133),
      Abschlepp-Attach des gefahrenen Autos (V135), Launchpad per `SetEntityVelocity` (V68). (5) Fremdziel: ein
      Cuff-/Entwaffnen-Script der Test-Resource ruft `ClearPedTasksImmediately`, `RemoveAllPedWeapons` und
      `GiveWeaponToPed` auf einen zweiten Spieler: kein Ban; **wirkt der Aufruf beim ersten Mal?** Wenn im Dev-Log
      die Ankündigung nach dem gecancelten Event steht, kommt sie zu spät und der erste Aufruf verpufft (dann wäre
      der nächste Schritt, das Event für die Wartezeit nicht zu canceln, eine eigene Entscheidung). Gegenprobe aus
      dem Menü: Ban nach etwa 1,5 s. (6) Erzeugung: ein Garagen-Script spawnt clientseitig ein vernetztes Fahrzeug,
      einen Ped und ein Objekt mit eingeschaltetem Spawn-Trio. Steht im Dev-Log `creation witness would excuse …`
      (rechtzeitig) oder `arrived N ms late`? Diese Zahl entscheidet, ob ein scharfer Erzeugungs-Witness überhaupt
      geht. (7) txAdmin: „Fahrzeug löschen“ auf ein Auto, in dem gerade ein zweiter Spieler saß, aus über 50 m:
      kein V294; Noclip an und fünf Minuten fliegen: setzt der Client die Position oder die Kleidung zurück? (8)
      Kosten: resmon einer Resource, die `FreezeEntityPosition`, `SetEntityCollision`, `ClearPedTasks` und
      `SetEntityVelocity` jeden Frame ruft, vor und nach dem Release; FPS mit 200+ Resources. (9) JS-Resource:
      dieselben Halter entstehen im Client, werden aber nicht gespiegelt und kündigen nichts an.
- [ ] **Livetest txAdmin-Brücke und Script-Kontext am Ban (Stand 2026-11-11, vor dem Release zwingend).** Nur in
      einer Lua-VM geprüft (`test-txadmin-bridge.mjs`), nie auf einem FXServer. Auf der Testbox mit DevMode, allen
      Detections an und **ohne** Bypass-Gruppe, als txAdmin-Admin: (1) Kommt `txsv:logger:menuEvent` überhaupt mit
      `GetInvokingResource() == 'monitor'` an? Im Dev-Log muss `txAdmin player mode none -> noclip` stehen; fehlt die
      Zeile, greift die ganze Brücke nicht. (2) Noclip zu Fuß und mit Fahrzeug je fünf Minuten, schnell und langsam,
      dann aus großer Höhe ausschalten und fallen: kein Ban, kein Kick. (3) Godmode, während zwei Spieler auf den
      Admin schießen. (4) Superjump mit Sprinten. (5) Teleport zu Koordinaten, zum Wegpunkt (auch auf einen Berg),
      zu einem Spieler, Bring; je fünfmal in zwei Minuten. (6) Spectate starten, Ziel wechseln, beenden; Spectate auf
      einen Spieler, der gerade disconnectet. (7) Heal selbst, Heal anderer, Heal alle; Fix; Boost und danach mit dem
      Auto fahren, auch ein zweiter Spieler als Fahrer. (8) Gegenprobe: derselbe Admin schießt im Noclip auf einen
      Spieler (Treffer-Lanes müssen weiter greifen), und ein Spieler **ohne** txAdmin-Recht löst
      `txsv:req:changePlayerMode` aus (kein Halter, weiter gemeldet). (9) Bei einem beliebigen Testban steht im
      Dev-Log `script context at ban: …` und, wenn ein Script beteiligt war, im Panel-Log eine Zeile der Kategorie
      `Ban context` ohne Native-Namen. „Fahrzeug löschen“ ist seit 2026-11-12 gebaut (oberster Punkt, Nr. 7). Offen:
      Freeze, und ob Client-Rücksetzer (V13/V14, Outfit) einen Admin im Noclip stören (per Code gelesen: nein).
- [ ] **Livetest Client-Halter für Script-Zustände (Stand 2026-11-11, vor dem Release zwingend).** Nur in einer
      Lua-VM geprüft (`test-installed-state-holders.mjs`), nie auf einem FXServer oder Client, auch nicht unter
      dem Wails Obfuscator. Auf der Testbox mit DevMode, allen Detections an, **ohne** Bypass-Gruppe, mit einer
      integrierten Test-Resource: (1) Jeder Halter erscheint im Dev-Log als `script state held: <Gruppe> by
      <Resource>` und beim Gegenwert als `released`: `SetEntityVisible(ped, false)`, `SetEntityAlpha(ped, 100)`,
      `SetPedCanRagdoll(ped, false)`, `NetworkSetInSpectatorMode(true, ped)`, `SetNightvision(true)`,
      `SetSeethrough(true)`, `MumbleSetTalkerProximity(30.0)`, `SetWeaponDamageModifier(hash, 2.0)`,
      `ModifyVehicleTopSpeed`/`SetVehicleEnginePowerMultiplier`/`SetVehicleCheatPowerIncrease`/
      `SetVehicleEngineTorqueMultiplier`/`SetVehicleHandlingFloat` im Fahrersitz. Fehlt die Zeile, ist der Hook
      oder die Herkunftsprüfung das Problem (kommt bei `false`-Aufrufen wirklich 0 an?). (2) Mit gesetztem Halter
      je zwei Minuten: kein Ban für Invisible, AntiNoRagdoll, AntiSpectate, AntiNightVisions, AntiVoiceExploits,
      AntiWeaponDamagesModifier (V106), AntiVehicleModifications (Nitro an, fahren, Nitro aus, ausrollen). (3)
      Gegenprobe ohne Script (Menü oder Aufruf aus einer nicht integrierten Resource): dieselben Zustände werden
      weiter gemeldet. (4) Resource stoppen, während ihr Halter steht: danach wird wieder gemeldet. (5) Ein
      RageUI-/NativeUI-Menü einer integrierten Resource öffnen, das `commonmenu` lädt: kein AntiLuaMenu-Ban, auch
      wenn die Resource das Dictionary schon beim Start (vor Wails) angefragt hat; dieselbe Textur aus einem Menü
      in einer nicht integrierten Resource wird weiter gemeldet, solange kein ehrliches Script sie angefragt hat.
      (6) JS-Resource: dieselben Aufrufe, Booleans kommen dort roh an. (7) Kosten: resmon einer Resource, die
      `SetEntityAlpha`/`SetEntityVisible` jeden Frame auf viele Peds ruft (Charakterauswahl), vor und nach dem
      Release; `scripts/diff-shared-real-lua.mjs` ist am 2026-11-12 gelaufen (gegen `09b35267` und gegen den Stand vor
      den neuen Hooks: 277 Client- und 321 Server-Szenarien identisch), `trace-natives-diff.mjs` ebenfalls
      (40107 Native-Aufrufe, nur Zeilennummern in Thread-Namen unterscheiden sich). (8) Die Server-Lanes derselben
      Zustände deckt seit 2026-11-12 der Halter-Spiegel ab (oberster Punkt).
- [ ] **Livetest shared.lua Stack-Walk, Namens-Zwischenspeicher und NUI-Health-Check (Stand 2026-10-23, vor dem
      Release).** In fengari gegen den alten Code geprüft (`test-shared-provenance-walk.mjs`), nie unter Luraph oder auf
      einem FXServer. Auf einer Testbox mit Luraph-Build: (1) AntiCodeInjection an: lokales `TriggerEvent`,
      `TriggerServerEvent`, bewachte Natives und `CreateThread` aus eigenen Skripten laufen ohne Report und ohne
      fehlende Events; ein eingeschleustes Skript wird weiter gemeldet. (2) resmon einer Resource mit viel
      `TriggerEvent`-Verkehr vor und nach dem Release. (3) Ohne DevMode erscheinen keine „[Wails] GameView health
      check“-Zeilen mehr in der NUI-Konsole, mit DevMode weiter; Multistream und Evidence-Screenshot unverändert.
      (4) Runde 2 (Eventnamen-Records, `ownSourceFiles` in `managedCallerInfo`, `accounted`-Flag entfernt,
      Executor-Scan ohne pcall, Signatur ohne Closure): zusätzlich ox_lib-/esx_lib-Callbacks (`__ox_cb_*`,
      `xLib:validateCallback`) durchlaufen einen Join, ein Eintrag in `IgnoredEvents` wirkt weiter nach höchstens 5 s,
      und ein Menü-Executor (`MachoInjectResource`-Name in den Globals) wird weiter gemeldet.
- [ ] **Livetest Globe und erlaubte Länder (Stand 2026-10-22, vor dem Deploy zwingend).** Panel-Teil und
      Join-Block sind committet und in Vitest/Lua-VM geprüft, nichts lief gegen einen FXServer, ein Panel-Deploy
      oder den Browser unter Last. Auf einer Testbox mit Staging-Panel: (1) Join mit echter IP: erscheint nach dem
      Rejoin ein Punkt im richtigen Land, und fällt der Spieler exakt 15 Minuten nach seinem eigenen Join aus
      „Recent joins“ (Panel-Neustart dazwischen darf die Zeit nicht zurücksetzen)? (2) VPN-Dreieck mit einem
      echten VPN, Anti-VPN am Server **aus**. (3) `AllowedCountries` mit eigenem Land: Join geht, mit fremdem
      Land: „Players from your country…“-Abweisung; Bypass-Gruppe geht trotzdem durch; lokale/unbekannte IP
      geht durch; Ingress-Socket mitten im Join getrennt geht durch. (4) Mobilfunk-/CGNAT-Spieler im richtigen
      Land? (5) Ingress-Speicher (~140 MB GeoIP) und Image-Größe auf dem Produktivhost prüfen, Container-Limit
      beachten. (6) `ALLOWED_COUNTRIES_SETTING_MIN_VERSION` (0.4.52) auf die echte Versionsnummer setzen, erst
      Resource ausrollen, dann Panel (Regel Nr. 4). (7) CARTO-Lizenz für Style/Kacheln im kommerziellen Betrieb
      klären, sonst eigenen Kachel-Anbieter eintragen (CSP, `lib/map3d`-unabhängig).
- [ ] **Livetest Block custom IPs (Stand 2026-10-23, vor dem Deploy zwingend).** Panel-Teil und Join-Block sind
      committet und in Vitest/Lua-VM geprüft, nichts lief gegen einen FXServer. Auf einer Testbox: (1) Liefert
      `GetPlayerEndpoint` im `playerConnecting` die nackte IPv4 (Dev-Log), auch hinter Cloudflare/Tunnel? Steht dort die
      Proxy-Adresse, sperrt ein Eintrag alle dahinter. (2) Eigene IP eintragen: Join wird mit „Your IP address is
      blocked on this server.“ abgewiesen; mit Bypass-Gruppe geht er durch; ein bereits verbundener Spieler bleibt
      verbunden. (3) Liste leeren: Join geht wieder, ohne Neustart. (4) Mitglied mit CONFIGURATION sieht die Liste nur
      lesend und kann sie nicht ändern. (5) erledigt: `BLOCKED_IPS_SETTING_MIN_VERSION` steht auf 0.4.80, Resource
      vor dem Panel ausgerollt.
- [ ] **Livetest `AntiResourceHijack` und der Export-Teil von `AntiResourceStop` (Stand 2026-10-08, Beta, aus).**
      Gebaut und in einer Lua-VM geprüft (`test-export-hijack.mjs`), nie auf einem echten Client gelaufen. Die
      Prüfung hängt an drei Annahmen über Cfx, die nur ein Livetest beantwortet: (1) lässt sich ein Cfx-Export-Event
      per `TriggerEventInternal` mit einer Funktion als Payload auslösen, und ruft **jeder** Handler den Callback
      genau einmal (Zeile im Dev-Log: Zahl der Antworten pro Wails-Export, erwartet überall 1)? (2) Antwortet
      ein JS-Resource-`shared.js` mit eigenem `WailsIsAlive` zusätzlich zum Lua-Handler (Resource mit beiden
      Dateien, erwartet 2 und kein Report)? (3) Sinkt die Zahl auf 0, wenn eine Resource clientseitig gestoppt wird
      (Menü-`StopResource`, danach `GetResourceState` hooken: `vanished` muss nach zwei Proben greifen)? Gegentests
      ohne Report: `restart <resource>` und `ensure` auf dem Server, Resource-Update per txAdmin, Clientloader an,
      Escrow-Resource, `monitor` (Guard-Block). Hijack-Test: ein Skript, das `AddEventHandler('__cfx_export_Wails_
      IsInstalledEventIgnored', ...)` registriert, muss zwei Proben später den Report auslösen. resmon/Bench mit
      eingeschaltetem Schalter auf 200+ Resources messen (rund 15 Proben für Wails' Exports pro Scan plus ein Sechstel
      der Resources). `AntiResourceHijack` aus der Beta-Liste nehmen erst nach diesem Lauf.
- [ ] **Livetest Anti ESP (Beta, vor jedem Kundeneinsatz zwingend).** Gebaut und statisch/in einer Lua-VM
      geprüft, nie auf einem FXServer oder echten Client gelaufen. Auf einer Testbox mit 2+ Clients und einem
      echten ESP-Menü: (1) Schalter an: verschwinden verdeckte/abgewandte Spieler im ESP, und poppen sie beim
      Hereindrehen nicht sichtbar auf (CHECK_EVERY/MARGIN gegen den echten Schwenk prüfen)? (2) Bypass-Gruppe mit
      `AntiESP` oder allDetections: sieht der Spieler alle normal, auch live nach dem Speichern? (3) Spectate
      (txAdmin) zeigt alle? (4) resmon unter dem echten Luraph-Build mit 30+ Spielern im Scope (die 0,3–0,6 ms
      sind unobfuskiert und mit simulierten Spielern gemessen); DevMode-Zeile `anti-esp:` lesen. (5) Läuft
      `NetworkGetPlayerCoords` auf dem Client (Zeile `gate=on`)? (6) Schießen auf Spieler am Bildrand/hinter
      Deckung: Fehlschüsse, Fahrzeuginsassen, Nametag-/Interaktions-Scripts (ox_target, Nametags) unauffällig?
      (7) Native-Exec-Guard meldet beim Setzen keinen Fund (Tamper-/Dev-Log leer). (8) `ANTI_ESP_SETTING_MIN_VERSION`
      auf die echte Versionsnummer setzen, erst Resource ausrollen, dann Panel.
- [ ] **Livetest Escrow-Instrumentierung (vor dem Release zwingend).** Gemessen ist nur das Debug-Verhalten
      (`test/escrow_probe`, ohne Wails). Offen auf einem echten FXServer mit 2–3 echten Escrow-Scripts plus
      Wails (Dev-Build): (1) startet die Resource trotz der zusätzlichen Manifestzeilen
      (`wails_shared_integration '6'`, `wails_shared_escrow '1'`, `client_script`/`server_script` auf
      `shared.lua`)? Wenn nein, Release stoppen. (2) Liest `shared.lua` in der Escrow-Resource den Marker
      (`GetResourceMetadata`), sodass `"=?"`-Frames als `opaque` gelten? (3) Events, Callbacks, Exports und
      Server-Events der Escrow-Scripts funktionieren, Konsole frei von `injected`-/`forged`-Funden unter
      `AntiCodeInjection`, `Dev-Log` ohne `no-managed-caller`/`unverified-callsite`; (4) JS-Server-Handler
      einer Escrow-Resource nach dem 120-s-Kompatibilitätsfenster; (5) der erste Boot startet den FXServer genau
      einmal neu; (6) Panel-Docs-Text zu Escrow („excluded on their own“) erst mit dem Release umschreiben.
- [ ] **FiveM Enhanced (Gen9) unterstützen — Stand 2026-10-05, nur gemessen, nichts gebaut.** Auf einem lokalen
      Enhanced-Testserver (Artifact `FXServer-early-access b161`, Node 26.3.0, LuaGLM 5.4, txAdmin 9 beta)
      gemessen; Wails selbst lief dort **noch nie**. Die Probe-Resources und ein Heartbeat-Entwurf sind wieder
      gelöscht, hier steht, was sie ergeben haben:
      1. **Widerlegt:** `dependencies '/server:14317'` und `node_version '22'` im Wails-Manifest verhindern den
         Start nicht (Probe-Resources starteten, Runtime war `v26.3.0`). `crypto.hkdfSync`/`diffieHellman`/
         `webcrypto`, `worker_threads`, `child_process.execFile` sind unter Node 26 vorhanden.
      2. **Bestätigt:** txAdmin heißt auf Enhanced `txadmin` (`GetResourceState('monitor')` = `missing`), auf Legacy
         `monitor`; die Resource liegt unter `system_resources`. Betroffen sind rund 13 Stellen in `server.lua`,
         `shared.lua`, `shared.js`, `client.lua` (Installer-Hard-Ignore, Guard-Only-Modus, Auto-Neustart,
         `AntiMonitorInjection`, `AntiTxAdminSpoof`, Heal-Witness). Nur aus dem Code gelesen, nicht live: der
         Installer würde `txadmin` wie eine Kundenresource behandeln und dessen Manifest verändern.
         **Der Name ist eine Vertrauensgrenze:** nach Edition trennen (Legacy nur `monitor`, Enhanced nur
         `txadmin`, idealerweise Pfad unter `system_resources` prüfen), nie beide Namen auf Legacy vertrauen. Der
         Client muss den Namen vom Server bekommen; ein neuer Config-Key wäre ein Vier-Stellen-Vertrag.
      3. **Edition erkennen (Server, gemessen auf Enhanced und zwei Legacy-Servern):** `sv_syncTickRate` gesetzt
         (Enhanced Default `60`, Legacy nicht gesetzt) **oder** `GetConvar('version')` enthält `early-access`
         (Enhanced `FXServer-early-access b161 win32`, Legacy `FXServer-master v1.0.0.xxxxx`). Der Versions-Teil
         läuft ab, sobald Enhanced den Early Access verlässt; bei Widerspruch der Signale warnen statt raten. Ein
         Client-seitiges Signal ist **nicht gemessen** (kein Enhanced-Client verfügbar); ein Enhanced-Server nimmt
         ohnehin nur Enhanced-Clients an.
      4. **Idee, nicht gebaut:** Edition als optionales `edition` im Ingress-Heartbeat plus `ServerInfo.edition`
         (additive Migration). `heartbeatSchema` in `handlers.ts` ist `.strict()`: ein älteres Panel lehnt das
         Feld mit `invalid_body` ab, die Resource braucht daher einen Einmal-Rückfall ohne das Feld, und das Panel
         wird zuerst ausgerollt (Regel Nr. 4).
      5. **Nächster Schritt:** Wails als Dev-Build auf den Enhanced-Testserver legen (nur Server-Boot, keine
         Lizenz nötig) und das Log lesen, danach die Namensauflösung bauen, mit Tests für beide Editionen. Weitere
         Abweichungen laut Doku, ungeprüft: kein Asset Escrow, Pure-Mode blockiert Client-Mods,
         `sv_enforceGameBuild` nur `1`, ein Endpoint pro `endpoint_add_*`. Multistream-WebGL-Trick und alle
         Natives sind auf Enhanced unverifiziert.
- [ ] **Admin-Sektion in der Panel-Konfiguration**, die nur für Admins sichtbar ist und dort
      `DevMode` und `AutoUpdate` schaltbar macht. Beide sind heute nicht über die Konfigurationsseite
      erreichbar: DEV ist eine serverseitige Konstante, die für eine Diagnose von Hand im Build
      gesetzt werden muss, und Auto-Update hängt an der Resource statt an der Lizenz. Beim Umsetzen
      beachten: DEV ist server-eigener Zustand, den der Client nur spiegelt (er reist im
      `wails:init`-Envelope mit und ist im Heartbeat MAC-geschützt) — der Schalter gehört also in
      `License.settings`/`RuntimeLicenseSettings` und muss über den normalen Policy-Snapshot laufen,
      nicht über einen eigenen Pfad. Sichtbarkeit an die bestehende Per-Lizenz-Adminstufe binden
      (`isLicenseAdminTier`/`MANAGE_ADMINS`, siehe `license-access.ts`), nicht an `User.isAdmin`.
      Achtung bei DEV: Client-`devLog` spiegelt seit 2026-08-29 zusätzlich in die F8-Konsole jedes
      Spielers — mit echten Spielern auf dem Server ist DEV also sichtbar und sollte im Panel
      entsprechend beschriftet werden.
- [ ] **Performance-Umbau vom 2026-10-01 auf einem echten FXServer verifizieren, bevor er ausgerollt
      wird.** Gemessen ist bisher nur `npm run bench:client` (emulierte Client-Runtime, Idle-Spieler):
      −79 % virtualisierte VM-Instruktionen gegenüber vorher, kein Tamper-Fund auf dem sauberen
      Client. Offen, nur live klärbar:
      1. resmon-Wert des **obfuskierten** Builds (Luraph v14, „Disable Line Information“ an, DevMode
         und Native Watch aus) mit Spielern, die laufen, fahren und schießen — vorher/nachher.
      2. Kein Fehlalarm in einer längeren Session: keine `legacy-caller-local:*`,
         `gameplay-cycle-*`, `legacy-strike-*` oder `allowed-weapon-*`-Findings auf sauberen Clients
         (Panel-Konsole / Heartbeat-Tamper-Feld).
      3. Tamper-Kill: einen AntiCheatTamper-Ban auf einer Testbox **ohne** DevMode auslösen und prüfen,
         dass der Drop wie bisher kommt; dann denselben Fall mit einem Client, der den Drop nicht
         annimmt (oder mit verzögertem Drop), und prüfen, dass nach ~5s `QuitGame` und nach ~7s das
         Einfrieren greift. Mit DevMode an darf nichts davon passieren.
- [x] (Agent, 2026-11-12) `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per
      Build-Schritt zu einem Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt
      aber wartbar). Umgesetzt: `src/client/NN-*.lua` (7 Teile) und `src/server/NN-*.lua` (9 Teile),
      Byte-exakte Scheiben an Top-Level-Statement-Grenzen (rekursiv in überdimensionierte IIFEs/do-Blöcke
      geschnitten). `scripts/assemble-sources.mjs` fügt sie in Präfix-Reihenfolge **ohne Separator**
      wieder zusammen → **byte-identisch** zum bisherigen Chunk (gleiche SHA-256 → gleicher Luraph-Input,
      kein Runtime-/Detection-Change). `build:resource(:dev)` baut zuerst zusammen, `test:security` prüft
      `assemble --check` als ersten Schritt (Drift-Guard), `npm run assemble` schreibt die Chunks neu.
      Lexikalisches Scoping bleibt erhalten, weil konkateniert statt `require`. `src/README.md` erklärt den
      Workflow (Teile editieren, nie die Chunks direkt). `scripts/split-sources.mjs --write` re-splittet
      bei Bedarf. **Nicht nötig/offen:** kein Livetest — die ausgelieferte Datei ist byte-gleich; vor einem
      Release trotzdem einmal `npm run build:resource` lokal, damit die Obfuskation die zusammengebaute
      Datei nimmt (identisch zur bisherigen).
- [x] Vitest-Tests für `Panel/apps/web` (`lib/format.ts`, `lib/map/coordinate-utils.ts`) — erster
      Schritt, läuft automatisch in CI mit.
- [x] Playwright-E2E für `apps/web` (Session, Bans, Config-Save, Redeem gegen echten Stack mit
      Postgres/Redis in CI) — 5 Tests, laufen im CI-Job `Panel e2e (Playwright)`.
- [ ] **Jede Release-Version als `VersionBundle` im Panel registrieren — ab 2026-08-27 Pflicht,
      nicht mehr optional.** Die Selbstheilung bei fehlgeschlagener Auth kann nur greifen, wenn das
      Panel ein neueres signiertes Bundle anzubieten hat. Ist keins registriert, hat das Control
      Plane nichts auszuliefern und der Server bleibt genauso unten wie vorher — die Bremse gegen
      Neustartschleifen greift dann korrekt, aber der Kunde steht trotzdem. Stand 2026-09-20
      (Prod-DB gelesen): Bundles sind bis `0.2.51` registriert und aktiv, `0.2.30`–`0.2.38` stehen
      inaktiv aus einem alten Rollback. Vor jedem Rollout gilt:
      erst Bundle registrieren, dann ausrollen. Davor steht die Release-Candidate-Abnahme
      (`ACCEPTANCE.md`, „Finale Abnahme“). „Rollback“ im Panel ist seit 2026-09-20 ein Roll-forward
      (siehe AGENTS.md): eine schlechte Version wird nie zurückgeschaltet, sondern überholt.
- [x] Evidence-Clips aus dem lokalen Dateisystem der `ingress-api` in externen Objektspeicher
      auslagern (Serverplatte entlasten) — umgesetzt als Google Drive (`EVIDENCE_BACKEND=drive`,
      Owner-Entscheidung 2026-08-26 gegen die hier ursprünglich empfohlene S3-Variante). Upload
      läuft nach der durablen lokalen Grenze und asynchron, `evidenceUrl` bleibt die Panel-URL,
      `evidenceHash` bleibt die Integritätsgrenze. Retention ist an den Ban gekoppelt (kein
      Zeitablauf), verwaiste Captures räumt ein stündlicher Sweep in `maintenance.ts`.

- [x] (Owner: live verifiziert, 2026-09-23) **Auto Clientloader auf einem echten FXServer verifizieren, bevor `AutoClientLoader` jemals
      für eine Kundenlizenz eingeschaltet wird.** Das Feature ist ausschließlich statisch geprüft
      (Fixtures + Quell-Assertions); die folgenden Punkte lassen sich nicht anders klären. Testbasis:
      ein Server mit ESX **oder** QBCore, mindestens einem Escrow-Script und möglichst >100
      Resources. `ClientLoaderBlacklist` dabei leer lassen, sonst testet man die Ausnahme statt den
      Normalfall.
      1. **Grundlauf.** `AutoClientLoader` im Panel an, Server neu starten (der Installer plant den
         Neustart selbst ein), joinen. Erwartung: keine `Awaiting scripts`-Schleife, keine Kicks,
         Konsole zeigt pro Resource `auto clientloader completed <name>`. Gegenprobe im Spiel: ein
         konvertiertes Script (z.B. ein Job-Script) tatsächlich benutzen, nicht nur den Join werten.
      2. **Joinzeit messen.** Zeit vom Verbinden bis zum letzten `completed` in der Serverkonsole.
         Die Zustellung ist streng seriell — hier zeigt sich, ob die Reihenfolge-Garantie bezahlbar
         ist. Über ~60s ist ein Problem und braucht vorausschauendes Ausliefern bei weiterhin
         geordneter Ausführung, nicht die alte Größen-Abkürzung zurück.
      3. **80s-Discovery-Deadline.** Auf dem größten verfügbaren Server mit kaltem Client-Cache
         joinen. Kommt `Auto Clientloader could not initialize this server`, ist
         `autoClientLoaderBroker.timeoutMs` zu knapp für die Startspreizung echter Clients.
      4. **`**`-Glob.** Eine Testresource mit `client_scripts { 'resource/**/client.lua' }` und je
         einer Datei unter `resource/client.lua` und `resource/sub/client.lua`. Prüfen, ob **beide**
         im erzeugten `clientloader{}`-Block stehen. Fehlt die erste, matcht Cfx' `**` null Segmente
         und `expandLuaClientReferences` in `stuff/shared/shared.js` muss das nachziehen — betrifft
         real `ox_lib`, das genau diese Form nutzt.
      5. **Chunk-Größe.** Eine konvertierte Lua-Datei >1 MB erzwingen und prüfen, ob die Zustellung
         durchläuft. `chunkBytes` ist exakt 64 KiB und geht als String-Argument durch ein normales
         (nicht latentes) `TriggerClientEvent`; bricht es ab, ist Cfx' Event-Größenlimit erreicht.
      6. **Restart im Betrieb.** Mit Spielern online `restart <konvertierte-resource>`. Erwartung:
         die Resource lädt für alle neu, niemand wird gekickt. Das war bis 2026-08-26 ein
         Massen-Kick nach 80s.
      7. **Kaputte Datei.** In einer konvertierten Resource absichtlich einen Syntaxfehler
         einbauen. Erwartung: Konsolenzeile `Auto Clientloader syntax error in <datei>`, Rest der
         Resource lädt, **kein** Kick.
      8. **`onResourceStart`-Race.** Eine Resource testen, deren Client-Code beim Laden ein
         `TriggerServerEvent` absetzt (verbreitet). Kommt `Auto Clientloader session changed while
         loading`, überholt der Event-Intent die Success-Meldung und die Promotion in
         `server.lua`s `promoteAutoClientLoaderBootstrap` muss auf den ACK warten.
      9. **Escrow.** Ein `.fxap`-Script, dessen Client-Datei beim Laden auf den Framework-Core
         zugreift. Der Core wird als Shim-Anbieter nicht konvertiert, das sollte also halten — genau
         das ist hier zu bestätigen.

- [x] **FiveM-Test-MCP (`test/MCP/`) — gebaut, Setup in `test/MCP/README.md`.** MCP-Server (stdio,
      Loopback-Bridge, Tail der `CitizenFX_log_*.log`) plus gepaarte FiveM-Resource, damit ein Agent
      den Client selbst starten, joinen, steuern und beobachten kann.
      **Sicherheitsauflage bleibt:** die Resource ist ein Remote-Code-Execution-Kanal in den Client.
      Sie bindet ausschließlich auf `127.0.0.1`, verlangt ein Shared Token, startet nur mit explizit
      gesetztem Dev-Schalter und darf niemals in ein Release-Artefakt gelangen
      (`scripts/test-resource-artifact.mjs` prüft das). Nur auf dem eigenen Testserver; der eigene
      Account steht dort in einer Panel-Bypass-Gruppe (Seite „Bypass“, `allDetections`) — die
      `Wails.Bypass`-ACE gibt es seit 2026-09-01 nicht mehr, sonst schlägt der eigene Anticheat
      korrekt zu. Plan: `docs/superpowers/plans/2026-08-26-fivem-test-mcp.md`.

- [x] (Owner: live verifiziert, 2026-09-23) **Offene Livetests vom 2026-08-27** (alles bisher nur statisch verifiziert, Owner war nicht zu
      Hause). Reihenfolge sinnvoll wie hier:
      1. **Obfuskierter Build joint sauber.** Der Fehlban
         `AntiCheatTamper: wails-private-state-leak:event-callback-shape:onClientResourceStart` kam
         daher, dass Luraph `wrappedCallback` virtualisiert hat und der Upvalue-Audit dann null statt
         drei `callbackA/B/C`-Zellen fand. Fix ist `LPH_NO_VIRTUALIZE` um genau diese Closure.
         Test: Luraph-Build bauen, einladen, joinen. Erwartung: kein Ban, keine
         `event-callback-shape`-Meldung im Panel. **Das ist der wichtigste der vier Punkte** — bis
         dahin ist unbewiesen, dass obfuskierte Builds überhaupt wieder nutzbar sind.
      2. **Unobfuskierter Join, nach dem Revert der Performance-Arbeit.** Zurückgenommen sind der
         Instrumentierungs-Profiler, der verschachtelte Throttle-Key und der Multistream-Speedup;
         die Luraph-Kompatibilität bleibt drin. Erwartung: sauberer Join ohne
         `AntiCheatTamper`. Kommt der Ban weiterhin, ist die Performance-Arbeit als Ursache
         ausgeschlossen und der nächste Verdächtige ist `GetFrameTime` in
         `PROTECTED_DYNAMIC_FUNCTION_NAMES` (aus `c9aad46`) — erwartete Reason dann
         `dynamic-native-slot:GetFrameTime`. In jedem Fall die exakte Reason aus der
         FXServer-Konsole festhalten, der Kick-Text des Spielers zeigt nur den `detectionType`.
      3. **Selbstheilung bei fehlgeschlagener Auth.** Eine ältere Resource-Version gegen das aktuelle
         Panel starten. Erwartung: statt gesperrtem Gate holt sie über die `update_only`-Session das
         signierte Bundle und startet den Server einmal neu. Zweiter Testfall: dieselbe Version
         nochmal scheitern lassen — sie darf **nicht** erneut neu starten, sondern muss mit
         „Already restarted once for version …" unten bleiben. Setzt voraus, dass im Panel überhaupt
         ein neueres `VersionBundle` registriert ist, siehe den Punkt weiter oben.
      4. **Clientloader** — die neunteilige Checkliste weiter oben, unverändert gültig.

- [ ] **Status-Embed im Discord-Bot.** Ein Embed, das den Zustand der einzelnen Komponenten zeigt:
      Website, API, Ban-Server, Drive-Speicher und was sonst noch dazugehört. Gehört zu
      `discord-bot/`; `panel-client.js` ist bereits der read-only Weg zur Wails-API, also dort
      andocken statt einen zweiten Client zu bauen. Offen und vor der Umsetzung zu klären: pro
      Komponente die konkrete Quelle (eigener Health-Endpunkt vs. bestehende Panel-Route), ob das
      Embed on demand per Slash-Command kommt oder eine feste Nachricht ist, die sich selbst
      aktualisiert, und in welchem Intervall. Beim Drive-Speicher zusätzlich: `EVIDENCE_BACKEND=drive`
      hat ein echtes Kontingent, der belegte Anteil und der Pending-Backlog
      (`EVIDENCE_PENDING_MAX_BYTES`) sind die interessanten Werte. Keine Secrets, keine internen
      Hostnamen und keine Speicherorte ins Embed — dieselbe Grenze wie bei den Ban-Embeds.

- [ ] **Server-Export für erlaubte Waffen eines Spielers (Notiz des Owners).** Eine Server-Resource
      soll Wails sagen können, welche Waffen einem Spieler legitim gehören — Quelle ist der
      Datenbank-/Inventarstand des Frameworks, gegen den Wails den tatsächlichen Zustand abgleicht.
      Passt zu den bestehenden Server-only-Exports in `server.lua` (`BanPlayer`, `GrantPlayerAction`,
      `IsPlayerBanned`, `GetTrustedPlayerState`); `GrantPlayerAction` ist auch das Vorbild für die
      Absicherung: ACE-geschützt (`add_ace resource.<name> …`), niemals per Client-Request
      anforderbar, ziel- und Connection-Epoch-gebunden. Vor der Umsetzung zu klären: ob die
      vollständige Waffenliste eines Peds serverseitig über OneSync überhaupt lesbar ist —
      `readTrustedPlayerState()` liest heute nur die *aktuell gezogene* Waffe plus Munition; ohne
      vertrauenswürdige Gesamtliste gäbe es nichts zu vergleichen. Ausserdem: Lebensdauer des
      Inventarstands (Push bei jeder Änderung vs. Abfrage bei Bedarf) und was bei fehlender
      Deklaration passiert — Default muss fail-open sein, sonst bannt der erste Server ohne
      Integration seine eigenen Spieler.

- [ ] **NUI-Fokus ohne verantwortliche Resource (Notiz des Owners).** Ist NUI-Fokus aktiv, aber
      keine instrumentierte Resource hat ihn gesetzt, spricht das für ein Menü, das nicht zum Server
      gehört. Der Installer liefert dafür die Grundlage: `shared.lua` wrappt Natives in jeder
      instrumentierten Resource und meldet sie über `ObserveInstalledAction`, was ein 3000ms-Fenster
      öffnet. `SetNuiFocus` steht aktuell **nicht** in `Trusted.installedActionNativeCategories`
      (`client.lua:7595`) — der Native müsste also erst in die `ui`-Kategorie aufgenommen und im
      Installer gewrappt werden. Grösstes Risiko und vor jedem Scharfschalten zu klären: Resources
      auf `IgnoredScripts`/`wails_ignore`, verschlüsselte `.fxap`-Resources und alles, was der
      Installer nicht anfassen konnte, setzen Fokus ohne Meldung — jede davon wäre sonst ein
      Fehlban. Braucht also nachweisbare Abdeckung und einen fail-open-Default, bis sie belegt ist.

      Beide Punkte sind Detection-Logik im Sinne von Regel Nr. 2 (siehe AGENTS.md): ein Agent setzt
      sie erst nach der ausdrücklichen Doppelbestätigung des Owners um, und neue Detections bleiben
      bis zum kontrollierten Test deaktiviert.

- [x] (Owner: live verifiziert, 2026-09-23) **Waffen-Lane auf dem ESX-Testserver live verifizieren (Stand 2026-09-21).** Die Ursache der
      Loadout-Fehlbans ist gefunden und behoben (Client-Drossel, AGENTS.md „Ursache der
      Loadout-Fehlbans“), aber nur statisch und in fengari getestet. Nach dem Release auf dem
      Testserver (DevMode an, damit `weapon attributed to client observation from …` und die
      `weapon handover observation refused: …`-Zeilen im Dev-Log stehen; die Panel-Logs speichern
      diese Kategorien nicht) prüfen: (1) Charakter mit **mindestens zwei** Waffen im Loadout laden,
      jede Waffe muss eine Attribution von `es_extended` bekommen und niemand darf gebannt werden;
      auch mit einem künstlich langsamen Client. (2) Kaufen im `esx_weaponshop` und Polizei-Armory.
      (3) Gegentest: eine per Menü gespawnte Waffe muss nach zehn Sekunden gebannt werden, sobald ein
      Geber beobachtet wurde. (4) Held-Weapon-Abgleich: ein Client, dessen `GetSelectedPedWeapon`
      etwas anderes meldet, als OneSync sieht, muss nach ca. neun Sekunden gebannt werden, ein
      ehrlicher darf nie beurteilt werden. Erst wenn (1)–(4) stimmen, gilt die Lane als belegt.
      Bekannt: der Rig läuft nur mit Bypass-Gruppe für den eigenen Account, sonst bannt er sich selbst.

      **(5) Zusätzlich seit Entfernung der Liveness-Gate (Stand 2026-09-22, AGENTS.md „Waffen-
      Arbitration“): auf einem FRISCH GESTARTETEN Server, auf dem noch KEIN Geber beobachtet wurde,
      muss (a) eine per Menü gespawnte Waffe trotzdem nach zehn Sekunden gebannt werden (das war der
      ursprüngliche Report, der zur Entfernung geführt hat), UND (b) das erste `es_extended`-Loadout
      nach dem Neustart darf NICHT gebannt werden, bevor dessen eigene Attribution durchgelaufen ist
      — das ist jetzt der kritischste Einzeltest, weil ohne Gate nichts mehr abfängt, falls die
      Attribution langsamer ist als die 10s-Gnadenfrist.

- [ ] **Release-Blocker vor dem Verkauf (Review vom 2026-09-20).** Reihenfolge: Abnahmeprotokoll in
      `ACCEPTANCE.md` → `VersionBundle` registrieren → ausrollen. Offen sind die Punkte, die nur der Owner
      lösen kann:
      1. **Datenschutzerklärung, Impressum, AVV-Vorlage.** Im Panel gibt es weder Datenschutz- noch
         Impressumstext, und die ToS haben keinen Abschnitt zur Datenverarbeitung. Faktenbasis und die
         offenen Entscheidungen: `docs/datenschutz-bestandsaufnahme.md`. Kein Agent formuliert
         Rechtstexte ohne Betreiberdaten und anwaltliche Prüfung.
      2. **Ingress-Verfügbarkeit.** Fällt der Ingress länger als 2 Minuten aus, droppt jeder
         Kundenserver alle Spieler (`lockProtectionGate`, bewusst fail-closed). Dafür braucht es
         Uptime-Alerting (siehe Status-Embed unten) und Deploys, die ihn kürzer als 2 Minuten
         wegnehmen: `dist/Panel/deploy-remote.sh` ersetzt `ingress-api` per `--force-recreate`, die
         tatsächliche Ausfallzeit ist nicht gemessen. Der Hinweis für Kunden steht in der
         Troubleshooting-Tabelle der Docs.
      3. **Backups.** Im Repo sichtbar ist nur der `pg_dump` pro Deploy (`/srv/wails-panel/backups`).
         Offen: regelmäßiges Backup unabhängig von Deploys, eine Kopie außerhalb des Servers,
         Evidence-Sicherung (Drive-Kontingent) und einmal eine **Restore-Probe** — ein nie
         wiederhergestelltes Backup ist keins.
      4. **Heleket-Testkauf** Ende zu Ende (Webhook → Lizenz → Ablauf) mit echten API-Keys und
         öffentlicher Callback-URL. Zahlung und Auszahlung führt der Owner selbst aus.
      5. `DISCORD_BOT_TOKEN`, Bot-Rechte und Support-Prozess prüfen.
      6. **Globale Discord-Webhooks in Prod — erledigt am 2026-09-21.** Alle neun
         `DISCORD_WEBHOOK_*` stehen in `.env.production` und sind im `server`-Container mit gültigem
         Format angekommen (vorher fehlten sie komplett, auch in allen Env-Sicherungen seit dem
         13.08.). Offen ist nur ein echtes Test-Event pro Kanal; jedes Event sendet `@everyone`. Eine
         Änderung an der Env greift nur per Container-Recreate, nicht per `restart`.

- [x] (Owner: live verifiziert, 2026-09-23) **NoClip-/Tamper-Checks auf einem echten FXServer verifizieren (Stand 2026-09-22).**
      Siehe AGENTS.md, „Vier neue NoClip-/Tamper-Checks" — alles nur statisch/fengari getestet, nie
      auf einem FXServer. Der V16-Wall-Probe-Check ist entfernt (unverifizierte Native-Annahme,
      nie ausgeliefert). Vor jedem Kundeneinsatz nötig, in dieser Reihenfolge:
      1. **Server-Drift-Akkumulator.** Mit einem künstlich gedrosselten Client (4-6 m/s) durch
         Geometrie clippen — muss jetzt greifen, wo die alten Einzelsample-Schwellen (8/12 m/s)
         durchgelassen hätten. Gegenprobe: normales Gehen/Joggen darf nie 15m Drift akkumulieren.
      2. **Vehicle-NoClip.** Ein Fahrzeug mit deaktivierter Kollision durch Geometrie fahren (Fahrer,
         nicht Beifahrer) — Ban erwarten. Gegenprobe: normales Fahren, Ein-/Aussteigen, ein Server-
         Script, das kurzzeitig Fahrzeugkollision abschaltet (z.B. für eine Colshape-Transition).
      3. **Telemetrie-Divergenz.** Für jede der drei Kinds einen Gegentest fahren: (a) ein Client, der
         `live_state.speed` künstlich niedrig meldet während er tatsächlich schnell fährt/läuft, (b)
         ein Client, dessen gemeldete Position stabil bleibt, während der Server ihn klar an anderer
         Stelle sieht, (c) ein Client, der volle Gesundheit meldet, während der Server kritischen
         Schaden sieht. Bei allen dreien: kein Ban vor ~8s anhaltendem Widerspruch, kein Ban bei
         normalem Ping-/Replikationsjitter, kein Ban während eines offenen `movement`/`protection`-
         Grants.
      Alle liegen auf `worktree-noclip-detections` (Basis `main`@`023cb6b`) und sind noch nicht
      nach `main` gemerged.

- [x] (Owner: live verifiziert, 2026-09-23) **Net-Event- und Server-Lanes vom 2026-09-23 auf einem echten FXServer verifizieren.**
      Siehe AGENTS.md, „Fremd-Entity-Net-Events" und „Server-Lanes über replizierten Zustand". Alle
      Schalter sind aus; nur statisch/fengari getestet. Vor jedem Einschalten beim Kunden:
      1. **`AntiTelemetrySpoof` zuerst messen:** DevMode an, stillstehen, Kamera drehen, die
         `camera anti-spoof sample`-Zeilen im Player-Devlog lesen. Stimmen Heading/Pitch beider Seiten
         überein (weltabsolut, gleiche Achsen)? Wenn nicht: Umrechnung anpassen, bevor jemand den
         Schalter einschaltet.
      2. **`fireEvent`-Form:** Molotov auf einen zweiten Spieler werfen und `data` loggen. Kommt es als
         `{ { {isEntity, entityGlobalId, ...} } }` an (erwartet nach `MSGPACK_DEFINE(fires)`)?
      3. **`givePedScriptedTaskEvent`:** `TaskCombatPed` auf einen NPC, den ein anderer Spieler besitzt;
         welche `taskId` kommt an (erwartet 343/352)? Gegenprobe: ein Heist-/Gang-Script mit migrierten
         NPCs — wie viele verschiedene NPCs beauftragt es in 10 s?
      4. **Synced Scenes:** Stimmt `sceneId // 64 + 1 == Besitzer`? Zwei Spieler, je eine Szene, Stop loggen.
      5. **Replizierte Flags:** `SetPlayerInvincible`, `SetSuperJumpThisFrame`,
         `SetPlayerWeaponDamageModifier(10.0)` am Client setzen und die Server-Reads loggen;
         Spawnschutz des Frameworks gegenprüfen (läuft er über die Wails-Integration?).
      6. **Freecam:** Script-Kamera 200 m weg — `IsPlayerInFreeCamMode`/`GetPlayerFocusPos` loggen;
         Character-Creator, Immobilien-Vorschau, txAdmin-Spectate gegenprüfen.
      7. **Long-Range/Remote-Explosion/Fahrzeug-Godmode:** je ein echter Gegentest und eine
         Gegenprobe (Scharfschütze auf ein Auto bei 400 m, gepanzertes Fahrzeug unter Beschuss).

- [ ] **`AntiSkipStateSpoof` live verifizieren (Stand 2026-09-24).** Nur statisch/fengari getestet,
      Schalter aus. (1) Gegentest: Menü spooft `IsCutscenePlaying` auf `true`, Spieler schießt drei Mal
      auf einen Ped -> Ban. (2) Gegenprobe: echte Cutscene (`StartCutscene`) und `StartPlayerSwitch`
      mit Waffe in der Hand, Schießen versuchen -> kein Treffer, kein Ban. (3) Multichar-/Intro-Scripts
      des Test-Frameworks durchlaufen, Dev-Log auf `while reporting a cutscene`-Zeilen prüfen.
      (4) Spectator: txAdmin-Spectate mit Waffe, schießen versuchen — kommt ein Treffer an? Staff
      gehört ohnehin in eine Bypass-Gruppe.
- [ ] **`AntiVehicleStateSpoof`/`AntiDeathStateSpoof` live verifizieren (Stand 2026-09-24).** Nur
      statisch/fengari getestet, Schalter aus. Fahrzeug: (1) Gegentest `IsPedInAnyVehicle` auf `true`
      spoofen und zu Fuß laufen -> Ban nach ~5 s. (2) Gegenproben: Autohaus-Vorschau
      (`esx_vehicleshop`), Probefahrt, Ein-/Aussteigen im Dauerlauf, Script-Warp in ein Fahrzeug,
      Zug/Tram, Fahrzeug, das unter dem Spieler gelöscht wird. Tod: (3) Gegentest
      `IsPedDeadOrDying` auf `true` spoofen -> Ban nach ~5 s. (4) Gegenproben: normaler Tod und
      Respawn, `esx_ambulancejob`/QB-Laststand/Downed-Scripts, Revive durch einen Sanitäter.
- [ ] **`AntiSwimStateSpoof`/`AntiModelStateSpoof`/`AntiAttachStateSpoof` live verifizieren (Stand
      2026-09-24).** Nur statisch/fengari, Schalter aus. Zuerst messen (DevMode, alle drei aus):
      liefern serverseitig `IsPedSwimming` und `GetEntityAttachedTo` für einen Spieler-Ped überhaupt
      die erwarteten Werte (schwimmen, tauchen; von einem zweiten Spieler getragen/eskortiert)? Dann
      je Gegentest (Native auf den falschen Wert spoofen -> Ban nach ~5 s) und Gegenproben:
      Schwimmen: Tauchen, Jetski, Aus-dem-Wasser-Klettern. Modell: Character-Creator, Kleidungsladen,
      Ped-Menü für Admins. Angehängt: Carry/Huckepack, Handschellen/Eskortieren, Kofferraum,
      Sitz-Scripts, Tow-Truck.
- [ ] **Parity-Lane entfernt: Livetest (Stand 2026-10-22).** Nur statisch getestet. (1) Testbox mit dem neuen
      Bundle: normal joinen, `AntiNativeSpoof` an und 3 Minuten spielen: kein Kick „Client protection lane
      missing“. (2) `profiler record 5000` im DevMode: Wails-Ticks ohne Kind sollten von etwa 5000 auf fast 0
      fallen (vorher 4999 in 5000 Frames). (3) Update-Pfad: ein Server mit der alten Resource zieht per
      Self-Update das neue Bundle, startet einmal neu, danach läuft alles. (4) Erst dann Release; das Panel
      bleibt unverändert, der Schlüssel `AntiNativeSpoof` wird erst nach der Flotte entfernt.
- [ ] **Komponenten-Scan in Scheiben und `internalCheat`-Leerlauf: Livetest (Stand 2026-10-22).** Nur
      statisch/Lua-VM getestet. (1) Testbox, Luraph-Build, DevMode, `AntiWeaponComponentModifier` an:
      `profiler record` zeigt `legacy:weaponComponents` fünfmal pro 10 s mit je etwa 0,3 ms statt einmal mit
      1,7 ms; Mod-Waffenkomponente (Damage-Modifier über 1,1) wird weiter innerhalb von ~10 s gemeldet.
      (2) `AntiInternalCheatV1/V3/V4` an: Fokusfenster öffnen sich wie vorher (Native-Zahlen im DevMode-Log
      unverändert bis auf `GetFinalRenderedCamRot`), `sample:internalCheat` im Profil kleiner als die 248 µs
      der Aufnahme vom 2026-10-22. (3) Gesamtprofil neu aufnehmen und mit 18,2 ms/s (Wails) vergleichen.
- [ ] **Native-Referenzen einmal auflösen: Livetest (Stand 2026-10-22).** Nur Lua-VM, Bench-Trace und Quelltexttest.
      (1) Luraph-Build, DevMode: `internalCheat`, `freeCam`, Outfit-Lauf und `noClipV1V15` lösen ihre Reads über Referenzen
      auf; ein fehlender Name würde still den Fallback liefern, also im Dev-Log prüfen, dass `AntiInternalCheatV1/V3/V4`,
      `AntiFreeCam`, `AntiChangeOutfit` und `NoClip` weiter greifen: Tab-out schließt das Fokusfenster, Freecam-Gegentest meldet,
      Outfit-Wechsel ohne Script wird zurückgesetzt. (2) Aufnahme vergleichen: `sample:internalCheat` und `sample:freeCam`
      je Sample gegen 248 µs bzw. 303 µs vom 2026-10-22.
- [ ] **B1 bis B3 (langsamere Takte) live verifizieren (Stand 2026-10-22).** `internalCheat`-Leerlauf 250 ms,
      `freeCam` 400–600 ms, Outfit jeder zweite Zyklus. Nur Lua-VM und Bench getestet. Auf der Testbox mit allen
      Detections an und je einem Fehlbau-Gegentest: (1) `AntiInternalCheatV1/V3/V4`: Tab-out schließt das Fokusfenster
      weiter, ein Schuss unmittelbar vor dem Öffnen des Fensters führt zu keinem V1-Strike (mehrfach schnell tippen und
      schießen, 10 Minuten), ein erfundener Klick ohne Schuss wird weiter gezählt. (2) `AntiFreeCam`: WASD-Freecam wird
      gemeldet (jetzt nach etwa 1,2–1,8 s), Kamera-Orbit mit der Maus, Rückwärtslaufen gegen eine Wand und Zielen führen
      zu keinem Treffer. (3) `AntiChangeOutfit`: Helm auf- und absetzen, Motorrad/Auto ein- und aussteigen (auch kurz),
      Kleidungsladen, Skin-Menü: kein Rücksetzer; ein Menü-Outfit-Wechsel ohne Skript wird weiter zurückgesetzt.
      (4) `profiler record`: `sample:internalCheat` etwa 4 statt 10 Samples pro Sekunde, `sample:freeCam` etwa 2 statt 4.
- [ ] **`shared.lua` ohne `VM(NONE)` am Luraph-Build prüfen (Stand 2026-10-22, Owner-Regel „VM(NONE) nur für Rechnen und
      Vergleichen“).** Alle 57 Durchreich-Funktionen laufen jetzt `PRESET(FAST)`. Nur im Lua-Test und im Bench geprüft, nie
      virtualisiert. Mit einem Luraph-Build auf der Testbox mit mehreren Resources (ESX/QBCore, ox_lib): (1) Join und
      Charakterauswahl laufen durch, Events zwischen Resources (Client→Server, lokal, Callbacks) kommen an; (2) keine
      `AntiCodeInjection`-/`AntiThreadInjection`-Funde für ehrlichen Code (die Frame-Suche zählt Luraphs Interpreter-Frames
      mit); (3) Native-Hooks (Teleport, Modell, Heilung, Waffen) setzen weiter ihre Witnesses; (4) `profiler record` auf
      einem Client mit 50+ Resources: `shared.lua`-Zeit je Resource vorher (ca. 0,18 ms/s) und nachher vergleichen, der
      Event-Verkehr bestimmt den Aufpreis (Server-Bench: Schicht etwa doppelt so teuer, +1 ms/s je 40 Resources).
- [ ] **Heiße Client-/Server-Funktionen auf `PRESET(FAST)` am Luraph-Build prüfen (Stand 2026-10-22, Owner-Auftrag „so viel
      wie es geht“).** 59 Server- und 44 Client-Funktionen von voll virtualisiert auf FAST (Instruktions-Proxy: Server etwa
      −33 %, Client −12 %). Nur im Lua-Test und im Bench geprüft. Auf der Testbox mit Luraph-Build: (1) Join, Heartbeat und
      Admission wie vorher, keine `closure-upvalue`-/`native-exec`-Tamper-Funde auf einem sauberen Client; (2) Server-Konsole
      ohne neue Warnungen, alle Lanes (Telekinese, Blink, Hijack, Live-State) feuern bei einem absichtlichen Gegentest weiter;
      (3) `profiler record` Client vorher/nachher und `resmon` am Server vorher/nachher. Rückweg: das Attribut an der
      betroffenen Kopfzeile entfernen.
- [ ] **Takt-Runde 2026-10-22: Livetest (Owner-Freigabe S1, D2, D4, D5, D9, D10, D11, V1, V2; nur Lua-VM, Bench und
      Quelltexttests).** Alles Takte, deren gekoppelte Werte mitgewandert sind (Liste in AGENTS.md „Takt-Runde 2026-10-22“).
      Auf der Testbox mit Luraph-Build: (1) ein ehrlicher Spieler ohne Menü löst nichts aus, auch nicht beim Schießen, Heilen,
      Munition Aufnehmen, Fahren mit Düsenflugzeug/Boost, Outfit-/Helmwechsel und im Character-Creator; (2) ein Freecam- und ein
      Noclip-Menü werden weiter gemeldet (jetzt bis zu ~1 s später je Probe, `freeCam` nach ~2,4–3,6 s); (3) die Wegwerf-Lanes
      Telekinese (Drag/Launch) und Blink mit einem echten Menü; (4) `AntiTaskSpam`, Ped-Clipping und die Attach-Lane auf dem Server
      mit 500-ms-Spielerschleife; (5) Watchdog-Fenster 10 s: kein „watchdog became invalid“-Kick bei einem Client mit kurzem
      Hänger (Ladebildschirm 10–20 s); (6) `profiler record` Client vorher/nachher (erwartet etwa −17 % Wails-Zeit, Server −27 %).
      Rückweg je Punkt: die Zahlen stehen im Commit-Body und in AGENTS.md. Zusätzlich für die Zwei-Sekunden-Runde: (7) eine Waffe, die
      ein Menü vergibt, wird nach etwa 4–9 s erkannt (zwei Sichtungen im Abstand von 4 s plus Server-Gnadenfrist); (8) ein schneller Flug
      oder eine Autofahrt mit Ladehänger löst keinen Teleport-Fund aus; (9) die Invisible-/AFK-/Night-Vision-Prüfungen laufen etwa alle 10 s.
- [ ] **Slot-Raster und `legacyMain` in sechs Scheiben: Livetest (Stand 2026-10-25; Owner-Freigabe nach Regel Nr. 2; nur Lua-VM,
      Bench und Quelltexttests, nie auf FXServer oder Luraph-Build).** Auf der Testbox mit Luraph-Build: (1) `profiler record` Client
      vorher/nachher: die 2-s-Spitze von `wails-body:legacyMain` ist weg und die Scheiben (`legacy:setup` bis `legacy:voice`)
      liegen verteilt, nicht im selben Frame mit `noClipV1V15`/`noClipLegacy` (DevMode-Scopes an); (2) ein ehrlicher Spieler ohne Menü
      löst nichts aus, auch nicht beim Fahrzeugwechsel, Schießen, Heilen, Outfit-Wechsel, Laden/Charakterwechsel; (3) ein
      Freecam-/Noclip-/Waffen-/Fahrzeug-Menü wird weiter gemeldet; (4) im DevMode taucht kein dauerndes Abbrechen des Zyklusrests auf
      (`sliceReady` liefert nur bei Ped-/Tod-/Übergangswechsel `false`); (5) der Gameplay-Puls rückt weiter vor (kein
      „gameplay pulse“-Kick beim Join); (6) Resmon/Profil nach einem Ladebildschirm-Hänger: die Worker verteilen sich wieder auf ihre
      Slots, kein Burst; (7) `AntiPickupSpawn` (Warm-up über 3 Zyklen, Stall-Deckel): nach Respawn/Policy-Wechsel kein einzelner
      `legacy:pickups`-Block über ~10 ms mehr (Dev-Build) bzw. über 1 ms (Luraph), und nach einem Reset sind die Pickups binnen ~6 s
      unterdrückt (einem Menü Pickups spawnen und einsammeln lassen); (8) das Raster läuft auf 1 s (zehn Slots à 100 ms, Jitter ±25 ms)
      und alle an den Takt gekoppelten Werte von `legacyMain`, `noClipV1V15` und `noClipLegacy` stehen wieder auf dem Stand vor dem 22.10.
      (Liste in AGENTS.md „Auf den 1-s-Stand zurückgestellte gekoppelte Werte“): ein ehrlicher Spieler (Fahrzeug, Fallen, Respawn,
      Charaktererstellung, Outfit-/Helmwechsel, Schießen, Waffen aufnehmen) löst weder NoClip noch Heading/Boden noch die 3-in-6000-
      Prüfungen aus, und die Mehrkosten (Bench +26 % virtualisierte Instruktionen) zeigen sich im Profil/resmon in der erwarteten
      Größenordnung. Rückweg: in `legacyMain` die Scheiben wieder zu einem Körper zusammenfügen und die drei Waits auf den alten
      `math.random`-Takt stellen (Commit-Body und AGENTS.md „Slot-Raster“).
- [ ] **Messprotokoll für das, was in Wails' Lua-Profil nicht vorkommt (Stand 2026-10-22).** (1) `shared.lua` je Resource:
      Testserver mit 50–100 Lua-Resources starten, `profiler record 5000` im DevMode, die `tick (<Resource>)`-Zeilen nach
      `thread @Wails/stuff/shared/shared.lua` durchsehen: Zeit je Resource und Sekunde, Spitzen alle 5 s. (2) Ladezeit: Zeit vom
      Connect bis zur Zulassung mit 0, 50 und 150 instrumentierten Resources, gleiche Maschine. (3) Speicher: `resmon` Memory
      der Client-Resources vor und nach der Instrumentierung. (4) NUI-Prozess: Task-Manager-CPU und GPU des
      `FiveM_*Browser`-Prozesses mit `EVIDENCE_PREROLL_ENABLED` an und aus, jeweils 5 Minuten im Leerlauf. (5) `bench:client`
      und `bench:server` mit derselben Revision danach wiederholen, damit der Proxy zu den echten Zahlen kalibriert wird.
      **Baseline am 2026-11-12 (Agent, Stand 113c471, Node 22):** `bench:client` unobf. ~0,096 ms/Frame bei 60 fps,
      TOTAL self ~5765 µs/s; größter Frame der Heartbeat-Config-Fingerprint (`client.lua:7106`, ~47,5k Instr.), danach
      ein wiederkehrendes Thread-Paar (`client.lua:4308` ~17,7k + `client.lua:3087` ~9,4k) und `legacyMain` ~26k; alle
      Top-Funktionen tragen bereits `PRESET(FAST)`. `bench:server` 32 Spieler steady-state `virt=2187 jit=254750
      novirt=67839 host=26329` (gewichtet ~2,16 Mio Instr./s), Lauf sauber (`incidents=0, gate=true, admitted=32`).
      Beide Baselines liegen am dokumentierten verlustfreien Boden; die Live-Punkte (1)–(4) bleiben offen.

- [ ] **Macho-Menü-Lanes live verifizieren (Stand 2026-09-27).** `AntiRemoteSpawn`, `AntiRemoteKill`,
      `AntiMonitorInjection`, `AntiCodeInjection` und die Creator-Arbitrierung von
      `AntiSpawnIsolatedVehicles` sind nur fengari-/statisch geprüft, alle vier Schalter aus.
      (1) DevMode an, auf zwei Clients gegenseitig schießen: die `hit player ... weapon= damage=
      override= parent=`-Zeilen im Dev-Log lesen. Klären: trägt ein normaler Pistolentreffer
      `weaponDamage` 0 oder den echten Schaden, und kommt ein `ShootSingleBulletBetweenCoords` mit
      999999 als ≥ 1000 an (17-Bit-Feld)? `parent` muss bei normalen Treffern der eigene Ped sein.
      (2) Kamera: Schütze steht still, schaut nach Osten, trifft ein Ziel im Osten -> kein Strike;
      Ziel im Westen per Magic-Bullet -> Strike. Danach PvP mit schnellen 180°-Drehungen: kein Strike.
      (3) `AntiRemoteSpawn`: Garagen-Script, das teleportiert und im selben Frame spawnt, neben einem
      zweiten Spieler -> Cancel ja, Strike nein. Zug-Script, Boosting-/Job-Script mit Fahrzeug+Wachen
      in der Ferne neben einem Spieler -> höchstens ein Strike. (4) Opfer-Fix: Spieler A spawnt ein
      Fahrzeug ohne Script direkt bei B -> B wird nicht gebannt, Dev-Log „created by player A“.
      (5) `AntiMonitorInjection`: txAdmin-Vehicle-Spawn, Heal, Noclip, Wild Attack -> kein Report.
      (6) `AntiCodeInjection`: 10 Minuten auf einem ESX/QB-Server mit ox_lib, ox_inventory, Garagen,
      Jobs, Clientloader an und aus -> kein Report. Jeder Treffer: Resource und Native notieren,
      Chunk-Name des Aufrufers prüfen. (7) Gegentest mit einem Macho-Menü: Kill Player, Vehicle Rain,
      Spawn Ped on Player, Ram Player, Explode Player.

- [ ] **Macho-Lanes Runde 2 live verifizieren (Stand 2026-09-27).** `AntiTxAdminSpoof`,
      `AntiFrozenNoClip`, `AntiStateBagCrash` und die Event-Meldung von `AntiCodeInjection`, alle aus.
      (1) txAdmin: Admin schaltet Noclip, Godmode, Heal, TP to Waypoint, Vehicle Fix über das Menü ->
      kein Report; ein Script, das `TriggerEvent('txcl:setPlayerMode', 'noclip', true)` lokal auslöst ->
      Report. Prüfen, ob die F8-Konsole dabei Warnungen zeigt. (2) Frozen-Noclip: Spawn, Charakterwahl
      (ESX-Multicharacter), Aufzug-/Sitz-/Liege-Scripts, Autohaus, Handschellen/Escort -> kein Report;
      Menü-Noclip mit Speed 1–2 -> Report. (3) State Bags: in DevMode prüfen, welchen Wert
      `GetInvokingResource()` im Server-Handler bei einem Client-Write und bei einem
      `Player(src).state:set` aus einer Server-Resource liefert. Danach ox_lib-Progressbar mit Props,
      rpemotes-Emote mit Partikeln -> kein Ban; `lib:progressProps` mit 600 Props -> Ban, Wert weg.
      (4) Server-Events: 10 Minuten normal spielen mit ESX/QB -> keine `triggered server event`-Reports.

- [ ] **Macho-Lanes Runde 3 live verifizieren (Stand 2026-09-27).** Alle Schalter aus.
      (1) `AntiRemoteVehicleControl`: Resmon mit an/aus auf einem vollen Server (Scan jede Sekunde über
      alle Fahrzeuge); NPC-Taxi-/Abschlepp-/Autopilot-Scripts, Cargobob, Anhänger -> nichts gelöscht;
      Menü „Ram Player“ -> Auto weg, 2. Mal Ban. (2) `AntiRemoteDetonation`: Sticky werfen, 200 m
      weglaufen, zünden -> kein Report; Sticky an ein fahrendes Auto -> dokumentierte Grenze, prüfen wie
      oft das im Alltag passiert; Heist-Scripts mit `AddExplosion` -> kein Report. (3)
      `AntiFrameworkSpawnAbuse`: ESX- und QB-Garagen, Job-Fahrzeuge in der Ferne -> kein Ban; Menü
      „Spawn On Players (Server)“ auf nicht instrumentiertem Framework -> Ban. (4) entfällt, `AntiNoClipDescent`
      wurde am 2026-10-02 entfernt. (5) Mit `AntiCodeInjection` an: ESX/QB-Loadout bekommt weiterhin Freigaben.
- [ ] **Macho-Lanes Runde 4 live verifizieren (Stand 2026-09-27).** Alle Schalter aus.
      (1) `AntiBlinkTeleport`: Resmon mit an/aus (250-ms-Takt); Haus/Shell rein und sofort wieder raus
      mit einem nicht instrumentierten (escrowed) Housing-Script -> wie oft ein Strike entsteht;
      Menü „Kick from Vehicle“/„Launch Player“ zweimal -> Ban. Vorher prüfen, ob OneSync die
      100-ms-Zwischenposition überhaupt repliziert. (2) `AntiWeaponSpoof`: Holster-/Inventar-Scripts
      (ox_inventory, qb-weapons), Waffe ziehen/wegstecken, Fallschirm -> kein Ban; Menü „Spoof Weapon“
      -> Ban. (3) `AntiAttachToPlayer`: Carry/Piggyback, Kiste/Hütchen von einem anderen aufheben,
      Handschellen-/Headbag-Props, rpemotes-Shared-Emotes -> kein Ban; Menü „Cage Player“/„Attach
      Object“ -> Ban. Prüfen, ob die Ownership eines angehängten Props sofort zum Opfer migriert (dann
      verpasst die Lane alles, Fehlbans entstehen dadurch nicht). (4) `AntiReplicatedInvisible`: ob
      `IsEntityVisible` serverseitig ein clientseitiges `SetEntityVisible(ped, false)` überhaupt sieht;
      Multichar, Spawn-Selector, Cutscenes, Kleidungsläden -> kein Ban. (5) `AntiReplicatedFastRun`:
      Drogen-Sprint-Scripts, auf Pickup-Ladefläche/Zugdach laufen, Hang runterrennen -> kein Ban;
      Menü Fast Run (Move-Rate 2.0) -> Ban. (6) Mit `AntiCodeInjection`/`AntiMonitorInjection` an:
      Framework-Teleports, Revive, Charakter-Creator, txAdmin-Suggestions -> kein Report; Menü
      „Revive“ über `monitor` -> Ban.
- [ ] **Macho-Lanes Runde 5 live verifizieren (Stand 2026-09-27).** (1) `AntiEventBlock`: ob der
      Canary-Handler auf dem echten Client synchron ankommt und keine Resource über den fremden
      `CEvent…`-Namen stolpert; Menü mit `MachoBlockEvent('gameEventTriggered')` -> Report? Wenn nicht,
      blockt Macho engine-seitig und der Canary ist wirkungslos. (2) Fast-Run-Unterband: Drogen-Scripts
      (instrumentiert und escrowt), vMenu „Fast Run“ -> Bypass-Gruppe nötig; Menü-Sprint 1.49 -> Ban.
      (3) Metro-/Zug-Scripts mit Spielern an Stationen -> werden Züge gecancelt? (4) DevMode an, Menü
      „Kick from Vehicle Method 1“ mehrfach -> tauchen `enter-vehicle task`-/`lost the driver seat`-
      Zeilen im Dev-Log auf, und mit welchen Task-Typen? Erst danach über ein Urteil entscheiden.
- [ ] **Herkunftsprüfung und monitor-Guard live verifizieren (Stand 2026-09-27).** Vor dem Einschalten
      von `AntiCodeInjection`/`AntiThreadInjection` bei Kunden: (1) Frischer Join auf ESX und QBCore mit
      ox_lib, Auto Clientloader an und aus: kein einziger Report (sonst Fehlban-Quelle mit Datei/Zeile
      aus dem Dev-Log bestimmen). (2) Resources mit `load()`-Konfig, obfuskierte Paid-Scripts, Scripts,
      die Natives über Tabellen-Aliase rufen. (3) `monitor`: Installer schreibt den Guard-Block, txAdmin-
      Menü (Noclip, Spectate, Heal, TP, Spawn, Kick/Ban) funktioniert, Restart über txAdmin geht, nach
      einem Artifact-Update installiert Wails neu. (4) hexmenu laden und ein paar Features nutzen: Reports
      aus `monitor`? Welchen Chunk-Namen setzt Macho (`?[` erwartet)? (5) Upgrade eines bestehenden
      Servers: Blöcke ohne `dependency 'Wails'` neu geschrieben, einmaliger Neustart, danach Admission ok.
      (6) Teleport mit Ziel-Bindung: ESX/QBCore-Spawn-Selector, Job-Marker, Interiors, Garagen mit Auto,
      Waypoint-TP-Scripts mit Bodensuche, `SetPedIntoVehicle`: kein Teleport-Strike; Dev-Log zeigt
      „movement witness consumed“. Fehlt das, zeigt „landed Xm from the announced destination“ warum.
      (7) Slot-Wächter: ein Join und 10 Minuten Spiel ohne `ReportInstalledGlobalHook`-Report; hexmenu
      laden (`setWeapon` ersetzt die Waffen-Getter in der Ziel-Resource) -> Report.
- [ ] **hexmenu-Lanes live verifizieren (Stand 2026-09-27).** (1) `AntiAttachToPlayer`: hexmenu
      „Attach Vehicle“ (BMX) auf einen zweiten Spieler -> Ban des Täters, nicht des Opfers? Wie lange
      nach `entityCreating` hängt das Fahrzeug schon am Ped (reichen 2 s)? Gegentest: Bike-Carry-Script.
      (2) `AntiNativeHookSpoof`: Menü laden, ein paar Schritte laufen -> Ban? Wenn nicht, wirken Machos
      Hooks nur in `monitor`. Gegentest: Spawn, Modellwechsel, Charakter-Creator, Ragdoll, Revive ->
      `HasPedGotWeapon(WEAPON_UNARMED)` bleibt immer `true`?
- [ ] **`AntiVehicleTelekinesis` live verifizieren (Stand 2026-09-28).** Erkennung, Ban und
      Zurücksetzen mit phantom vom Owner live bestätigt (150 ms/2 Samples). Offen bleiben die
      Gegentests und resmon unten. Ursprüngliche Checkliste: phantom (Macho): (1) Hulk
      ein Auto werfen, (2) Physic Gun (Checkbox) ein Auto fliegen, (3) Freecam Physics Gun, (4)
      Blackhole on Player -> Auto steht wieder auf seinem Parkplatz (richtige Rotation, nicht gelöscht) und Ban schon beim
      ersten Auto? Greift das Zurücksetzen, solange der Cheater noch verbunden ist? Dev-Log zeigt Geschwindigkeit bzw. Drag-Rate. Kommt beim Drag nichts, repliziert die
      Velocity nicht als 0. Gegentest (darf nie auslösen): Crash mit einem Supersportwagen in ein
      parkendes Auto, Sticky Bomb/RPG auf leere Autos, Zug gegen ein Auto, Auto aus der Garage in ein
      anderes gespawnt, Abschleppen per Seil, Cargobob-Magnet, Hebebühne, Aussteigen bei Vollgas,
      leeres Auto rollt einen Berg runter. Resmon mit an/aus auf einem vollen Server (Scan alle 150 ms).
- [ ] **Opfer-Wiederherstellung live verifizieren (Stand 2026-09-28).** Zweiter Spieler steht
      neben einem Auto, phantom Hulk/Blackhole wirft Autos auf ihn -> nach dem Ban des Cheaters: Health
      zurück, zurück an den alten Platz, Ragdoll beendet? Getötet -> Revive über `ClientReviveEvent`
      (QBCore: Event im Panel eintragen)? Gegentest: Unbeteiligter läuft in der Nähe weiter und bleibt,
      wo er ist; Opfer im Auto wird nur geheilt. Dev-Log: „restored after the ban of …".
- [ ] **phantom Revive/Lag live verifizieren (Stand 2026-09-28).** (1) „Revive (Framework)“ mit
      `AntiCodeInjection` an: Revive bleibt aus, Report „triggered local event esx_ambulancejob:revive“,
      Ban? Mit Schalter aus: Revive geht durch, nur Report. Gegentest: normaler Medic-Revive, txAdmin-
      Heal, ox_lib-Menüs, die lokale Events feuern. (2) `AntiSelfRevive`: erst einen echten Revive
      (Gate öffnet sich), dann sterben + „Revive (Native)“ -> Ban? Gegentest: Medic-Revive,
      Respawn im Krankenhaus, txAdmin-Heal, Charakterwechsel im Tod. (3) `AntiTaskSpam`: „Lag Players“
      10 s an -> Ban? Wie viele Wechsel pro 10 s sieht der Server wirklich (DevMode)? Gegentest:
      Emote-Menü schnell durchklicken.
- [ ] **`AntiVehicleExplode` live verifizieren (Stand 2026-10-08).** Schalter aus, Beta. Zuerst nur mit DevMode und
      ausgeschaltetem Schalter den Explode-Vehicle-Cheat gegen ein Auto laufen lassen und im Spieler-Dev-Log
      die Zeile `hit vehicle owner=… weapon=… damage=… override=… flags=… type=… parent=… held=…` und die
      `explosion type=…`-Zeile lesen: (1) Erzeugt der Cheat überhaupt ein `weaponDamageEvent` mit `hitGlobalId`
      auf das Fahrzeug? Wenn nicht, ist die Lane wirkungslos und der Weg ist ein anderer (Owner-Übernahme,
      `NetworkExplodeVehicle` direkt). (2) Welche Werte tragen Damage, Waffe und `parentGlobalId` wirklich?
      Schwellen und Signaturen daran anpassen. Dann Schalter an: Cheat -> erster Treffer wirkt nicht, zweiter
      bannt? Gegentests: Schusswechsel auf Fahrzeuge (Pistole, MG, Schrotflinte), Drive-by aus dem eigenen
      Auto, Heli/Panzer, Raketenwerfer, Scharfschütze auf großer Distanz -> kein Cancel, kein Ban.
      Schichten 2 und 3 (Wächter, Explosions-Cancel, Client-Meldung): (3) setzt der Server ein zerstörtes Auto per
      `SetVehicleBodyHealth`/`SetVehicleEngineHealth` zurück, und sieht der Owner es wieder heil? (4) Cancelt
      der Server die Explosion, oder explodiert das Auto beim Owner trotzdem? (5) Erscheint nach dem Cheat
      `Player tried to explode vehicle (V136): <netId>` im Dev-Log und `client reported a vehicle collapse the server
      confirmed 1/2`? (6) Gegentests: Tank anschießen und warten, Raketenwerfer/Granate/Haftbombe auf ein Auto,
      Minigun auf ein Auto, explosive Sniper-Munition, Auto in die Wand fahren, Auto abschleppen/löschen.
- [ ] **Anti-Kill-Erweiterung live verifizieren (Stand 2026-09-28).** `AntiIllegalHits`,
      `AntiAimlessHits`, `AntiWallHits`, alle aus. Unverifiziert und zuerst zu prüfen (DevMode-Log
      `(player N, weapon …) k/n`): (1) liefert `IsPlayerFreeAiming` serverseitig beim Hüftfeuer und mit
      Controller-Lock-on `true`? Wenn nicht, `hit-not-aiming` sofort zurückstufen. (2) Ist `hitComponent` 20
      wirklich der Kopf? Zehn Kopf- und zehn Körpertreffer, Log vergleichen. (3) Stimmt der 90-Grad-
      Pitch-Versatz bei Blick nach oben/unten (`hit-camera-pitch`)? (4) `IsPedRagdoll`/`IsEntityVisible`
      serverseitig repliziert? (5) `AntiWallHits`: Schüsse durch Glas, Zäune, dünne Wände, über
      hüfthohe Mauern und aus der Deckung um Ecken -> kein Report. Menü-Tests: Kill All (Mass-Kill),
      Rapid Fire, Magic Bullet durch Wände, Schießen im Noclip unsichtbar, Kill aus 1 km. Gegentest:
      Schusswechsel mit MG/Schrotflinte in eine Gruppe, Sterben mitten im Feuern, Instanz-Wechsel in
      eine Wohnung während einer Schießerei, guter Spieler mit Pistole auf Distanz.
- [ ] **`AntiVehicleHijack`/`RestoreHijackedVehicles` live verifizieren (Stand 2026-09-28).** Beide aus,
      zuerst auf Staging mit DevMode (`vehicle hijack: …`). Zuerst zu prüfen: (1) Wird ein Fahrer beim
      Einsteigen in ein fremdes Auto unter `sv_filterRequestControl 4` Owner, und wie schnell? Wenn er
      das nie wird, feuert Lane 2a nie (sicher), aber Menüs, die das auch nicht schaffen, auch nicht.
      (2) Ist der Owner in `entityRemoved` noch lesbar, sonst ist Lane 3 stumm. (3) Greifen
      `SetVehicleNumberPlateText`/`SetVehicleColours`/`SetPedIntoVehicle` auf dem frisch per
      `CreateVehicleServerSetter` erzeugten Auto? Menü-Tests: Steal Vehicle, Delete Vehicle, Kick from
      Vehicle, Warp in/out unter 1 s -> Ban, Auto kommt mit Kennzeichen/Farben zurück, Fahrer sitzt
      wieder drin. Gegentests: normales Einsteigen, Freund fährt mein Auto, Sitzwechsel, Beifahrer
      wartet im Auto während der Fahrer weggeht, Garage einparken, `/dv`, Impound, Cleanup nach
      Disconnect, eigenes Auto per Handy-App wegschicken, Polizei setzt Gefangenen ins Auto, Cargobob.
- [ ] **Bug Player live verifizieren (Stand 2026-10-08).** `AntiVehicleHijack` (Lane 4),
      `AntiAttachToPlayer` (Ped-Hälfte), `AntiPedClipping` (harter Pfad) auf Staging mit DevMode, zwei
      Clients, einem Macho-Menü. Fragen: (1) Repliziert OneSync `GetEntityAttachedTo` für ein Auto, das mit
      absurden Offsets an einen Ped gehängt ist, und sieht der Server es drei bis fünf Sekunden lang? (2) Sieht
      ein 250-ms-Sample den ein-Frame-Attach von Bauart A überhaupt, und trägt das Opfer dann Ragdoll und
      ≥ 12 m/s? (3) Steht der Angreifer von Bauart C beim Sitzen lange genug im Belegungsrecord? (4) Bekommt das
      Opfer auf seinem Client wirklich `Magneto`/`AntiAttachVehicles`, und schluckt der Opfer-Schutz es
      (`report not banned: a vehicle was hung`)? (5) Ban-Pfad: Auto mit Restore weg und zurück, ohne Restore
      bleibt es. Gegentests ohne Ban: Bike-Carry-Script, Abschlepp-/Carry-Script, Piggyback, Cuff und Drag,
      Fahrer steigt aus und ein Freund hebt das Bike auf, Tackle, Teleport auf einen stehenden Spieler (Admin
      bring), Spawn/Respawn am selben Punkt.
- [ ] **`AntiPedClipping` und den Ragdoll-Übergang live verifizieren (Stand 2026-09-28, V10 am 2026-10-08
      gestrichen).** Zuerst den
      Vorfall nachstellen, `NoClip` und `AntiPedClipping` an, DevMode an: Spieler B steht, Spieler A
      clippt seinen Ped in B (Menü-Teleport auf B, oder Kollision aus und hineinlaufen), B fliegt -> B
      bekommt keinen NoClip-Kick, A bekommt beim zweiten Mal in einer Minute den Ban, B steht danach wieder
      an seinem Platz. Prüfen: (1) Steht A im Server-State wirklich ≤ 0,5 m in B's Startpunkt (DevLog
      `ped inside player`)? Sonst ist `clipRadius` zu eng. (2) Kommt B's Wurf mit ≥ 12 m/s in einem
      250-ms-Sample an und ist das Ragdoll-Flag repliziert? (3) Sieht der Client-Guard den Clipper beim
      ersten Ragdoll-Sample (2,5 m um die alte Position)? Gegentests ohne Report und ohne Ban: normales
      Anrempeln und Sprinten ineinander, Nahkampf, Tackle-, Carry-, Cuff- und Drag-Script, zwei Spieler
      steigen in dasselbe Auto, Spawn und Respawn am selben Punkt, Aufzug/Interior-Teleport auf einen
      wartenden Spieler, von einem Auto angefahren werden (kein NoClip-Ban). V10 ist weg; prüfen, ob die
      Fremdkontakt-Ausnahme (`externalBodyNear`) für die übrigen Varianten überhaupt noch etwas bewirkt, sonst raus.
- [ ] **On-Inject-Erkennung live verifizieren (Stand 2026-09-27).** (1) `AntiExecutorApi`: Macho
      anhängen ohne Menü zu öffnen -> Report aus Wails' eigener Runtime? Dann `MachoInjectResource`
      in eine instrumentierte Resource -> `globals` oder `environment of injected code`? Kommt nichts,
      legt Macho seine API woanders ab. (2) `AntiThreadInjection`: große Server mit ox_lib, ESX, QBCore
      und Clientloader an, 30 min spielen -> kein Report; Menü-Payload in `any` -> Report.
      `MachoInjectThread` getrennt testen. (3) Resmon mit und ohne die erweiterte Guard-Liste
      (`SetEntityVisible`/`NetworkRequestControlOfEntity` laufen in manchen Scripts jeden Frame).
- [ ] **Anti-Execution-Ergänzungen vom 2026-10-23 auf einer Testbox beobachten, danach erst scharf stellen.**
      Alles steht auf `Trusted.ENFORCE_DYNAMIC_GUARDS = false` / `Trusted.ENFORCE_JS_GUARDS = false` (client.lua) und
      schreibt nur Dev-Log-Zeilen `dynamic guard (observed only): …` bzw. `js guard (observed only): …`. (1) **Zuerst
      `npm run test:security` und `npm run bench:client`/`bench:server` laufen lassen, nichts davon wurde ausgeführt.**
      **Erledigt am 2026-11-12 (Agent-Session):** `test:security` (85 Skripte) grün unter Node 22; `bench:client`/
      `bench:server`-Baselines erzeugt (Client ~0,096 ms/Frame unobf., Server 32 Spieler gewichtet ~2,16 Mio Instr./s —
      beide decken sich mit dem dokumentierten Stand). Die Testbox-Beobachtung (2)–(6) und das Umlegen der Konstanten
      bleiben Livetest.
      (2) Luraph-Build, DevMode an, ESX und QBCore mit ox_lib und Auto Clientloader, 24 h: jede Zeile sichern; eine Zeile
      bei ehrlichem Spiel ist ein Fehlbann-Fund. Besonders `WailsExports` (meldet der Guard den Clientloader-Stub oder
      `shared.lua` selbst?), `load` (ox_lib `require`, Clientloader-Chunks), `LoadResourceFile`, die neun Natives in
      Garagen, Shops, Charakter-Creator und txAdmin-Noclip (`monitor` ist ausgenommen). (3) Meldet der `exports.Wails`-Guard
      unter Luraph gar nichts, trifft `debug.getinfo(2)` den Aufrufer nicht. Dann Stufe prüfen, nicht lockern. (4) Macho in
      eine JS-Resource injizieren (`MachoInjectJavaScript`): erscheint `js guard (observed only)`? Stimmt das
      Stack-Format (`@resource/datei.js:zeile:spalte`) und bleibt ein Webpack-Build ohne Meldung? (5) resmon mit und
      ohne die Wrapper auf einem Server mit 200+ Resources. (6) Erst danach die Konstanten einzeln umlegen und
      `AGENTS.md` nachziehen. **Offen und bewusst nicht gebaut:** Aufrufe der Deny-Stubs in Wails' eigener Runtime
      (`blockerHasUpvalues`, siehe AGENTS.md), `setTimeout` in JS, Exports anderer Resources.
- [ ] **Anti-Tamper-Review vom 2026-10-23 auf einer Testbox beobachten, danach erst Schalter umlegen.** Details und
      Begründungen stehen in AGENTS.md („Anti-Tamper-Review“). (1) **Zuerst `npm run test:security` laufen lassen:
      nichts davon wurde ausgeführt** (am 2026-11-12 nachgeholt: `test:security` grün unter Node 22, inkl. aller
      genannten Skripte), zuvor nur Pins von Hand gelesen (`test-wails-security`, `test-interlock`,
      `test-admission-loop`, `test-debug-tool-scan`, `test-tamper-enforcement`, `test-legacy-detection-coverage`).
      (2) DevMode an, Luraph-Build, 24 h mit ehrlichen Spielern, Dev-Log nach `[observe]` durchsuchen: jede Zeile bei
      sauberem Spiel ist ein Fund für die Schwellen (`post-ready-kicks`, `join-timeout`, `masked-tamper`, `cadence`,
      `livestate-drop`, `manifest-*`, `export-shadow`, `ingress:I1/I2/I3`). Besonders: meldet `I1` auf einem
      sauberen Server (Dekodierung Lua-String → JS-String gegen `readFileSync(…,'utf8')` bei Nicht-ASCII-Bytes), und wie
      oft `I3` bei VM-Pausen/NTP-Sprüngen. (3) Jeder Join mit `wails:bootstrapCompromised`: steht im Dev-Log
      `[SUECILT]`/`[ARMG]` mit Kleinbuchstaben? Daraus ableiten, welche Teilprüfung bei welchem Client scheitert, bevor
      irgendetwas daran geändert wird. (4) `Server setting changed`/`Protection finding` im Panel: nur nach echter
      Änderung bzw. echtem Report-Ausfall? (5) Erst danach die `ENFORCE_*`-Konstanten in `server.lua` einzeln umlegen
      (`Trusted.ENFORCE_FRESH_TAMPER_COUNT` in `client.lua` zuerst: trägt ein ehrlicher Client je einen
      `wails-private-state-leak` aus den Pulse-Reader-Prüfungen? Dann bleibt er aus; danach `EARLY_TAMPER`, dann `JOIN_TIMEOUT_FAILURES`/`POST_READY_COOLDOWN`;
      `SOFT_ENVIRONMENT_TAMPER` und `TAMPER_BAN_WITHOUT_BANS` sind Owner-Entscheidungen), AGENTS.md nachziehen. **Offen und bewusst nicht gebaut:**
      Heartbeat-Protokolländerung, Fence-/Bootstrap-/Ban-Pfade, Jitter der Watchdog-Takte, Toleranz der Einzel-Sample-Bans.
- [ ] **esx_lib-Fehlban (xLib:cache:*) live prüfen, bevor die Resource ausgerollt wird (Stand 2026-10-23).**
      (1) **Zuerst `npm run test:security` bzw. `node scripts/test-shared-installer.mjs`: der Fix und seine neuen Vektoren
      (esx_lib-Cache-Modul im TriggerEvent-Pfad, Konsumenten-Komposition) wurden nie ausgeführt.** **Am 2026-11-12
      nachgeholt: `test:security` inkl. `test-shared-installer.mjs` grün unter Node 22.** (2) Testbox mit
      ESX Legacy (`esx_lib` aus esx_core), Luraph-Build, AntiCodeInjection an, DevMode an: Waffe ziehen und wegstecken,
      ein- und aussteigen, Sitz wechseln, Charakter laden. Erwartung: keine Meldung `forged-file`/`forged-line`/
      `forged-function` für `xLib:cache:*`, in esx_lib und in es_extended. (3) Dieselbe Box mit einer älteren esx_lib-Version,
      falls Kunden eine fahren (anderes Layout bleibt `forged-file`). (4) Im Panel alle Bans mit Grund `xLib:cache`
      lizenzübergreifend suchen und aufheben (Owner-Abfrage; eine Instrumentierung auf einem Kundenserver mit
      AntiCodeInjection an hat jeden Spieler beim ersten Cache-Event gebannt). (5) Jede weitere Bibliothek mit
      Lazy-Loader nach Muster ox_lib/esx_lib gehört in `provenance.moduleLibraries` (`shared.lua`).
- [ ] **Anti-Execution-Schicht als Ganzes auf einer Testbox laufen lassen (Stand 2026-10-21), vor dem
      Einschalten bei Kunden.** Fasst die Einzelpunkte oben zusammen (Herkunftsprüfung/monitor-Guard,
      On-Inject-Erkennung, Macho-Runden 1–6, Slot-Wächter) und ergänzt, was nur der ausgelieferte
      Build zeigt. (1) **Immer den Luraph-Build testen, nie den Dev-Build:** die 25-Frame-Stack-Prüfung läuft nur im
      Dev-Build (`obfuscatedClientArtifact`, siehe AGENTS.md „Was von der Native-Exec-Abwehr im ausgelieferten Build
      wirklich läuft“); beim Kunden tragen Deny-Stubs, Coroutine-Isolation und Watchdogs. (2) Ehrlicher Lauf, 24 h:
      `AntiCodeInjection`, `AntiThreadInjection`, `AntiExecutorApi`, `AntiMonitorInjection`, `AntiTxAdminSpoof`,
      `AntiNativeHookSpoof`, `AntiNativeSpoof` an, DevMode an, ESX und QBCore mit ox_lib und Auto Clientloader, zwei bis
      drei Spieler, dazwischen Resource-Restarts und ein Server-Neustart. Ziel null Meldungen und kein
      `native-exec-unisolated`/`native-exec-shadow`; jede Zeile aus dem Dev-Log sichern. Eine Meldung bei sauberem Spiel
      ist ein Fehlban-Fund, kein Messrauschen. (3) Kontrollierter Executor-Test (eigene Testbox, eigenes Konto): Macho in
      `monitor`, in eine beliebige Resource, in Wails selbst; je Wächter festhalten, ob er meldet. Offene Frage dazu: wird
      ein Aufruf eines Deny-Stubs in Wails' eigener Runtime überhaupt gesehen (heute nein, siehe AGENTS.md)? (4) resmon
      mit und ohne die Wächter auf einem Server mit 200+ Resources. (5) Ergebnis als Tabelle (Wächter × Szenario ×
      meldet/meldet nicht) hier eintragen, erst danach Bestandslizenzen (Regel Nr. 4).
- [ ] **`AntiSlowNoClip` (jetzt unter `NoClip`) live verifizieren (Stand 2026-09-27).** (1) Liefern
      `IsEntityPositionFrozen`/`GetEntityCollisionDisabled` serverseitig den replizierten Zustand?
      Ped per Script einfrieren bzw. Kollision aus -> DevMode/Konsole prüfen. (2) Menü-Noclip auf
      langsamster Stufe (Frozen-Variante und Kollision-aus-Variante) -> Ban nach ~2 s. (3) Normales
      Spielen mit ESX/QBCore: Spawn-Selector, Charakter-Creator, Aufzüge, Cutscenes, Admin-Freeze,
      Carry-/Handcuff-Scripts -> kein Ban.
- [ ] **`AntiMovementStateAbuse` (jetzt unter `NoClip`) live verifizieren (Stand 2026-10-01).** Aus; alle Limits (`STATE_CAPS`
      in `client.lua`) sind geschätzt, nicht gemessen. (1) Bunny-Hop 2 min am Stück (Space gehalten beim
      Laufen) -> kein Ban (der Luft-und-flach-Filter ist genau dafür). (2) Sturz von einem Hochhaus,
      Fallschirm aus Flugzeug/Heli, Ragdoll nach Unfall/Taser/Explosion, „Taste drücken zum Ragdollen“
      -> kein Ban. (3) Lange Leiter und Kran, Parkour-Vault-Kette -> kein Ban (`climb` 20 s, `vault`
      8 s sind Schätzungen). (4) Menü-Noclip, das `IsPedJumping` hält -> Ban nach ~5 s. Es gibt kein
      Dev-Log der Haltezeiten: vor jeder Senkung eines Limits erst reale Werte messen (z. B. kurz einen
      Log-Hook einbauen), nicht raten.
- [ ] **`AntiFreeCamInput`/`AntiFreeCamLookAway` (jetzt unter `AntiFreeCam`) live verifizieren (Stand 2026-09-28).** Beide aus,
      Ban nach 3 Samples (~0,75 s). (1) Kommt `GetDisabledControlNormal(0, 31/30)` bei einer
      Menü-Freecam an, die die Bewegung per `DisableControlAction` sperrt? (2) Wird eine Kamera aus
      einer instrumentierten Resource jetzt zugeordnet (`DoesCamExist` war nie in der geschützten
      Liste, die Zuordnung lief bis heute nie)? Shop-/Death-Cam mit WASD -> kein Report. (3)
      Menü-Tests: Macho-/Lua-Freecam, DLL-Freecam, Freecam in `monitor` injiziert. (4) Gegentests
      Look-Away: Third Person drehen, Zielen mit Scope, Deckung, Fallschirm, Auto-Rückblick (C),
      große Flugzeuge/Busse in Third und First Person, Beifahrer und Turret-Sitz, Handy-Kamera,
      Cam-Hint von Scripts, Teleport mit Fade, enge Innenräume. Gegentests Input: Admin-Freeze +
      W drücken, Handschellen, Escrow-Housing-Dekorieren (innerhalb 25 m kein Ban), txAdmin-Noclip
      und -Spectate (Staff in Bypass-Gruppe). (5) Resmon des neuen Workers bei 200–300 ms.

- [ ] **`AntiInternalCheatV1`/`V3`/`V4` live verifizieren (Stand 2026-09-29).** Alle drei aus. (1) Kommt
      bei `SetNuiFocus(true,false)` überhaupt ein echter `mousedown`/`mousemove` in `ui.js` an (V3
      kalibriert sonst nie und bleibt stumm)? (2) Steam-/Discord-/NVIDIA-Overlay, OBS, Overwolf und
      Controller-Spieler: V1 darf nichts melden. (3) Tab-out-Flag: Alt-Tab und zurückklicken, First
      Person im Stand, Fenstermodus; die Flagge darf V1 nie im Spiel dauerhaft stummschalten. (4) Chat
      (T), Inventar, ESX-Menüs, Multichar: schließt der Fokus-Rückgabewert ein fremdes NUI? Ist das nach
      Admission + 30 s häufig genug, das Fenster (1,5 s / 6–10 s) zu verkürzen? (5) V4: nimmt die Engine
      `SetCursorLocation` an, und liefert die NUI dazu einen `mousemove`; wie stark stört die kurze
      Kamerapause? (6) Gegentest mit einem echten Internal-Menü (V1 Klick, V3 Bewegung, V4 Sprung). (7)
      Resmon des Workers (100/40 ms).

- [ ] **`SpawnObject`-Reichweite und `AntiChangeOutfit` live verifizieren (Stand 2026-10-05).** Beide nur
      statisch/fengari geprüft, `AntiChangeOutfit` aus. (1) `SpawnObject`: den Vorfall vom 2026-09-29
      nachstellen (Menü spawnt ein Objekt neben/auf einem Opfer) und die Ban-Reason beider Spieler lesen
      (`dist`, `owner=aktuell/erster`, `nearestOther`, `script`): wurde das Opfer wirklich nur gecancelt, und
      wenn nein, welcher Pfad hat es gebannt? Gegentest: Server-Script-Spawn (Intent) und ein Objekt weiter
      als 15 m bleiben ohne Ban. (2) `AntiChangeOutfit`: Dev-Log beobachten (`AntiChangeOutfit restored …`).
      Gegentests, die nie zurückgesetzt werden dürfen: Kleidungsladen, Charakter-Creator, Umkleide,
      Multichar, Job-Uniform, Revive/Respawn, Motorrad mit Helm, Fallschirm, `illenium-appearance`/
      `esx_skin`/`qb-clothing`. Menü-"Change Outfit" muss zurückgesetzt **und gebannt** werden (Ban-Reason nennt die Slots `cN`/`pN`); Staff mit Outfit-Menü gehört in eine Bypass-Gruppe, sonst läuft der Reset jede Sekunde, bis die Lane parkt. Prüfen, ob ein
      Bestandsserver mit C#/`IgnoredScripts` die Lane stummschaltet (gewollt) und ob Escrow-Skin-Scripts
      einen Stempel liefern. Resmon des `noClipLegacy`-Workers mit der Lane an (~58 Native-Reads pro
      Sample). (3) Läuft die Wiederherstellung gegen ein Script, das jeden Frame sein Outfit setzt, nach
      3 Resets in den Park?

- [ ] **Heading- und No-Ground-Check live verifizieren (Stand 2026-10-07), VOR dem Release.** Sie laufen
      unter dem normalen `NoClip`-Schalter (Owner-Entscheidung, kein eigener Schalter, kein Beta-Badge) und
      sind damit bei jeder Lizenz mit `NoClip` mit dem Release scharf; ebenso `AntiFrozenNoClip`,
      `AntiMovementStateAbuse` und `AntiSlowNoClip` (jetzt unter `NoClip`) sowie die Freecam-Signaturen
      `AntiFreeCamInput`/`LookAway` (jetzt unter `AntiFreeCam`). Die Einzel-Punkte der älteren Einträge zu
      diesen fünf bleiben gültig. Nur statisch/fengari geprüft. **Das Panel in Produktion kennt noch die alte
      Schalterliste (inkl. `AntiHeadingNoClip`/`AntiNoGround`); es muss mit dem Release nachgezogen werden.** Die Schwellen stammen aus dem Log **eines** Menüs bei 100-ms-Takt; im
      Worker laufen sie im ~1-s-Takt, das ist **nicht** das, was getestet wurde. (1) Heading: mit dem
      Noclip-Menü die Kamera dauerhaft drehen, im Dev-Log/Panel muss nach ~3 s ein Ban kommen, auch bei
      Blick nach Osten und Süden (360°-Naht). Gegentests, die nie bannen dürfen: Vorwärtslaufen mit
      schnellem Kameraschwenk, kurz antippen und stehen bleiben, Joggen, Schwimmen (Wasser), Zielen, Cover,
      Nahkampf/Lock-on, Emotes und Szenarien (dort ist **keine** Ausnahme gebaut), Auto fahren mit Kamera
      hinter dem Fahrzeug (wird nicht beurteilt), Fallschirm, Leiter. (2) Boden: im Noclip hoch in der
      Luft bleiben (> 20 m) und prüfen, ob `AntiNoGround` auslöst oder die `falling`-Ausnahme es verschluckt
      (das Noclip-Menü des Owners meldet `IsPedFalling` = true). Gegentests ohne Ban: Boot/Zug/Prop als
      Boden, Leiter, Kran, Hubschrauber-Absprung, Fallschirm, Teleport und Spawn (Kollision noch nicht
      geladen), Charakter-Creator, Aufzüge, Carry-Scripts. Ein Noclip knapp über dem Boden sieht
      `AntiNoGround` nie. Staff mit Noclip gehört in eine Bypass-Gruppe. (3) Resmon des `noClipV1V15`-Workers
      mit beiden an (neun Raycasts pro Sekunde).

- [ ] **`AntiVehicleModifications`-Fahrzeug-Reset live verifizieren (Stand 2026-09-30).** Mit
      `EnableBans` an (Evidence-Fenster): Menü-Boost auslösen, nach dem Report muss das Auto sofort auf
      Serienwerte zurückfallen und dort bleiben. Gegentest: Nitro-Script aus einer instrumentierten
      Resource und ein Spieler in einer Bypass-Gruppe dürfen nie zurückgesetzt werden. Außerdem prüfen,
      ob bei kick-only das Frame vor dem Disconnect ankommt. (`ModifyVehicleTopSpeed`/
      `SetVehicleEnginePowerMultiplier` werden mit 1,0 gesetzt; ist 0,0 der neutrale Wert, bleibt
      höchstens +1 % übrig.)
      Offen aus der Analyse: der Beschleunigungs-Check meldet schon beim ersten Sample über 15 m/s².

## Claudes Ideen

Vorschläge, nicht beschlossen. Alles hier ist Detection-Logik im Sinne von Regel Nr. 2 (AGENTS.md):
kein Agent setzt davon etwas ohne die ausdrückliche Doppelbestätigung des Owners um. Sortiert nach
dem, wie viel vorhandene Infrastruktur schon trägt. Server beobachtet bereits `weaponDamageEvent`,
`giveWeaponEvent`, `removeWeaponEvent`, `explosionEvent`, `ptFxEvent`, `clearPedTasksEvent` und
`entityCreating` (`server.lua:13793` ff.); `shared.lua:1254` ff. setzt Intent-Hooks auf
`CreateObject`, `CreateVehicle`, `CreatePed`, `ClonePed` und `AddExplosion`.

- [ ] **Entity-Spawn ohne Verursacher.** Dieselbe Form wie die NUI-Fokus-Notiz, nur für Entities —
      und die Zuordnung existiert bereits vollständig: `installEntityIntentHook` hinterlegt pro
      Aufruf eine einmalig verbrauchbare, an Typ und Modell-Hash gebundene Absicht, `entityCreating`
      verbraucht genau die passende. Offen ist nur, „Entity entstanden, kein Intent vorhanden, Owner
      ist ein Spieler" als eigenes Signal zu behandeln statt bloß als Bedingung der vorhandenen
      Sanitizer. Analog für `explosionEvent` gegen den `AddExplosion`-Hook. Wahrscheinlich die
      billigste echte Detection, die noch offen ist. Gleiche Fehlban-Grenze wie beim NUI-Punkt:
      nicht instrumentierte, ignorierte und `.fxap`-Resources spawnen ohne Intent.

- [ ] **Schaden über der Waffen-Obergrenze via `weaponDamageEvent`.** Das Event trägt Waffen-Hash
      und Schaden und ist serverseitig repliziert, also unabhängig von jeder Client-Aussage — ein
      Mod-Menü kann es nicht fälschen. Braucht eine Basisschaden-Tabelle pro Hash plus Toleranz für
      legitime `SetWeaponDamageModifier`-Aufrufe; der Native steht bereits in
      `PROTECTED_DYNAMIC_FUNCTION_NAMES`, die Modifikation ist also beobachtbar statt geraten.
      Deckt One-Shot-Kill-Menüs ab.

- [ ] **`giveWeaponEvent` ohne Server-Ursache.** Ereignisgesteuerte Variante der Waffen-Export-Notiz
      weiter oben: statt periodisch eine Waffenliste abzugleichen (wofür serverseitig womöglich gar
      keine vertrauenswürdige Gesamtliste existiert — genau die offene Frage dort), auf das
      replizierte Event im Moment des Erscheinens reagieren. Kein instrumentiertes
      `GiveWeaponToPed` im Fenster und kein Eintrag im Framework-Inventar → Fund. Umgeht damit das
      ungelöste Problem der Notiz und braucht denselben ACE-geschützten Inventar-Export als Quelle.

- [ ] **Ownership-Churn.** `NetworkGetEntityOwner` ist gepinnt und serverseitig lesbar, Positionen
      kommen aus `readTrustedPlayerState()`. Ein Spieler, der in kurzer Folge Besitz an Entities
      übernimmt, denen er sich nie genähert hat, macht genau das, was Entity-Delete- und
      Fahrzeugkontroll-Menüs tun. Rein serverautoritativ, kein Client im Pfad. Zu klären: die
      Schwelle gegen legitime Ownership-Migration bei Fahrzeugkolonnen und dichten Szenen.

- [ ] **Divergenz zwischen Client-Telemetrie und OneSync.** Beide Quellen liegen bereits nebeneinander
      vor: die client-gemeldete Display-Telemetrie in `readPlayerState()` und die vertrauenswürdige
      in `readTrustedPlayerState()`. AGENTS.md verbietet zurecht, die erste in Detections einfließen
      zu lassen. Die *anhaltende Abweichung* beider ist aber keine Gameplay-Aussage, sondern Beleg
      dafür, dass der Client über sich selbst lügt — gehört damit zum Tamper-Pfad, nicht zu den
      Gameplay-Typen. Braucht großzügige Toleranz und Mindestdauer, weil normaler Desync existiert.
      Für die gehaltene Waffe ist genau das seit 2026-09-21 umgesetzt und bannt nur über den
      Widerspruch der Server-Reads (`observeHeldWeaponClaim`/`judgeHeldWeaponMismatch`, AGENTS.md).
      Position, Health und Speed sind seit 2026-09-22 über den generischen
      `observeTelemetryDivergence`-Baustein umgesetzt und bannen (unter Teleport/AntiInfiniteRefill/
      SpeedHack) — siehe AGENTS.md, „Vier neue NoClip-/Tamper-Checks". Beide Bausteine nur statisch
      getestet, siehe den Livetest-Punkt oben.

- [x] **NUI-Mousedown-Executor-Check — am 2026-09-29 doch umgesetzt** (`AntiInternalCheatV1`/`V3`/`V4`, siehe AGENTS.md
      und den Livetest-Punkt weiter oben; die drei Klärungspunkte unten sind dort adressiert). Ursprünglicher Stand:
      _(aus dem Vorgänger-AC, Owner hatte ihn zuerst NICHT übernommen)_.
      Alte Technik (`antiinternalcheatv1`): periodisch kurz `SetNuiFocus(true, false)` erzwingen und
      per `RegisterNUICallback('mousedown', ...)` prüfen, ob ein Linksklick bei der NUI ankommt, ohne
      dass Control 24 (Feuern/Klicken) kurz vorher im Spiel registriert wurde — ein Hinweis auf
      Input-Injection statt echtem Spielinput (Executor/Overlay-Cheat), unabhängig vom
      Kamera-Snap-Signal, das `AimBot` schon abdeckt. Owner-Grund für den Ausschluss: Fehlban-Risiko,
      und zu Recht — die Originalimplementierung hat einen zusätzlichen, unabhängigen Bug: die äußere
      Schleife (`client/client.lua:1206-1223` im Vorgänger-Repo) läuft **ungeachtet des
      Config-Flags** und klaut jedem Spieler alle paar Sekunden kurz den Eingabefokus, nicht nur zu
      Testzwecken — spürbare Gameplay-Störung für alle, ganz unabhängig von der Erkennungsfrage.
      Vor jeder Umsetzung zu klären: (1) ob das Signal (Klick ohne vorheriges Control 24) auf
      aktuellem FiveM/CEF überhaupt noch trennscharf ist oder ob legitime Eingabepfade (Controller,
      Steam-Overlay, manche Maus-Software) es unbeabsichtigt auslösen, (2) eine Variante, die NICHT
      periodisch jedem Spieler den Fokus stiehlt, sondern nur kurz und selten genug samplet, um
      Gameplay nicht zu stören, (3) Strike-Serie statt Einzel-Sample, wie bei den übrigen client-only
      Detections in diesem Repo üblich. Ohne Livetest bleibt unklar, ob das Signal überhaupt noch
      etwas Reales von normalem Spielverhalten trennt.

- Bewusst **nicht** vorgeschlagen: alles rein Visuelle. ESP, Chams und Aimbot-Overlays hinterlassen
  keinen replizierten Zustand — dieselbe strukturelle Grenze, die AGENTS.md schon für
  `GetGameplayCamRot` festhält. Aimbot ließe sich statistisch über Trefferquoten aus
  `weaponDamageEvent` annähern, aber das gehört als Report ins Panel und nie in eine Ban-Pipeline:
  gute Spieler sehen in solchen Kurven aus wie Cheater.
