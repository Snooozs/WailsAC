# TODO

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
- [x] `client.lua`/`server.lua` in einzelne Quelldateien aufteilen, die per Build-Schritt zu einem
      Chunk zusammengefügt werden (Invoker-zuerst-Garantie bleibt, Datei bleibt aber wartbar) —
      umgesetzt 2026-09-02: Quellen unter `Wails/main/**` (52 Teile), `npm run build:lua` bzw.
      `dist/build-wails-lua.bat` setzt sie nach `Wails/main/order.json` zusammen. Concat ist
      byte-identisch zur ausgelieferten Datei und wird in `test:security` erzwungen; die
      Invoker-zuerst- und Seal-zuletzt-Garantie hängt an `order.json`. `legacyMain` blieb bewusst
      eine Datei (Owner-Entscheidung): seine ~28 Checks sind `confirm()`-Aufrufe in einem
      gemeinsamen Schleifenkörper, sie zu trennen wäre Detection-Umbau nach Regel Nr. 2.
- [x] Vitest-Tests für `Panel/apps/web` (`lib/format.ts`, `lib/map/coordinate-utils.ts`) — erster
      Schritt, läuft automatisch in CI mit.
- [x] Playwright-E2E für `apps/web` (Session, Bans, Config-Save, Redeem gegen echten Stack mit
      Postgres/Redis in CI) — 5 Tests, laufen im CI-Job `Panel e2e (Playwright)`.
- [ ] **Jede Release-Version als `VersionBundle` im Panel registrieren — ab 2026-08-27 Pflicht,
      nicht mehr optional.** Die Selbstheilung bei fehlgeschlagener Auth kann nur greifen, wenn das
      Panel ein neueres signiertes Bundle anzubieten hat. Ist keins registriert, hat das Control
      Plane nichts auszuliefern und der Server bleibt genauso unten wie vorher — die Bremse gegen
      Neustartschleifen greift dann korrekt, aber der Kunde steht trotzdem. Konkret offen:
      `0.2.0` und alle seither gebauten Stände sind nicht registriert. Vor jedem Rollout gilt:
      erst Bundle registrieren, dann ausrollen.
- [x] Evidence-Clips aus dem lokalen Dateisystem der `ingress-api` in externen Objektspeicher
      auslagern (Serverplatte entlasten) — umgesetzt als Google Drive (`EVIDENCE_BACKEND=drive`,
      Owner-Entscheidung 2026-08-26 gegen die hier ursprünglich empfohlene S3-Variante). Upload
      läuft nach der durablen lokalen Grenze und asynchron, `evidenceUrl` bleibt die Panel-URL,
      `evidenceHash` bleibt die Integritätsgrenze. Retention ist an den Ban gekoppelt (kein
      Zeitablauf), verwaiste Captures räumt ein stündlicher Sweep in `maintenance.ts`.

- [ ] **Auto Clientloader auf einem echten FXServer verifizieren, bevor `AutoClientLoader` jemals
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

- [ ] **FiveM-Test-MCP bauen (`test/MCP/`).** Ein MCP-Server auf dem Windows-Rechner des Owners plus
      eine gepaarte FiveM-Resource, damit ein Agent den Client selbst starten, joinen, steuern und
      beobachten kann — Ziel ist, die Live-Test-Checkliste oben ohne Handarbeit abzuarbeiten.
      Aufteilung: `test/MCP/server` (MCP über stdio, HTTP-Bridge auf Loopback, Tail der
      `CitizenFX.log`), `test/MCP/resource` (Client-Lua + NUI, die den Bridge-Port pollt).
      **Sicherheitsauflage:** die Resource ist ein Remote-Code-Execution-Kanal in den Client. Sie
      bindet ausschließlich auf `127.0.0.1`, verlangt ein Shared Token, startet nur mit explizit
      gesetztem Dev-Schalter und darf niemals in ein Release-Artefakt gelangen. Nur auf dem eigenen
      Testserver, dort per `Wails.Bypass`-ACE freigestellt, sonst schlägt der eigene Anticheat
      korrekt zu. Plan: `docs/superpowers/plans/2026-08-26-fivem-test-mcp.md`.

- [ ] **Offene Livetests vom 2026-08-27** (alles bisher nur statisch verifiziert, Owner war nicht zu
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

- [x] **NUI-Fokus ohne verantwortliche Resource (Notiz des Owners).** Umgesetzt als `AntiNuiFocus`,
      Panel-Toggle standardmässig aus. `SetNuiFocus` ist jetzt in beiden `installedActionNative`-
      `Categories`-Tabellen (`ui`) und wird in `shared.lua` gewrappt — nur der Aufruf, der Fokus
      *nimmt*, meldet sich, das Freigeben nicht. Der `hasGrant('ui')`-Weg allein trug nicht: ein
      client-only Native kann serverseitig kein Action-Window erzeugen, derselbe Grund, aus dem
      AntiPedModelChange am Appearance-Witness hängt. Es gibt daher einen dritten Witness
      (`clientNuiFocusWitness`, 12s TTL, 12/60s, single-use, epochgebunden), den ausschliesslich die
      `AntiNuiFocus`-Lane in beiden Report-Trägern verbrauchen darf. Client urteilt nur auf der
      steigenden Flanke und erst nach einer zweiten bestätigenden Probe; bereits gehaltener Fokus
      beim Start setzt die Baseline, statt gebannt zu werden.

      **Offen bleibt genau das Risiko aus der Notiz:** Resources auf `IgnoredScripts`/`wails_ignore`,
      verschlüsselte `.fxap`-Resources und alles, was der Installer nicht anfassen konnte, melden
      keinen Fokus. Die Abdeckung ist damit die einzige Voraussetzung fürs Scharfschalten — der
      Panel-Schalter sagt das an der Zeile. Vor dem Einschalten Installer-Report prüfen und auf einem
      Testserver gegen Inventar/Handy/Shop/Spawn gegenchecken.

      Der verbleibende Punkt oben ist Detection-Logik im Sinne von Regel Nr. 2 (siehe AGENTS.md):
      ein Agent setzt ihn erst nach der ausdrücklichen Doppelbestätigung des Owners um, und neue
      Detections bleiben bis zum kontrollierten Test deaktiviert.

## Claudes Ideen

Vorschläge, nicht beschlossen. Alles hier ist Detection-Logik im Sinne von Regel Nr. 2 (AGENTS.md):
kein Agent setzt davon etwas ohne die ausdrückliche Doppelbestätigung des Owners um. Sortiert nach
dem, wie viel vorhandene Infrastruktur schon trägt. Server beobachtet bereits `weaponDamageEvent`,
`giveWeaponEvent`, `removeWeaponEvent`, `explosionEvent`, `ptFxEvent`, `clearPedTasksEvent` und
`entityCreating` (`Wails/main/server/entities.lua:244` ff.); `shared.lua:1254` ff. setzt
Intent-Hooks auf `CreateObject`, `CreateVehicle`, `CreatePed`, `ClonePed` und `AddExplosion`.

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

- Bewusst **nicht** vorgeschlagen: alles rein Visuelle. ESP, Chams und Aimbot-Overlays hinterlassen
  keinen replizierten Zustand — dieselbe strukturelle Grenze, die AGENTS.md schon für
  `GetGameplayCamRot` festhält. Aimbot ließe sich statistisch über Trefferquoten aus
  `weaponDamageEvent` annähern, aber das gehört als Report ins Panel und nie in eine Ban-Pipeline:
  gute Spieler sehen in solchen Kurven aus wie Cheater.
