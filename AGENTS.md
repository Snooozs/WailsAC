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

> **Regel Nr. 4 (Produktivbetrieb, Owner-Vorgabe 2026-09-30):** Wails ist released. Ab jetzt laufen
> echte, zahlende Kunden-Server gegen Panel und Ingress. Jeder Fehler trifft nicht mehr nur Testboxen,
> sondern fremde FiveM-Server und deren Spieler. Daraus folgt:
>
> - **Keine Produktionsaktion ohne ausdrücklichen Auftrag in der laufenden Aufgabe.** Panel-/Ingress-
>   Deploy (`dist/Panel/deploy-remote.sh`), Container-Restart/-Recreate, Prisma-Migration gegen die
>   Prod-DB, Env-Änderungen, Release veröffentlichen/aktivieren und jeder Schreibzugriff auf
>   Kundendaten (Lizenzen, Bans, Settings, Member) laufen nur, wenn der Owner es für genau diesen
>   Schritt sagt. Vorher kurz nennen, was passiert und was es für verbundene Server bedeutet.
>   Ein Push auf `main` ist kein Deploy (CI testet nur) und bleibt der normale Weg.
> - **Panel-Deploys sind Flotten-Eingriffe.** `ingress-api` wird per `--force-recreate` ersetzt; fällt
>   der Ingress länger als die 2-Minuten-Gnadenfrist aus, droppt jeder Kundenserver alle Spieler.
>   Deploys deshalb gezielt (nur die geänderten Services), mit `pg_dump` vorher, nicht zur Stoßzeit,
>   und danach prüfen, dass die Server wieder verbunden sind.
> - **Panel muss mit der ältesten ausgerollten Resource kompatibel bleiben.** Neue Settings-/
>   Detection-Keys, Protokollfelder und Grenzen sind additiv und versions-gegatet (Vier-Stellen-
>   Vertrag, Detection-Key-Grenze). Der Rollback vom 2026-09-27 (129. Detection-Key hat jeden Server
>   offline genommen) darf sich nicht wiederholen. Im Zweifel erst Resource ausrollen, dann Panel.
> - **Migrationen nur additiv und rückwärtskompatibel.** Nichts löschen, umbenennen oder verengen,
>   was der laufende Code oder ältere Resources noch lesen, ohne Rückfrage.
> - **Releases erreichen die ganze Flotte gleichzeitig.** Reihenfolge bleibt `ACCEPTANCE.md` →
>   `VersionBundle` registrieren → ausrollen. Neue Detections starten deaktiviert, und kein Default
>   wird für bestehende Lizenzen auf „an“ gedreht. Ein Fehlban bei einem Kunden ist teurer als eine
>   verpasste Erkennung.
> - **Keine Testdaten gegen Prod** (`simulate`, Seed, Test-Redemption-Keys, Test-Bans), außer der
>   Owner verlangt es ausdrücklich.
> - **Kundendaten bleiben privat.** Keine Kunden-IPs, Lizenzdaten, Identifier oder Logs in Commits,
>   Tests, Doku oder Chat-Ausgaben, die über die konkrete Aufgabe hinausgehen.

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
- **Session-Cookie ist seit 2026-11-07 bewusst cross-subdomain geteilt (Pentest-Fund F-02).**
  `apps/server/src/auth.ts`s `advanced.crossSubDomainCookies` ist in Produktion an
  (`deriveCrossSubDomainCookieDomain` leitet `.wailsac.eu` aus dem ersten `WEB_ORIGIN`-Eintrag ab,
  bleibt für `localhost`/IP-Hosts aus) – ohne das kann `apps/web/proxy.ts` das Cookie gar nicht
  sehen (es wird von `api.wailsac.eu` gesetzt) und `/dashboard/*` lieferte unauthentifiziert HTTP 200
  statt 401/Redirect. Die eigentliche Autorisierung bleibt serverseitig bei jedem Datenabruf; der
  Proxy prüft nur, ob überhaupt ein Session-Cookie existiert, bevor er die Seite rendert. Nicht ohne
  neuen Grund zurück auf `{ enabled: false }` stellen, sonst öffnet sich dieselbe Lücke wieder.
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

## Coding-Konventionen (aus dem Altprojekt übernommen, weiterhin gültig)

- Minimale Kommentare – Code soll durch Naming selbsterklärend sein. Seit 2026-10-20 (Owner): keine Kommentare, außer kurzen dort, wo eine Änderung ohne Hinweis gefährlich wäre (Reihenfolge, 200-Locals-Grenze, `VM(NONE)`/`PRESET(FAST)`); die Begründung gehört in den Commit-Body und hierher, Tests pinnen Code, nie Kommentartext
- `pcall()`/`xpcall()` um alles, was extern/unsicher sein könnte
- `table.concat(parts)` statt wiederholter String-Konkatenation in Lua (O(n²)-Falle)
- Namespacing: `Wails.*` global, `_*` für private Funktionen, `CAPS_CASE` für Konstanten,
  `camelCase` für Funktionen/Variablen
- Keine externen Framework-Abhängigkeiten im Client (nur FiveM-native APIs)
- **Ban-Reasons sind Codes (Owner 2026-11-06).** Ein Reason verrät nichts über die Mechanik und lautet
  `Player tried to <Handlung> (V<Nummer>)` (Handlung als Verb: `spawn ped`, `teleport`, `tamper the anticheat`;
  Werkzeug oder Cheat-Art nach „use“: `use noclip`); was eine Nummer prüft, steht nur in
  [docs/reason-codes.md](docs/reason-codes.md). Neue Nummer = höchste vergebene + 1 und nie wiederverwendet
  (auch V16, der entfernte Wall-Probe, ist verbrannt); die Tabellenzeile kommt im selben Commit,
  `scripts/test-reason-codes.mjs` hält Quelltext und Tabelle gleich. Messwerte (Abstände, Zähler, Gaps)
  stehen nicht im Reason. Liest der Server einen Client-Reason per Muster (`reason:find`/`reason:match`),
  hängt das Muster am Code (`'(V22)'`), nicht an einem Wortlaut, und ändert sich mit Client und Test in
  einem Zug. Umgestellt sind alle Detection-Reasons in `client.lua` (V1 bis V171) und `server.lua`
  (V172 bis V295). Hinter dem Code steht höchstens ein Name, den der Server oder ein Kunde braucht
  (Resource, Event, Waffe, Modell, Netzwerk-ID); Messwerte gehören ins DevMode-Log
  (`logPlayerDev`), nie in den Reason. Der Server liest Werte hinter diesen Codes (V80, V94, V136,
  V139, V140, V143) und reagiert auf V22 und V129; `scripts/test-reason-codes.mjs` hält die Liste und
  das Format auf Client-Seite gleich. Bewusst keine Codes: Reasons aus Admin-Hand (`Manuell`, In-game-Ban),
  `ExternalResource` (Text der fremden Resource) und die Anti-Crack-/Tamper-Gründe des Servers
  (`reportServerTamper`, klassifiziert per Präfix). Prints und Logzeilen für Kunden sind noch nicht
  umgestellt.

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
- **Kein Drive-Spiegel der Commits (Owner-Entscheidung 2026-10-01).** Die frühere Vorgabe, jeden
  Commit zusätzlich als Patch nach Google Drive (`WailsAC-Backups`) hochzuladen, ist abgeschafft.
  Committen und pushen reicht; Git/GitHub ist die einzige Ablage. Nicht wieder einführen.

## Marketing-Videos

Wie Shorts aus den Maskottchen-Aufnahmen geschnitten werden (Take-Auswahl, Claims, die nicht ins
Video dürfen, Look, Audio, Builder, Fallen): [test/marketing/VIDEO-SCHNITT.md](test/marketing/VIDEO-SCHNITT.md).

## Was dieses Projekt NICHT ist

- Kein Open-Source-Projekt (kommerziell, lizenzpflichtig)
- Kein Framework wie ESX/QBCore (standalone)

## Querschnitts-Verträge (Index)

Diese Liste ist nur ein Wegweiser auf Regeln, die weiter unten vollständig stehen — maßgeblich ist
jeweils der verlinkte Abschnitt. Sie steht hier oben, damit auch ein Agent, der nur den Anfang dieser
Datei liest, die Verträge kennt, deren Bruch lautlos passiert:

- **Selbstschutz ist nie Kunden-Policy und nie ausnehmbar** (Heartbeat, Anti-Tamper, AntiVanity,
  Transport/Auth/Replay, Integrität, Protection-Gate, Anti-Crack, Report-/Ban-Pipeline) → „Legacy-
  Detection-Härtung“ und „Gameplay-Bypass kommt aus dem Panel“.
- **Nie eine Ban-Entscheidung allein auf Client-Aussage** → Architektur-Prinzip 1, „Server-autoritative
  Trusted-State“.
- **Neue/übernommene Detections starten deaktiviert** → Regel Nr. 2.
- **Ein additiver `RuntimeLicenseSettings`-Schlüssel ist ein Vier-Stellen-Vertrag** (`ingress.js`,
  `server.lua`, `routes/licenses.ts`, `license-configuration.ts`) → Bypass-Abschnitt.
- **Protokollversion `5` ist ein Dreiervertrag** (`auth-protocol.ts`, `ingress.js`, `server.lua`) →
  „Control-Plane-Crypto v5“.
- **Bundle-Größe ist ein Vier-Zahlen-Vertrag** → „Build & Obfuscation“.
- **Eine neue Client→Server-Nachrichtenart ist ein Vierstellenvertrag:** `secureSend('<art>')` in
  `client.lua`, `KIND_LIMITS` in `ingress.js` (fehlt sie dort, ist sie `unsupported_message_type`, die
  Session wird ersetzt und **jeder Join endet in „Secure client transport failed“**; so am 2026-10-08
  mit `routing_secret_ack` passiert), `secureMessageHandlers` und eine `RATE_LIMITS`-Klasse in
  `server.lua`. `scripts/test-secure-transport.mjs` schickt die Art durch den echten `ingress.js` und
  vergleicht alle `secureSend`-Arten des Clients mit `KIND_LIMITS`. `vehicle_lock_request` stand seit
  jeher nicht drin; der Client-Auslöser (Befehl `wailsvehiclelock`, trennte jeden, der ihn benutzte) ist
  am 2026-10-09 entfernt, der Server-Handler bleibt ruhend.
- **Identifier-Limit (64) ist ein Dreiervertrag** → „Identifier-Limit“.
- **Längen sind Bytes, nicht Zeichen (2026-10-21).** `server.lua` prüft jeden String mit Lua-`#`
  (UTF-8-Bytes), JS zählt UTF-16-Einheiten. Die Panel-Grenzen stehen in
  `Panel/packages/types/src/wire-limits.ts` (Helfer in `utf8.ts`) und müssen mit
  `validateRuntimeSettings`, `validateLegacyDetectionPolicy` und `validateBanSnapshot` übereinstimmen: ein
  einziger zu langer Wert lässt die Resource den ganzen Snapshot verwerfen (Gate zu, alle Spieler raus).
  Neue Längenprüfung in `server.lua` heißt: Eintrag in `wire-limits.ts`, Zod-Prüfung in `licenses.ts`,
  Kürzen beim Serialisieren.
- **Interne `ingress.js`→`server.lua`-Events tragen die Capability im Namen (2026-10-21).** Sender über
  `internalEventName(...)`, Handler über `Wails.internalEvent(...)`; ein Handler auf dem nackten Namen
  (`wails:push:*`, `wails:internal:*`, `wails:transport:v2:*`) wäre für jede Server-Resource
  mitlesbar und bekommt dort nie etwas. Neuer Push-Typ: in `ALLOWED_DOWNSTREAM_PUSH_TYPES` **und** als Handler
  (`scripts/test-internal-event-hardening.mjs` gleicht beide ab). Auch `onResourceStop` für Wails läuft
  über `Wails.genuineSelfStop` (ein von einer fremden Resource ausgelöstes Stop-Event bei laufendem Wails
  wird ignoriert). **Livetest offen:** meldet FXServer in `onResourceStop` für ein per Skript ausgelöstes
  `stop Wails` schon `stopping`? Sonst bleiben dabei Spieler verbunden.
- **Owner-only-Einstellungen im Panel (2026-10-21).** Webhooks, `ShowIpAddress`, `EnableDiscordLogs`,
  `Log*ToDiscord`, `BypassGroups`, `AllowedCountries`, `BlockedIPs`, `IgnoredScripts`, `ClientLoaderBlacklist` und in der Policy `IgnoredEvents`/
  `IgnoredExecutionPatterns` ändert nur Owner oder Plattform-Admin (`OWNER_ONLY_*` in `@wails/types`); andere
  Mitglieder sehen Webhooks maskiert. Anti-Crack-Gründe sieht nur Staff. **Bewusst offen (kein Code):**
  2FA greift beim Discord-Login nicht (better-auth prüft sie nur bei E-Mail/Username/Telefon), die
  Herkunft in `ObserveInstalledAction` (`unmanaged`) kommt vom Aufrufer, und `wails:init` trägt das
  Sitzungsgeheimnis als normales Net-Event; alle drei brauchen Entwurf und Livetest, keine Blindänderung.
- **Detection-Key-Zahl ist ein Vertrag mit der ausgerollten Flotte** → „Detection-Key-Grenze“.
- **Bypass läuft über Panel-`BypassGroups`, nicht über eine ACE** → Bypass-Abschnitt.
- **`client.lua`: 200-Locals-Grenze, private Referenzen früh capturen, keine Introspektion
  virtualisierter Closures, fengari ist kein bitgenaues Orakel, Sample-Intervall nie allein ändern** →
  „Arbeiten an `client.lua`: fünf bestätigte Fallen“.

**Verweise:** „siehe oben“ im Abschnitt „Was NICHT ändern ohne Rückfrage“ (wortgleich an den Anfang
verschoben) meint die Abschnitte Ingress-Auth und IP-Pinning unter „Panel – Monorepo-Struktur“.

**Historie:** Ausführliche Begründungen, Messreihen und Postmortems stehen im jeweiligen Commit-Body
(`git log`/`git show`) und, für vor der Kürzung vom 2026-09-23 hier stehende Erzählungen, wortgleich in
[docs/architecture-history.md](docs/architecture-history.md). Das ist ein Archiv, **keine**
Kontextdatei: nicht automatisch geladen, nicht maßgeblich, nie per `@` importieren. Bei Widerspruch gilt
diese Datei bzw. der Code.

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
- **Obfuscation**: Lua → Luraph (außer `shared.lua`/`clientloader.lua`: eigener Wails Obfuscator, siehe „Build & Obfuscation“), JS → js-confuser (immer erst vor Deploy/Test anwenden, nie den
  unobfuskierten Stand als "fertig" behandeln)
- **API/Auth**: eigenes Ingress-Backend + Lizenzserver (siehe Panel)

## Warum Rewrite

Das Altprojekt war unübersichtlich geworden (von der eigenen Doku abdriftende Struktur, über viele
Dateien verstreute Sicherheitslogik, Eigenbau-Krypto). Ziel: dieselbe Funktionalität mit klaren
Modulgrenzen und einer Architektur, die sich aus Code + dieser Datei erschließt. Ausführlich:
[docs/architecture-history.md](docs/architecture-history.md).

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
    `/auth`, siehe oben) – `detectionConfig` startet in `server.lua` (und clientseitig in `client.lua`) als leere Tabelle `{}` (nichts
    aktiv) bis der erste `connect()` durchläuft, kein hartkodierter Default-Stand mehr. Die
    Resource-Version wird nicht separat gepflegt, sondern per `GetResourceMetadata(resourceName,
    'version', 0)` direkt aus `fxmanifest.lua`s `version`-Feld gelesen (single source of truth).
    Heartbeat-Intervalle sind Konstanten in `server.lua` (z.B. `HEARTBEAT_SEND_INTERVAL_MS`), keine Config-Werte. Kein
    neues `stuff/shared/config.lua` (oder Äquivalent) ohne Rückfrage wieder einführen. Der
    inzwischen vorhandene Ordner `stuff/shared/` enthält ausschließlich installierbare
    Lua-/JS-Instrumentierung und ausdrücklich keine lokale Detection-Konfiguration.
  - **Selbstheilung bei fehlgeschlagener Auth (Stand 2026-08-27).** Ein harter Auth-Fehler
    (`protocol_upgrade_required`, `policy_schema_upgrade_required`, `auth_protocol_malformed`) sperrt
    nicht sofort das Gate. Die Resource fragt zuerst über den Legacy-Body (`{version,
    serverName?}`, strict) eine `update_only`-Session an — den Pfad unterstützt `routes/auth.ts`, und
    `ws.ts` bedient `getUpdate` auf einer `LEGACY_UPDATE_PROTOCOL_VERSION`-Session. Gibt es ein neueres
    signiertes Bundle, wird es gestaged und der FXServer einmal neu gestartet. Das `connected`-Frame
    einer solchen Session trägt keine Protokollfelder; die Resource validiert es entsprechend lockerer
    und setzt den Sessionmodus selbst auf `update_only`. Beide Fallback-Validatoren tolerieren
    unbekannte Felder bewusst — die Antwort kommt per Definition von einem neueren Panel, und ein
    strikter Key-Check wäre genau der Fehler, den dieser Pfad heilt. Vertrauensgrenze bleibt die
    Signatur des Bundles, nicht die Session. Zwei Bremsen: ein Versuch pro Boot (`selfHealAttempted`)
    und **ein Neustart pro Zielversion**, persistiert in Resource-KVP (`wails:selfheal:version`),
    gelöscht erst nach einer erfolgreichen vollen Session. Ohne die zweite Bremse würde ein defektes
    Bundle die gesamte Flotte in eine Update-Neustart-Schleife legen.
    **Die Selbstheilung rettet einen additiven Settings-Schlüssel nicht.** Ist das Panel voraus und
    existiert kein neueres signiertes Bundle, endet sie mit `protocol_upgrade_required` und das Gate
    bleibt zu — genau der Verlauf am 2026-08-30 und 2026-08-31. Der Schutz dagegen ist die
    Allowlist-Invariante im Bypass-Abschnitt weiter unten, nicht dieser Pfad.
- **Control-Plane-Crypto v5 (Stand 2026-09-22, von Claude; noch nie gegen einen echten FXServer
  getestet).** `AUTH_PROTOCOL_VERSION` ist 5. Der `/auth`-Handshake und jeder WebSocket-Frame danach
  sind zusätzlich TLS-unabhängig verschlüsselt/authentifiziert
  (`Panel/apps/ingress-api/src/control-plane-crypto.ts`, gespiegelt in `ingress.js`).
  Bedrohungsmodell: kein Man-in-the-middle auf der Leitung (das deckt TLS), sondern ein Angreifer, der
  die FXServer-Box selbst kontrolliert und sich eine eigene, vom OS akzeptierte Root-CA installiert —
  TLS setzt dem nichts entgegen. Die Schicht kommt **zusätzlich** zur v3-Architektur (kein dauerhaftes
  Secret, kein License-Key, IP-Pinning als Trust-Boundary, Session-Token single-use per `GETDEL`),
  nicht anstelle davon. Designverlauf: Commits `4882f2e`, `7afc061`, `ec7170f`, `862ae6a`, `3d2b3cc`.
  - **Ablauf.** `POST /auth/challenge`: Client schickt einen flüchtigen X25519-Public-Key + eine
    `requestId` (32 Hex-Zeichen). `ingress-api` erzeugt ein eigenes flüchtiges X25519-Paar, berechnet das
    ECDH-Secret und signiert die Exchange-Antwort mit einem **separaten** Ed25519-Schlüssel
    (`CONTROL_PLANE_SIGNING_PRIVATE_KEY`, bewusst nicht `UPDATE_SIGNING_PRIVATE_KEY` — der stärker
    exponierte `ingress-api`-Prozess braucht den Release-Signing-Key nie). Der Client verifiziert die
    Signatur gegen das in `ingress.js` verdrahtete `CONTROL_PLANE_SIGNING_PUBLIC_KEY`, **bevor** er dem
    Exchange vertraut — das schließt die Root-CA-MITM-Lücke. Beide Seiten leiten per HKDF-SHA256 getrennte
    Richtungsschlüssel ab: `http:request`/`http:response` für den einen `/auth`-Roundtrip, `ws:c2s`/
    `ws:s2c` (mit eigenen Nonce-Präfixen) für die WS-Session.
  - **`/auth` selbst.** Der Auth-Body (`version`, `protocolVersion`, `policySchemaVersion`, `bootId`,
    optional `serverName`) reist AES-256-GCM-verschlüsselt als Envelope `{version, exchangeId, nonce,
    ciphertext}` (`handleEncryptedAuth`). Realer HTTP-Status und Body jeder Antwort — Erfolg UND jeder
    Fehler (`rate_limited`, `no_license_for_ip`, `policy_schema_upgrade_required`, ...) — reisen
    INNERHALB des verschlüsselten Envelopes; die äußere HTTP-Antwort ist immer 200. Der Status gehört
    bewusst nicht in die AAD: die ist ungeschützt lesbar und würde Erfolg/Fehlerart verraten.
  - **WS-Frames.** Jeder Frame läuft durch `controlPlaneSealFrame`/`controlPlaneOpenFrame` (Client) bzw.
    das `ws.ts`-Gegenstück: Format-Versionsbyte + rohes AES-256-GCM-Ciphertext+Tag, **binär**, bewusst
    nicht Base64-in-JSON (der 4/3-Overhead hätte das signierte Update-Bundle an die Empfangsgrenze
    gedrückt, siehe Vier-Zahlen-Vertrag zur Bundle-Größe). Die Sequenznummer wird nie übertragen; beide
    Seiten zählen unabhängig, ein falscher Zähler lässt die Entschlüsselung fehlschlagen.
  - **Downgrade-Schutz.** Ein Klartext-Request, der `protocolVersion === AUTH_PROTOCOL_VERSION` behauptet,
    aber außerhalb des Envelopes ankommt, gilt als Downgrade-Versuch: `control_plane_required` (400),
    NICHT der 426-`protocol_upgrade_required`-Pfad, nie Session-/Policy-Daten. Der Guard sitzt als eigene
    `if`-Verzweigung **vor** `protocolError()` (ein reiner Zahlenvergleich kann das nicht ausdrücken).
  - **Der v3-Legacy-Update-Pfad bleibt unverändert.** `LEGACY_UPDATE_PROTOCOL_VERSION = 3` und der
    strikte `{version, serverName?}`-Body bleiben Klartext; eine echt alte Resource heilt weiter wie oben
    beschrieben. `ingress.js` synthetisiert für diesen Pfad `protocolVersion: AUTH_PROTOCOL_VERSION` in
    das `result` an `server.lua`, damit dessen Hard-Check auch für eine `update_only`-Session durchläuft.
  - **Die Protokollversion ist ein Dreiervertrag.** `server.lua`s `connect()` validiert hart
    `result.protocolVersion ~= 5`; dieser Literal muss synchron mit `AUTH_PROTOCOL_VERSION` in
    `auth-protocol.ts` UND `ingress.js` bleiben. Ein Auseinanderlaufen lässt JEDE Authentifizierung mit
    `malformed_authenticated_configuration` scheitern und `resyncAfterControlPlaneFault` auslösen
    (dieselbe Fehlerklasse wie der Vier-Stellen-Vertrag im Bypass-Abschnitt). Beim nächsten
    Versionsbump alle drei Stellen grep-prüfen, nicht nur zwei.
  - **Getestet:** `scripts/test-control-plane-crypto.mjs` (Node-Serverseite gegen das echte, sandboxed
    geladene `ingress.js`: Happy Path, falscher Signaturschlüssel, manipuliertes Feld, WS-Replay,
    Bit-Flip), die ingress-api-Vitest-Suite und `tsc --noEmit`. **Nie gegen einen echten FXServer.** Vor
    jedem Kundeneinsatz zwingend: (1) FXServer-Livetest des vollständigen `/auth/challenge` → `/auth` →
    WS-Handshakes; (2) Signing-Key: seit `862ae6a` steht ein echter Public Key in `ingress.js`, der
    Private Key liegt nur lokal in `Panel/apps/ingress-api/.env` (gitignored) und muss separat in die
    Produktions-`ingress-api` ausgerollt werden (`Panel/.env.production.example`/
    `docker-compose.prod.yml` erwarten ihn als `CONTROL_PLANE_SIGNING_PRIVATE_KEY`); (3) danach
    Luraph/js-confuser anwenden und den Handshake am obfuskierten Build erneut prüfen (der Interop-Test
    läuft nur gegen den Quellstand).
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
    `TriggerEvent('wails:internal:result', requestId, json)` zurück. `stuff/server/server.lua`s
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
  **Zwei getrennte Konstanten (Owner-Entscheidung 2026-10-02, nach Regel Nr. 2 inkl. Beta-Lanes
  bestätigt):** `NEW_LICENSE_CONFIGURATION` (alles an außer `NEW_LICENSE_DISABLED_DETECTIONS` und
  Listen-Schaltern mit leerer Default-Liste) wird nur beim Anlegen einer Lizenz und vom
  Dashboard-Reset geschrieben. `DEFAULT_LICENSE_CONFIGURATION` bleibt komplett aus und füllt fehlende
  Keys bestehender Lizenzen auf. Nie den Fallback auf „an“ drehen: sonst schaltet jeder neue
  Detection-Key bei allen Bestandskunden still scharf (Regel Nr. 4). Der JSONB-Datenbankdefault
  bleibt bewusst „alles aus“ (fail-safe, keine Migration).
  **Stand 2026-10-21 (Owner-Entscheidung nach Regel Nr. 2 mit Doppelbestätigung, nicht ausgerollt,
  braucht einen Panel-Deploy):** `NEW_LICENSE_DISABLED_DETECTIONS` ist nur noch
  `CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS` (`SpawnVehicle`, `SpawnObject`, `SpawnPed`). Neue Lizenzen und
  der Dashboard-Reset starten damit mit **jeder** Detection aus `UNVERIFIED_DETECTIONS` (Beta-Badge
  bleibt, ausdrücklich auch `AntiNoCombatDamages`/`AntiNoRecoil` nach ihrem Live-Fehlban) sowie
  `Invisible` und `AntiInternalCheatV1/V3/V4` an. Aus bleiben nur das Spawn-Trio, die
  Listen-Schalter mit leerer Default-Liste und die beiden Beta-*Settings* Auto Clientloader und Anti ESP
  (eigene Settings mit Default `false`, keine Detection-Keys). Das Spawn-Trio cancelt und bannt
  **jedes** client-erzeugte Netzwerk-Entity, weil ein Entity-Intent nur über den server-seitigen Export
  `ObserveInstalledAction` (oder txAdmin) entsteht; `ESX.Game.SpawnVehicle` (Standard bei Garage/Shop)
  bekommt nie Provenance. Nur für Server, die alles server-seitig spawnen. **Bewusst akzeptiertes
  Risiko:** die Beta-Detections liefen nie gegen ehrliche Spieler in Masse; am 2026-10-03 gab es mit
  dieser Art Default 17 Fehlbans in drei Tagen auf einer neuen Lizenz. Bestandslizenzen bleiben
  unverändert (der Fallback bleibt „aus“, Regel Nr. 4). Ein Fehlban-Befund heißt: den Schlüssel in
  `NEW_LICENSE_DISABLED_DETECTIONS` aufnehmen und das Panel neu ausrollen. Test:
  `license-configuration.test.ts`.
- **Produktions-Deploy und Wartungsseite (Stand 2026-10-03).** Vor den Containern sitzt in
  Produktion **Apache** (`/etc/apache2/sites-available/wails.conf`: `wailsac.eu` → web auf
  `127.0.0.1:3001`, `api.wailsac.eu` → server auf `:3000`, `ingress.wailsac.eu` → `:3002`), nicht
  Caddy; `Panel/Caddyfile.prod.example` ist eine nie benutzte Vorlage. `dist/Panel/deploy.bat
  [dienste]` reicht optional `SERVICES` durch (z. B. `server web`): dann werden nur diese Container
  ersetzt, coturn bleibt, `current` wandert nicht. Solange `web` oder `server` dabei sind, zeigt
  `wailsac.eu` nur vom Container-Tausch bis zum bestandenen Health-Check (Owner-Vorgabe 2026-10-04;
  Backup, Migration und Build laufen bei erreichbarer Seite) `Panel/maintenance/index.html` (nach
  `/srv/wails-panel/maintenance/` kopiert, Apache-Block in `dist/Panel/apache-wailsac-maintenance.conf`):
  das Skript schreibt `status.json` mit Schritten und Restzeit aus den gemessenen Dauern des letzten
  Deploys (`/srv/wails-panel/maintenance-state/`), ein EXIT-Trap löscht sie auf jedem Ausgang. Die
  web-Health-Prüfung läuft deshalb direkt auf `127.0.0.1:3001`. Dieselbe Seite ist Apaches Fehlerseite
  für 502/503/504 auf `wailsac.eu`. `api.`/`ingress.wailsac.eu` bekommen sie nie.
  `deploy-remote.sh` behält nur die zehn neuesten `*.sql.gz`-Deploy-Backups. Die Langzeitkopie
  ist das tägliche `wails-drive-backup.timer` nach Google Drive. Postgres läuft mit eigenem Tuning
  und `pg_stat_statements` (`command:` in `docker-compose.prod.yml`). Eine Änderung daran greift erst
  nach `up -d --no-deps postgres` aus `current`, kein App-Deploy startet Postgres neu. Dev-Logs
  (`dev_log_batches`) löscht der Ingress-Wartungsjob nach 14 Tagen (Owner-Entscheidung 2026-10-03).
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
- **Players (Live-Tab), Map:** ebenfalls echt. Der Live-State-Block in `server.lua` (früher
  `live-state.lua`) broadcastet alle 2s Position/Health/Ping/Status jedes verbundenen Spielers rein
  server-seitig (OneSync, kein Client-Roundtrip). WS-Message-Typ `playerState` → Redis
  `license:{id}:live-players` (`EX 10`, bewusst kein Postgres, siehe `handlePlayerState` in
  `apps/ingress-api/src/handlers.ts`) → `players:live` an den Browser (`apps/web/lib/use-live-channel.ts`).
  Map: seit 2026-10-21 eine 3D-Karte statt der Leaflet-Karte (`/dashboard/server/[id]/map`, Eintrag
  „Map“ in der Server-Navigation). Dieselben Tile-Assets (`apps/web/public/map-tiles/{atlas,grid,satelite}`,
  318 MB – bewusst 1:1 übernommene Bilder), dazu three.js. Aufbau in `apps/web/lib/map3d/`:
  `world.ts` (Szenenraum in Metern, x Ost, z Süd, y Höhe; Kachelmathematik; ein Test pinnt die
  Übereinstimmung mit `lib/map/coordinate-utils.ts`), `terrain-layer.ts` (Quadtree-LOD über die Kacheln
  der Stufen 0–5, Fallback auf die nächste fertige Elternkachel, Skirts gegen Risse, LRU-Cache von 420
  Texturen), `shaders.ts`, `lighting.ts` (Tag, Goldene Stunde, Nacht), `player-layer.ts` (Spieler als Punkte
  konstanter Bildschirmgröße, Trails, Namensschilder über CSS2D, Glättung zwischen den 2-s-Updates;
  Treffer-Erkennung im Bildschirmraum, nicht per Raycast), `groups.ts` (Hotspots), `engine.ts` (Kamera,
  Flüge, Picking), UI in `components/map3d/`. **Blickkegel:** hinter jedem Punkt liegt ein Fächer in die
  Richtung des `heading` (GTA-Heading läuft gegen den Uhrzeigersinn: 0 Nord, 90 West, `headingDirection` in
  `world.ts`, getestet). Er ist ein gedrehter Point-Sprite: der Vertex-Shader projiziert die Blickrichtung
  auf den Bildschirm und gibt den Winkel weiter, so folgt der Kegel jeder Kamera-Drehung und -Neigung wie bei
  Apple Karten. Sichtbar bis etwa 6,5 km Kamera-Abstand (davor ausgeblendet), beim gewählten Spieler immer;
  Tote haben keinen, Hotspot-Mitglieder einen roten; abschaltbar mit „Facing“ im Layer-Panel.
  **Falle:** `half` ist in GLSL ein reserviertes Wort, nie als Variablenname im Shader.
  **Hotspots (2026-10-21):** Spieler, die höchstens `hotspot` Meter (Standard 70, Regler 0–300, 0 = aus, im
  Layer-Panel) voneinander entfernt stehen, bilden verkettet eine Gruppe; ihre Punkte werden rot, dazu eine
  rote Glut mit Zähler, und die Spielerliste markiert sie. Gerechnet wird in `groups.ts` (reine Funktion,
  getestet), derselbe Aufruf speist die Karte und das Dock. **Klick auf einen Punkt** öffnet im Dock
  (`player-dock.tsx`) denselben `StreamViewer` wie Multistream (Live-Bild, Ban/Kick, Stats) samt
  Infos und den Mitspielern des Hotspots; der Stream startet erst nach 700 ms Ruhe der Auswahl, damit
  schnelles Durchklicken nicht pro Punkt eine Aufnahme beim Spieler startet, und lässt sich im Dock abschalten. three.js und die Engine laden nur auf dieser Seite (`next/dynamic`,
  `ssr: false`). Die alte `components/gta-map.tsx` wird nicht mehr benutzt.
  **Das Relief ist geschätzt, nicht gemessen.** Es gibt im Repo keine Höhendaten. `heights.bin` unter
  `public/map-heights/` (Uint16 little endian, Zeile 0 = Norden, skaliert zwischen `minZ`/`maxZ` aus
  `heights.json`, 1024², Wasser negativ, Land ≥ 0,6 m) erzeugt `apps/web/scripts/map-heights/derive-heights.mjs`
  aus dem Wasserumriss des Atlas, dem Kontrast und der Helligkeit der Satellitenbilder und einer Rangfolge
  der zerklüfteten Flächen: Gebirge im Norden, Vinewood Hills, flaches Los Santos stimmen grob, Einzelheiten
  nicht. Spieler-Pins sitzen deshalb immer auf der gezeichneten Oberfläche (ihre Höhe zählt nur, wenn sie
  mehr als 90 m darüber liegen), und `heights.json` trägt `"source": "estimated"`, das HUD zeigt dann
  „Estimated“. Echte Höhen (ein In-Game-Scan mit `GetGroundZFor_3dCoord`) ersetzen die Datei ohne
  Codeänderung; mit `"source": "measured"` verschwindet die Kennzeichnung. Fehlt die Datei, läuft die Karte
  flach. **Nie auf einer schwachen GPU gemessen**, in der Vorschau lief sie in Software-Rendering.
- **Models-Vorschaubilder (2026-10-21):** Fahrzeuge, Peds und Waffen laden ihr Bild live von
  `docs.fivem.net` (nichts wird gespeichert oder weiterverteilt); dafür steht dieser eine Host in der
  `img-src` der CSP (`lib/content-security-policy.ts`, ein Test pinnt die Liste der fremden Bild-Hosts) und die
  Anfrage geht ohne Referrer raus. Objekte haben keine adressierbare Bildquelle: `gta-objects.xyz`, die alte
  Quelle, leitet inzwischen auf eine Werbedomain um und darf **nicht** wieder in die CSP; die Vorschau-IDs der
  PlebMasters Forge sind undurchsichtig (nicht der Namens-Hash). Objekte zeigen eine Platzhalter-Kachel und im
  Dialog einen Link auf die Forge-Suche.
- **Identifier-Lookup (2026-10-21):** das Feld schlägt nach zwei Buchstaben Spieler vor (`usePlayerSuggestions`,
  derselbe `/players?search=`-Endpunkt mit `limit=8`, 180 ms entprellt); ein Vorschlag sucht den Spieler über
  seine License. Die Ergebnisse sind Karten (`components/player-lookup-card.tsx`).
- **Spieler-Screenshots / Live-Karten (2026-10-21, von Claude; Owner-Auftrag, keine Detection; Panel in
  `37581fb`, Resource-Seite nicht ausgerollt, nie auf einem FXServer oder echten Client gelaufen).** Der
  Live-Tab der Players-Seite zeigt jeden Spieler als kleine Karte wie eine Multistream-Kachel (Bild,
  FPS/Ping/Status, Name, Health, Fahrzeug oder Waffe); ein Klick öffnet einen Dialog mit Stream, Fakten und der
  3D-Karte, die dem Spieler folgt. Die Tabelle bleibt hinter einem Cards/List-Schalter. Das Bild ist ein
  Ingame-Screenshot alle 10 s, **nur solange ein Panel-Browser den Live-Tab offen hat**:
  * **Lease statt Dauerbetrieb.** Der Browser erneuert bei sichtbarem Tab zur halben Laufzeit (~22 s)
    `POST /licenses/:id/screenshots/lease` (45 s Laufzeit); `apps/server` schiebt sie als bestätigten Downstream-Typ `screenshot:lease` (höchstens
    einmal pro 10 s und Lizenz) an die Resource. Ohne Lease fordert `server.lua` nichts an; sie läuft nach
    ihrer Laufzeit von selbst ab (die Resource nimmt höchstens 120 s an). Die Route ist vom Audit-Ledger und vom Admin-Discord-Kanal
    ausgenommen, sonst schriebe jede offene Seite eine Zeile pro Erneuerung.
  * **Resource.** Der Block „Own closure“ hinter dem Watermark-Handler in `server.lua` (`P.screenshots`) fragt
    reihum jeden zugelassenen Spieler mit bereitem Transport alle 10 s an (ein Request pro 125 ms, also höchstens
    480/min; das Panel-Budget `playerScreenshot` in `work-rate-limits.ts` muss darüber bleiben, der Test pinnt es).
    Der Request trägt eine Nonce (`wailsRoutingSecret`) als verschlüsseltes `screenshot_request`; `client.lua`
    reicht sie an die NUI, `web/ui.js` zeichnet den gemeinsamen Capture auf 480×270, kodiert JPEG (Qualität
    0,6 → 0,26, bis ≤ 40 KiB) und liefert über den NUI-Callback `screenshot_result` zurück (Page-Capability und
    Nonce werden geprüft, eine Antwort pro Request). Weiter als `secureSend('screenshot', …, 'bulk', …,
    'latent')`; der Server prüft Nonce, Connection-Epoch, Lease, Alphabet und Größe erneut, höchstens sechs
    Uploads gleichzeitig, und gibt das Bild über `wailsSendPlayerScreenshot` an das Panel. Ein leerer Frame
    (Fade, Ladebildschirm) wird nach dem normalen Intervall neu versucht, ein Capture-Fehler nach 30 s.
    Die Capture wird nur über `stopCapturingIfIdle()` freigegeben (30 s nach der letzten Anfrage) und berührt
    weder Viewer noch Qualitätswechsel oder Evidence.
  * **Panel-Seite.** `ingress-api` prüft JPEG-Magic (`FF D8 FF … FF D9`, höchstens 40 KiB), gleicht gegen den
    Live-Roster ab und legt das Bild zwei Minuten in Redis ab. **Nichts davon geht nach Postgres oder in den
    Evidence-Store.** Über den Realtime-Kanal reist nur der Stempel (Server-ID, Epoch, Boot-ID, Zeit) als
    `player:screenshot`, gesperrt wie der Roster über `PLAYERS_LOOKUP`; `apps/server` liefert die Bytes und
    lehnt jede Anfrage ab, deren Epoch oder Boot-ID nicht zum Stempel passt, damit eine wiederverwendete
    FiveM-ID nie das Bild des Vorgängers zeigt.
  * **Vierstellenvertrag der Nachrichtenart `screenshot`:** `secureSend` in `client.lua`, `KIND_LIMITS` in
    `ingress.js` (64 KiB, Burst 3; ein Überlauf ist `screenshot_rate_exceeded`, nur Log, nie Session-Ersatz),
    `secureMessageHandlers` plus `RATE_LIMITS.screenshot` in `server.lua`. Das Push-Typ-Paar ist
    `ALLOWED_DOWNSTREAM_PUSH_TYPES` (`ingress.js`) und die Listen in `downstream-delivery.ts` und `hub.ts`. Das Base64-Limit
    54616 steht in `packages/types`, `server.lua`, `client.lua` und `ingress.js` und wird von
    `scripts/test-player-screenshots.mjs` verglichen (echte Lua-VM für Scheduler und Relay, Mutationen).
  * **Version gate.** `SCREENSHOT_MIN_VERSION` in `packages/types` ist `0.4.51` (Owner-Angabe 2026-10-21): das Panel
    erneuert nur für Server ab dieser Version eine Lease; ältere Resources ignorieren den unbekannten
    Push-Typ ohnehin. **Das Release mit der Resource-Seite muss genau diese Version (oder höher) tragen; erst
    Resource ausrollen, dann Panel** (Regel Nr. 4).
  * **Offen:** (1) `/privacy` (`lib/privacy-content.ts`) nennt nur Ban-Evidence, nicht diese Live-Bilder (zwei
    Minuten Redis, nur für Staff mit Spielerzugriff); der Satz gehört mit dem Resource-Release hinein, nicht
    vorher. (2) Kosten des zusätzlichen Capture-Betriebs auf schwacher GPU/CPU ungemessen: der Capture läuft
    bis 30 s nach der letzten Anfrage, also nur während ein Panel-Browser die Seite offen hat.
    (3) Livetest nötig: dass der gemeinsame Capture ein lesbares Bild liefert (`checkGameViewHealth`) und dass
    ein Join mit offener Seite keine `Secure client transport failed`-Meldung auslöst.
- **Globe und erlaubte Länder (2026-10-22, von Claude; Owner-Auftrag, die Länder-Sperre mit Doppelbestätigung nach
  Regel Nr. 2; committet, nicht deployt, nie gegen einen FXServer oder einen echten Spieler gelaufen).** Seite
  `/dashboard/server/[serverId]/globe` unter „Map“ (MapLibre-Globus, Natural-Earth-Länder, Flaggen lokal):
  * **Datenfluss ohne Resource-Release.** Der Roster-Sync beim Join (`handlePlayers`, trägt den `ip:`-Identifier)
    ruft `recordPlayerGeo` (`ingress-api/src/globe-store.ts`): DB-IP Lite City (`@ip-location-db/dbip-city-mmdb`,
    CC BY 4.0, ~134 MB, wird beim ersten Lookup vollständig in den Speicher geladen, `lib/geo.ts`) liefert Land und
    Stadtpunkt; der Punkt wird deterministisch (SHA-256 aus Lizenz-ID und IP) um höchstens 3 km verschoben
    (`blurPoint`), gezeichnet wird ein 5-km-Gebiet. Ablage nur in Redis (`globeGeoKey`/`globeVpnKey`/`globeJoinsKey`/
    `globeSeenKey` in `@wails/types`), nie die IP, nie Postgres. Ein nicht platzierbarer Spieler (private IP, nicht
    gelistet) bekommt keinen Punkt und löscht einen früheren.
  * **Recent joins zählen ab dem eigenen Join.** `handlePlayerState` ruft beim ersten Auftauchen `recordGlobeJoin`
    (Zeit der Panel-Uhr, ZSET); `seen` (Lizenz|Epoch|BootId) verhindert, dass ein Ingress-Reconnect oder ein
    abgelaufener Live-Snapshot einen noch verbundenen Spieler neu „joinen“ lässt. 15 Minuten
    (`GLOBE_RECENT_JOIN_WINDOW_MS`) ab `joinedAt`, pro Spieler, kein globales Leeren; `recent` im Snapshot kommt
    nur aus diesem Record. Spieler, die schon vor dem Panel-Deploy online waren, haben bis zum Rejoin keinen Punkt.
  * **VPN-Dreieck ist reine Anzeige.** `lib/vpn-check.ts` fragt dieselbe Quelle wie der Anti-VPN
    (`blackbox.ipinfo.app`) für jeden Join, **unabhängig vom `AntiVPN`-Schalter**, Antwort 6 h pro IP-Digest im Cache,
    höchstens 6 parallel (64 Warteschlange), jeder Fehler heißt „unbekannt“, nie ein Block. **Datenschutz:**
    Spieler-IPs gehen damit auch bei Servern mit ausgeschaltetem Anti-VPN von unserer Infrastruktur an einen
    Drittdienst; `/privacy` nennt das.
  * **Statistik:** Joins = `PlayerSession.joinedAt`, Bans = `Ban.bannedAt`, Kicks = AuditEvent
    `POST /api/licenses/:id/live-players/:n/kick` mit 200. **Nur Panel-Kicks**: Kicks der Resource (Kick-only,
    Heartbeat) haben keine Panel-Spur.
  * **`RuntimeLicenseSettings.AllowedCountries`** (leer = aus, nie auf der Leitung; nie Default „an“, Regel Nr. 4).
    Vier-Stellen-Vertrag erfüllt (`ingress.js` Allowlist und Validator, `server.lua` `validateRuntimeSettings` mit
    Obergrenze `seen > 28`, seit `BlockedIPs` `seen > 29`, `licenses.ts`, `license-configuration.ts`), zusätzlich `OWNER_ONLY`. Gespeichert wird über
    `PUT /licenses/:id/globe/allowed-countries` (Owner oder Plattform-Admin, Policy-Pfad mit Revision), gesendet nur
    an Resources ab `ALLOWED_COUNTRIES_SETTING_MIN_VERSION` (**steht auf 0.4.52, beim Release auf die echte
    Versionsnummer setzen; erst Resource, dann Panel**).
  * **Join-Block** in `playerConnecting` hinter AntiSteamBan, im Bypass-ausnehmbaren Block: `connectionCountryAllowed`
    fragt über die neue Ingress-Nachricht `lookupCountry` (`ws-protocol.ts`, `ws.ts`, `work-rate-limits.ts` 600/min,
    `wailsLookupCountry` in `ingress.js`) das Land der Endpoint-IP. **Jede Unsicherheit lässt den Spieler rein**
    (kein Endpoint, Timeout, Fehler, Land unbekannt, lokales Budget 240/min ausgeschöpft); lokal Cache 5 min/2048
    Einträge. Das lokale Budget und der Cache existieren, weil das Panel einen Socket bei Überschreiten seines
    Arbeitsbudgets schließt. Test: `scripts/test-country-gate.mjs` (echte Lua-VM, 11 Mutationen).
  * **Offen:** Livetest des Join-Blocks auf einem FXServer; GeoIP ist nicht exakt (Mobilfunk/CGNAT, WARP, Starlink
    landen im falschen Land und sperren ehrliche Spieler aus); Speicher (~140 MB RSS) und Image-Größe von
    ingress-api; CARTO-Lizenz für Style und Vektorkacheln im kommerziellen Betrieb ungeprüft; Kosovo und andere
    Gebiete ohne eigenen ISO-Code in Natural Earth; die Karte wurde nie auf schwacher GPU gemessen.
- **Block custom IPs (Stand 2026-10-23, von Claude; Owner-Auftrag, Join-Sperre mit Doppelbestätigung nach Regel Nr. 2;
  committet, nicht deployt, nie gegen einen FXServer gelaufen).** Listenfeld „Block custom IPs“ unter „Block VPN
  connections“ (Configuration > Connection management), derselbe Listen-Editor wie die übrigen Listen
  (`ListOptionEditor`, Modus `ipAddresses`: Add, Clear All, Einfügen mit Komma/Zeilenumbruch, höchstens 256 Einträge).
  * **Nur genaue IPv4-Adressen, kein CIDR, kein IPv6** (Entwurf von Claude, vom Owner bestätigt; ein Tippfehler in einem
    Netz könnte sonst ein ganzes Land aussperren, und das IPv6-Format von `GetPlayerEndpoint` ist ungeprüft). Eine Form,
    die die Resource nicht kennt, wird nicht gespeichert statt still nie zu treffen. Die Prüfung steht an vier Stellen und
    `scripts/test-ip-block.mjs` hält sie gegen dasselbe Korpus gleich: `isIpv4Address` (`packages/types/src/ip-block.ts`),
    `licenses.ts`, der Validator in `ingress.js` und `validateRuntimeSettings` in `server.lua`. Kanonische Schreibweise
    ohne führende Nullen.
  * **`RuntimeLicenseSettings.BlockedIPs`** (leer = aus, nie auf der Leitung; nie Default „an“, Regel Nr. 4).
    Vier-Stellen-Vertrag erfüllt, zusätzlich `OWNER_ONLY` (IPs sind personenbezogen; ein delegiertes
    CONFIGURATION-Mitglied sieht die Liste schreibgeschützt und kann sie nicht ändern). Gesendet nur an Resources ab
    `BLOCKED_IPS_SETTING_MIN_VERSION` (**0.4.80**, die erste veröffentlichte Resource mit `BlockedIPs`; 0.4.60 vom
    2026-10-22 kennt den Schlüssel nicht und hätte bei 0.4.53 den Snapshot abgelehnt).
  * **Join-Block** in `playerConnecting` direkt hinter AntiConnectionDupe und **vor** dem VPN-Lookup, im
    Bypass-ausnehmbaren Block (eine Bypass-Gruppe nimmt Staff aus, damit niemand sich selbst aussperrt):
    `connectionIpBlocked` vergleicht `GetPlayerEndpoint` mit der Liste (Set pro Listen-Tabelle, jeder Snapshot bringt eine
    neue). Kein Lookup und kein Netzwerkaufruf, also kein Timeout. Akzeptierte Formen des Endpoints: `a.b.c.d`,
    `a.b.c.d:port`, `::ffff:a.b.c.d`. **Jede Unsicherheit lässt den Spieler rein** (kein Endpoint, IPv6, unlesbar). Die
    Ablehnung nennt weder IP noch Liste. Wirkt nur auf neue Verbindungen, nie auf bereits verbundene Spieler.
  * **Offen:** Livetest auf einem FXServer (liefert `GetPlayerEndpoint` hinter Cloudflare/Tunnel die Proxy-Adresse, dann
    sperrt ein Eintrag alle dahinter); geteilte, mobile und CGNAT-Adressen sperren Unbeteiligte mit aus; die
    Versionsnummer ist ein Platzhalter. Test: `scripts/test-ip-block.mjs` (echte Lua-VM, 9 Mutationen), Panel-Tests in
    `policy.test.ts`, `license-configuration.test.ts`, `licenses-settings-hardening.test.ts`, `owner-settings.test.tsx`.
- **Multistream:** implementiert, aber **noch nicht gegen einen echten verbundenen Spieler getestet** –
  höchstes technisches Risiko im ganzen Feature. Video-Quelle ist `Wails/web/ui.js` (NUI-Page,
  `ui_page 'web/ui.html'`) mit einem reverse-engineerten WebGL-Trick ohne natives Modul und ohne externe
  Resource-Abhängigkeit: ein WebGL-Context mit `desynchronized: true` plus die exakte Sequenz
  `gl.texParameterf(TEXTURE_2D, TEXTURE_WRAP_T, ...)` (`CLAMP_TO_EDGE` → `MIRRORED_REPEAT` → `REPEAT` →
  zurück zu `CLAMP_TO_EDGE`) auf einer Platzhaltertextur bringt FiveMs NUI-Compositor dazu, die Textur
  mit dem laufenden Spiel-Frame zu befüllen; `canvas.captureStream(24)` liefert daraus einen
  `MediaStream`. Die Technik stammt aus einem funktionierenden Vorgängerprojekt (Quelle direkt gelesen)
  und ist bewusst nah am Original übernommen; Signaling, Relay und React-Player sind neu geschrieben.
  Signaling: Browser → `apps/server` (`POST /licenses/:id/webrtc/*`) → Redis `license:{id}:downstream`
  (Gegenrichtung zu `license:{id}:events`) → `apps/ingress-api` (`Map<licenseId, WebSocket>`) →
  `ingress.js` (`TriggerEvent('wails:push:<type>', ...)`, Gegenstück zu `wails:internal:result`) →
  WebRTC-Block in `server.lua` routet an genau den Zielspieler (`TriggerClientEvent`, nie Broadcast) →
  `client.lua` → NUI. Rückweg über `license:{id}:events`. TURN: selbst gehosteter coturn
  (`docker-compose.yml`, `use-auth-secret`, HMAC-SHA1-Ephemeral-Credentials in
  `apps/server/src/lib/turn-credentials.ts`). Downstream-Kanal und TURN sind Ende-zu-Ende verifiziert,
  `web/ui.js` nur syntaxgeprüft.
  Seite: Spielerliste rechts als durchsuchbares Panel, Video-Grid links passt sich der Stream-Anzahl an
  (1 → große Einzelansicht, mehr → gestuftes Grid), max. 16 gleichzeitige Streams hart begrenzt.
  Sichtbare Karten bleiben bis zum ersten **decodierten** Videoframe im Ladezustand; ein SDP-Track oder
  eine verbundene PeerConnection allein beendet den zwölfsekündigen Verbindungsversuch nicht.
  Versteckte Heartbeat-Probes behalten ihren Transport-only-Vertrag. Der letzte NUI-Viewer plant eine
  serialisierte Idle-Freigabe mit erneuter Prüfung der aktiven und anlaufenden Streams, statt die
  Capture-Quelle unnötig auf 720p umzubauen. Die Seite ist nur per `tsc --noEmit`/`eslint` geprüft, kein
  echter Browser-Test.
  **TURN-Kapazität (2026-10-22, von Claude; nicht ausgerollt, nie gegen einen FXServer gelaufen).** Der Viewer
  nutzt seit `9b4ec3e1` nur noch das Relay (`iceTransportPolicy: relay`), Multistream hängt damit allein an
  coturn. Ein `iceCandidatePoolSize` über 0 öffnet beim Erzeugen der PeerConnection so viele TURN-Allocations
  (gemessen in Chromium 152: 10 statt 1) und coturn hatte nur 41 Relay-Ports: wenige Streams ließen den
  Viewer ohne Relay-Kandidaten, nur der 12-s-Timeout meldete das. Heute: Pool 0 auf Viewer und NUI,
  Relay-Range 49160-49359 (`docker-compose.prod.yml`, Test pinnt Range und Publish gemeinsam), der Viewer
  bricht ohne Relay-Kandidat sofort ab (`failure: "no_relay"`), wartet vor dem dritten Versuch 2 s und hat
  einen Retry-Knopf statt „Please refresh the panel“; alle Signaling-Aufrufe haben ein 10-s-Timeout, weil
  ein hängender Stop sonst den nächsten Start desselben Spielers blockiert (`pendingStops`). Die NUI beendet
  einen Stream, der 40 s nach dem Start nicht `connected` ist (`STREAM_CONNECT_DEADLINE_MS`, Backstop für einen
  verlorenen Stop, sonst hielt er Capture, Server-Slot und TURN-Ports bis zum Spielneustart), und `server.lua`
  räumt bei erreichtem Limit (4 pro Spieler) den ältesten Stream ab 20 s Alter ab, statt jeden Start still
  abzulehnen. **Ausrollen:** Panel-Web zuerst (Pool 0 und Retry wirken sofort), coturn-Recreate trennt laufende
  Streams und braucht die Firewall-Freigabe der ganzen Range auf dem Host, NUI/`server.lua` erst mit dem
  nächsten Resource-Release. **Offen:** Livetest, ob FiveMs CEF den Pool genauso anlegt; coturn-Logs
  (Allocation-Fehler 508) zeigen, ob die Range bei euch wirklich voll war.
  **Gemessener Befund, der „kein Bild“ trotz dieser Änderungen erklärt (2026-10-22, von Claude, aus dem Heimnetz des
  Owners; die Pool-/Port-Theorie war nicht der Blocker).** `turn:<host>:3478` antwortet über **UDP nicht** (STUN-Binding
  und Allocate ohne Zugangsdaten: keine Antwort, während öffentliche STUN-Server im selben Netz sofort antworten; ein
  Chromium sammelt 7 s lang nichts) und über **TCP sofort** (401 mit Realm `wailsac.eu`, 190 ms). Der Viewer hat seit
  `9b4ec3e1` nur Relay-Kandidaten und fragte die URL ohne `?transport=tcp`; ein Browser fällt von UDP nie selbst auf
  TCP zurück, also bekam er null Kandidaten und die Verhandlung konnte nie zustande kommen. Heute: `turnUrls()`
  (`turn-credentials.ts`) bietet UDP und `?transport=tcp` als zwei URLs desselben Servers, und der Viewer gibt nach 5 s
  ohne Relay-Kandidat endgültig auf (`failure: "no_relay"`, kein Retry, Hinweis in der Konsole).
  `scripts/probe-turn.mjs <host>` prüft von jedem Netz aus UDP/TCP-Binding und die 401-Antwort. **Offen und
  Infrastruktur (Regel Nr. 4):** warum UDP 3478 nicht ankommt (Provider-/Host-Firewall, Docker-Publish) ist nicht
  geklärt, und ob die UDP-Relay-Ports 49160-49359 aus dem Netz eines Spielers erreichbar sind, ist ungeprüft; TCP
  trägt nur die Steuerverbindung zum Relay, die Medien laufen über dessen UDP-Port.

**Öffentliche Startseite auf Englisch und Deutsch (2026-10-29, von Claude; Owner-Auftrag für SEO; nicht deployt).** `/` und
`/de` rendern dieselbe Komponente `components/landing/landing-page.tsx`; alle Texte beider Sprachen (Hero, FAQ, Zugang,
Nav, Footer) stehen nur in `components/landing/copy.ts`. Wer einen englischen Text ändert, zieht den deutschen mit
(`lib/seo.test.ts` prüft gleiche FAQ-Struktur). `proxy.ts` setzt `x-lang`, das Root-Layout liest es für `<html lang>`.
`LANGUAGE_VERSIONS` in `lib/seo.ts` liefert hreflang für Metadaten und Sitemap, beide Startseiten tragen FAQPage-Daten.
Für kundensichtbare Texte gilt dieselbe Grenze wie überall: nie erklären, wie erkannt wird. Search Console für die Domain
`wailsac.eu` läuft im Google-Konto des Owners, die Sitemap ist dort seit 2026-10-29 eingereicht.

**Panel in mehreren Sprachen (Stand 2026-11-12, von Claude; Owner-Auftrag; nur Panel-Web, committet, nicht
deployt, nie mit echten Daten im Dashboard gesehen).** Das Panel zeigt sich in der Sprache des Browsers
(`navigator.languages`, erster Treffer nach Hauptsprache, `pt-BR` ist `pt`; nichts Passendes heißt Englisch). Im
Account-Menü unten links steht der Punkt „Language“ (Untermenü: „Automatic“ und die Sprachen in ihrer eigenen
Schreibweise); die Wahl liegt in `localStorage` (`wails-language`), nicht am Konto, gilt also pro Browser.
Sprachen: Englisch (Quelltext), Deutsch, Französisch, Spanisch, Portugiesisch (brasilianisch), Italienisch,
Niederländisch, Polnisch, Türkisch, Russisch (`LANGUAGES` in `lib/i18n/languages.ts`).
- **Die englischen Texte bleiben in den Komponenten.** Mehrere Tests lesen sie von dort (Bot-Wissen gegen die
  Configuration-Seite, `test-wails-security.mjs` gegen die Docs-Seite, `/privacy`-Fristen). Deshalb gibt es kein
  `t("key")`: `lib/i18n/dom-translator.ts` beobachtet die fertige Seite (`MutationObserver` auf `document.body`) und
  ersetzt einen Text, einen `placeholder`, `title`, `aria-label` oder `alt`, wenn sein englischer Wortlaut ein
  Schlüssel des Wörterbuchs ist. Was nicht im Wörterbuch steht, bleibt wie es ist: Spielernamen, Konsolenzeilen und
  Ban-Gründe sind keine UI-Texte und treffen nie.
- **Nur Zuweisungen, nie Umbau.** Die Schicht setzt `nodeValue` bzw. ein Attribut an Knoten, die React erzeugt hat; sie
  fügt nichts ein, umhüllt nichts und entfernt nichts (das Umhüllen ist der Grund, warum Seiten unter
  Browser-Übersetzern abstürzen). Schreibt React später einen neuen Text in den Knoten, sieht der Observer das und
  übersetzt erneut. Pro Knoten merkt sie sich Quelle und angewandten Wert (`WeakMap`); ein Sprachwechsel übersetzt
  immer vom englischen Wortlaut aus, Englisch stellt ihn wieder her.
- **Nie übersetzt:** `script`, `style`, `textarea`, `code`, `pre`, `kbd`, `samp`, alles unter `translate="no"` oder
  `.notranslate`. Ein Daten-Bereich, der doch einmal falsch getroffen wird, bekommt `translate="no"`.
- **Muster.** Texte mit Einsetzung (`Showing the ${n} most recent.`) stehen als `Showing the {0} most recent.` im
  Wörterbuch. Ein Muster mit nur einem festen Wort (`Kick {0}`, `Ban {0}`, `Until {0}`) gilt nur in Attributen und in
  Bedienelementen (`button`, `a`, `label`, Überschriften, Menüpunkte, Toasts), nie in Fließtext: sonst würde eine
  Logzeile „Kick requested by …“ zu „requested by … kicken“.
- **Ausgenommene Seiten** (`isTranslatablePath`): `/` und `/de` (eigene Sprachfassungen in `copy.ts`), `/shop`,
  `/tos`, `/privacy`, `/dashboard/tos` (Rechtstexte bleiben im geschriebenen Wortlaut). Dort stellt die Schicht alles
  auf Englisch zurück.
- **Wörterbücher:** `lib/i18n/dictionaries/<code>.json`, flach, Schlüssel = englischer Text. `lib/i18n/source.json`
  ist die Liste aller englischen UI-Texte, erzeugt von `scripts/i18n/extract-strings.mjs` (TypeScript-AST: JSX-Text,
  Fließtext-Literale außerhalb von `className`/`href`/Vergleichen/`cn()` usw., Template-Literale als Muster; ohne
  Landingpage, Rechtstexte, Datendateien und Tests). **Wer einen sichtbaren Text ändert oder hinzufügt:**
  `npm run i18n:extract` in `Panel/apps/web`, dann die neuen Schlüssel in jedem Wörterbuch ergänzen;
  `lib/i18n/dictionaries.test.ts` schlägt fehl, solange `source.json` nicht zum Code passt, ein Wörterbuch einen
  unbekannten Schlüssel hat oder Platzhalter fehlen. Ein nicht übersetzter Text ist kein Fehler, er bleibt englisch.
  `scripts/i18n/dictionary-tools.mjs` (`split`, `merge`, `check`) teilt die Quelle für Übersetzer in Stücke und prüft.
- **Für die Übersetzungen gilt dieselbe Grenze wie für jeden Kundentext:** nie mehr sagen als das Englische, nie
  erklären, wie erkannt wird. Die Wörterbücher wurden maschinell von Hilfs-Agenten erstellt und stichprobenartig
  gelesen, nicht von Muttersprachlern geprüft.
- **Grenzen.** (1) Satzteile um Code oder Namen herum werden einzeln übersetzt; in Sprachen mit anderer Wortstellung
  liest sich das stellenweise holprig. (2) Texte, die der Server liefert (API-Fehlermeldungen, Logzeilen), und die
  Resource-Konsole bleiben englisch. (3) Öffentliche, serverseitig gerenderte Seiten (`/login`, `/docs`) erscheinen
  kurz englisch, bis das Wörterbuch geladen ist; das Dashboard rendert erst nach der Session und zeigt den Sprung
  kaum. (4) Datum und Zahlen folgen weiter `lib/format.ts`, nicht der gewählten Sprache. (5) Kein
  Rechts-nach-links-Layout, deshalb weder Arabisch noch Hebräisch. (6) Die Wahl gilt pro Browser, nicht pro Konto.
- **Discord-Profilbild:** `nav-user.tsx` bekam nur den Menüpunkt; `UserAvatar` und seine Aufrufe sind unverändert.
- Tests: `lib/i18n/languages.test.ts`, `dom-translator.test.ts`, `dictionaries.test.ts`,
  `components/nav-user.test.tsx` (Menüpunkt zwischen „Account“ und „Sign out“, Wahl wird gespeichert). Im Browser
  gesehen: `/login` und `/docs` auf Deutsch und Russisch, Code-Blöcke bleiben unberührt, „Automatic“ stellt zurück.
  Offen: das Dashboard mit Session (TODO.md).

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
der Konsolen-Block in `server.lua` ruft FXServers echtes `ExecuteCommand`-Native auf (kein
Output-Capture möglich, dokumentierte Einschränkung). Nutzt denselben generischen
`license:{id}:downstream`-Push-Kanal, der ursprünglich für Multistream gebaut wurde – unverändert
wiederverwendet, keine Änderung an `ingress-api`/`ingress.js` nötig.

**Multistream-Live-Aktionen:** Ban und Kick laufen aus der Stream-Karte über den bestätigten
`license:{id}:downstream`-Pfad (die Schaltfläche für die private Spielernachricht ist seit 2026-10-22 aus
dem Panel entfernt, `POST /licenses/:id/live-players/:n/message` und der Resource-Push `player:message`
bestehen unverändert weiter). Alle Aktionen binden die vollständige Live-
Identität `(serverId, playerLicense, connectionEpoch, resourceBootId)` erneut an den aktuellen
Spieler, bevor `server.lua` handelt; eine alte Browserkarte kann nach Wiederverwendung derselben
numerischen FiveM-ID kein neues Ziel treffen. `player:message` liefert höchstens 300 Zeichen über
die verschlüsselte, spielergebundene S2C-Control-Session an genau diesen Client. `client.lua`
validiert Absender und Text erneut und reicht beides ausschließlich an die lokale NUI weiter;
`web/ui.js` zeigt die Figma-basierte Wails-Nachrichtenkarte drei Sekunden lang an, ohne zusätzliche
Anführungszeichen um den Nachrichtentext. Es gibt weder
`chat:addMessage` noch einen `-1`-/Server-Broadcast.

**Spieler-Stats: Notizen, Ban-Land, Popover (Stand 2026-10-22, von Claude; Owner-Auftrag, keine Detection;
nur Panel, nicht deployt, nie mit echten Spielerdaten gelaufen).** Das „?“ der Stream-Karte (auch im
Map-Dock) öffnet das Stats-Popover unterhalb der **ganzen Karte** (`anchorRef` auf dem Card-Element,
Base-UI-`anchor`), nie über dem Live-Bild. Bans stehen erst nach „Show bans“ da und tragen das Land des
Servers, der gebannt hat (`serverCountry(ban.license.serverIp)`, nie Name oder Adresse). Gelistet werden die
neuesten `LIVE_PLAYER_BAN_LIST_LIMIT` (10), `globalBanCount` zählt alle; **in der DB wird nichts gelöscht**.
- **Notizen:** Modell `PlayerNote` (Migration `20261022120000_player_notes`, rein additiv: neue Tabelle
  `player_notes`; **vor dem Server-Deploy anwenden**, sonst scheitert der Stats-Endpunkt). Eine Notiz pro
  (Lizenz, `playerLicense`); andere Server sehen sie, wenn ihr Spieler denselben stabilen Identifier trägt
  (`stableValues`, dieselbe Menge wie beim Ban-Abgleich). Eine fremde Notiz trägt nur Text, Datum und das Land
  des Autor-Servers, nie Servername, Adresse oder Autor; die eigene zeigt den Panel-Usernamen. Schreiben
  (`PUT`/`DELETE /licenses/:id/live-players/:n/note`) braucht `MANAGE_BANS`, bindet die Live-Identität wie
  Ban/Kick und ist auf 20 Schreibvorgänge pro 10 min und Nutzer begrenzt (in-memory, ein Container).
  `checkPlayerNote` (`packages/types/src/player-note.ts`) gilt serverseitig verbindlich und im Dashboard vorab:
  200 Zeichen, eine Zeile, keine Links/Einladungen, keine Steuer-/Bidi-/Zero-Width-Zeichen, Schimpfwortfilter
  (EN, DE, einige weitere Sprachen; Leetspeak, Wiederholungen, gespreizte Buchstaben; mehrdeutige Wörter wie
  „dick“, „suka“, „mongo“ stehen bewusst nicht drin). Der Filter ist Best-Effort.
- **Übersetzung** läuft ausschließlich im Browser (Chromium `LanguageDetector`/`Translator`, `lib/translate.ts`):
  kein Drittdienst, kein Server-Aufruf, ohne diese APIs gibt es keinen Knopf. Ist das Erkennungsmodell noch nicht
  geladen, steht der Knopf an jeder Notiz und die Erkennung läuft erst beim Klick.
- **Map-UI:** `GLASS`, Layer-/Spieler-/Nav-Panels, Facts und Dock nutzen Theme-Tokens (`popover`, `border`,
  `secondary`, `accent`, `primary`, `destructive`, `muted-foreground`) statt `white`/`black`-Alphas und Hex-Rot;
  Meter: Health `--primary`, Armor `--chart-3`. `GLASS` gilt auch für die Globe-Panels, deren Innenfarben
  (`text-white/…`) unverändert blieben.
- **Offen:** `/privacy` nennt die Notizen noch nicht (Panel-Text, Owner entscheidet den Zeitpunkt); es gibt
  keinen Moderationsweg für fremde Notizen (nur per DB); die Oberfläche wurde nur mit vorbefülltem Query-Cache in
  einer Vorschau gesehen, nicht mit echten Daten; Übersetzung nur in Chromium.

**In-game Admin-Panel (Stand 2026-10-26, von Claude; Owner-Auftrag, keine Detection; nicht committet, nicht
ausgerollt, nie auf einem FXServer oder echten Client gelaufen).** F10 (Key-Mapping `wailspanel`) öffnet im Spiel
ein Menü nach dem Panel-Design (Mockup `test/ui/wails-ingame-admin/`): Overview, Players (Karten, Liste, History),
Multistream, Map, Globe, Bans, Lookup, Logs, dazu Spectate, Go to, Bring, Freeze, Heal/Revive, Kick, Ban, Unban.
- **Rechte kommen aus dem Panel, nicht aus einer ACE.** Neuer Wert `Permission.INGAME_PANEL` (Migration
  `20261026120000_ingame_panel_permission`, nur `ADD VALUE`), eigener Haken „In-game panel" auf der Admins-Seite.
  `ALL` schließt ihn bewusst nicht ein (`hasPermission`). Der Owner hat ihn immer. Ban und Unban brauchen
  zusätzlich `MANAGE_BANS` (oder `ALL`), Ban-Gründe und der Text von `detection`/`critical`-Logs dieselbe
  Admin-Stufe wie im Dashboard (Owner oder `MANAGE_ADMINS`). Zugeordnet wird über den `discord:`-Identifier des
  Spielers; wer FiveM nicht mit Discord verknüpft hat, bekommt das Menü nicht. Ein gebannter Panel-User fällt raus.
  Das Menü zeigt Lizenz-Identifier, Bans und Logs auch ohne `PLAYERS_LOOKUP`/`VIEW_LOGS`: wer den Haken setzt,
  gibt das frei.
- **Ablauf.** `ingress-api` beantwortet die neue Nachricht `ingameQuery` (`ingame.ts`, Arten `admins`, `lookup`,
  `history`, `logs`, `bans`, `globe`, `stats`, `turn`; Work-Budget 120/min). Die Resource holt die Admin-Liste
  alle 120 s und sofort nach dem Push `ingame:refresh`, den `apps/server` bei jeder Mitglieder-Änderung schickt.
  Ein entzogenes Recht schließt ein offenes Menü (`revoked`). Der Client schickt alles als verschlüsselte Art
  `ingame_admin` (`client.lua` NUI-Callback `ingame_request` mit Token pro Öffnung → `secureSend`); `server.lua`
  (`P.ingame`, eigene Closure) prüft bei **jeder** Nachricht Admission, Admin-Eintrag, offenes Menü derselben
  Connection-Epoch (30 s TTL, Keepalive 10 s) und bindet jedes Ziel über `resolveBoundPlayerTarget` (Server-ID,
  License, Epoch, Boot-ID). Die NUI-Seite entscheidet nichts. Ban läuft über `reportAndBanPlayer(…, 'Manuell',
  'In-game ban by <Admin>: <Grund>')`, Unban über `wailsUnban`, Kick über `DropPlayer`.
- **Profilbild und Name unten links (Owner-Bestätigung 2026-10-26 nach der Discord-Profilbild-Sperre, nur für
  genau diese Änderung).** Wie in der Panel-Sidebar: Panel-Username und `User.image`, das das Panel beim Lesen der
  Session selbst repariert. Nur Discord-CDN-URLs kommen durch (`ingameAvatar` in `@wails/types`, dieselbe Regel in
  `server.lua` `I.avatar` und `ui.js` `AVATAR_URL`), geladen direkt von `cdn.discordapp.com` (in der `img-src` von
  `ui.html`), nichts kopiert oder gecacht, ohne Bild bleiben die Initialen. Keine E-Mail wie im Panel: die
  Admin-Liste läuft über den FXServer des Kunden. `UserAvatar`, `hydrateSessionUserAvatar` und der Discord-Login
  sind unverändert.
- **Grants, nie Selbstschutz.** Spectate, Go to, Bring, Freeze und Heal laufen über kurze Wails-Grants
  (`movement`, `appearance`, `camera`, `protection`, ≤ 5 s, ≤ 8 Uses, beim Spectate alle 2 s erneuert). Nichts
  davon nimmt Heartbeat, Tamper oder Transport aus; der Spectate-Client nutzt nur gepinnte Natives in einem
  registrierten Thread, nie aus dem NUI-Callback.
- **Was nicht auf die Leitung geht.** Keine IP (Roster ohne IP-Feld, `isIngameVisibleIdentifier` filtert `ip:`),
  keine TURN-Credentials auf Anfrage der Seite (die Art `turn` fragt nur der Server selbst; `apps/server` legt
  sie alle 20 min nach Redis `ingame:turn`), Ban-Gründe und Detection-Logtexte werden pro Admin in `server.lua`
  entfernt. Das Panel liefert sie an die Resource des Owners; der Owner sieht sie dort ohnehin im Konsolen-Log.
- **Streams und Bilder.** Multistream und der Spieler-Dialog nutzen den bestehenden WebRTC-Pfad, die NUI-Seite
  des Admins ist der Viewer, auch für den eigenen Spieler (zum Testen allein auf einem Server; nur dann darf
  der Viewer den direkten lokalen Weg nehmen, sonst nur Relay, damit der Spieler die Admin-IP nie sieht). Eine
  Viewer schickt sein Angebot sofort und seine ICE-Kandidaten danach einzeln nach (`stream_ice`, wie der
  Panel-Viewer; ein fester Sammel-Timeout verlor über TCP erreichte Relay-Adressen). Eine
  Karte gilt erst als live, wenn Frames dekodiert werden (`getStats`), vorher zeigt sie den Verbindungsstand,
  nach 20 s den Grund (Spiel hat nie geantwortet, keine ICE-Verbindung, verbunden ohne Video)
  (`stream.ingameViewer`, höchstens 9 pro Admin, Antworten gehen über
  `P.ingameForwardStreamEvent` an den Admin statt ans Panel). Spielerkarten bekommen die Screenshots des
  bestehenden Schedulers über eine eigene In-game-Lease (30 s, `S.latest`, nur im Speicher), ohne Upload ans Panel.
- **Versionen.** `ingress.js` beantwortet `ingameQuery` erst, nachdem das Panel auf diesem Socket `ingame:refresh`
  geschickt hat; ein älteres Panel bekommt die unbekannte Art also nie (sonst Socket-Abbruch). Ältere Resources
  ignorieren den Push (`ignored unknown downstream push type`, seit 2026-07-25). Neue Push-Art steht in
  `ALLOWED_DOWNSTREAM_PUSH_TYPES`, `downstream-delivery.ts` und `hub.ts`; Rate-Klasse `ingameadmin` (40/10 s),
  `KIND_LIMITS.ingame_admin` (96 KiB, Burst 40, Überlauf nur Log). Das globale Query-Budget der Resource (60/min)
  muss unter dem Panel-Budget bleiben, der Test pinnt das.
- **Daten in `ui.js`.** Waffen-, Fahrzeug- und Länderdaten stehen als generierter Block in `ui.js`
  (`scripts/build-ingame-data.mjs`, `--check` läuft in `test:security`): die CSP der NUI-Seite erlaubt nur
  Bilder von `wailsac.eu` (Karten-Kacheln, Flaggen), kein Fetch von Skripten oder JSON.
- **Tests:** `scripts/test-ingame-admin.mjs` (Server-Block in echter Lua-VM, 15 Szenarien, 13 Mutationen,
  Verträge über alle Dateien), `ingame.test.ts`, `members.test.ts`, Admins-Seite. Die NUI-Seite lief nur gegen
  `test/ui/wails-ingame-admin/nui-harness.html` (gestubbte Antworten, echte WebRTC-Streams aus einem Canvas).
- **Erster Livetest (2026-10-26, Owner allein auf dem Testserver):** Menü, Rechte, Bild/Name laufen; der
  Multistream-Stream blieb schwarz. Messung dazu: UDP-Pakete an TURN 3478 kommen am Host an und werden ins
  coturn-Containernetz weitergeleitet (DNAT-Zähler steigt), coturn antwortet (conntrack ohne `UNREPLIED`), die
  Antwort erreicht das Netz des Owners aber nicht; seine Verbindung lief über eine VPN-/Rechenzentrums-Adresse.
  Die frühere Annahme „UDP kommt am Server nicht an“ stimmt also nicht, verloren geht der Rückweg. Ob das am VPN
  liegt oder bei jedem Spieler auftritt, ist offen; ohne funktionierenden Relay-Weg bleibt jeder fremde Stream
  schwarz (Relay ist für den In-game-Viewer Pflicht). Der Selbst-Stream umgeht das und testet nur die Video-Kette.
- **Offen (Livetest):** F10 und Fokus neben anderen NUI-Seiten (Telefon, Inventar) und dem `internalCheat`-Fokus,
  Spectate (Kollision, Ziel weit weg, Q/E), Streams aus dem Spiel heraus, Revive über `ClientReviveEvent`,
  Verhalten unter Luraph; Performance der NUI-Seite mit offenem Menü auf schwacher Hardware ist ungemessen.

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
FXServer gelaufen; Begründung `3c7b32f`, `044fd30`).** Schwebendes Wails-Logo + roter Text
`[WAILS-AC]`/„This Player was banned by our anticheat system" über einem eingesunkenen Clown-Hologramm
(`s_m_y_clown_01`, invincible/frozen/collision aus) mit zwei rotierenden Scan-Ringen, 10s sichtbar,
letzte 1,8s Fade. Anders als `ban_notify` geht das an **alle** verbundenen Spieler in ≤60m, nicht nur
an Bypass-Holder. Prototyp: `test/test_detections/[Not_Testet]/ban_hologram/`.
- **Trigger:** `reportAndBanPlayer` liest direkt nach `placePlayerInSoloSession(...)` per
  `Wails.GetTrustedPlayerState(src)` die OneSync-Position (nicht client-reported) und ruft pcall-gewrappt
  `WailsSessionSecurityPrivate.broadcastBanHologram(src, position)` — fire-and-forget, kann Timing/
  Evidence/Ban-Entscheidung nicht beeinflussen.
- **Broadcast:** `GetPlayers()` ohne den Gebannten, Abstand per Quadratvergleich gegen dessen
  Trusted-Position, Versand per bestehendem `sendSecureControl(..., 'ban_hologram', {x,y,z})` über den
  verschlüsselten Dynamic-Carrier — kein neues statisches Event, kein Rate-Bucket (seltenes Server-Push,
  wie `notifyGameplayBypassHolders`).
- **Client:** `secureControlHandlers.ban_hologram` läuft im NUI-Callback-Kontext, validiert nur NaN/Inf
  und schreibt **ausschließlich** `H.pendingPosition` — keine Native-Aufrufe, weil `protectNative`s
  `native-exec-unisolated`-Check jeden Aufruf einer `PROTECTED_EXEC_NATIVES`-Native außerhalb eines
  `threadRuntime.create`-Threads ablehnt.
  Genau ein registrierter Thread liest die Position, löscht den alten Clown und spawnt den neuen;
  dadurch race-frei.
- **Abschaltbar (2026-10-06, Owner-Auftrag, nicht ausgerollt):** `RuntimeLicenseSettings.BanHologram`
  (System settings, „Ban hologram“) unterdrückt nur den `broadcastBanHologram`-Aufruf, nie den Ban.
  Standard an; das Panel sendet ausschließlich ein explizites `false`, und nur an Resources ab
  `BAN_HOLOGRAM_SETTING_MIN_VERSION` (`@wails/types`, aktuell `0.4.26` — beim Release auf die echte
  Versionsnummer setzen). Vier-Stellen-Vertrag erfüllt, `server.lua`s Obergrenze `seen > 26`.
  Ausrollen: erst Resource, dann Panel (Regel Nr. 4).
- **Native-Exec-Guard:** `CreateRuntimeTxd`, `CreatePed`, `SetEntityInvincible`, `SetEntityCollision`,
  `FreezeEntityPosition`, `SetEntityAlpha`, `DeleteEntity` stehen in `PROTECTED_EXEC_NATIVES`; jeder
  Aufruf ist ein **literaler** `privatePinnedNative('Name')(...)` auf eigener Zeile — `native()`s
  zusätzlicher pcall-Frame ließe das Stack-Source-Gate scheitern, und `isCallSiteValid`/
  `doesLineContainString` braucht den Namen im Klartext auf der aufrufenden Zeile (ein generischer
  Helfer scheitert daran). Alle neuen Natives stehen zusätzlich in `PROTECTED_DYNAMIC_FUNCTION_NAMES`.
- **200-Locals-Grenze real getroffen:** alles (Konstanten, State, Helfer als `function H.name(...)`)
  hängt an EINER Feld-Tabelle `H` hinter genau einem block-gescopten Local. `Trusted.math.pi` wurde im
  `Trusted`-Capture-Block ergänzt (`test-wails-security.mjs` erzwingt einen Boot-Capture für jede
  `Trusted.math.X`-Referenz).
- **Logo:** `Wails/web/logo.png` als `files`-Eintrag in `fxmanifest.lua`, **nicht** in
  `UPDATE_REQUIRED_FILES`/dem signierten Bundle-Vertrag: ein Boot-Self-Update (`getUpdate`) liefert es
  nicht aus, nur Neuinstallation/Redeploy. Aufnahme bräuchte `UPDATE_REQUIRED_FILES`, `publishRelease`
  und den Integritätsbericht synchron — eine eigene, hier nicht getroffene Entscheidung.
  `publishRelease` wirft deshalb jede Datei außerhalb von `REQUIRED_RELEASE_FILES` vor dem Signieren
  raus: `validateUpdateFiles` lehnt sonst das ganze Bundle ab, und jeder Server hängt in „signed update
  preflight unavailable" (passiert mit 0.3.50, `logo.png` im Upload).
  **Das Logo kommt trotzdem auf selbst aktualisierte Server (2026-10-07, Owner-Auftrag; nie auf einem
  FXServer gelaufen):** ohne Datei zeichnet die Engine statt nichts eine blaue Platzhalter-Box. Der Bundle-
  Vertrag bleibt unangetastet (jede ältere Resource lehnt eine zehnte Datei ab). Stattdessen trägt
  `ingress.js` (reist mit jedem Update) ein 256-px-Logo als Base64 und schreibt es beim Laden nach
  `web/logo.png` (`ensureHologramLogoFile`), **nur** wenn die Datei fehlt oder unter 1 KiB ist; ein
  vorhandenes Logo, ein Symlink und ein Verzeichnis werden nie angefasst, geschrieben wird über eine
  Temp-Datei mit `wx` und Rename, und nichts davon kann den Boot abbrechen. Das Logo ist nie Teil von
  Integritäts-, Update- oder Interlock-Set. `client.lua` baut die Textur nur, wenn
  `LoadResourceFile` eine echte PNG liefert (`H.logoFileReady`), sonst hat das Hologramm kein Logo statt
  einer blauen Box. **Offen (nur Livetest):** ob FiveM die beim Resource-Start geschriebene Datei noch an
  Clients ausliefert oder erst nach dem nächsten Neustart — im ungünstigen Fall fehlt das Logo bis dahin
  (ohne Box). Test: `test-hologram-logo.mjs`.
- **Verifiziert:** `npm run test:security` + fengari-Compile beider Chunks. **Offen (nur Livetest):**
  Rendering von Logo/Textur, Clown-Optik, 60-m-Distanz in der Praxis, Native-Exec-Guard unter echtem
  Luraph-Build.

**Anti ESP (Stand 2026-10-07, von Claude; Owner-Auftrag; Beta, standardmäßig aus; nicht ausgerollt, nie
auf einem FXServer oder echten Client gelaufen).** Keine Detection (kein Report, kein Ban, nichts geht an
den Server zurück), deshalb ohne Doppelbestätigung nach Regel Nr. 2 umgesetzt: der Client versetzt die
**lokale Kopie** anderer Spieler auf `0,0,0`, solange sie nicht im Bild sind, damit ein ESP/Wallhack-
Overlay nichts Brauchbares zeichnet. Prototyp und Messungen kamen aus einem eigenständigen Skript.
- **Schalter:** `RuntimeLicenseSettings.AntiESP` (Panel → Configuration → Beta Features, direkt unter
  Auto Clientloader), Beta-Badge, sichtbare Performance-Warnzeile und eine Bestätigung mit drei
  Pflicht-Häkchen vor dem ersten Einschalten (Muster wie Auto Clientloader). Gleiche Polarität wie
  `AntiSteamBan`: nur ein explizites `true` geht auf die Leitung, nur an Resources ab
  `ANTI_ESP_SETTING_MIN_VERSION` (`@wails/types`, aktuell `0.4.27`, Owner-Vorgabe 2026-10-07;
  beim Release auf die echte Versionsnummer setzen, erst Resource, dann Panel). Vier-Stellen-Vertrag
  erfüllt (`ingress.js`, `server.lua` mit Obergrenze `seen > 27`, `routes/licenses.ts`,
  `license-configuration.ts`). Kein Detection-Key: `DEFAULT_LICENSE_CONFIGURATION` kennt ihn nicht,
  `NEW_LICENSE_*` greift nicht (neue Lizenzen starten ohnehin aus).
- **Zustellung:** `WailsSessionSecurityPrivate.pushAntiEsp` schickt `anti_esp {enabled}` über die
  verschlüsselte Control-Session (nach `transport_ready` und bei jedem Policy-Broadcast). Aus bedeutet:
  es wird **nie** ein Frame gesendet (nur wer ihn einmal an hatte, bekommt das `false`), eine unkonfigurierte
  Flotte sieht keine neue Nachricht. **Pro Spieler entschieden:** `enabled` ist false für jeden, den eine
  Panel-Bypass-Gruppe für `AntiESP` (oder `allDetections`) abdeckt; `AntiESP` ist dafür im Bypass-Picker
  wählbar. Staff und spectatende Admins sehen alle normal. Eine Bypass-Änderung kommt als Policy-Snapshot
  und schaltet live um; eine reine ACE-Mitgliedschaft ändert sich erst beim nächsten Push.
- **Client (`client.lua`, Block hinter dem Ban-Hologramm):** ein registrierter Thread, ein block-gescopter
  Local `E`. Läuft nur nach der Admission und pausiert bei Spectate, Cutscene und Charakterwechsel. Pro
  Durchlauf (`LOOP_WAIT_MS` 3) liest **ein** `pcall` alles (`E.sweep`) und sammelt nur die Handles; das
  gewachte `SetEntityCoords` ist ein literaler `privatePinnedNative`-Aufruf **außerhalb** jedes pcall
  (Native-Exec-Guard). Versteckte Spieler im Bild werden jeden Durchlauf behandelt, alle anderen nur jeden
  `CHECK_EVERY`-ten (7). **„Im Bild“ kommt aus `NetworkGetPlayerCoords`, nie aus `GetEntityCoords`/
  `IsEntityOnScreen`** am versteckten Ped: die lesen den Ursprung (gemessen: Entity `0,0,1`, Netzwerk-
  Position bleibt die echte). Fehlt das Native, ist das Gate aus und jeder Spieler wird jeden Durchlauf
  geschützt (korrekt, aber teurer). `MARGIN` (0,12) schützt kurz vor dem Bildrand. Alles Unlesbare/
  Unbekannte ist fail-open für den ESP-Schutz, **nie** fail-closed für den Spieler (ein `nil` bei
  `IsEntityVisible` versteckt niemanden). Wiederholte Sweep-Fehler (20 in 10 s) schalten das Feature bis
  zum nächsten Server-Schalten ab. `Trusted.IsAntiEspHidden(ped)` ist die einzige Schnittstelle nach außen:
  `AntiWallHits` urteilt nicht über ein Opfer, das gerade am Ursprung gehalten wird (sonst sähe die
  Sichtlinie „Map blockt jede Linie“ und bannte ehrliche Spieler).
- **Kosten (gemessen, Standalone-Skript, resmon, 100 simulierte Spieler, nicht unter Luraph):** ~0,3 ms
  im Leerlauf, ~0,6 ms wenn alle versteckt sind; real eher 20–60 Peds im Scope. Skaliert mit Spielerzahl
  und FPS. Deshalb Beta, Warnung im Panel und kein Default. Kostenhebel (jeweils Wirkung gegen Frame-Zeit):
  `CHECK_EVERY`, `MARGIN`, `LOOP_WAIT_MS`. In DevMode meldet der Client alle 5 s `anti-esp: peds= hides/s=
  passes/s= offscreen=` in den Dev-Log.
- **Bewusst akzeptiert/offen:** (1) Scripts, die `GetEntityCoords` auf andere Spieler lesen (Nametags,
  Interaktionen), sehen versteckte Spieler am Ursprung. (2) Ein Spieler, der hinter einer Ecke hervortritt,
  kann bis zu `CHECK_EVERY` Durchläufe (bei 250 FPS etwa 28 ms, bei 60 FPS etwa 115 ms) sichtbar sein.
  (3) Radar-, Off-Screen-Pfeil- und Listen-ESP schützt das nicht. (4) Andere Client-Lanes, die Positionen
  fremder Peds lesen (`SilentAim` über den Ped-Pool, `externalBodyNear` im NoClip-Worker), sind nicht auf
  das Feature abgestimmt; nur `AntiWallHits` ist es. (5) Schüsse auf einen Ped, der gerade am Ursprung
  gehalten wird, treffen die lokale Kopie nicht (Trefferregistrierung des Schützen). (6) Die Position
  `0,0,0` ist die einzig getestete: eine andere (Pier) hat Spieler dauerhaft hängen lassen, Ursache nicht
  geklärt. Test: `scripts/test-anti-esp.mjs` (echter Block in einer Lua-VM, 38 Fälle, drei Mutationen
  geprüft), Teil von `npm run test:security`.

**Wails-Konsolenbefehle und Ban-IDs (2026-08-02):** `wails` ohne Argument ist identisch zu
`wails help` und zeigt Resource-Version sowie `status` (seit 2026-11-12, siehe „Setup-Hilfe für Kunden“), `ban`, `unban`, `install` und `uninstall`. Die
Antworten werden sowohl in die FXServer-Konsole geschrieben als auch über den authentifizierten
Log-Pfad als Kategorie `Wails Command` in die Panel-Live-Konsole übertragen. `wails ban` nutzt
ausschließlich `reportAndBanPlayer`; es existiert keine zweite Ban-Pipeline. Jeder neue
Resource-Ban erhält vor dem ersten lokalen A/B-Spool-Commit eine UUID, die Offline-Replay und
Postgres-ACK unverändert überleben muss. Vorhandene Panel-Bans behalten ihre Prisma-ID. `wails
unban <banId>` ist lizenzgebunden, löscht gegebenenfalls das zugehörige Evidence-Verzeichnis,
widerruft den Ban per Soft-Delete und aktualisiert danach den lokalen Ban-Cache.

**Setup-Hilfe für Kunden (Stand 2026-11-12, von Claude; Owner-Auftrag „idiotenkompatibel“, keine Detection;
committet, nicht ausgerollt, nie auf einem FXServer gelaufen).** Ziel: ein Kunde, der bei der Installation etwas falsch
macht, liest in der Konsole, was fehlt und was er tun soll. Nichts davon entscheidet etwas: keine Meldung ändert Gate,
Kick, Ban, Tamper-Reaktion oder Protokoll.
- **Block `-- BEGIN setup guidance`** (`src/server/01-…`, hinter `emitSupportNotice`). `setupNote(code, detail, announce)`
  merkt sich genau einen **Blocker**, den der Owner selbst beheben kann: `folder_name`, `permissions`,
  `restart_required`, `no_license_for_ip`, `license_expired`, `license_banned`, `resource_outdated`,
  `license_server_unreachable`. `setupLines` liefert den Konsolentext dazu (nummerierte Schritte, bei fehlender IP die
  erkannte Adresse, nur `[0-9a-f:.]`, sonst `unknown`). `setupRefusal` bildet die Ablehnungscodes des Lizenzservers ab
  und läuft in `connect()` **vor** `attemptSelfHealUpdate`; damit erscheint die Erklärung auch, wenn eine Lizenz erst
  im laufenden Betrieb abläuft (vorher gab es sie nur beim ersten Verbindungsversuch nach dem Boot).
  `logInitialConnectFailure` überspringt, was schon angekündigt wurde (`failure.setupAnnounced`). Vorübergehende Fehler
  (`rate_limited`, Timeouts, `previous_session_active`) sind nie ein Blocker und lassen einen bestehenden stehen. Eine
  erfolgreiche Lizenzsitzung (`setupClear()` am Ende von `connect()`) löscht nur die fünf Lizenz-Blocker, nie Ordner
  oder `server.cfg`.
- **Erinnerung:** ein eigener Thread (`src/server/02-…`, direkt vor dem Boot-Thread, alle 15 s) ruft `setupRemind`:
  erste Wiederholung nach 60 s, dann dreimal alle 5 min, danach alle 30 min, solange der Blocker besteht. Die
  Startmeldung scrollt sonst zwischen den Start-Zeilen der übrigen Resources weg. **Der Thread steht bewusst nicht im
  Block:** `test-wails-security.mjs` führt den Bereich `supportGateRules` bis zum `wails:internal:result`-Handler in
  einer VM ohne `CreateThread` aus.
- **Fehlende `add_ace`-Zeile:** der Zweig im Prelude kehrt vor allem anderen zurück. Er druckt jetzt alle drei
  `server.cfg`-Zeilen samt Neustart-Hinweis, bei falschem Ordnernamen zusätzlich den Umbenennen-Hinweis, und wiederholt
  das über `Citizen.SetTimeout` im selben Takt (kein `CreateThread`: der Pin „ACE-Prüfung vor dem ersten Thread“ gilt
  weiter).
- **Falscher Ordnername:** vor dem unveränderten `reportServerTamper('resource renamed …')` stehen jetzt die
  Umbenennen-Schritte. Die Reaktion selbst (harter Lock, Meldeversuch ans Panel) ist nicht angefasst. Der Meldeversuch
  erreicht das Panel in diesem Fall ohnehin nicht, weil der Boot-Thread vor `connect()` endet.
- **`wails status`** (`printStatus` vor `RegisterCommand('wails'`, Faktenbau dort, Text in `setupReport(facts)`):
  Checkliste mit `[OK]`, `[!!]`, `[..]` für Ordnername, `server.cfg`, Lizenzserver, Ban-Liste, Script-Integration,
  Zahl der eingeschalteten Detections, dann „ACTIVE“ oder „NOT active“ mit genau einem Satz Schritte. Der Gate-Grund
  läuft durch `supportGateText`; die Auffang-Antwort (alles, was Tamper, Integrität oder Backdoor betrifft) wird
  **gar nicht** gedruckt, der Owner bekommt dann nur „warten, sonst Ticket“. Eine IP steht nur in der Ausgabe, solange
  der Server nicht verbunden ist, und geht damit nie über `writeCommandOutput` ins Panel. Ausgabe in Stücken zu
  höchstens 12 Zeilen (Grenze von `writeCommandOutput`).
- **Join-Meldung:** solange ein Blocker besteht, hängt die Ablehnung in `playerConnecting` die Zeile `Server owner: type
  "wails status" in the server console.` an. Jeder Spieler sieht sie; sie nennt keinen Grund.
- **Download-ZIP (Panel, `routes/versions.ts`):** alle Dateien liegen unter `Wails/`, daneben `READ-ME-FIRST.txt`
  (Englisch und Deutsch, CRLF, mit BOM für alte Windows-Editoren). Vorher lagen die Dateien lose im ZIP
  `Wails-v<Version>.zip`; „Entpacken nach …“ ergab den Ordner `Wails-v<Version>` und damit den Rename-Fall. Wer die
  neue ZIP in ein bestehendes `resources/Wails` entpackt, bekommt `Wails/Wails`; die alten Dateien laufen weiter, es
  geht nichts kaputt. Download-Seite: vier Schritte mit Kopier-Knopf für die `server.cfg`-Zeilen.
- **Was Wails nicht selbst melden kann:** fehlt OneSync oder ist das Artifact älter als 14317, startet FXServer die
  Resource wegen der Manifest-`dependencies` gar nicht; ebenso bei verschachteltem oder falsch benanntem Ordner, wenn
  `ensure Wails` ins Leere läuft. Das steht jetzt in Docs-Seite, `docs/customer-setup.md` und Bot-Wissen. Der alte Satz
  „ohne OneSync bleiben Spielerliste und Karte leer“ war falsch und ist entfernt. Den genauen FXServer-Wortlaut habe
  ich nicht gegen einen Server geprüft; die Texte zitieren ihn deshalb nicht.
- **Reihenfolge beim Ausrollen:** `printCommandHelp` → Docs-Seite → Bot-Wissen sind durch zwei Tests gekoppelt, deshalb
  steht `wails status` schon überall. Erst die Resource veröffentlichen, dann `deploy.bat server web` und den Bot neu
  starten (Regel Nr. 4). Bis dahin beantwortet eine alte Resource den Befehl mit „Unknown Wails command“; das Bot-Wissen
  sagt das dazu.
- **Bewusst nicht angefasst (Owner-Entscheidungen):** ein laufendes Analyse-Tool (Wireshark, Fiddler …) auf der
  Server-Maschine sperrt weiter die Lizenz, auch auf einem Heim-PC (`ENFORCE_SOFT_ENVIRONMENT_TAMPER` bleibt `false`);
  die drei `server.cfg`-Zeilen kann Wails nicht selbst eintragen, solange keine davon existiert; ein Einrichtungs-
  Assistent im Dashboard für einen Server, der sich noch nie verbunden hat, ist nicht gebaut.
- Tests: `scripts/test-setup-guidance.mjs` (ausgelieferte Blöcke in einer Lua-VM, 400 Fälle, 11 Mutationen; in
  `test:security`), `routes/versions.test.ts` (ZIP-Aufbau und Anleitung).

**Admin-Bereich:** Redemption-Key-Generierung (`/dashboard/admin/redemption-keys` — die
„Lizenzen“-Seite des Altprojekts meinte Redemption-Keys, nicht License-Datensätze), Nutzer-Rollenwechsel +
Hard-Delete (mit Selbstschutz-Guards und Blockade, solange der Nutzer Lizenzen besitzt – `License.ownerId`
hat keinen echten FK/Cascade), Lizenz-Sperren+Grund/IP-Reset/Laufzeit-Anpassung (Tabellenseite
„Lizenzen“, nicht die Karten-basierte „Server“-Seite), Coupons und Versionen, Live-System-Metrics
(`os`-Modul, CPU/RAM/Disk/Netzwerk) und eine Quick-Actions-Card auf dem Admin-Dashboard.

**Find customer (2026-10-27, von Claude; Owner-Auftrag, nur Panel, keine Detection; committet, nicht deployt, nie
gegen eine echte DB gelaufen).** Seite `/dashboard/admin/find-customer` (Sidebar „Find customer“ unter „Users“): eine
Suche über Discord-ID, Username, E-Mail, Servername, Lizenzschlüssel, Server-IP und Login-IP des Kunden, Stat-Kacheln
als Filter, Profil mit Discord-Karte, Servern und Aktivität, Aktionen direkt dort. Alles läuft über die bestehenden
Admin-Endpunkte (`toggle-ban`, `modify-duration`, `reset-ip`, Löschen); neu sind nur zwei lesende Routen in
`routes/admin-customers.ts` (`GET /admin/customers`, `GET /admin/customers/:userId`, hinter `requireAdmin`) und
`lookupDiscordProfile` in `lib/discord.ts`.
- **Discord-Daten** holt der Bot-Token: öffentliches Profil (Bild, Banner, Akzentfarbe, Badges), Mitgliedschaft auf
  unserem Server (Beitritt, Boost, Rollen; Rollenliste 5 min gecacht). Braucht `DISCORD_BOT_TOKEN` und
  `DISCORD_GUILD_ID` in der Server-Umgebung; fehlt etwas, nennt `status` den Grund und die Seite zeigt ihn an,
  statt zu raten. Bio, gemeinsame Server und Verknüpfungen sind für Bots nicht abrufbar. Das Erstellungsdatum steht
  in der Snowflake-ID (`discordSnowflakeTime`), ohne Anfrage.
- **Zugriff wird protokolliert:** das Öffnen eines Profils schreibt ein `AuditEvent` (`VIEW /api/admin/customers/<id>`,
  Profil zeigt E-Mail und Login-IP); ein Nachladen nach einer Aktion (`?refresh=1`) zählt nicht als zweiter Blick.
  **Nicht protokolliert** wird die Listensuche, auch die nach einer Kunden-IP. `/privacy` nennt weder die Anzeige der
  Login-IP noch die Suche danach; Text und Zeitpunkt entscheidet der Owner.
- **Grenzen der echten API, bewusst nicht umgangen:** ein Server mit Spielern oder Bans lässt sich nicht löschen
  (`409 server_has_history`, die Seite erklärt das und bietet Sperren an); ein Konto mit Servern lässt sich nicht
  löschen (`user_has_licenses`); die eigene Sperre/Löschung ist verboten; eine Account-Sperre hat keinen gespeicherten
  Grund (die Seite erfindet keinen). Eine Server-Sperre braucht mindestens 3 Zeichen Grund. Ein Cascade-Löschen von
  Servern mit Verlauf wäre eine eigene Owner-Entscheidung (Bans müssen weiter durchgesetzt werden).
- **Vor dem Deploy:** `deploy.bat server web` (Owner). Keine Migration, kein neuer Settings-Schlüssel, nichts davon
  erreicht die Resource-Flotte. Tests: `lib/admin-customers.test.ts`, `routes/admin-customers.test.ts`,
  `lib/discord.test.ts` (Profil), `components/admin-customers/admin-customers.test.ts`.

**Panel-Mail (Stand 2026-10-29, von Claude; Owner-Auftrag, keine Detection; nicht deployt, nie gegen den echten Mailserver gelaufen).**
Eigener Mailserver `mail.wailsac.eu` (docker-mailserver, eigenes Compose-Projekt `/opt/mailserver` auf dem Panel-Host, nicht im Repo; Passwörter nur in `/root/mailserver-credentials.txt`). Das Panel benutzt ihn über `apps/server/src/lib/mail/`, gestartet von `startMail()` in `index.ts`; ohne Mailbox-Passwort startet nichts.
- **Versand:** jede Mail ist zuerst eine Zeile in `mail_messages` (QUEUED), der Worker sendet alle 5 s per SMTP 465 mit der Mailbox als Login und als Envelope-From (Bounces landen deshalb in noreply@). Wiederholung nach 1 min … 6 h, nach 7 Versuchen FAILED; ein 5xx unserer eigenen Postfix-Annahme ist sofort FAILED. Ein Login-Fehler pausiert die Mailbox 30 min (SMTP und IMAP): sonst sperrt Fail2ban auf dem Mailserver das Panel aus. Automatische Mails höchstens 20 pro Minute, manuelle zuerst.
- **IMAP-Kopie:** noreply@, support@, postmaster@, je INBOX und Junk, alle 60 s, **nur lesend** (Read-only-Lock, nichts wird verschoben, markiert oder gelöscht; Löschen im Panel löscht nur die Kopie). Dedupe über Message-ID. Bounce (DSN) setzt das Original auf BOUNCED, ein harter Bounce (5.x.x) kommt nach `mail_suppressions`, automatische Mails überspringen die Adresse. DMARC-/TLS-Berichte sind `REPORT`.
- **Discord:** `DISCORD_WEBHOOK_MAIL_INBOUND` bekommt jede neue echte Mail (kein Spam, keine Berichte, nur ≤ 6 h alt, höchstens 10 pro Lauf, der Rest als eine Sammelkarte), `DISCORD_WEBHOOK_MAIL_OUTBOUND` manuell gesendete, fehlgeschlagene und gebouncte Mails. Die URLs stehen nur in der Prod-Env, nie im Repo.
- **Automatische Mails** (`templates.ts`, en/de, Text und HTML aus denselben Blöcken, alles escaped; wie im Panel nie Detection-Interna): immer `license_redeemed`, `member_added/updated/removed`, `team_changed` (nur wenn nicht der Owner selbst das Team geändert hat), `api_key_created` (API-Keys sind derzeit aus), `two_factor_changed` (über `lib/auth-events.ts`: die Web-App typprüft `auth.ts`, ein direkter Import zöge das Mailmodul dort mit hinein). Optional mit Standard an: `license_expiry` (7 Tage, 24 h, beendet; der Dedupe-Key enthält `expiresAt`, eine Verlängerung erinnert neu), `server_offline` (> 15 min, nur Ausfälle der letzten 6 h, höchstens eine pro Tag und Server), `protection_paused` (Konsolen-Kategorie `Protection gate`, höchstens eine pro Tag und Server). Opt-in: `weekly_digest` (montags ab 08:00 Berlin). **Massenbremse:** gehen ≥ 5 Server im selben 2-min-Fenster offline (bzw. ≥ 5 Gate-Meldungen in 10 min), gibt es keine Mail: das ist ein Panel-Deploy oder ein Release. Nur von Discord verifizierte Adressen, nie `@discord.invalid`. Optionale Mails nur mit `EMAIL_UNSUBSCRIBE_SECRET` (≥ 32 Zeichen), One-Click nach RFC 8058 unter `/email/unsubscribe` (außerhalb von `/api`; GET zeigt nur einen Knopf, damit Link-Scanner nichts abbestellen). `MAIL_AUTOMATIC=off` stoppt alle automatischen Mails, manuelle bleiben.
- **Admin-Postfach** `/dashboard/admin/mail`: Ordner, Suche, Konversation, Antworten/Weiterleiten von support@, Anhänge bis 10 MiB, Archiv, Spam, Retry, Löschen. Öffnen schreibt `VIEW /api/admin/mail/<id>` ins Audit; für Mail-Routen speichert der Audit-Ledger nur to, cc, Betreff und Textlänge, nie den Text. HTML-Mail läuft in einem iframe mit `sandbox` ohne Skripte und eigener CSP (nur `data:`-Bilder, keine Tracking-Pixel); Anhänge kommen immer als `application/octet-stream`-Download. Kunden stellen ihre Mails auf der Account-Seite ein (`email_preferences`).
- **Aufbewahrung** (`applyMailRetention`, alle 6 h): gesendete automatische Mails 12 Monate, Spam 30 Tage, Berichte und Bounces 90 Tage; `/privacy` Abschnitt 7 und 9 nennen das. Migration `20261028120000_panel_mail` ist rein additiv.
- **Mitbenutzer Wails Obfuscator (Stand 2026-10-29, Owner-Entscheidung; separates Repo, seit 2026-10-29 live).** Das Account-Backend von `obf.wailsac.eu` (`server/mail/` im Obfuscator-Repo) loggt sich mit denselben Passwörtern in noreply@ und support@ ein (nicht postmaster@), sendet von dort und kopiert beide Postfächer ebenfalls nur lesend. Seine Message-IDs enden auf `@obf.wailsac.eu`; Bounces und Antworten darauf sind seine, alles andere lässt er dem Panel. Ein Passwortwechsel an einem der beiden Postfächer muss deshalb auch in dessen `server/.env`, sonst laufen dort Login-Fehler auf (beide Seiten pausieren nach einem Fehlschlag 30 min). Das Obfuscator-Backend läuft auf dem Host, nicht im Docker-Netz, und erscheint deshalb als die öffentliche IP `5.175.192.21`; die steht seit 2026-10-29 neben `172.31.25.1` in Fail2bans `ignoreip` (`/opt/mailserver/docker-data/dms/config/fail2ban-jail.cf`).
- **Offen:** Livetest gegen den Mailserver aus dem `server`-Container (SMTP 465, IMAP 993, Absender-IP der Hairpin-Verbindung für Fail2ban). T-Online lehnt die IP noch ab (554, Freischaltung angefragt), Barracuda listet sie. Der erste Deploy schickt sofort Offline-Mails für Server, die in den letzten 6 h länger als 15 min offline gingen, und Erinnerungen für Lizenzen, die in ≤ 7 Tagen enden oder in den letzten 3 Tagen endeten.

**Discord-ID-Einladung:** `apps/server/src/lib/discord.ts` löst eine Discord-Snowflake-ID direkt
über die Discord-REST-API mit Bot-Token auf (kein discord.js-Client/Gateway nötig für einen
einzelnen Lookup). Braucht `DISCORD_BOT_TOKEN` in `apps/server/.env` (aktuell leer). Bewusst NICHT
übernommen: das Altprojekt-Feature "globalen Platzhalter-Account per Discord-ID anlegen" – das
neue `Member`-Schema erlaubt bereits `userId: null` + `discordId` direkt auf dem Member-Datensatz,
der Haupt-Anwendungsfall (Server-Einladung ohne bestehenden Account) ist damit schon abgedeckt.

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

**Was von der Native-Exec-Abwehr im ausgelieferten (Luraph-)Build wirklich läuft (2026-10-21).**
`obfuscatedClientArtifact` (`LPH_OBFUSCATED == true`, streng) schaltet in `protectNative` die 25-Frame-Stack-
Validierung (`gatherStack` + `validateNativeCallStack`: Aufrufstelle, Funktionskopf, Active-Lines, Callsite;
Meldungen `native-exec`, `exec-direct-*`) ab, weil Stack-Introspektion unter Virtualisierung nichts Belastbares
liefert. Beim Kunden gelten also nur: (1) die öffentlichen Slots der `PROTECTED_EXEC_NATIVES` (92 Stück) sind
Deny-Stubs (`return nil`, rufen nie die Native, **melden nichts**); (2) der private Wrapper führt nur in einer
registrierten Wails-Coroutine aus, sonst Tamper `native-exec-unisolated` (`protectPreResolvedNative` kennt von
vornherein nur diese Prüfung); (3) Schreibzugriffe auf die State-Bag-Tokens werden gemeldet; (4) die Watchdogs
setzen ersetzte Slots zurück (`native-exec-shadow`). Die Stack-Prüfung gibt es nur im Dev-Build. **Bekannte Lücke:**
Ein Aufruf eines Deny-Stubs aus injiziertem Code wird neutralisiert, aber nicht gesehen. Das zu schließen ist
Detection-Logik (Regel Nr. 2) und muss die Upvalue-Freiheit der Stubs wahren (Bootstrap-Check
`public-blocker-upvalue`). `scripts/test-prod-exec-path.mjs` fährt den echten Quelltext beider Wrapper mit
`LPH_OBFUSCATED` an und aus und pinnt genau diese Unterschiede (Mutationen geprüft).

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
`Wails.GetTrustedPlayerState` und darf nie für Detections/Bans verwendet werden. Ausnahmen: der Held-Weapon-Abgleich (`observeHeldWeaponClaim`/`judgeHeldWeaponMismatch`,
siehe „Held-Weapon-Abgleich“ im Waffen-Abschnitt) liest `live_state.weapon`, der
Telemetrie-Divergenz-Abgleich (`observeTelemetryDivergence`, siehe NoClip-/Tamper-Checks) liest
`live_state` Speed/Position/Health; zählen kann in beiden Fällen nur der Widerspruch des Claims durch
die eigenen Server-Reads, der Claim selbst nie. Rein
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
- **Panel-Schreiblast pro Join (2026-10-21, verlustfrei; nur Tests, nicht deployt).**
  `recordPlayerIdentifiers` setzt `isCurrent` nur noch bei Identifiern zurück, die nicht wiederkehren
  (`NOT OR`), statt alle abzuschalten und die wiederkehrenden gleich wieder einzuschalten: `isCurrent` ist
  indiziert, jede Umschaltung schrieb die Zeile in alle vier Indizes, zweimal je wiederkehrendem Identifier und
  Join. `dispatchPlayerConnection` (Discord) liest den Spieler und wartet bis zu 3 s auf Identifier nur noch,
  wenn es überhaupt ein Ziel gibt (`DISCORD_WEBHOOK_PLAYERS`, oder `EnableDiscordLogs` +
  `LogConnectionsToDiscord` + `ConnectionsWebhook`); der Audit-Eintrag bleibt unberührt.
  **Geprüft und bewusst nicht gebaut:** (a) `[type, value]` ist der einzige Index über `value` in
  `player_identifiers`/`ban_identifiers`/`ban_identifier_aliases`; Abfragen nach `value` ohne `type`
  (`findActiveBanIdentifierMatch` bei jedem Join) nutzen ihn ohne Skip-Scan nicht. `@@index([value])` ist
  additiv, baut auf großen Tabellen aber ohne `CONCURRENTLY` unter Schreibsperre und braucht einen Owner-
  Deploy-Termin (Regel Nr. 4). (b) `hydrateSessionUserAvatar` macht bei jedem `get-session` für eine eigene
  Discord-CDN-Adresse einen HEAD (3 s Timeout, ungecacht); der Pfad liegt in der geschützten Discord-
  Profilbild-Implementierung und darf nur nach der dort beschriebenen Doppelbestätigung angefasst werden.
  (c) Jeder offene Dashboard-Socket revalidiert alle 5 s mit drei Abfragen, nicht je Nutzer und Lizenz geteilt.
  (d) `handleGetBans` lädt alle Ban-Identifier und Aliase und kürzt erst im Speicher; ein DB-`take` wäre nicht
  exakt gleich, weil `toBanSnapshotEntry` ungültige Einträge überspringt, ohne sie zu zählen.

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
- **Ban-Evidence: 4s Nachlauf ab der Isolation, Video; Screenshot serverseitig aus Frame 1.**
  **Heute gibt es keinen Vorlauf:** der Recorder startet erst auf die serverseitige
  Capture-Anforderung, und die kommt nach der Isolation in den Solo-Bucket — das Video zeigt eine
  leere Welt, nicht die Tat (Owner-Beobachtung 2026-10-07, Panel-Screenshot eines Silent-Aim-Bans).
  Die Beschreibung eines 3s-Ring-Puffers unten ist der frühere Stand. **Optionaler Pre-Roll
  (2026-10-07, nicht ausgerollt, nie auf einem echten Client gelaufen):** `EVIDENCE_PREROLL_ENABLED`
  in `web/ui.js` (im Repo seit 2026-10-07 auf `true` für den Testbox-Lauf des Owners; vor einem
  Flotten-Release bewusst auf `false` zurücksetzen, der Test warnt solange er `true` ist). An: zwei
  `MediaRecorder`-Instanzen überlappen (Lebensdauer 2×`EVIDENCE_PREROLL_MIN_MS`, Start im Abstand
  `MIN`, Timer-Takt `MIN`, MIN = 3s), die ältere enthält also immer MIN…2×MIN Video. Ein Ban-Capture
  behält die **ältere** Instanz, verwirft die jüngere und nimmt `EVIDENCE_PREROLL_POST_MS` (1s) nach:
  ein gültiges WebM mit 3–6s Vorlauf + 1s Nachlauf (4–7s, nie gespleißt, jede Instanz mit eigener
  Chunk-Liste). Der Vorlauf rechnet ab dem Capture-Request, der erst nach der Isolation ankommt; ein
  WebM lässt sich clientseitig nicht auf eine exakte Länge schneiden (ein exakter Schnitt wäre
  ffmpeg in Ingress). Zwei Encoder gleichzeitig verdoppeln die Encoder-Last. Test:
  `test-evidence-preroll.mjs` (echter Lifecycle-Code, Fake-`MediaRecorder`). Evidence-Track und
  geteilte Idle-Capture teilen ein Preset, `PREROLL_PROFILE` in `web/ui.js` (aktuell 1280×720, 10 fps,
  800 kbit/s; die Capture darf nie kleiner als der Recorder sein, sonst wird nur hochskaliert, und sie
  rendert nicht mehr mit 720p/40fps, das würde mehr kosten als der Encoder). Gemessene Encoder-Last
  pro Instanz (Chromium 152, Ryzen 7 7700, synthetische Szenen, ein Kern): 854×480/10/400k 2,6 %,
  960×540/10/600k 3,5 %, 1280×720/10/800k 4,1 %, 1280×720/15/1000k 6,3 %, alte Evidence 720p/20/750k
  7,5 %. Clipgröße = Bitrate/8 × 4–7 s; der Upload läuft bei ~90 KB/s, je 100 kbit/s kommen etwa 0,6 s
  bis zum Kick dazu. **Nicht gemessen** und das eigentliche Risiko: Kosten der dauerhaften
  Frame-Beschaffung (NUI-Compositor-Kopie pro Frame) auf schwacher GPU/CPU. Erst auf einer Testbox mit
  resmon/FPS prüfen, dann als Lizenz-Opt-in (Vier-Stellen-Vertrag) statt Flotten-Default (Regel Nr. 4).
  **Der Screenshot zeigt den Moment der Solo-Session (2026-10-07, Owner-Auftrag; nie auf einem Client
  oder FXServer gelaufen).** Vorher war er der erste Frame des Clips und damit die leere Welt. Mit Pre-Roll
  steckt der Moment im Clip: `ui.js` merkt sich den Start jeder Recorder-Instanz
  (`evidenceRecorderStartedAt`, bei der Beförderung der jüngeren Instanz mitgezogen), nimmt beim Eintreffen
  der Capture-Anforderung (vor jedem `await`) die Uhr und schneidet `EVIDENCE_ISOLATION_LEAD_MS` (400 ms)
  davor: der Server hat den Spieler kurz vor dem Eintreffen isoliert, und die Welt leert sich beim Client erst
  nach demselben Weg. Den Offset reicht die Seite als Parameter des `mimeType` weiter
  (`video/webm;codecs=vp8;wails-iso=<ms>`), weil der `mimeType` auf jedem Hop nur auf 1–64 Zeichen geprüft
  und nie interpretiert wird — **kein neues Protokollfeld**, ein älteres Panel speichert die Zeichenkette und
  nimmt den ersten Frame. `ingress-api` liest ihn streng (`evidenceScreenshotOffsetMs`, 1–30000 ms, Parameter
  am Ende, sonst 0) und ruft ffmpeg mit `-ss` hinter `-i`; liefert das keinen Frame (Offset hinter dem Clip),
  folgt derselbe Aufruf ohne Offset. Ohne Pre-Roll, nach einem zurückgesetzten Recorder (ein Wiederholungs-
  Versuch) oder bei unplausiblem Wert gibt es keinen Parameter und der Screenshot bleibt der erste Frame.
  Grenzen: die 400 ms sind geschätzt, nicht gemessen (Ping und NUI-Weg schwanken), und es gibt den Moment
  nur, solange `EVIDENCE_PREROLL_ENABLED` an ist — im Repo derzeit `true` für die Testbox, vor einem
  Flotten-Release nach Regel Nr. 4 bewusst zu entscheiden. Test: `test-screenshot-isolation.mjs`,
  `handlers.test.ts`.
  Früherer Stand: `web/ui.js` hielt den Video-Ringbuffer in 500ms-Slices, fror bei der serverseitigen
  Capture-Anforderung die letzten 3 Sekunden ein und ergänzte 2 Sekunden Post-Roll. Läuft in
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
  Server-Log). Ein Heartbeat-Ausfall ist in jedem Fall nur Isolation plus Reconnect-Kick, nie
  Ban-Beweis (Code: `server.lua`, Heartbeat-Monitor, „reconnect-only and never durable ban
  evidence“; Stand 2026-10-08 korrigiert, die frühere Aussage „erst nach einem funktionierenden
  Roundtrip `AntiCheatTamper`“ gilt nicht mehr). Gebannt wird nur ein im authentifizierten
  Heartbeat-Payload gelatchter Tamper-Fund (etwa `global-native-slot:TriggerServerEvent`). Wer die
  Heartbeat-Lanes blockiert, bleibt bis zum Kick (~14–16 s) im Solo-Bucket und verliert nur seine
  Verbindung. Tamper-Enforcement cached die vorher
  erfassten Identifiers und droppt lokal vor dem externen Ingress-Roundtrip; die Panel-Persistierung
  läuft danach weiter, sodass API-Latenz die Entfernung nicht verzögert.
- **Admission-Handshake schnell getaktet, Entscheidung bleibt am Heartbeat (Stand 2026-09-23).**
  Bis zur Admission sendet der Client Heartbeat **und** `live_state` im 1-s-Takt statt 2 s (danach
  Heartbeat 5 s seit 2026-10-02, vorher 2 s; `live_state` bleibt seit 2026-09-27 bei 1 s, siehe „Server-Lanes"). Der Server schickt `wails:heartbeat:now` (server-source + Session-Token, ohne Daten),
  sobald `live_state` etabliert ist und sobald der Clientloader fertig ist; der Client sendet nach
  `ready` sofort. Ein vorgezogener Heartbeat liegt mindestens 250 ms nach dem vorigen. Ready,
  Bestätigung und Freigabe werden weiter ausschließlich im MAC-geprüften Heartbeat-Handler
  entschieden; die Schwellen (3 Heartbeats, 4 `live_state`-Frames) sind unverändert. Der Takt passt
  in die bestehenden Buckets (`livestate` 12/10 s, ingress 20/10 s, `heartbeat` 15/10 s); der
  Zähler-Budget-Check und die Pulse-Stall-Timeouts sind zeitbasiert. `test-wails-security.mjs`
  pinnt die Beziehungen. Nicht auf einem echten FXServer gemessen.
  Der Gameplay-Puls rückt erst vor, wenn **jeder** Gameplay-Worker einen Zyklus geschafft hat; `luaMenu`
  (8,5–11,5 s) hielt damit jeden Join ~10 s fest. Vor der Admission zykelt `luaMenu` deshalb jede Sekunde
  **ohne** Prüfung (Gameplay-Urteile zählen vorher ohnehin nicht), danach unverändert — so bleibt der
  2-in-25-s-Abstand von `confirm()` erhalten. Ein neuer langsamer Gameplay-Worker braucht dieselbe Behandlung.
  Seit 2026-10-02 auch `vanity`, `nativeInvariant` und `executorSampler` (danach ~5 s): 1 s bis zur
  Admission, ihre Prüfungen laufen dabei weiter (sie sind billig bzw. reine Telemetrie).
  **Die ersten Watchdog-Fenster laufen im Boot-Takt (2026-11-02, nicht ausgerollt, nie auf einem Client gelaufen).**
  Integritäts- und Native-Exec-Watchdog rücken ihren Puls nur am Ende eines 10-s-Fensters vor
  (`Trusted.WATCHDOG_SWEEP_PERIOD_MS`), und der Server nimmt die Basislinie beim ersten Heartbeat, also fast zeitgleich
  mit dem Start der Threads: jeder Join wartete ~10 s auf den ersten Puls (Dev-Logs vom 2026-11-01: `ready_issued`
  immer 10,1–10,4 s nach `first_heartbeat`, `bucket_released` nach 32–35 s). Die ersten fünf Fenster beider Threads laufen jetzt im Boot-Takt
  (`Trusted.WATCHDOG_BOOT_STEP_MS` 250 ms pro Tick statt 1250 ms, `Trusted.WATCHDOG_BOOT_WINDOWS` 5): alle zwei Sekunden ein
  voller Durchlauf, zehn Sekunden lang, danach im bisherigen 10-s-Takt (Owner-Vorgabe 2026-11-02). Dieselben Schritte, nichts
  entfällt, nur die ersten fünf Durchläufe liegen dichter (fünf Sweeps statt einer in den ersten 10 s nach dem Start).
  Erwartet ~6–8 s weniger bis zur Freigabe, dann bremsen `live_state` (4 Frames) und 3 Heartbeats; gemessen ist das nicht.
  `test-watchdog-cadence.mjs` pinnt die Umschaltung.
- **Maximale Reinladezeit in der Solo-Session: 500 s (Owner-Vorgabe 2026-10-14, vorher 180 s; „unendlich“
  wurde erwogen und bewusst nicht gebaut).** `TRANSPORT_INIT_TIMEOUT_MS` (Bootstrap-Fenster bis `ready`) und
  `HEARTBEAT_FIRST_MISS_GRACE_MS` (Zeit im strikten Solo-Bucket bis zum ersten Heartbeat) sind beide
  500000 und in `test-wails-security.mjs` gepinnt; beide müssen gemeinsam wandern, sonst feuert nur die
  andere Kick-Meldung zuerst. Der Spieler sitzt die ganze Zeit im Solo-Bucket, ein längeres Fenster kostet
  einen hängenden Client also nur den eigenen Join; der Ablauf ist weiterhin nur ein Kick, nie ein Ban.
  Der Solo-Bucket isoliert Welt, Entities und Population, **nicht** Server-Events an Kundenresources;
  deshalb gibt es weiter ein Ende statt eines unbegrenzten Wartens. Die abgeleitete Zählergrenze des ersten
  Heartbeats (`8 + 500000/2000` = 258) muss unter dem 320er Key-Batch bleiben, das prüft der Test. Der
  „(2)“-Kick sagt dem Spieler nicht, an welcher Stelle der Client hing; die Stufen-Logs stehen nur im
  DevMode, das Panel bekommt aber eine Support-Notiz (nächster Punkt).
- **Support-Notizen im Panel-Log (Stand 2026-10-17, von Claude; Diagnose-Infrastruktur, keine Detection;
  nie auf einem FXServer gelaufen).** Gate-Schließung, Join-Abweisung („temporarily unavailable“), der
  „(2)“-Kick und der „Client protection did not become ready“-Kick schreiben über `emitSupportNotice` je
  eine Warn-Zeile in die Panel-Konsole (Kategorien `Protection gate`, `Join refused`, `Bootstrap timeout`,
  `Readiness timeout`), damit Support ohne DevMode sieht, was ein Kunde erlebt hat. Der Gate-Grund geht nie
  roh ins Panel: `supportGateText` ist eine Whitelist betrieblicher Zustände (Lizenzserver nicht erreichbar,
  Ban-Liste, Policy-Resync, Update/Installer ausstehend, fehlende `server.cfg`-Rechte, Auth-Ablehnungscodes
  wie `no_license_for_ip`); alles andere — Tamper-Arten, Integritätspfade, Backdoor-Treffer — wird zu
  „Protection is paused; details are only available with DevMode enabled“. Alle Dashboard-Mitglieder sehen
  diese Zeilen, deshalb gilt dieselbe Grenze wie für jeden kundensichtbaren Text. Die zwei Kick-Notizen
  nennen das Fenster in Sekunden (180 vs. 500 verrät die Resource-Generation, ohne nach der Version zu
  fragen) und eine neutrale Stufenliste (`supportStageSummary`; interne Stufennamen und
  `security_pulses_ready` nie im Klartext). `ServerLog` wird nicht aufgeräumt, deshalb höchstens eine Notiz
  pro Kategorie und 5 Minuten; unterdrückte Ereignisse stehen als „(+N more …)“ in der nächsten.
  **Grenze:** `emitPanelLog` sendet nur über einen verbundenen Ingress-Socket. Ist der Lizenzserver selbst
  nicht erreichbar, kommt nichts an; dort sieht das Panel am Socket-Close ohnehin, dass der Server offline
  ist. Test: `test-wails-security.mjs` (echte Lua-VM für Whitelist, Throttle und Stufenliste, Quell-Pins für
  beide Kicks, drei Mutationen geprüft). Reicht nur über ein Resource-Release zu Kunden.
- **Ingress-Betreiberlog (Stand 2026-10-17, von Claude; nur Panel, wirkt für jede Resource-Version; nie
  deployt).** `ws.on("close")` in `apps/ingress-api/src/ws.ts` warf Close-Code und -Grund weg, und beim
  `/auth`-Rate-Limit stand nirgends, welches Limit anschlug (`auth-ip` 30/min, `auth-license` 20/min,
  `auth-failure` 6/min). Jetzt schreibt der Close-Handler eine Zeile `[ingress-ws] closed license=… code=…
  reason=… type=…` (`type` nennt die Nachrichtenart, die ein Budget gerissen hat) und `consumeRateLimit` eine
  Zeile `[ingress-auth] rate limited scope=… key=<Digest-Präfix>`, höchstens eine pro Limiter und Key und
  Minute. Beides nur in den Container-Log (`docker logs`), **nie** als `ServerLog`: Close-Gründe wie
  `anti_crack_violation` und die Limiter-Namen sind Protokoll-Interna, und Kunden lesen `ServerLog`. Keine
  IP in den Zeilen (IP-Scopes loggen nur ein Digest-Präfix), Peer-Text wird von Steuerzeichen befreit und
  gekürzt (`lib/diagnostic-log.ts`). Ein Server, der ein Budget reißt, wird mit 1008 getrennt und verbindet
  nach 250 ms Backoff neu: `server.lua` setzt den Backoff nach **jedem** erfolgreichen Reconnect auf den
  Anfangswert zurück, ein flatternder Server läuft also nahe am 20/min-Lizenzlimit (zwei Requests pro
  Handshake). Das ist beobachtet, nicht behoben. Test: `lib/diagnostic-log.test.ts` (inkl. drei Mutationen).
- **NUI-Start ist ein bestätigter Handshake.** `ui.js`s Secure-Transport-Block meldet sich erst nach
  installiertem Browser-Message-Listener über `secure_transport_browser_ready`; Lua puffert die
  Config bis dahin und sendet sie anschließend. Der Server startet Challenges ausschließlich nach
  einem verschlüsselten `transport_ready`. Kommt das innerhalb 30s nie, wird fail-closed gedroppt,
  aber niemals gebannt: fehlende CEF/WebCrypto-Kompatibilität ist kein Cheat-Beweis.
- **NUI-Callbacks haben ein Zeitlimit (Stand 2026-12-02, von Claude; Transport, keine Detection; nur Sandbox-Test,
  nie auf einem FXServer gelaufen, nicht ausgerollt).** `pumpSends` wartet vor jeder Sendung auf `controlQueue`, und jeder
  Control-Frame und jedes Paket endet in einem `fetch` an einen Lua-NUI-Callback. Ohne Zeitlimit hielt ein einziger nie
  beantworteter Callback den ganzen Client→Server-Kanal still, ohne Fehler: Crimelife, Spieler toestring, vier Joins mit
  erstem Heartbeat, `transport_ready`, zwei `routing secret confirmed`, danach kein Live-State, kein Holder, kein Heartbeat,
  Kick nach ~15 s mit `heartbeat_stale_all_channels`. Ein anderer Spieler lief zur selben Zeit durch. Jetzt laufen beide
  Wartestellen unter `NUI_CALL_TIMEOUT_MS` (12 s, darf `CLIENT_HEARTBEAT_MISS_THRESHOLD_MS` nicht überschreiten); ein
  hängender Control-Frame meldet `control_failed` mit `timeout:<Nachrichtentyp>`, ein hängendes Paket `send_failed` mit
  `timeout:packet:<Art>`, und die Warteschlange läuft weiter. `client.lua` reicht beide Codes unverändert über das statische
  `wails:clientProtocolFailure` am NUI vorbei weiter; der Server loggt `Client rejected an authoritative protection update:
  <code> (<detail>)` und trennt mit „Client protection update failed“. **Ob das toestrings Auslöser war, ist nicht belegt:**
  bleibt das Log trotz dieses Builds stumm, hängt die NUI-Seite selbst (CEF/GPU, etwa beim Pre-Roll-Start direkt nach
  `transport_ready` über `pushGameplayProof`), dann braucht es die `CitizenFX.log` des Spielers. Test:
  `scripts/test-nui-callback-timeout.mjs` (echter Transport-Block aus `ui.js` gegen den echten `ingress.js`, zwei Mutationen).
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
- **FiveMs `debug.getmetatable` IST `getmetatable` — gemessen, nicht angenommen (2026-09-04, am echten
  Client, LuaGLM 5.4; Begründung `a75ffc0`).** Es respektiert `__metatable`: `debug.getmetatable(vergiftet)`
  liefert den Poison-Wert, `debug.setmetatable(vergiftet, m)` wirft „cannot change a protected
  metatable“. Fünfzehn Objekte tragen ein absichtlich vergiftetes `__metatable` (`_G`-Metatable,
  `Wails`, `Native`-Proxy, Transport- und DetectionConfig-View, zehn tiefgefrorene Stdlib-Proxies); alle
  ihre Kontexte stehen in `provenClientTamperContexts`. Der Vergleich `debug.getmetatable(obj) == <private
  Referenz>` schlug deshalb auf FiveM bei **jedem** sauberen Client fehl (Massenfehlban
  `global-environment-metatable:identity`, gleiche Klasse wie Falle Nr. 3). Heute:
  1. Ein Boot-Probe auf einer Wegwerf-Tabelle (`Trusted.metatableIntrospectionTrusted`) stellt fest, ob
     die Runtime die Frage beantworten kann. Wenn nicht, wird der Identity-Check samt `pcall(debug.getmetatable)`
     ersatzlos übersprungen — kein Sentinel-Umbau, weil die Runtime den Tausch einer geschützten
     Metatable ohnehin verbietet (der Poison selbst ist hier der Schutz). Liefert FiveM je ein echtes
     `debug.getmetatable`, schaltet der Probe ohne Codeänderung zurück, und ein echter Tausch wird wieder
     sofort gemeldet.
  2. Die `extra:`/`field:`-Walks (über die privaten Referenzen, erkennen und reparieren ein ersetztes
     `__index`) laufen immer, außer der Mismatch-Zweig greift — das tut er nur bei **beantworteter** Frage
     und echtem Tausch, dann meldet/repariert er und kehrt zurück; eine unbeantwortbare Frage fällt in den
     Feld-Walk durch. Am echten Client verifiziert: Angriff erkannt, repariert,
     Wirkung wiederhergestellt.
  Ein fehlgeschlagener **Lesevorgang** (`not mtOk`) ist vom **beobachteten Tausch** getrennt und kein
  `identity`-Finding. Gepinnt in `test-wails-security.mjs` als Verhaltensvektor (echte Lua-VM,
  ausgelieferte Quelle, beide Runtime-Arten, inkl. „blinde Runtime + echtes `__index`-Tampering →
  Fund"), nicht als Textsuche.
- **Aggregierter, dauerhafter Tamper-Latch.** Der Watchdog sendet nicht mehr pro überschriebenem Slot
  einzelne konkurrierende Ban-Events (bei denen `banInProgress` nur den ersten Grund sichtbar machte),
  sondern pro Tick einen sortierten und längengeklemmten Aggregate-Report. Bis zu 16 eindeutige
  Findings bleiben für die gesamte Client-Session gelatcht und werden zusätzlich in jedem
  verschlüsselten Heartbeat-Probe übertragen. Eine anschließende Restaurierung öffentlicher Globals
  löscht damit nicht mehr die historische Manipulation. Der Server validiert/normalisiert sowohl
  Aggregate als auch Heartbeat-Failure-Listen vor der Ban-Reason.
- **Selbstschutz-Härtung an den Verwendungsstellen (Stand 2026-10-21, von Claude; nur Lua-VM und
  `bench:client` geprüft, nie auf einem FXServer).** Die Zusatzprüfungen unten melden nur, was die Sweeps
  ohnehin als Tamper werten (gleiche Kontexte, gleiche Basislinien), nur früher oder ohne die bisherige
  Umgehung. Die zwei Verschärfungen, die eine Entscheidung ändern (NUI-Eingabe-Limit, Kick bei vorhandenem
  `Wails`-Global), hat der Owner nach Regel Nr. 2 ausdrücklich bestätigt; sie sind eingebaut, aber ruhend
  (siehe `ENFORCE_`-Schalter unten und beim `Invisible`-Eintrag). Der Bench zeigt auf dem sauberen Client
  keinen Fund (etwa +1 % virtualisierte Instruktionen).
  * Tabellen-Slots (`_G._G`, die Bibliothekstabellen, `Citizen`) werden mit `rawequal` verglichen
    (`Trusted.sameObject`); ein `__eq` auf einer untergeschobenen Tabelle beantwortete den `~=`-Vergleich.
    Fehlt `rawequal`, gilt `==` wie zuvor: kein neuer Bootstrap-Zwang, also keine neue Aussperrung.
  * Ein fremder Schlüssel in einer gesweepten Tabelle läuft nie durch sein `__tostring`
    (`Trusted.keyText`); ein werfendes `__tostring` brach den Durchlauf vor `reportTamper` ab.
  * `Trusted.checkStringApi` läuft vor jedem Server-Send (`payload:len()` löst über die öffentliche
    String-Bibliothek auf): `string.len`, `__index` der String-Metatable und die Identität der Metatable
    selbst. Letzteres (`string-api:metatable-identity`) ist bewusst **kein** Ban-Kontext, weil nie live
    geprüft ist, ob FiveM die Metatable je selbst tauscht; ein Fund ist ein Kick.
  * `Trusted.eventEntryGuard` läuft am Eingang jedes Event-Wrappers und prüft `Citizen.CreateThreadNow`,
    `string.sub` und `string.format` (der Cfx-Scheduler liest sie bei jedem Event) gegen dieselben
    Basislinien wie die Watchdogs. Ohne Citizen-Basislinie (Native-Exec-Bootstrap abgebrochen) prüft er
    Citizen nicht.
  * Ein entfernter Authority-Fence (primär `nil`, Spiegel gesetzt) ist ein Fund in `runAuthorityFence`
    und im Event-Wrapper; vor der ersten Installation bleibt `nil` gültig.
  * Bricht der Native-Exec-Aufbau ab, geht der Grund als `wails:scriptError` an den Server, sobald eine
    Session existiert (vorher stumm; der Server kickte erst über den stehenden Puls).
  * `Wails.Native` hält für gesperrte kuratierte Natives nur noch den Deny-Stub.
  * Die Client-Honeypots (`antilynx8:crashuser` und Verwandte, `<Resource>.verify`) bannen nicht mehr, wenn
    das Event mit `source == 65535` vom Server ankommt: ein Relay in einer Kundenresource, das das Event
    eines Cheat-Menüs weiterreicht, bannte sonst das Opfer (`AntiTriggerClientEvent` ist nicht ausnehmbar).
    Ein lokaler Auslöser bannt wie zuvor; die Server-Zustellung steht im DevMode-Log. Das verengt nur.
  * Ein schon vor dem Chunk gesetztes `Wails`-Global wird weiter nur im DevMode-Log gemeldet; der Kick
    über `wails:bootstrapCompromised` (reconnect, kein Ban) hängt an `Trusted.ENFORCE_PREEXISTING_WAILS_KICK`
    und ist ruhend, bis eine Testbox gezeigt hat, dass kein legitimer Pfad das Global vorher setzt.
  * Beide `ENFORCE_`-Schalter sind Konstanten im Quelltext, kein Panel-Schlüssel (kein Vier-Stellen-
    Vertrag, kein Flotteneingriff); sie umzulegen heißt Code ändern, den Pin in
    `scripts/test-bypass-hardening.mjs` anpassen und eine Resource ausrollen.
  * DevMode-Diagnose, nie erzwungen: `closure upvalue audit by name resolves N of M targets` (die
    namensbasierte Reparatur ist im Luraph-Build vermutlich blind; zwei Ziele von `BanPlayer` und eines von
    `IsEnabled` sind auch unobfuskiert keine Upvalues), `detection report queue full` und die
    Engine-Event-Probe (`engine event X carried invoking resource Y`).
  * **Bewusst offen, braucht erst Livetest, sonst Aussperrung der Flotte:** Upvalue-Freiheit der geprüften
    C-Primitive (ein `coroutine.wrap`-Forwarder besteht die jetzige Prüfung), Prüfung der `nativeEnv` des
    Lazy-Native-Loaders, Hook-API-Pflicht und Hook-Prüfung pro Thread, Herkunftsprüfung für Engine-Events.
    Dafür misst `Trusted.measureRuntime` einmal beim Laden (nur Beschreibung, nie ein Fund, nie ein Abbruch)
    und schreibt die Zeilen `runtime: …` beim ersten `wails:init` ins Dev-Log, falls DevMode an ist:
    Primitive mit Upvalues, `_in`/`_in2`/Metatable der `nativeEnv`, Hook-API und Hook des Hauptthreads.
    Dasselbe außerhalb von Wails misst `test/test_detections/[Not_Testet]/hardening_probe/` (F8-Ausgabe).
  * Test: `scripts/test-bypass-hardening.mjs` (echte Lua-VM, jeder Vektor mit abgelehnter Mutation).
- **Alternative Native-Einstiege, State-Bag-Funktionsreferenzen und Executor-Namen (Stand 2026-10-21, von
  Claude; Owner-Auftrag nach Analyse von vier Cheat-Snippets; nur Lua-VM und `bench:client`, nie auf einem
  FXServer).** Anlass: ein WaveShield-Namensfilter-/Hook-Bypass, eine `ambani.InjectResource`-Injektion, ein
  Fahrzeug-Tuning-Skript und ein „SafeRunNative“-Waescher über Funktionsreferenzen in State Bags. Direkte
  Wirkung auf Wails: keine (sie zielen auf WaveShields Namen und Events). Auf Wails angepasst führen sie zu
  einem Kick (blockierte Events) oder in die bestehenden Wächter, außer an den Stellen unten, die vorher
  ungewacht waren. Alles hängt an bestehenden Schaltern; es gibt keinen neuen Config-Schlüssel.
  * `shared.lua` bewacht `Citizen.InvokeNative2`, `Citizen.GetNative` und `Citizen.LoadNative` mit derselben
    Herkunftsprüfung und denselben Namen wie `Citizen.InvokeNative` (`AntiCodeInjection`). `GetNative` merkt
    sich das Handle zum Namen (schwache Tabelle), damit ein späteres `InvokeNative2(handle, …)` denselben
    Namen meldet; `LoadNative` meldet nur Namen aus der Guard-Liste. Ein Befund `forged-callsite` wird dort
    **bewusst ignoriert** (`reportInjectedCall(name, true)`): die Zeile eines `GetNative`-Aufrufs nennt die
    Native nie, ehrlicher Code würde sonst gemeldet. Cfx' generierte Stubs behalten ihre eigenen Upvalue-
    Kopien dieser drei Funktionen, es wird also nur gesehen, wer über die `Citizen`-Tabelle geht. Wer das
    Handle schon vor dem Laden von `shared.lua` hatte, bleibt unsichtbar.
  * Server, `AntiStateBagCrash`: ein Wert mit `__cfx_functionReference` (auch eine Ebene tiefer) oder vom Typ
    `function` in einem vom Client geschriebenen Bag wird gelöscht und bannt den Schreiber. Das Feld hat die
    entpackte Cfx-Funktionsreferenz nach dem Wissen des Autors, **nicht am Live-Server geprüft**. Server-
    Resources sind wie bisher ausgenommen (`GetInvokingResource`).
  * Client, `StateBagCrashPayload`: ein eigener Handler nur auf dem Bag des lokalen Spielers
    (`player:<serverId>`, Registrierung erst wenn die Server-ID da ist, höchstens 20 Minuten Warten) meldet
    eine Funktionsreferenz im Wert. Nur `replicated == true` wird beurteilt: so steht es beim bestehenden
    `lib:progressProps`-Handler, Änderungen vom Server (ein Server-Script, das in den Bag schreibt) kommen
    mit `false` an und werden nie gemeldet. Ein rein lokaler Schreibvorgang (`replicated == false`) bleibt
    damit unsichtbar, genau der Fall des Wäschers; dort trägt nur der Slot-Wächter. **Livetest offen:** ob
    ein lokales `state:set(…, true)` den Handler mit `replicated == true` auslöst, und wie `bagFilter` matcht.
  * `slotWatch` beobachtet zusätzlich `ExecuteCommand`, `GetStateBagValue`, `SetStateBagValue` (ein durch
    Lua ersetzter Slot wird über seinen Chunk beurteilt wie die übrigen Natives).
  * `AntiExecutorApi` kennt `ambani`, aber in `shared.lua` nur, wenn die Tabelle auch `InjectResource` als
    Funktion trägt: das Wort kann ein Resource-Autor als Namensraum nutzen. In Wails' eigener Runtime gilt
    der Name allein. Namensbasiert ist das nur eine Momentaufnahme eines Executors; ein umbenannter wird
    nicht gesehen.
  * **Ruhend:** `vehicleTuningGuardEnabled = false` in `shared.lua`. Mit `true` kommen 14 Tuning-Natives
    (`SetVehicleMod`, `ToggleVehicleMod`, die Farb-, Neon-, Livery-, Reifenrauch-, Fenstertönungs- und
    Radtyp-Setter) in die Guard-Liste und werden beim Aufruf aus fremdem Code gemeldet. Die Namen stehen
    schon in `Trusted.InstalledInjectionNativeNames`, umlegen heißt also nur die eine Konstante in
    `shared.lua` plus Pin und Release. Erst mit Livetest an einem echten Tuning-Shop (esx_lscustoms,
    qb-customs): sie laufen dort in Schüben, und jeder Aufruf durchläuft die Stack-Prüfung. Nicht in der
    Liste: `SetEntityAsMissionEntity` und `TaskLeaveVehicle` (allgemein, zu häufig).
  * **Nicht gebaut:** der „Crasher“ aus dem Menü. Der eingefügte Code war ein Native-Wäscher, kein Crasher;
    für `AntiPlayerCrasher` (heute nur Task 67 mit Rappel-Fahrzeug) braucht es den echten Crasher-Code oder
    ein beobachtetes Paket.
  * Test: `scripts/test-alternate-native-guard.mjs` (echte Lua-VM, zehn abgelehnte Mutationen),
    `scripts/test-bypass-hardening.mjs` (Bag-Handler), `scripts/test-server-lanes.mjs` (Funktionsreferenz).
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
- **S2C ist nach dem Bootstrap nur teilweise verschlüsselt (Korrektur 2026-10-08; die frühere Aussage
  „nur `wails:init` bleibt statisch“ stimmte nicht).** Heartbeat-Challenges, Evidence-Capture,
  WebRTC-Steuerung, Ban-Hologramm, Routing-Secret und die meisten Steuerframes laufen als
  Message-Kinds im AES-GCM-Control-Frame. Neun Events laufen **weiter als statische, unverschlüsselte
  Net-Events** mit festen Namen (`AUTHORITATIVE_CLIENT_EVENTS` in `client.lua`, dazu die zwei
  Heartbeat-Events): `wails:detection-config:update` (Detection-Config **und** `legacyDetectionPolicy`),
  `wails:gameplay-proof:update`, `wails:action-grant:update`, `wails:installed-weapon:update`,
  `wails:resource-catalog:update`, `wails:native-watch:update`, `wails:detection-report:ack`,
  `wails:heartbeat:now`/`ready` und `wails:heartbeat:key-refill` (Poly1305-Schlüsselbatches). Jedes
  trägt den Session-Token. **Folge:** Code, der **nach** dem Join in einer beliebigen Client-VM einen
  Handler auf einen dieser Namen registriert, liest ab dem nächsten Event mit, welche Detections der
  Server eingeschaltet hat, die Schwellen und Listen, offene Grants und die Heartbeat-Schlüssel der
  nächsten Batches. **Fälschen geht nicht:** `isAuthoritativeServerEvent` verlangt `source == 65535`
  und keinen invoking resource, ein lokal ausgelöster Trigger wird als `server-event-source`/
  `server-event-invoker`-Tamper gemeldet, und die Heartbeat-Schlüssel allein reichen nicht, weil die
  Heartbeats selbst durch den AES-GCM-Transport mit der privaten Browser-Capability laufen. **Der
  Refill ist bewusst statisch:** die NUI-Seite soll Heartbeat-Schlüssel nie sehen (Kommentar an
  `HEARTBEAT_KEY_REFILL_EVENT`). **Die Policy-Events dürfen nicht in den Control-Kanal wandern
  (Entscheidung 2026-10-08, nicht nur „nicht gebaut“):** die NUI-Seite entschlüsselt jeden
  Control-Frame und ihre Callbacks lassen sich direkt aufrufen (Kommentar an `nativeWatchUpdate`).
  Ein Control-Frame ist deshalb von der Seite fälschbar, ein Net-Event mit `source == 65535` nicht.
  Die Verlegung würde Fälschungssicherheit gegen Vertraulichkeit tauschen; was ein Cheat durch Mitlesen
  gewinnt (welche Detections an sind), findet er auch durch Ausprobieren. Dasselbe gilt für alles, was
  ein Geheimnis ist: es gehört in den einmaligen Lua-only `wails:init` (so das Routing-Secret), nie in
  einen Control-Frame.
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
  **Panel-Update (Stand 2026-09-23, von Claude; nie gegen einen echten FXServer getestet).**
  `ingress-api` fängt SIGTERM/SIGINT ab (Node läuft im Container als PID 1 und ignorierte SIGTERM
  bisher, Docker killte erst nach 10s), schließt jeden offenen Socket mit **1012** (`panel_update`)
  und beendet sich nach 1,5s. `ingress.js` merkt sich den 1012-Close des aktuellen Sockets
  (`wailsLastCloseWasPanelUpdate`), `server.lua` zeigt dann „The Wails panel is being updated…“ statt
  „License server connection lost“. Der Close-Frame ist **unauthentifiziert**: er darf nur den
  Konsolentext ändern, nie Offline-Mode, Gnadenfrist oder Gate — `test-wails-security.mjs` pinnt
  genau drei Vergleiche gegen `PANEL_UPDATE_REASON`. Der Panel-Teil wirkt ab Deploy, der neue Text
  erst nach einem Resource-Release.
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
- **Regressionstests:** `npm run test:security` fährt die in `package.json` gelistete Kette aus
  `scripts/test-*.mjs` (Stand 2026-09-23: 30 Skripte, u.a. `test-wails-security`, `test-server-lanes`,
  `test-legacy-detection-coverage`, `test-shared-installer`, `test-server-authority`,
  `test-detection-evasion`, `test-secure-transport`, `test-heartbeat-crypto`,
  `test-control-plane-crypto`, `test-resource-artifact`, `test-weapon-arbitration`,
  `test-noclip-and-telemetry`) — `package.json` ist die Quelle der Liste, nicht diese Datei. Sie parst
  die drei geschützten Lua-Chunks (`client.lua`, `server.lua`, `stuff/shared/shared.lua`) und fixiert die
  Security-Verträge; Teilmengen über `test:shared-installer`, `test:worker-permission-repair`,
  `test:artifact`, `test:heartbeat`, `test:control-plane`, `test:weapon-arbitration`, `test:teleport`,
  `test:cadence`, `test:detection-settings`, `test:declaration-order`. `npm run test:transport` prüft echte
  WebCrypto↔Node-AES-GCM-Roundtrips, Auth-Tag-Manipulation, Replay-Fenster und simulierte
  CFX-Carrier-Bindings. Der loopback-gesicherte `scripts/executor-bypass-payload.lua` enthält isolierte
  Fälle für Dynamic-Native-Shadows, globale Raw-Slots, Library-Slots/-Member, `Wails.Native`-Rawsets,
  TSE-Blocker, Multi-Finding-Aggregation und eine getrennte Environment-Kontrollprobe.
- **Envelope-Forgery im WebRTC-Relay (Panel-Seite).** `handleWebrtcClientEvent`
  (`apps/ingress-api/src/handlers.ts`) verschachtelt die client-kontrollierte Payload unter `data`
  statt sie top-level zu spreaden – sonst könnte ein Client `type`/`streamId` setzen oder ein
  gefälschtes `ban:deleted`/`log:created`/`players:live`-Event forgen, das der Realtime-Channel als
  echt behandelt. Consumer (`apps/web/lib/webrtc/use-stream-viewer.ts`) liest entsprechend
  `detail.data.answer` / `detail.data.candidate` / `detail.data.reason`. `publishLicenseEvent`
  erzwingt inzwischen strukturell die Signatur `publishLicenseEvent(licenseId, type, data)` und
  baut den Envelope selbst; ein künftiger Handler kann client-kontrollierte Daten dadurch nicht
  mehr in den Routing-Slot spreaden.
- **Resource-Interlock: die Wails-Dateien laufen nur zusammen (Stand 2026-09-26, von Claude;
  Owner-Auftrag; Selbstschutz-Infrastruktur, keine Detection im Sinne von Regel Nr. 2; nur
  statisch/fengari getestet, `scripts/test-interlock.mjs`, nie auf einem echten FXServer).**
  Betrifft die neun Dateien aus `INTEGRITY_CHECK_FILES` oben.
  - **Server-Paar (`server.lua` ↔ `ingress.js`).** Beide prüfen beim Boot, dass jede Peer-Datei
    lesbar und nicht leer ist, und danach fortlaufend: `server.lua` pingt `ingress.js` alle 8s über
    `wailsLuaAttach()` (muss vor der ACE-Preflight-Prüfung stehen, sonst würde ein fehlendes
    `add_ace` selbst den Prozess stoppen); bleibt der Ping über `INTERLOCK_MAX_SILENCE_MS` (90s)
    aus, hält `ingress.js` das für einen fehlenden/entfernten `server.lua`. Das Budget zählt nur, solange
    der eigene 10-s-Tick pünktlich kommt: ein Tick, der mehr als 20s (`INTERLOCK_STARVED_TICK_MS`) zu spät
    ist, war ein ausgehungerter Server (FXServer startet nach `ensure Wails` noch die übrigen Resources,
    dabei laufen weder Lua- noch JS-Timer) und setzt das Budget neu, ohne zu urteilen. Umgekehrt rotiert
    `server.lua` alle 8s durch `interlockFiles` und liest jede Datei einmal pro Zyklus erneut;
    ein Treffer bekommt einen zweiten Blick nach 2s (der Self-Updater schreibt Dateien neu, ein
    kurzer Leerzustand ist kein Befund), erst ein zweimal in Folge fehlender/leerer Inhalt zählt.
    Beide Seiten reagieren auf einen bestätigten Verstoß identisch: zuerst `process.exit`/`os.exit`,
    schlägt das fehl, überschreibt jede Seite **ausschließlich ihre eigene Datei** mit
    generiertem, nicht kompilierbarem Lua/JS – nie die Peer-Datei, nie eine dritte Datei. Grund für
    „nur die eigene“: beide haben echten Schreibzugriff auf denselben Server-Ordner, eine
    Fremdschreibung wäre unnötig riskant, wenn Selbstschreiben denselben Zweck erfüllt.
  - **Kopplung an die Session-Krypto.** `ingress.js` gibt `wailsTransportCreateSession`/
    `wailsHeartbeatKeyBatch` erst heraus, nachdem der Integrity-Report **dieses Boots** vom Panel
    mit `VERIFIED`/`ADMIN_EXEMPTED` beantwortet wurde (`integrityVerifiedThisBoot`, nie
    zurückgesetzt – eine Offline-Mode-Gnadenfrist darf bereits ausgestellte Sessions weiter
    auffüllen). Deckungsgleich mit `WailsSessionSecurityPrivate.isProtectionReadyForAdmission`s
    bestehendem `integrityAccepted`-Gate, das `sendClientInit` ohnehin schon davon abhängig macht –
    kein neuer Ablauf, nur eine zweite, unabhängige Durchsetzung derselben Reihenfolge auf der
    ingress.js-Seite. Ohne bestätigte Integrität bekommt kein Spieler eine Session: Manipulation
    bricht damit die Verschlüsselung, nicht nur eine if-Prüfung.
  - **Client-Hälfte (`client.lua`).** Prüft beim Boot per `LoadResourceFile`, dass die fünf an den
    Client ausgelieferten Peers (`clientloader.lua`, `shared.lua`, `shared.js`, `ui.html`, `ui.js` –
    `server.lua`/`ingress.js` sind dem Client unsichtbar) lesbar und nicht leer sind.
    **Wichtig, nach Rückfrage korrigiert:** ein fehlender Peer darf den Chunk nicht per `return`
    anhalten, bevor Session/Heartbeat überhaupt existieren – sonst hätte der Fund nur einen
    einzigen, unauthentifizierten, namentlich bekannten `TriggerServerEvent` als Kanal, den ein
    Same-Environment-Hook gezielt blocken könnte (genau die Klasse Angriff, gegen die
    `ensureHeartbeatThreadStarted`s zweiter, unabhängiger `wails:nativeTampered`-Heartbeat-Kanal
    schon existiert). Stattdessen: sofortiger Best-Effort-`TriggerServerEvent('wails:bootstrapCompromised',
    'resource-interlock')` (kann geblockt werden) **und** `reportTamper('resource-interlock',
    <fehlende Datei>)` (`'resource-interlock'` steht in `reportTamper`s `provenContext`-Liste als
    harter Fund). Der Boot läuft danach normal weiter, damit Transport/Session/Heartbeat
    tatsächlich aufgebaut werden – der gelatchte Fund reitet dann zusätzlich auf jedem folgenden
    authentifizierten, Poly1305-gesicherten Heartbeat-Probe mit rotierendem Pro-Boot-Zufallsnamen
    mit, den ein Hook nicht mehr gezielt anhand eines bekannten Namens blocken kann. Die
    Ban-Entscheidung bleibt beim Server (Architektur-Prinzip 1) – der Client hält nur weiter am
    Laufen fest, statt sich selbst lahmzulegen.
  - **`clientloader.lua`.** Seit 2026-09-26 genauso obfuskiert wie die anderen Lua-Dateien (siehe
    „Build & Obfuscation“). Startet einen `PROBE_DEADLINE_MS`=300000ms-Timer (`GetGameTimer()`,
    client-lokal, kein Wrap-Risiko bei diesem Horizont): antwortet Wails nie mit
    `installed-runtime-ready`, gibt der Stub nach 5 Minuten endgültig auf (`ClientLoaderPoll` wird
    nie mehr aufgerufen) statt für immer zu pollen. Strukturell bereits abgesichert, weil
    `ClientLoaderPoll` serverseitig über `GetInvokingResource` an die echte Wails-Resource
    gebunden ist – eine vom Netz getrennte Kopie des Stubs kann so oder so nie an echtes Payload
    kommen; die Deadline ist zusätzliche Sauberkeit, kein neu geschlossenes Loch.
  - **Bewusst nicht angetastet:** `shared.lua`/`shared.js` laufen in fremden Kundenresourcen (vom
    Installer dorthin kopiert) – ein Selbstüberschreiben dort würde die Resource eines Kunden
    beschädigen, nicht nur Wails selbst. Sie behalten ihr bestehendes, rein passives
    Fail-Closed-Verhalten (kein Hook wird installiert, solange Wails nicht bestätigt bereit ist);
    kein neuer Mechanismus für diese beiden Dateien.
  - **„Anti-Loop-Heartbeat" (Owner-Klärung: Replay-Loop, Flood/Rate und Downgrade-Loop, alle drei;
    `scripts/test-admission-loop.mjs`).** Erst nach Prüfung des tatsächlichen Codes (Regel Nr. 3):
    Replay ist bereits gedeckt (`counter <= lastCounter` verwirft jede erneut gesendete
    Heartbeat-Zählung, plus Sprung-Bound gegen „einen Schlüssel ernten, weit in die Zukunft
    springen"). Flood ist bereits gedeckt (`RATE_LIMITS.heartbeat` 15/10s pro `src`,
    Panel-seitig `work-rate-limits.ts`). **Downgrade-Loop war die echte Lücke:** jeder
    Heartbeat-/Liveness-Zustand hängt an `src` und wird bei jedem Reconnect gelöscht – nichts
    verhinderte, dass ein Script beliebig oft neu verbindet, um nie eine vollständige
    Heartbeat-Bestätigung zu erreichen. Fix: `WailsSessionSecurityPrivate.admissionFailureLog`
    (persistent pro Lizenz, übersteht Reconnects innerhalb dieses FXServer-Boots) zählt
    Trennungen, bevor `state.clientReadyIssued` je `true` wurde (`disconnectClientSession`, der
    gemeinsame Choke-Point aller Heartbeat-/Liveness-Kicks). Ab `admissionLoopLimits.failureThreshold`
    (8) innerhalb von `failureWindowMs` (15 Min) greift ein `cooldownMs` (10 Min) direkt am
    `playerConnecting`-Gate (`admissionCoolingDown`, vor den bypass-ausnehmbaren Checks wie
    `AntiConnectionDupe` – dieselbe Nicht-ausnehmbar-Grenze wie Heartbeat/Liveness selbst). **Bannt
    bewusst nicht**: eine schlechte Verbindung kann legitim wiederholt an der Zulassung scheitern,
    ein neuer automatischer Ban-Pfad ist eine größere Entscheidung als eine Retry-Bremse. Eine
    erfolgreiche Zulassung (`state.clientReadyIssued = true`) löscht den Zähler der Lizenz.
- **Periodischer Debug-Tool-Scan + DevMode-bewusstes `reportServerTamper` (Stand 2026-09-26, von
  Claude; Owner-Auftrag; `scripts/test-debug-tool-scan.mjs`).**
  - **Periodisch statt nur Boot.** `wailsCheckDebugTools()` (Wireshark/Fiddler/HTTPDebuggerUI/
    Charles/mitmproxy via `tasklist`) lief bisher nur einmal beim Start – ein erst nach dem Boot
    gestartetes Tool blieb für den Rest der Session unsichtbar. Läuft jetzt zusätzlich alle 90s
    erneut (eigene `CreateThread`-Schleife mit `Wait(90000)`, Helfer `scanDebugTools` lokal zum
    Boot-Thread statt neuer Top-Level-Local wegen der 200-Locals-Grenze). Dieselbe, bereits
    permission-geprüfte Node-Export-Funktion, kein neuer Check.
  - **`tasklist` läuft asynchron (Stand 2026-10-04).** `wailsCheckDebugTools(requestId)` startet
    `tasklist` per `execFile` (`windowsHide`, 15s Timeout, 8 MiB `maxBuffer`) und liefert genau einmal
    über `wails:internal:result` (`{ok:true, tool}` oder `{ok:false, error:'tasklist_failed'}`, auch
    ohne Windows bzw. bei einem Throw); `server.lua` wartet per `callIngress` höchstens 20s. Ein
    Fehler oder Timeout gilt wie bisher als kein Fund. Vorher blockierte `execSync('tasklist')` den
    FXServer-Hauptthread beim Boot und alle 90s. Der log-only Hook-Check `wailsCheckExecSyncHook`
    prüft weiterhin nur `execSync`, nicht `execFile`.
  - **`reportServerTamper` respektiert jetzt DevMode.** Anti-Crack hatte bereits genau eine
    Ausnahme (Panel-seitig, `blacklistUnlessDevMode` unterdrückt den Ban) – aber die LOKALE,
    sofortige Folge (`lockProtectionGate`, jeder aktuell verbundene Spieler fliegt) hat diese
    Ausnahme bisher nicht respektiert. Ein Dev, der die eigene Testbox absichtlich mit
    Debug-Tools/abweichendem Setup betreibt (DevMode dafür an), bekam trotzdem den vollen
    Kick-Impact. Jetzt: `WailsSessionSecurityPrivate.devModeConfirmed()` verlangt **zwei
    unabhängig geschriebene Signale** (`DEV`-Local UND `Wails.RuntimeSettings.DevMode`-Tabelle,
    an komplett getrennten Stellen gesetzt – `applyRuntimeAdminSettings` bzw. `applyPolicySnapshot`)
    – eine Manipulation nur EINES davon reicht nicht, um die Unterdrückung zu erschleichen. Bei
    beiden `true`: kein `lockProtectionGate`, kein Netzwerk-Roundtrip zum Panel (der würde ohnehin
    unterdrückt) – nur `logDev(...)` mit dem echten Grund, sichtbar wie jeder andere DevMode-Log
    (F8-Konsole aller Spieler, siehe „Client-devLog" oben). Betrifft alle zehn bestehenden
    `reportServerTamper`-Aufrufstellen (Resource umbenannt, Artefakt-/Skript-Mismatch,
    Sequenz-Probe, Debug-Tool, `Citizen.Trace`, ...) – konsistent mit der bereits bestehenden
    Anti-Crack-Ausnahme, keine neue Grenze.
  - **Bewusst nicht weiter verschärft:** ein Angreifer mit vollem Schreibzugriff auf `server.lua`
    (der `DEV`-Local direkt patchen könnte) hat ohnehin schon jede andere Schutzschicht umgangen –
    dagegen hilft keine Client/Server-Prüfung mehr, das ist dieselbe strukturelle Grenze wie beim
    Native-Invoker weiter oben.
- **Code-/Daten-Watermarking (Stand 2026-09-26, von Claude; Owner-Auftrag; rein forensisch, keine
  Detection im Sinne von Regel Nr. 2; `scripts/test-license-watermark.mjs`, Panel-Tests
  `console.test.ts`/`license-watermark.test.ts`; nie auf einem echten FXServer).**
  - **Warum kein automatischer Push pro Session.** `server.lua`/`ingress.js` kennen ihre eigene
    Lizenz nicht – der `/auth`-Response enthält nur `sessionToken`/`latestVersion`/
    `protocolVersion`/`sessionMode`; `licenseId` bleibt serverseitig in Redis (bewusstes
    IP-Pinning-Design, kein Lizenz-Key-Auth mehr, siehe Ingress-Auth v3 oben). Ein
    `licenseId`→Resource-Push müsste entweder in den strikt validierten Policy-Snapshot (der
    Vier-Stellen-Vertrag oben) oder über den bestehenden `license:{id}:downstream`-Kanal laufen.
    Letzteres reicht, aber nur owner-getriggert: die atomare Redis-Ownership-Handshake dahinter
    (`publishDownstreamEventRequired`, `PUBLISH_REQUIRED_TO_OWNER_SCRIPT`) lebt vollständig in
    `apps/server`; ein zweiter Prozess (z.B. `ingress-api` direkt nach einem WS-Connect), der
    dieselbe Atomarität nachbaut, wäre ein eigenes Race-Risiko ohne echten Zusatznutzen.
  - **Ablauf.** `POST /licenses/:id/watermark/push` (owner/platform-admin, derselbe
    `getLicenseForOwnerOrPlatformAdmin`-Guard wie `console/execute`) → Panel berechnet
    `HMAC-SHA256(WATERMARK_HMAC_KEY, license.id)` (`apps/server/src/lib/license-watermark.ts`) →
    `publishDownstreamEventRequired(license.id, { type: 'license_watermark', value })` – derselbe
    Kanal wie Remote-Konsole, kein neuer Ownership-Mechanismus. `ALLOWED_DOWNSTREAM_PUSH_TYPES` in
    `ingress.js` und `REQUIRED_DOWNSTREAM_TYPES` in `apps/server/src/realtime/hub.ts` müssen den
    Typ beide kennen (Dreiervertrag, wie an anderer Stelle bei Push-Typen). `server.lua`s
    `wails:push:license_watermark`-Handler validiert `value` (exakt 64 Hex-Zeichen) und schreibt
    ihn per `trustedSaveResourceFile` in `stuff/server/.wails-watermark`, danach Readback-Verifikation.
  - **`.wails-watermark` ist bewusst NIE Teil eines geprüften/verwalteten Dateisatzes** –
    `INTEGRITY_CHECK_FILES`, `UPDATE_REQUIRED_FILES` und `WailsSessionSecurityPrivate.interlockFiles`
    (Resource-Interlock oben) enthalten ihn nicht und dürfen ihn nie enthalten: der Anti-Crack-
    SHA-256-Abgleich vergleicht gegen ein fest signiertes `VersionBundle` – eine pro Installation
    unterschiedliche Datei dort würde jeden Server sofort als „manipuliert" melden.
  - **Der HMAC-Schlüssel (`WATERMARK_HMAC_KEY`, `apps/server/.env`) lebt ausschließlich in
    `apps/server`.** `ingress-api`/FXServer sehen nur den fertigen Hash, nie den Schlüssel und nie
    die rohe `licenseId` – eine geleakte/gerippte Resourcen-Kopie verrät damit nur einen Fingerprint,
    den nur Wails (mit dem Schlüssel, gegen jede bekannte `License.id`) auflösen kann.
    **Noch offen:** `WATERMARK_HMAC_KEY` ist in `.env.production.example` dokumentiert, aber in
    der echten Produktions-`.env` noch nicht gesetzt – ohne ihn antwortet die Route mit
    `503 watermark_not_configured` (fail-closed, kein stiller No-op).
  - **Rein forensisch, kein Enforcement:** verhindert kein Leak, gate't nichts, kann nichts banen –
    beweist nur nachträglich, aus welcher Lizenz eine aufgetauchte Kopie stammt.

## Security-Härtung 2026-07-29

- **Heartbeat-Protokoll v9:** Der Client beantwortet serverseitige Challenges mit einem strikt
  geformten, positionsgebundenen Poly1305-Tag. Die 320 Schlüsselpositionen werden gebatcht
  übertragen; Sequenz-, Replay-, Sprung- und Wrap-Grenzen werden serverseitig geprüft. Der
  authentifizierte Payload führt zusätzlich Thread-Pulse, Tamper-Latch, Detection-Report-Witness,
  Native-Watch- und Config-Witness zusammen. Ein formal ungültiges Paket wird verworfen und öffnet
  keinen alternativen Legacy-Pfad.
- **Heartbeat-Hotpath unter Luraph:** Poly1305 und der Config-Witness laufen unvirtualisiert
  (`VM(NONE)`), Hex-Encoding über `PRESET(FAST)`; Control-Flow und Enforcement bleiben
  virtualisiert. Der Config-Witness enumeriert bei jedem Heartbeat die tatsächlich aktiven Tabellen,
  cached aber deren validierte kanonische Key-Reihenfolge pro Tabellenidentität und den Digest jedes
  Strings bzw. jeder Zahl **pro Wert** (ein Wert ist unveränderlich, ein manipulierter Eintrag ist ein
  anderer Wert und verfehlt den Cache). Unveränderte Black-/Whitelists werden dadurch weder neu
  sortiert noch Byte für Byte gehasht; Key- und Wertänderungen bleiben im authentifizierten
  Fingerprint sichtbar. Das Panel-Live-State-Sampling wird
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
  **Ein Detection-Report über Budget ersetzt die Session nicht (Stand 2026-10-10, von Claude; nie auf
  einem FXServer gelaufen).** Ein Finding, das weiter feuert (ein Menü-Noclip trifft jede Sekunde
  mehrere Prüfungen), wird nach jedem ACK erneut gesendet. Wer vom ersten Report nicht entfernt wird
  (Bypass-Gruppe, Testbox), überschritt damit das 12-in-10-s-Budget von `detection_report` mit gültigen
  Frames, und `ingress.js` ersetzte die Session („Secure client transport failed. Please
  reconnect.“). `server.lua` wendet dasselbe Limit als stilles Verwerfen an; der Ingress-Fall machte
  das unerreichbar. `ingress.js` nennt den Fall jetzt `detection_report_rate_exceeded`, `server.lua`
  loggt ihn (`logOnlyTransportFaults`) und beendet die Session nicht. Der Report geht nicht verloren:
  ein nicht bestätigtes Finding bleibt in der Client-Queue und reist im Heartbeat. Alle anderen Arten
  behalten `message_kind_rate_exceeded` mit Reconnect. **Ursache am Fall des Owners nicht aus einem
  Log bestätigt**: die Dev-Log-Zeile `secure transport violation … reason=…` nennt den echten Grund;
  steht dort etwas anderes, ist das hier nicht die Ursache.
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
  **Ein Spool-Fehler trennt jeden Spieler des Servers und steht seit 2026-10-27 ohne DevMode in der Konsole.**
  Jeder Fehlerpfad von `queueOfflineBan` (Ban-ID, ungültiger Record, Encode, `SaveResourceFile`, Readback) endet in
  `latchRecordLossFault` → `lockProtectionGate(…, true)`: Gate hart zu, **alle** Spieler getrennt („Server protection is
  temporarily unavailable“), der Gebannte nur gekickt. Konsole: `ban could not be saved, player kicked instead:
  type=<Detection>` (der Grund nur im Dev-Log, wie überall), `Saving <Datei> failed (<Fehler oder „SaveResourceFile
  returned false“>)`, `Ban records could not be saved: <Grund>` und wohin der Marker ging. Ist
  `stuff/server/.offline-ban-spool.fault` geschrieben, schließt jeder Neustart das Gate wieder; **kein Code löscht den
  Marker**, „operator reconciliation“ heißt bisher: von Hand. Jedes spätere erfolgreiche `persistSpool` schreibt
  `faulted = true` zusätzlich in die A/B-Slots, dann hält auch ein gelöschter Marker das Gate zu. Der Ban im Marker
  (`faultRecord`) ist meist nirgends sonst gespeichert.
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
  `OFFLINE_STATE.active` (Admission zu, bis Snapshot + Queue-Flush durch sind). **Seit 2026-10-07 gilt
  das für Neuaufnahmen nur noch eingeschränkt (Owner-Auftrag, nicht ausgerollt):** wer beim Reinladen
  in dieses Fenster fiel, flog mit „temporarily unavailable“ (`playerConnecting`, `playerJoining`,
  `wails:requestInit`) — für einen Ban, der ihn nichts anging. `localBanAdmissionWindow` lässt die
  Admission offen, solange `queueOfflineBan` das Fenster geöffnet hat (`OFFLINE_STATE.localBanOnly`),
  keine Verbindungsstörung, kein Fault, kein Queue-Overflow und kein Spool-Problem vorliegt und die
  Gnadenfrist nicht abgelaufen ist; Socket und geladene Ban-Liste prüft das Prädikat unverändert. Der
  Gebannte selbst ist ab dem Durable-Punkt über `cacheBannedIdentifier` gesperrt. `localBanOnly` setzt
  nur `queueOfflineBan`; Boot-Recovery, Fault-Latch und jede Verbindungsstörung
  (`enterOfflineModeOrLockGate`) lassen es aus bzw. löschen es, dann bleibt die Admission zu wie
  vorher. Was daraus keine Störung machen darf: (1) `cacheBannedIdentifier` zählt auf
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
- **Unveränderte Ban-Snapshots werden nicht neu validiert (Stand 2026-10-05, nicht released).**
  Das Panel schickt bei `getBans` weiter jedes Mal die volle Liste (Protokoll unverändert, kein
  Panel-Deploy nötig). `ingress.js` (`conditionalBanSnapshot`) hasht das JSON, das Lua dekodieren würde,
  per SHA-256; `server.lua` gibt bei `wailsFetchBans(knownDigest, requestId)` den Digest des zuletzt
  **veröffentlichten** Sets mit. Stimmt er, kommt nur `{unchanged, banDigest}` zurück und
  `refreshBanList` übernimmt das gemerkte, bereits validierte Set (`lastBanSnapshot`); Overlay-Merge,
  Queue-Flush und alle Autoritäts-Fences laufen unverändert. Ein „unchanged“ ohne passenden angefragten
  Digest ist ein Protokollfehler (`resyncAfterControlPlaneFault`). Spätestens nach
  `BAN_SNAPSHOT_REUSE_MAX_MS` (5 min) wird wieder voll validiert. `validateBanSnapshot` ist rein
  (liest nur `data`), sonst wäre die Wiederverwendung nicht exakt. Test: `test-ban-snapshot-reuse.mjs`
  (Differenz gegen „immer voll validieren“, inkl. Mutationen).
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
  Zuordnung; Wechsel der Kamera oder Entfernen des Eintrags beendet die Ausnahme.
  **Installer-Zuordnung allein nimmt den Flag `freecam-rendering-camera` aus (2026-10-09, Owner-Freigabe
  nach Regel Nr. 2, Livefehlban „Unexpected rendering camera remained active without a resource camera
  grant" durch eine Death-Screen-Freecam, die sich > 25 m vom Ped entfernt; nie auf einem FXServer
  gelaufen).** Eine Kamera, die der Installer einer laufenden, integrierten Resource zugeordnet hat und die
  gerade rendert (`Trusted.IsInstalledRenderingCamera`), wird in diesem Zweig nicht beurteilt, genau wie
  schon in `freecam-input`/`freecam-look-away`; ein `FreeCamWhitelist`-Eintrag ist dafür nicht mehr nötig
  (er bleibt für die übrigen Zweige wirksam). Resource-Stopp oder zerstörtes Handle widerrufen die
  Ausnahme, nicht zugeordnete (injizierte) Kameras bleiben bannbar, die übrigen Zweige und das
  Join-Fenster sind unverändert. Restwert: Code, der in einer integrierten Resource läuft, kann so eine
  weit entfernte Kamera öffnen (wie schon bei den anderen Kamera-Zweigen). Test:
  `test-camera-settings.mjs`. Es entsteht
  kein allgemeiner Camera-Grant und keine Ausnahme für andere Detections oder Selbstschutz.
  Dies ist eine ausdrückliche lokale Opt-in-Vertrauensausnahme, kein serverautoritativ bewiesener
  Kamera-Ursprung: Code innerhalb einer freigegebenen Resource kann die Zuordnung deklarieren.
  Deshalb nur eigene vertrauenswürdige Resources eintragen. Alte Installer bzw. nicht instrumentierte
  Kameras erhalten keine Ausnahme; nach dem Resource-Release die Integration aktualisieren.
- **Join-Fenster für `freecam-rendering-camera` (Stand 2026-10-08, Owner-Freigabe nach Regel Nr. 2; nie auf
  einem FXServer gelaufen).** Der Flag „Unexpected rendering camera remained active without a resource camera
  grant“ wird im Zeitraum vor der Zulassung und in den ersten 30 s nach `sessionAdmittedAt` nicht ausgewertet.
  Kamera-Scripts aus dem Join-Ablauf laufen nach der Zulassung noch eine Weile weiter und haben keine Freigabe.
  Alle anderen AntiFreeCam-Zweige bleiben unverändert. **Offen:** Eine Kamera, die länger als 30 s nach der
  Zulassung aktiv bleibt (etwa eine Charakterauswahl), löst den Flag weiterhin aus; der Fallback von
  `trustedIsEnabledBody` (5 min ohne Zulassung) bleibt ebenfalls bestehen.
- `WailsConnectionLogs` steht unter System settings und ist auch bei fehlendem gespeicherten
  Wert eingeschaltet. `false` versteckt ausschließlich den oberen NUI-Join-Hinweis über die
  kosmetische `session_gate`-Phase `hidden`; Admission, Schutz und echte Logs bleiben unverändert.
  Dieser Runtime-Schlüssel und `FreeCamWhitelist` werden erst ab authentifizierter Resource-Version
  `0.2.49` übertragen. Ältere Verbindungen bekommen die neuen Schlüssel nicht.
- `Teleport` hat neben dem Info-Symbol einen Stift für `TeleportDetectionThreshold` (1–5, Standard 2).
  **Seit 2026-12-03 wertet die Resource ihn nicht mehr aus** (Owner-Entscheidung nach Regel Nr. 2 mit
  Doppelbestätigung, flottenweit hart im Code; nur Lua-VM, nie auf einem FXServer gelaufen, nicht ausgerollt):
  der erste unerklärte Sprung bannt, siehe die OneSync-Teleport-Lane. Panel, Ingress und `validateRuntimeSettings`
  nehmen den Schlüssel weiter an, weil ältere Resources ihn lesen und ein Entfernen den Snapshot bräche. Der
  Stift im Panel ist für Resources ab diesem Release wirkungslos; sein Text ist noch nicht angepasst.
- `AntiLuaMenu` und `AntiVehicleModifications` haben ebenfalls einen Stift. Ihre Optionen laufen
  im bestehenden `LegacyDetectionPolicy`-Snapshot erst ab Resource `0.2.48`; ältere Versionen
  erhalten beide Schlüssel nicht. `LuaMenuWhitelist` enthält maximal 512 exakte Textur-Namen
  (je 1–128 ASCII-Zeichen, ohne Wildcards, Vergleich ohne Groß-/Kleinschreibung), standardmäßig
  leer. Sie nimmt nur die Anti-Lua-Menü-Texturprüfung aus, nicht den Selbstschutz.
  **Seit 2026-11-05 (Owner-Freigabe nach Regel Nr. 2) steht `shared` nicht mehr in der Ban-Texturliste
  (`suite.menuTextures`):** ein generisches Dictionary, das ehrliche Skripte nach dem Join laden (auf einem
  Kundenserver zwei Bans in derselben Minute); die vMenu-Baseline (`vmenuTextures`) behält es. Die übrigen
  fünf Vanilla-Einträge (`commonmenu`, `commonmenutu`, `mpleaderboard`, `mpinventory`, `mplobby`) haben
  dasselbe Risiko und sind bewusst nicht angefasst. Pin: `test-legacy-detection-coverage.mjs`.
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
  deaktiviert auch zuvor eingeschaltete Platzhalter. Zeitlich begrenzte Freigaben verwenden die eigene
  Aktion `tutorial`, keine allgemeine Bewegungsfreigabe.
  **Tutorial-Session eines Frameworks (2026-10-27, Owner-Freigabe nach Regel Nr. 2 mit Doppelbestätigung,
  Kundenticket; nie auf einem FXServer gelaufen).** `NetworkStartSoloTutorialSession` ist eine reine
  Client-Native; die frühere serverseitige Ausnahme konnte sie nie sehen. Qbox (`qbx_core`) startet die
  Session beim Laden von `client/character.lua` und in `chooseCharacter()` und beendet sie selbst in
  `client/events.lua` (`QBCore:Client:OnPlayerLoaded`). Wails ließ den Spieler noch in der Charakterauswahl
  zu, die Lane meldete ihn danach: Fehlban auf jedem Qbox-Server mit dem Schalter an. Jetzt hält ein
  client-lokaler Halter (`trustedSessionState.installedTutorialHolders`, nie zum Server, nie ein Grant) die
  Lane still, solange eine integrierte Resource (Marker `6`, herkunftsgeprüfter Start) ihre Session hält:
  bis dieselbe Resource `NetworkEndTutorialSession` ruft (plus `Trusted.TUTORIAL_END_GRACE_MS`, 10 s, bis das
  Ende wirkt) oder stoppt. Ein Ende einer anderen Resource löst den Halter nicht; ein Ende wird nie an der
  Herkunft geprüft (es engt nur ein). `shared.lua` hat dafür einen eigenen Client-Hook statt des gedrosselten
  generischen: die Herkunft wird beim Aufruf geprüft, der Zustand gemerkt und nachgereicht, sobald Wails
  bereit ist (der Ladeaufruf von `qbx_core` kommt davor, höchstens 5 min Warten). `shared.js` beobachtet die
  beiden Natives über den normalen `wrap` (ohne Herkunftsprüfung und ohne Nachreichen, wie die übrigen
  JS-Hooks). **Lücken:** Code, der in einer integrierten Resource läuft, kann sich so eine Tutorial-Session
  erlauben; beendet eine andere Resource die Session, bleibt der Halter bis zum Ende oder Stopp der
  startenden Resource. Test: `test-tutorial-holder.mjs` (Hook, Halter und Lane in echter Lua-VM, vier
  Mutationen abgelehnt), Fälle in `test-server-authority.mjs`.
- `AntiVehicleModifications` ersetzt die drei alten Speed-/Handling-Schalter. Der vorhandene
  `legacyMain`-Worker prüft den vom Owner gelieferten Geschwindigkeits-/Beschleunigungsvergleich
  im 950–1050ms-Takt (seit 2026-10-22 1450–1550ms, siehe „Takt-Runde 2026-10-22“), mit dessen Rocket-Boost-, Fahrzeugtyp-, Fahrer-, Kollisions- und Pitch-Filtern.
  **Seit 2026-11-05 (Owner-Freigabe nach Regel Nr. 2) wird die Beschleunigung (> 15 m/s²) bestätigt:** drei
  Treffer in 9 s über `confirm` (Schlüssel `vehicle-modifier-acceleration`, ein `vehicle`-Grant setzt die
  Serie zurück); die Top-Speed-Grenze meldet weiter beim ersten Sample. Vorher bannte ein einziges Sample
  (Kundenserver 2026-11-05: 97,4 km/h, 17,87 m/s², normal fahrender Audi). Test: `test-server-authority.mjs`.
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
  **Fahrzeug-Reset nach einem durchgesetzten Report (Stand 2026-09-30, von Claude; nach Regel Nr. 2
  autorisiert; nie auf einem FXServer gelaufen).** Nur der Server entscheidet: `reportAndBanPlayer`
  schickt nach dem Admission-Gate und vor dem Kick-only-Drop `vehicle_sanitize`, also erst, wenn
  Bypass-Gruppen, Grant-Fenster und installierte Fahrzeug-Zustände (legitimes Nitro-Script)
  ausgeschlossen sind; der Client kennt beides nicht und setzt deshalb nie selbst zurück. Der Client
  merkt sich das aktuelle und das letzte Fahrzeug (höchstens 8) und setzt jeden Frame, solange der
  Spieler es fährt, Cheat-Power, Torque, Engine-Power und Top-Speed auf 1,0, Gravity auf 9,8 und die
  Höchstgeschwindigkeit auf die Grenze der Detection (Toleranz bzw. Modellmaximum × 1,5). Handling-Floats
  bleiben, es gibt keinen lesbaren Originalwert. Bei kick-only folgt der Drop sofort; der Reset greift
  dann nur, wenn das Frame vor dem Disconnect ankommt. Ein Menü, das die Werte jeden Frame neu setzt
  oder unterhalb von Lua hookt, kann gegenhalten.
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
  Manifest-Block für `@Wails/stuff/shared/shared.lua` bzw. `shared.js`; `IgnoredScripts` und
  `wails_ignore` werden respektiert. Verschlüsselte `.fxap`-Resources werden seit 2026-10-05 ebenfalls
  instrumentiert (Marker `wails_shared_escrow '1'`, siehe „Herkunftsprüfung über den ganzen Stack“).
  Änderungen sind atomar,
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
- **Der Auto Clientloader darf `monitor` nie anfassen** (Owner-Vorgabe 2026-09-23, gilt
  **nur** für den Auto Clientloader). Findet ein neuer Installer einen gültigen alten
  `.wails-clientloader-state.json`-Stand in `monitor`, stellt er das Originalmanifest wieder her
  und entfernt den verwalteten State. Drei unabhängige Sperren: die Installer-Entscheidung, eine
  letzte Prüfung direkt vor jedem Manifest-Schreiben (`hard_ignored_resource_write_refused`, erlaubt
  nur das verifizierte Original oder genau Original plus Guard-Block, nie Loader oder Dependency)
  und der Laufzeit-Broker auf beiden Seiten (`normalizeAutoClientLoaderResource`,
  `CL.invokingManagedResource`). Keine davon entfernen, weil eine andere sie „schon abdeckt“.
- **`monitor` bekommt nur die Wächter (Owner-Entscheidung 2026-09-27).** AGENTS.md hatte die
  Clientloader-Vorgabe vom 2026-09-23 auch auf die Shared-Instrumentierung bezogen; deren Ausschluss
  stammte aber aus `0f43fbc` (2026-08-13) ohne Owner-Entscheidung. Die Menüs injizieren fast alles
  in `monitor`, deshalb schreibt der Installer dort einen eigenen Block: Marker
  `wails_shared_integration 'guard'` (nicht `6`) und nur `client_script '@Wails/stuff/shared/shared.lua'`,
  sofern `monitor` Client-Lua hat. `shared.lua` erkennt `monitor` (`guardOnly`) und beendet sich
  serverseitig sofort (dort läuft txAdmins Kern, und die Anti-Backdoor-Wrapper um
  `PerformHttpRequest` würden dessen HTTP als Backdoor melden). Clientseitig laufen nur
  Herkunftsprüfung, Thread-Wächter und Executor-API-Scan: keine Event-Brücke (txAdmins Menü-Events
  zum Server brächen), keine Beobachtungen (txAdmins Teleports/Heals dürfen keine Witnesses prägen).
  Der eigene Markerwert ist tragend: jede Vertrauensentscheidung, die auf Marker `6` prüft
  (Event-Brücke, lokale Cross-Resource-Events in `shared.lua`/`shared.js`, `ObserveInstalledAction`,
  `IsInstalledEventIgnored`, `RegisterInstalledEventBridge`, serverseitig `isLiveInstalledHookResource`),
  schließt `monitor` damit ohne Sonderfall aus. Mit Marker `6` hätte ein aus `monitor` injiziertes
  `TriggerEvent('esx_ambulancejob:revive')` als legitimes Cross-Resource-Event gegolten. `guard` lassen
  nur `ReportInstalledInjection` (ohne Server-Event), `ReportInstalledExecutorApi`,
  `ReportInstalledThreadInjection`, `ReportInstalledSchedulerTamper` und der Readiness-Probe zu, jeweils
  nur für den Namen `monitor`. Der Katalog-Eintrag bleibt `ignored`/`trustedBootstrapIgnored` (kein
  Event-Katalog, keine strikten Intents); `sharedInstallerLiveMetadataMatches` akzeptiert für `monitor`
  entweder gar nichts oder genau Guard-Marker plus `client_script`. Nach jedem FXServer-Artifact-Update
  ist `monitor` wieder original, der nächste Boot installiert neu und startet einmal neu. Ist der
  Artifact-Ordner schreibgeschützt, gibt es nur die Warnung `monitor_guard_unwritable`, keinen
  Installer-Fehler. `IgnoredScripts` mit `monitor` nimmt es ganz heraus.
- **Kein `dependency 'Wails'` mehr im verwalteten Block (Stand 2026-09-27, Owner-Entscheidung).**
  `shared.lua`/`shared.js` warten beidseitig zur Laufzeit auf Wails (Server: `onServerResourceStart`,
  Client: Readiness-Handshake), die Dependency erzwang nur die Startreihenfolge. Bestehende Blöcke
  werden beim nächsten Installer-Lauf ohne sie neu geschrieben (einmaliger Neustart). Der Live-Abgleich
  verlangt sie nicht mehr. Der Validator in `ingress.js` akzeptiert jetzt alle Installer-Warnungen;
  vorher machte `started_before_wails` bei eingeschaltetem Auto Clientloader den ganzen Bericht
  ungültig, und `server.lua` schloss daraufhin das Protection-Gate.
  **Die Token-Routen folgen dem Seed (Stand 2026-10-03, von Claude; nicht released, nie auf einem
  FXServer gelaufen).** Bis dahin legte `shared.lua` die tokenisierte Server-Route
  (`ensureTokenizedDispatcher`) nur beim Registrieren eines Handlers an. Eine Resource vor
  `ensure Wails` registrierte ohne Seed, Clients sendeten tokenisiert, und jedes Client→Server-Event
  dieser Resource verschwand für den ganzen Boot ohne Logzeile (gleiches nach `restart Wails`, der
  Seed wechselt pro Boot). Verdacht für die kaputten Menüs bei einem Kundenserver (Umkleide, Garage, Funk,
  Türen), nicht live bestätigt. Jetzt hört `shared.lua` per
  `AddStateBagChangeHandler('wailsEventSubstitutionSeed', 'global', …)` auf den Seed; der Server-Zweig
  entfernt die alten Token-Handler und registriert jede geschützte Route unter dem neuen Namen.
  **`ensure Wails` muss deshalb nicht zuerst stehen.** Wails löscht den Seed nie, es überschreibt ihn
  nur: Clients bleiben beim Wechsel tokenisiert, Pakete auf alte Namen finden keinen Handler mehr und
  landen nie im Plaintext-Honeypot (der bannt nicht ausnehmbar als `AntiTriggerServerEvent`). Test:
  Seed-Follow-Vektor in `test-shared-installer.mjs` (Seed nach allen Registrierungen, Seed-Wechsel,
  Mutation ohne Listener schlägt fehl). Offen für den Livetest: ob FXServer den serverseitigen
  Change-Handler auch für einen serverseitigen GlobalState-Schreibvorgang auslöst.
  **Stille Abwürfe sind sichtbar.** `shared.lua` meldet jede Stelle, an der es ein Event verwirft
  (`dropDiagnostics`: Wails nicht bereit, lokaler Dispatch blockiert (mit `from <auslösende Resource>`), lokaler Trigger ohne Aufrufer,
  Server-Event nicht gesendet samt Grund aus `authorizeInstalledServerEvent`, veraltete Signatur,
  Routen neu registriert), gedrosselt auf einmal pro Art und Event in 30 s, über den Export
  `ReportInstalledDrop` (Client: `secureSend('installed_drop')`, ≤ 30/min; Server: ≤ 30/min pro
  Resource). Beide Seiten schreiben nur ins Dev-Log, nie eine Detection, nie ein Ban, nie eine
  Entscheidung über das Event.
  **Die rohen Netzwerk-Brücken laufen durch dieselbe Entscheidung (Stand 2026-10-10, von Claude;
  Owner-Auftrag nach dem sky_phone-Ticket; nie auf einem FXServer gelaufen).** Cfx baut
  `TriggerServerEvent` aus `msgpack.pack_args` plus globalem Zugriff auf `TriggerServerEventInternal`;
  eine Resource, die selbst packt und die Brücke ruft (sky_phone, `bridge/network.lua`, ihr einziger
  Callback-Kanal), lief an `shared.lua` vorbei, kam im Klartext ohne Signatur an und löste
  `plaintext_route` aus. Ein Eintrag in `IgnoredEvents` war nur die Umgehung. `shared.lua` ersetzt
  jetzt im Client-VM `TriggerServerEventInternal`/`TriggerLatentServerEventInternal`: bereits geroutete
  Namen (`unconvertEvent`), ignorierte Events und alles vor dem Seed gehen unverändert durch; sonst
  wird im Bootstrap tokenisiert oder im laufenden Betrieb derselbe Weg wie bei der öffentlichen API
  gegangen (Aufrufer-Suche, Injection-Meldung, Bridge-Intent), danach Tokenname plus Signatur. Die
  Signatur wird **in die Bytes gespleißt** (ein gepacktes Argument-Array bekommt hinter dem
  Array-Header ein neues erstes Element); Entpacken und Neupacken würde nil-Lücken und Zahlentypen
  verändern. Das Layout wird beim Laden gegen `msgpack.pack_args('a','b')` und `pack_args()` geprüft;
  passt es nicht, bleibt die Brücke unangetastet (Verhalten wie vorher). Ein nicht lesbares Payload
  wird verworfen und im Dev-Log gemeldet, nie im Klartext gesendet. **Das kippt die frühere
  Invariante „shared.lua/shared.js lassen die Cfx-Scheduler-Primitive unberührt“.** `shared.js` hat
  keine Tokenisierung und keine Signatur, deshalb gibt es dort kein `plaintext_route`; sein Gegenstück
  ist der Bridge-Intent: ein roher Brückenaufruf registrierte keinen, und der Handler eines
  JS-Servers (`ConsumeInstalledServerEvent`) verwarf das Event. `shared.js` ersetzt daher
  `TriggerServerEventInternal`/`TriggerLatentServerEventInternal` im Client und gibt einem Aufruf, den
  es nicht selbst weitergereicht hat, dieselbe Entscheidung wie `emitNet` (vor Wails und für
  ignorierte Events unverändert, sonst Aufrufer aus einer Datei der Resource plus akzeptierter Intent,
  bei RPC-Transporten mit dem per `msgpack_unpack` gelesenen Callback-Namen). Die öffentlichen
  Wrapper markieren den Namen, den sie weiterreichen, damit ihr eigener Durchlauf nicht ein zweites
  Intent erzeugt. Das Payload wird in JS nie verändert. Eine Hilfsfunktion, die
  beliebige Eventnamen an die Brücke reicht, bleibt von eingeschleustem Code im selben VM nutzbar,
  sobald ein Frame der Resource im Stack steht (wie jede öffentliche Hilfsfunktion); die Grenze
  bleibt der Server. Test: `scripts/test-shared-installer.mjs` (`bridgeVectorHarness`, echte Lua-VM,
  vier Mutationen geprüft). **Offen (nur Livetest):** dass FXServers `pack_args` wirklich ein Array
  liefert (die Layout-Probe fängt das Gegenteil ab) und die Kosten pro Send (ein `gsub` mehr) unter
  Luraph.
  **Die Tokenisierung ist Verschleierung, keine Vertrauensgrenze; das Routing-Secret macht die
  Signatur erst fälschungssicher (Stand 2026-10-08, von Claude; Security-Härtung ohne neue
  Detection; nie auf einem FXServer gelaufen).** Der Seed ist `resourceBootId` und liegt in
  `GlobalState.wailsEventSubstitutionSeed`: jeder Client-Code liest ihn, leitet jeden Routingnamen ab
  und baut ein formgültiges `stamp:sequence`. Die „Signatur“ aus `dispatchTokenizedEvent` prüft bis
  dahin nur Format, ±10-s-Fenster und Einmaligkeit; sie ist kein MAC. Beobachtet in einer Testsession
  zweier Bypass-Versuche (Seed und daraus abgeleitete Tabelle wurden extrahiert). Seitdem:
  `ingress.js` liefert 16 CSPRNG-Bytes (`wailsRoutingSecret`), `server.lua` gibt pro Spieler und
  Connection-Epoch ein 32-Hex-Secret aus (`routingEnvelope`), und zwar als **letztes Feld des
  einmaligen Lua-only `wails:init`**, wie den Heartbeat-Schlüsselbatch: nicht über den Control-Kanal,
  denn die NUI-Seite entschlüsselt jeden Control-Frame und darf kein Geheimnis halten; Code, der nach
  dem Join eingeschleust wird, hat das Event schon verpasst. Ein vorhandenes, aber fehlerhaftes Feld
  lässt den Init scheitern (`invalid-routing-envelope`), ein fehlendes ist gültig (kein Secret, nichts
  wird durchgesetzt); ein wiederholter Init ohne das Feld behält das alte Secret. `client.lua`
  speichert es zusammen mit der Session und bestätigt nach `transport_ready` per
  `routing_secret_ack` (eigene Rate-Klasse `routingsecret`). Erst die Bestätigung (oder die Frist)
  schaltet die Durchsetzung für diesen Spieler scharf. Das Secret verlässt `client.lua` nur über den
  Export `GetRoutingSecret`, der den Aufrufer per `managedObservationResource` prüft (Marker `6`,
  laufend): in `monitor` (Marker `guard`) oder einer nicht integrierten Resource eingeschleuster Code
  bekommt `nil`. `shared.lua` hängt es als dritten Teil an die Signatur (`stamp:sequence:secret`;
  ältere Server ignorieren den Zusatz). Server-seitig fragt `shared.lua` über `RoutingSecretFor`
  (nur integrierte Resources, Antwort `false` = nicht durchsetzen) und cached 5 s (nicht
  durchgesetzt 2 s); ein Mismatch wird einmal neu erfragt, bevor er geglaubt wird.
  **Fail-open und kein Ban, bewusst:** Fehlt die Bestätigung (Join, Transport-Neuaufbau, Fehler im
  Export) wird wie vorher geprüft. Die Bestätigung kontrolliert der Client, deshalb wird sie nicht
  ewig abgewartet: 30 s (`ROUTING_ACK_DEADLINE_MS`) nach dem ersten ausgegebenen Init einer
  Connection-Epoch gilt das Secret auch ohne Bestätigung als durchgesetzt. Das ist unkritisch für
  einen langsam ladenden ehrlichen Client (der Bootstrap darf bis zu 500 s dauern): er hält das
  Secret schon seit dem Init und signiert damit, die Bestätigung kommt nur später.
  Ein falsches oder fehlendes Secret bei durchgesetztem Spieler
  **verwirft** das Event und schreibt eine `routing-secret`-Zeile ins Dev-Log
  (`ReportInstalledDrop`), meldet aber keinen `signature_*`-Verstoß und bannt nie (Regel Nr. 4: ein
  ehrliches Event in einem Rennen kostet ein Event, ein Fehlban einen Spieler). Der
  `plaintext_route`-Köder und die bestehenden `signature_*`-Verstöße sind unverändert. **Grenzen:**
  (1) vor der Bestätigung (bis zum Eintreffen von `transport_ready`, höchstens 30 s) ist die
  Signatur wie zuvor aus dem Seed fälschbar; (2) Code, der **innerhalb** einer integrierten Resource läuft,
  kann das Secret über den Export holen (strukturelle Client-Grenze, dort greift die
  Herkunftsprüfung); (3) ein Spieler mit Secret kann seine eigenen Events natürlich weiter senden:
  die Handler der Kundenresources müssen ihre Eingaben selbst prüfen. Test:
  `scripts/test-routing-secret.mjs` (echte Lua-VM, unabhängige Nachbildung der Substitution, 8
  Mutationen), Teil von `npm run test:security`. **Ausrollen:** Resource und Panel sind unabhängig
  (kein Protokollfeld, kein Settings-Schlüssel, kein Panel-Deploy nötig); auf einer Testbox
  prüfen, dass `routing secret confirmed` im Dev-Log erscheint und dass die Menüs der Kundenresources
  danach noch Events senden, bevor es die Flotte erreicht.
  **Privates Routing / Köder-Seed (Stand 2026-10-08, von Claude; Detection-Logik mit ausdrücklicher
  Doppelbestätigung des Owners nach Regel Nr. 2; standardmäßig AUS, nie auf einem FXServer gelaufen).**
  Opt-in pro Server über den Convar `wails_decoy_seed 1` (nicht per Panel: ein Settings-Schlüssel wäre
  der Vier-Stellen-Vertrag und ein Flotten-Eingriff; wird einmal beim Boot gelesen, eine Änderung
  braucht einen vollständigen Serverneustart, kein bloßes `restart Wails`). Aus: nichts ändert sich,
  der Seed ist die `resourceBootId` wie bisher. An: `GlobalState.wailsEventSubstitutionSeed` trägt einen
  **Köder-Seed**, davor wird `GlobalState.wailsEventRoutingMode = 'private'` gesetzt. Der echte Seed
  verlässt den Server nur (a) im Routing-Feld des einmaligen Lua-only `wails:init` an den
  Client (`seed`-Feld, 64 Hex, nie über die NUI-Seite) und (b) über den Export `RoutingSeeds` (nur integrierte Resources) an die
  Server-VMs. `client.lua` gibt ihn über `GetRoutingSeed` nur an integrierte Resources. Wer den
  bekannten Schlüssel liest und daraus Routennamen ableitet, trifft den Köder: der Server registriert
  pro geschütztem Event zusätzlich einen Handler auf dem Köder-Namen, und ein Trigger darauf meldet
  `decoy_route` (Bann über `AntiTriggerServerEvent`, nicht ausnehmbar). Kein ehrlicher Pfad leitet je
  vom Köder ab, deshalb ist der Treffer eindeutig. **Klartext im privaten Modus** entscheidet Wails pro
  Spieler (`PlaintextRouteState`): `allow`, solange der Client den Seed noch nicht bestätigt hat oder
  erst vor weniger als 10 s (`ROUTING_PLAINTEXT_GRACE_MS`); `ban` (der übliche `plaintext_route`-Köder)
  danach; `drop` (verwerfen und loggen, **nie** Ban), wenn der Seed zugestellt und 30 s lang nie
  bestätigt wurde — ein Client ohne Seed ist kein Beweis. Jede Ablehnung oder jeder Fehler des Exports
  heißt `allow`, und der Export hat bewusst kein Rate-Limit (unter einer Flut würde daraus sonst ein
  `allow`). Der Client tokenisiert im privaten Modus nie aus `GlobalState`, bis Wails ihm den Seed gibt
  (davor Klartext, 500-ms-Drossel für die Nachfrage); `restart Wails` löscht den Seed auf beiden Seiten
  (Klartext, bis der neue Seed da ist); eine Server-VM, die Wails beim Seed-Wechsel nicht erreicht,
  wiederholt die Nachfrage 20 s lang, damit ihre Routen nicht für den ganzen Boot fehlen.
  **Grenzen:** (1) Ein Angreifer, der die Logik aus `shared.lua` liest (Devirtualizer), sieht das
  Moduskennzeichen und weiß, dass der Schlüssel ein Köder ist; der Köder fängt Werkzeug, das nicht
  nachgezogen wurde (genau der geleakte Cheat), keinen angepassten Angreifer. (2) Der Seed kommt mit dem
  Init, nicht früher; bis dahin und bis zu 10 s nach der Bestätigung ist Klartext erlaubt, das
  Join-Fenster ist dort kürzer als bei einer Zustellung über den Control-Kanal, aber nicht null. (3) Ein gemischter Stand (neues Wails, aber Resources mit
  altem `shared.lua` in einer laufenden VM) leitet vom Köder ab und würde ehrliche Spieler melden:
  deshalb nur mit vollständigem Serverneustart einschalten. (4) Doppelte Handlerzahl pro geschütztem Event.
  **Vor dem Einschalten auf einer Testbox prüfen:** Dev-Log zeigt `routing secret confirmed`, die Menüs
  der Kundenresources senden danach Events, es erscheinen keine `decoy_route`-/`plaintext_route`-
  Meldungen für ehrliche Spieler, und `restart Wails` lässt Events nach wenigen Sekunden wieder durch.
  Mutationstest und Verhaltensvektoren: `scripts/test-routing-secret.mjs` (24 Mutationen).
- **Eigene Client-Loader brauchen die `@@clientloader:`-Konvention (Stand 2026-12-02, von Claude; nur Diagnose, kein
  Urteil; nicht ausgerollt).** Lädt eine Resource ihren Client-Code selbst per `load()` unter einem Chunk-Namen ihrer
  eigenen Resource (`"@core/clientcode/x.lua"`), stuft `provenance.classify` jeden Frame als `forged-file` ein (Pfad nicht
  deklariert): jede bewachte Native, jedes `TriggerEvent` und jedes `CreateThread` daraus ist `AntiCodeInjection`/
  `AntiThreadInjection`, und ihre Server-Events scheitern an der Callsite-Inventur (`unverified-callsite`). Gefunden an
  einem Crimelife-`core` (Code als Lua-Strings in `server_script`s, per `TriggerLatentClientEvent` geschickt); die
  Prod-Bans zeigen dasselbe Muster bei einem Gangwar-Server (`resource gw`). Unterstützt ist: Chunk-Name
  `@@clientloader: <pfad>`, jeder geladene Pfad im `clientloader {}`-Block und die Datei unter genau diesem Pfad auf der
  Platte (nicht in `files {}`, dann bleibt sie serverseitig) mit denselben Zeilennummern wie der ausgeführte Code. Der
  Installer erkennt den Fall jetzt heuristisch (`load(`/`loadstring(` mit einem Chunk-Namen-Argument, das mit genau
  einem `@` beginnt, in einer Client-Lua-Datei einer instrumentierten Resource) und meldet die Warnung
  `custom_loader_detected`; `server.lua` druckt die Anleitung in die Konsole. `@@`-Chunks (ox_lib, esx_lib, die
  Konvention) und `load()` ohne Chunk-Namen lösen nichts aus. Warnungsart im Validator von `ingress.js` eingetragen.
  Bewusst **nicht** geändert: `managedCallerInfo` akzeptiert jeden `@<eigene Resource>/`-Chunk als eigene Datei,
  `provenance.check` nicht. Ihn zu verschärfen würde aus einem verworfenen Event eine `AntiCodeInjection`-Meldung machen.
  Test: `test-shared-installer.mjs` (fünf Loader-Formen, ignorierte Resource).
- **AntiLoadInjection: Server-Abgleich der Aufrufstellen (Stand 2026-12-02, von Claude; Idee des Owners, nach Regel
  Nr. 2 mit Doppelbestätigung gebaut; Beta, Default aus, auch für neue Lizenzen (`UNTESTED_NEW_DETECTIONS`); nie auf
  einem FXServer oder Client gelaufen, nicht ausgerollt).** Ein Loader-Hook, der eine Datei beim Laden auf dem Client
  verändert (Code vorne einfügen, in Zeile 1 quetschen, hinten anhängen), kann auch die Datei-Lesevorgänge von
  `shared.lua` beantworten; dann besteht die Client-Prüfung. Jetzt merkt sich `provenance.check` nach jeder bestandenen
  Prüfung die direkte Aufrufstelle (Resource, Pfad, Zeile, Funktionsstart, Funktionsende, Native, Tail-Call), nur für
  Frames der Klassen `own`/`external` und keine ox_lib-Modulpfade, einmal pro Session (höchstens 4096, Warteschlange
  256), und schickt sie im Sekunden-Thread alle 5 s gebündelt (≤ 64) über den neuen Export `AttestInstalledCallsites`
  (`client.lua`, nur integrierte Resource, ≤ 8 Batches pro 10 s, Lease wie `AnnounceInstalledIntent`) als neue
  verschlüsselte Art `callsite_attest`. **Vierstellenvertrag:** `secureSend` in `client.lua`, `KIND_LIMITS` in `ingress.js`
  (16 KiB, Burst 16, Überlauf `callsite_attest_rate_exceeded` nur Log), Handler und `RATE_LIMITS.callsiteattest` (30/60 s) in
  `server.lua`. `shared.lua` sammelt nur, solange `InstalledGuardState` als vierten Wert `true` liefert, und nur dort, wo
  die Herkunftsprüfung läuft, also mit eingeschaltetem `AntiCodeInjection` (der Panel-Text sagt das). Der Server liest
  die Datei selbst (`trustedLoadResourceFile`, Cache pro `startedResourceGeneration`, ≤ 512 Dateien) und wendet
  `attestVerdict` an: **dieselben Regeln wie `provenance.frameVerdict`/`provenance.callsite`** (Zeile hinter dem
  Dateiende, Funktionsstart ohne `function`, Aufrufzeile ohne Native/`InvokeNative`/Alias). Bei gleichen Bytes ist das
  Urteil identisch (`test-callsite-attestation.mjs` vergleicht 3600 zufällige Fälle), ein ehrlicher Client weicht also
  nie ab. **Urteil:** ab drei verschiedenen abweichenden Aufrufstellen wird nach 30 s geurteilt; eine Datei zählt dann nicht,
  wenn ein zweiter verbundener Spieler in den letzten 10 min in derselben Datei abwich, wenn sie sich seit dem ersten
  Lesen verändert hat oder wenn `wailsFileModifiedAt` (neuer privater Export in `ingress.js`, `fs.statSync` innerhalb
  von `GetResourcePath`) sagt, dass sie nach dem Start ihrer Resource geändert wurde (Start aus `onResourceStart`, für
  vorher gestartete Resources der Wails-Boot). Bleiben drei, bannt `laneBan` (Bypass, Schalter) mit
  `Player tried to use load injection (V296): <resource>`. **Grenzen:** alle Angaben kommen aus `debug.getinfo` auf dem
  Client; ein Cheat, der `debug.getinfo` vor `shared.lua` ersetzt, kann zur Server-Datei passende Angaben schicken (offen:
  ob FiveM `shared_script`s einer Resource vor dem ersten `client_script` und damit vor `shared.lua` lädt, nur live
  prüfbar). Minifizierte Ein-Zeilen-Dateien, Escrow und `@@clientloader:`-Chunks liefern nichts. Wer eine Datei ändert,
  ohne die Resource neu zu starten, schaltet sie bis zum Neustart aus der Prüfung. Bot-Wissen: in `notYetPublic`, erst mit
  dem Release aufnehmen. Ausrollen: erst Resource, dann Panel (neuer Detection-Key, in `CONFIGURATION_KEYS_SINCE_WIDE_POLICY`).
- **Anti-Invincible V2 zählt keine gecancelten Treffer mehr (Stand 2026-12-02, von Claude; nach Regel Nr. 2 mit
  Doppelbestätigung; nie auf einem FXServer gelaufen, nicht ausgerollt).** Ein Safezone-Script oder ein eigener AC, der
  `weaponDamageEvent` cancelt, ließ das Opfer wie unverwundbar aussehen (V289). Ein Treffer zählt nicht mehr, wenn
  `WasEventCanceled()` in Wails' Handler schon `true` ist (der Canceller lief vorher) oder wenn eine integrierte
  Server-Resource ihn als gecancelt meldet: `shared.lua` registriert serverseitig in jeder Resource, deren eigene
  `server_script`s `CancelEvent` und `weaponDamageEvent` enthalten (oder einen Glob), per `SetTimeout(0)` einen späten
  Beobachter (nach den eigenen Handlern der Resource), der bei `WasEventCanceled()` den neuen Export
  `ReportCancelledHit(sender, hitGlobalId)` ruft (nur integrierte Resources). `recordCancelledHit` merkt sich Ziel,
  Schütze und Zeit (an die Connection-Epoch gebunden, ≤ 64 Schützen pro Ziel); der 800-ms-Thread verwirft einen Treffer,
  zu dem eine Meldung von höchstens 100 ms davor bis 3 s danach existiert. **Grenzen:** eine nicht integrierte Resource,
  die nach Wails cancelt, wird nicht gesehen; ein Handler, den eine Resource erst später zur Laufzeit registriert, läuft
  nach dem Beobachter; die Reihenfolge, in der FXServer Resources ein Event zustellt, ist nicht live geprüft.
  `AntiReplicatedVehicleGodmode` hat dasselbe Muster und ist nicht angefasst. Test: `test-invincible-cancel.mjs`,
  `test-damage-handler.mjs` (unverändertes Verhalten ohne Cancel).
- **txAdmin-Chat-Vorschläge erreichen den Chat (2026-12-02, von Claude; nicht ausgerollt).** Wails blockierte jedes lokale
  `TriggerEvent` von `monitor` in einen Netz-Handler, also auch txAdmins `chat:addSuggestion`/`chat:removeSuggestion`
  (Westside: 37 Drops, txAdmin-Befehle fehlten in der Chat-Autovervollständigung). `foreignLocalDispatchBlocked` lässt
  genau `chat:addSuggestion`, `chat:addSuggestions` und `chat:removeSuggestion` mit `GetInvokingResource() == 'monitor'`
  durch; alles andere aus `monitor` (auch `chat:addMessage`) bleibt blockiert. Ein lokaler Trigger betrifft nur den
  eigenen Client, Vorschläge sind reine UI. Test: `test-shared-installer.mjs`, Pin in
  `test-legacy-detection-coverage.mjs`.
- **Der Auto Clientloader konvertiert keine Resource, die vor Wails gestartet ist** (Owner-Vorgabe
  2026-09-23). `ingress.js` hält beim Laden (erstes Wails-Script) fest, welche Resources schon
  `started`/`starting` sind — `server.cfg` davor oder als Abhängigkeit vorher gestartet — und merkt
  sich das in `GlobalState['wails:startedBeforeWails']`: überlebt `restart Wails` (wo sonst alles
  als „vorher“ gälte), aber keinen Server-Neustart. Der Installer überspringt diese Resources mit
  Warnung `started_before_wails` und baut eine bestehende Konvertierung zurück; ohne Snapshot
  (`null`) verweigert er jede Konvertierung. Seit der verwaltete Block kein `dependency 'Wails'` mehr
  setzt, startet eine frühere Resource Wails nicht mehr als Abhängigkeit mit.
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
  fail-closed nicht überschrieben wird (`auto_clientloader_manifest_changed`, schließt das Gate). Das gilt
  nur, solange das Manifest noch den Wails-Loader trägt. Steht dort kein Loader mehr (Block,
  `wails_auto_clientloader` oder Stub-Pfad), hat der Betreiber das Manifest ersetzt (Ticket 2026-10-27: Wails
  entfernt, Resources neu hochgeladen, die Dot-Dateien blieben liegen, 64+ Fehler und jeder Join abgewiesen).
  Dann wird der alte State verworfen, das Manifest auf der Platte ist das neue Original, und die Konsole meldet
  `stale_clientloader_state` (Warnung, kein Fehler; steht in der Allowlist von `ingress.js`). Das gespeicherte
  Original wird dabei nie zurückgeschrieben. Test: `test-shared-installer.mjs` (Re-Upload mit und ohne Auto
  Clientloader, nur Shared-Block mit CRLF, `monitor`, drei Mutationen geprüft). Die Cfx-Bootstrap-Ressourcen `mapmanager`, `spawnmanager`,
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
- **Übertragung gepipelinet, Ausführung geordnet (Stand 2026-09-23).** Es gibt keine
  Größen-Abkürzung (`wails_clientloader_threshold` und der Direktversand sind entfernt): jedes
  Payload läuft durch `state.transferQueue` in Request-Reihenfolge, der Worker wartet aber weder auf
  die Chunk-ACKs einer Resource noch auf ihre Ausführung: ein gemeinsames Fenster von `chunkWindow`
  unbestätigten Frames gilt über alle Resources des Spielers, Resends laufen nach `resendMs`. Ein
  Frame trägt mehrere Chunks (bis `frameBytes` = 100 KiB geschätztes JSON), auch über
  Resource-Grenzen: `ui.js` entschlüsselt Control-Frames strikt nacheinander, jeder wartet auf seinen
  Lua-Callback (~50 ms). Ein Frame pro Datei kostete live 550–850 ms für jede Resource mit
  `locales/*.lua` als Client-Scripts, die Ausführung selbst nur 50–100 ms.
  **ACKs gehen als eine Liste pro Frame, nie ein Event pro Chunk, und `success` wird bestätigt.** FXServer
  drosselt eingehende Net-Events pro Spieler und verwirft den Überschuss still. Mit Chunk-ACKs pro Chunk riss
  ein Frame voller kleiner Dateien das Limit und nahm den `success` einer Resource mit; der Spieler blieb für
  immer im Solo-Bucket (live: esx_skin, esx_accessories). Deshalb: `chunk-ack` trägt eine Liste (≤ 512), und
  der Client wiederholt `success` jede Sekunde (max. 30×), bis `success-ack` kommt. Jeder neue Pfad, der viele
  Client→Server-Events auf einmal auslöst, muss genauso bündeln. Die Ausführungsreihenfolge erzwingt allein der Client: `CL.advance()` bootstrappt nur den
  ersten nicht fertigen Eintrag in `CL.order` (Startreihenfolge = Abhängigkeitsreihenfolge), ein
  vollständig empfangenes Payload (`loaded`) wartet auf jede früher gestartete Resource. Bootstrap
  und `success` gehen sofort beim Zustandswechsel raus; der Stub wird über das feste lokale Event
  `__cfx_internal:wails:clientloader-ready` (`Trusted.SignalClientLoaderReady`) geweckt und fragt
  nur als Fallback sekündlich. Weil eine späte Resource legitim hinter allen früheren wartet, schlägt
  das Delivery-Deadline nur bei Stillstand zu: jede abgeschlossene Resource desselben Spielers
  (`state.completions`) startet es neu. `success` wird nie wiederholt; die Buckets `clientloader`/
  `clientloaderack` sind deshalb für einen ganzen Join innerhalb eines Fensters bemessen.
- **NUI-Requests vor dem Payload werden gehalten (Stand 2026-09-23).** Die NUI-Seite einer konvertierten
  Resource lädt beim Resource-Start, ihre Client-Scripts kommen Sekunden später. Eine Seite, die sich
  einmal beim Laden meldet (esx_identity `fetch("http://esx_identity/ready")`), traf keinen Callback und
  das Script wartete für immer (sichtbar nur bei neuem Charakter). Der Installer schreibt die literalen
  `RegisterNUICallback`/`RegisterNuiCallback`-Namen der konvertierten Dateien als `clientloader_nui`
  in den verwalteten Block; `shared.lua` registriert dafür sofort einen Platzhalter, hält frühe Requests
  samt Original-Responder (max. 8 pro Name) und übergibt sie dem echten Callback, sobald das Script ihn
  registriert. Dynamische Namen werden nicht erfasst. Der Stub bleibt unverändert. Die Client-Seite des
  Protokolls (Broker-Requests, Chunk-Validierung und -ACKs, Prüfsummen, Delivery-Token-Bootstrap,
  alle Deadlines) läuft seit 2026-09-23 einmal zentral im Block „Auto Clientloader transfer“ in
  `client.lua`; der Server sendet dafür an feste Event-Namen mit der Zielresource als erstem
  Argument. Der installierte Stub in jeder Zielresource holt sich nur noch per
  `exports.Wails:ClientLoaderPoll()` seine eigene fertige Payload (Wails prüft `GetInvokingResource`
  und den `wails_auto_clientloader`-Marker, eine Resource bekommt nie fremden Code), führt sie aus
  und meldet `ClientLoaderDone()`. Pull statt Push, weil `TriggerEvent` in `client.lua` bewusst
  versiegelt ist. Der zentrale Broker liest und cached die manifest-deklarierten Lua-Dateien serverseitig.
  **Chunks nur verschlüsselt (Stand 2026-09-23).** Payload-Chunks reisen ausschließlich als
  `clientloader_chunks` über den AES-GCM-Control-Kanal (`sendSecureControl`), nie als Klartext-Net-Event
  — ein Event-Logger hätte sonst genau die Scripts mitschneiden können, die der Clientloader schützen
  soll. Die Bytes gehen base64-kodiert (JSON kann beliebigen Quelltext nicht tragen: ANSI-Dateien,
  Steuerzeichen), die Kodierung wird wie die Prüfsummen einmal pro Datei-Chunk gecacht. Grenzen, die
  zusammenhängen: 64-KiB-Chunk → ~88 KB Klartext unter `MAX_PLAINTEXT_BYTES` (120 KiB); höchstens
  `chunkWindow` = 16 unbestätigte Chunks, weil die NUI-Control-Queue 128 Frames fasst und ein Überlauf
  (`control_queue_overflow`) die Session ersetzt; der Client-Handler liefert für alles Wohlgeformte
  `true` (ein `false` wird `control_failed` → Session-Neuaufbau). Requests werden erst bei
  `transportState.ready` angenommen. Status und Bootstrap-ACK bleiben Klartext (kein Code darin).
  Nicht verschlüsselbar ist, was danach passiert: der Code läuft per `load()` in der Ziel-Resource.
  **Reihenfolge = Startreihenfolge.** `client.lua` legt den Transfer-Zustand im eigenen
  `onClientResourceStart` an (verwaltete Resources starten garantiert nach Wails) und schickt die
  Requests in dieser Reihenfolge (`CL.order`), nie in Hash-Reihenfolge — sonst lief
  `esx_multicharacter` vor `esx_skin`/`esx_identity`/`esx_context` und der Spieler blieb schwarz.
  **Zulassung wartet auf den Clientloader (Owner-Vorgabe 2026-09-23).** Der Spieler bleibt im
  Spawn-Solo-Bucket, bis `autoClientLoaderReleaseReady` true ist; bis zur Zulassung liefert
  `trustedIsEnabledBody` für Gameplay-Detections `false` (Selbstschutz nicht; Worker laufen und pulsen
  weiter, weil die Zulassung auf diese Pulse wartet — ein Anhalten der Threads wäre ein Deadlock; Deckel
  5 min gegen ein zurückgehaltenes Freigabe-Frame), und `reportAndBanPlayer` ignoriert Gameplay-Typen
  vor `admittedAt` (nicht `nonExemptibleDetections`, nicht `ExternalResource`). Der Join-Toast zeigt
  dazu `Clientloader active` → `clientloading resources..` → `Done, Have Fun!`, ohne Resource-Namen.
  `client.lua` schickt dafür nur strukturierte Ereignisse (`kind`, je einmal), den Text baut
  `ui.js` (`progress`-Phase, rein kosmetisch).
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
- **Client-Exports nur über `Trusted.registerInstalledActionExport` (Stand 2026-09-23).** Cfx'
  `exports(name, fn)` registriert über das öffentliche `AddEventHandler`, das
  `initNativeExecValidation()` versiegelt — danach ist es ein stiller No-op. Bis 2026-09-23 existierten
  `IsInstalledEventIgnored`, `RegisterInstalledEventBridge`, `ObserveInstalledAction` und
  `ReportInstalledSchedulerTamper` deshalb auf dem Client nie (live gemessen: „No such export“): die
  Client-Witnesses, die Event-Bridge und der Framework-Ignore-Helfer waren nie aktiv, `shared.lua` fiel
  per `pcall` still auf den Kompatibilitätsmodus zurück. Der Helfer registriert jetzt das Export-Event
  `__cfx_export_Wails_<name>` selbst über `internalAddEventHandler`. **Damit sind diese Pfade erstmals
  scharf und noch nicht live verifiziert.**
- Installierte Client-/Server-Instrumentierung ruft den eigenen schmalen
  `ObserveInstalledAction(nativeName, detail)`-Export auf und braucht dafür **keine zusätzliche
  Resource-ACE**. Der Aufrufer kann weder Aktionskategorie noch Dauer wählen: Wails leitet die
  Kategorie aus einer festen Native-Zuordnung ab und setzt immer exakt 3000ms. Client-Meldungen
  sind an Source, Session-Token und aktuelle Transport-Identität gebunden; der Shared-Wrapper
  begrenzt sie zusätzlich auf den eigenen Ped/Player bzw. dessen aktuelles Fahrzeug. Relevante
  aktuelle und Legacy-Detections (einschließlich beider NoClip-Pfade) respektieren dieses kurze
  Fenster. Der separat manuell nutzbare `GrantPlayerAction`-Export bleibt ACE-geschützt.
- **Clientseitig wird nur instrumentiert und weitergereicht, was Wails auswertet (Stand 2026-10-03,
  von Claude; nach Regel Nr. 2 autorisiert; nie auf einem FXServer gelaufen).** `client.lua`s
  `ObserveInstalledAction` schickt nach dem Kamera-Tracking nur noch Natives aus
  `Trusted.ServerConsumedObservationNatives` an den Server: die 16, für die der Server einen Witness
  bildet (6× movement, 3× sprint, `SetPlayerModel`, 2× Waffenvergabe, 4× Heal). Mit allen anderen
  Client-Beobachtungen hat er nichts gemacht. `test-wails-security.mjs` leitet das Set aus dem Server-Handler ab und
  vergleicht es; ein neuer serverseitiger Witness braucht dort einen Eintrag. Entsprechend installiert
  `shared.lua` auf dem Client nur Hooks für `provenanceCheckedNatives` (der Injection-Guard umschließt
  die bewachten Natives unverändert) und keine Entity-Intent-Hooks (Intents sind eine serverseitige
  Autorität). `shared.js` gatet clientseitig auf `clientObservedNatives` (26 Natives, seit 2026-10-04 inkl. der drei Invincible-Setter, siehe `AntiInvincible`);
  `test-shared-installer.mjs` gleicht Lua, JS und Client ab. Serverseitige Instrumentierung ist
  unverändert. Entfernt wurden außerdem die nie gelesene Textur-Autorisierung
  (`UpdateInstalledTextureAuthorization`/`IsInstalledTextureAllowed`) und der tote Intent-Zweig.
- **Zwei lesende Client-Kanäle seit 2026-11-12, keine Grants.** Der Halter-Spiegel (`installed_holder`) und die
  angekündigten Intents (`installed_intent`) erzeugen weder Grant noch Persistent-State noch Entity-Intent und
  zählen deshalb nicht zu den vier Ausnahmen des nächsten Eintrags. Sie sind aber Client-Aussagen, die ein
  Server-Urteil entschuldigen (Spiegel) bzw. um 1,5 s aufschieben und zurückziehen (Fremdziel). Regeln, Grenzen und
  Restrisiko stehen bei „Halter-Spiegel zum Server“ und „Angekündigte Client-Intents“. Wer einen dritten solchen
  Kanal baut, bindet ihn genauso: Connection-Epoch, integrierte laufende Resource beim Schreiben und beim Lesen,
  Obergrenze pro Spieler, Ablaufzeit, log-only bei Überlauf, eigener Schalter, und nie von Treffer-, Spawn- oder
  Injection-Lanes gelesen.
- **Client-Beobachtungen erzeugen weiterhin keinen Action-Grant — mit genau vier Ausnahmen, jede
  einzeln vom Owner freigegeben.** Nur eine serverseitige `ObserveInstalledAction`
  erzeugt einen Grant; der Client-Pfad (`wails:installedActionObservation`) bleibt Telemetrie und
  darf nach wie vor weder `grantPlayerAction`, `recordInstalledPersistentState` noch
  `recordInstalledEntityIntent` aufrufen. Für die Kategorie `movement` hinterlegt er zusätzlich
  einen **Client-Movement-Witness**: einmalig verbrauchbar, 5s TTL, maximal 4 pro 60s pro Spieler,
  an Connection-Epoch und lebenden Installer-Marker gebunden. **Seit 2026-09-27 an sein Ziel
  gebunden:** jede Movement-Native meldet, wohin sie den Spieler setzt (Koordinaten bzw. Fahrzeug-
  position), ohne Ziel gibt es keinen Witness, und er entschuldigt nur einen Sprung, der horizontal
  ≤ `clientMovementWitnessRadius` (12 m) von einem der letzten acht angekündigten Ziele landet (Höhe
  bewusst frei: Teleport-Scripts setzen z=1000 und suchen dann den Boden). Ein Fehlschlag verbraucht
  ihn nicht. Dieselbe Bindung gilt für die nur lesenden Nutzer (Blink, langsames Noclip). **Aus JS seit
  2026-10-03 (von Claude, Owner-Freigabe nach Regel Nr. 2; nie auf einem FXServer gelaufen):**
  `shared.js` schickte bis dahin kein Ziel mit, `client.lua` verwarf deshalb jeden Teleport-Witness
  einer JS-Resource (Fehlban-Risiko). Es nutzt jetzt dieselben Ziel-Resolver und dieselbe
  Fahrzeug-Regel (`movedPlayerTarget`) wie `shared.lua`; `test-shared-installer.mjs` gleicht beide ab.
  **Bewusst akzeptiert:** JS hat keine Stack-Herkunftsprüfung, also kein `unmanaged`-Flag; Code in der
  V8-Runtime einer instrumentierten JS-Resource kann einen Witness fälschen (wie dort schon bei Waffe,
  Heal und Model). Budget, TTL und 12-m-Bindung begrenzen das wie bei Lua. Außerdem wird
  jede Beobachtung verworfen, deren Herkunft die Stack-Prüfung nicht erklärt, **unabhängig vom
  Schalter** `AntiCodeInjection` (das verweigert nur eine Ausnahme, es bannt nichts). Verbrauchen darf ihn ausschließlich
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
  Kategorie: `SetPlayerModel` hinterlegt einen Appearance-Witness (9s TTL, 20 pro 60s, nur von
  AntiPedModelChange konsumierbar) — `SetPlayerModel` ist client-only, der serverseitige Wrapper
  kann es also nie sehen. Und `GiveWeaponToPed` stellt die Waffen-Attribution aus, die sonst nur
  der serverseitige Export erzeugt (24 pro 60s pro Spieler, Epoch-gebunden, jede Ausstellung mit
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
- **Die Waffen-Ausnahme ist dauerhaft statt einmalig — bekannt und akzeptiert (2026-09-04, vom Owner
  freigegeben).** Movement und Appearance unterdrücken je genau eine Bewertung; die Waffen-Variante stellt
  eine **dauerhafte** Attribution aus, weil die Waffe dauerhaft im Inventar bleibt (eine befristete würde
  den Fehlban nur verschieben). Das Budget begrenzt Spam, nicht einen Angreifer: wer das Event senden
  kann, nennt einen Waffen-Hash und behält ihn. Gegenüber einem solchen Sender ist die
  AntiWeaponSpawner-**Inventory**-Lane faktisch beratend; sie erkennt weiterhin jedes Menü, das das Event
  nicht sendet. Hart bleiben: `WeaponBlacklist` wird in `client.lua` **vor** jeder Attribution entschieden
  (ein Witness legitimiert keine gelistete Waffe), und die Weapon-State-Contradiction-Checks sind
  unberührt. Besitz-Widersprüche `#2`/`#8` brauchen zwei aufeinanderfolgende gültige Worker-Samples
  desselben Ped-/Current-Weapon-/Selected-Weapon-/Policy-Kontexts; Native-Fehler sind kein negativer
  Besitznachweis; der Kontext bleibt privat in der Worker-Coroutine; saubere/ungültige Samples, frühe
  Rückkehr und Tickfehler verwerfen nur diesen Verdacht. Keine zusätzliche Client-Grant-Ausnahme oder
  pauschale Fade-/Kauf-Schonzeit. Grund der Ausnahme: Frameworks, die Waffen **client-seitig** vergeben
  (QBCore-Inventory/-Weapons, Teile von ESX), erreichen den serverseitigen Attributionspfad nie.
- **Genau zwei Natives dürfen attribuieren: `GiveWeaponToPed` und `GiveDelayedWeaponToPed`** (gleiche
  ersten zwei Parameter; Framework-Spawn-Loadouts nutzen beide). Beide stehen in `shared.lua`/`shared.js`,
  in `server.lua`s `installedActionNativeCategories`, in `client.lua`s gleichnamiger Tabelle (fehlte dort
  bis `e14ae0f`, der Export lehnte sie dadurch ab) und im Witness-Zweig. `pushInstalledWeaponUpdate`
  normalisiert am einzigen Übergabepunkt `GiveDelayedWeaponToPed` → `GiveWeaponToPed` (vor der
  Namens-Allowlist), der Client kennt nur den einen Namen. Die stille Fehlerrichtung ist ein Native, das
  dieser Liste **beitritt**: `AddAmmoToPed`/`SetPedAmmo`/`RefillAmmoInstantly` teilen die Kategorie
  `weapon` und laufen dauernd — ein kategorieweiter Mint wäre eine stehende Quelle. Der Test liest die
  Menge **aus der Quelle** und vergleicht gegen genau diese zwei Namen.
- **Beide Natives stehen auch im ungedrosselten Client-Satz** `Trusted.InstalledPersistentObservationNatives`.
  Ohne sie drosselte der Client Beobachtungen pro (Kategorie, Native) auf 500 ms ohne Rücksicht auf die
  Waffe, und ein N-Waffen-Loadout kam als eine Beobachtung an (Ursache der Loadout-Fehlbans bis
  2026-09-21). `test-weapon-arbitration.mjs` hält die Relation fest: jede Native aus `shared.lua`s
  `persistentObservationNatives` steht im Client-Satz, bis auf `RemoveWeaponFromPed`/
  `RemoveAllPedWeapons` (der Server ignoriert Client-Removes) und `SetWeaponDamageModifierThisFrame`
  (läuft jeden Frame). Serverseitig eigener Rate-Bucket `installedweapon` (48/10 s); jede abgelehnte
  Waffen-Beobachtung steht im Dev-Log des Spielers. **Falle bei der Ursachenforschung:** `server_logs` in
  der Produktions-DB speichert nur „Wails Command“, „Remote-Konsole“ und „ADMIN“ — dass dort keine
  „Weapon attribution“-Zeile steht, beweist nicht, dass nie attribuiert wurde. Behoben, nicht live
  verifiziert; das ist der einzige gefundene *deterministische* Verlustpunkt, ob weitere existieren,
  zeigt erst ein Live-Lauf.
- **Wer Waffen attribuiert, ist ohne DevMode sichtbar.** `emitPanelLog` schreibt über `wailsReportLogs`
  in die Panel-Konsole: **eine Zeile pro Resource pro Boot** (`Weapon attribution`, info) und eine
  **Warnung pro Fenster** bei erschöpftem Budget — bewusst nicht pro Waffe (eine Flut macht eine
  missbrauchende Resource unsichtbar). Non-blocking (`CreateThread`), weil `callIngress` yieldet und kein
  Detection-Pfad auf das Panel warten darf; eine verlorene Zeile ist Diagnostik, kein Enforcement.
- **`AntiSpawnIsolatedVehicles` hat zwei zusätzliche Pfade** (der ursprüngliche Ban-Pfad bleibt
  unverändert; Begründung `5d8436c`). **Kein besitzendes Script** (Population-Type 6/7): immer gelöscht;
  seit 2026-09-24 (Owner-Entscheidung, ungelaufen) auch **Ban**, aber nur wenn das Fahrzeug beim ersten
  Sichten ≤ 15 m vom Spieler auftaucht. Ein fremdes geparktes Auto, das beim Streamen an uns migriert,
  erscheint in Scope-Distanz und wird nur gelöscht + geloggt. **Nicht networked:** ausdrücklich **nicht** gelöscht — Autohaus-,
  Garagen- und Tuning-Vorschauen haben exakt diese Form, und eine escrowte Resource hinterlässt keinen
  Entity-Intent zur Unterscheidung. Hochstufen erst mit Livedaten. Serverseitig löschen ist strukturell
  unmöglich (ein nicht repliziertes Fahrzeug hat dort weder Handle noch NetId); die Detection sitzt
  deshalb clientseitig mit der bekannten Grenze.
- **`AntiInvincible` hat seit 2026-10-03 dieselbe Creator-Ausnahme** (Livefehlban „Player invincibility native stayed enabled“ ~3 s nach Creator-Start; Owner-Freigabe nach Regel Nr. 2, nie auf einem FXServer gelaufen): `invincible-flag`/`invincible-damageable` werden bei fremdem NUI-Fokus oder `transitionSettling` übersprungen und ihre Strikes zurückgesetzt. Restrisiko wie bei `Invisible`: NUI-Fokus ist client-seitig setzbar, hält aber den Spieler vom Spielen ab. Die Server-Lane `AntiReplicatedPlayerFlags` ist davon unberührt. **Seit 2026-10-04 zusätzlich:** Setzt ein instrumentiertes Script (herkunftsgeprüft, nie injizierter Code) `SetPlayerInvincible`/`SetEntityInvincible`/`SetEntityCanBeDamaged` auf den eigenen Spieler, merkt sich `client.lua` das lokal pro Resource und Zustand (`installedProtectionHolders`, an den Ped gebunden außer bei `SetPlayerInvincible`, gelöscht durch den Gegenwert derselben Resource oder ihren Stopp); solange einer hält, urteilt die jeweilige Teilprüfung nicht. Anlass: Livefehlban ~14 s nach dem Schließen des Creators auf 0.4.23 (der NUI-Fokus-Skip war schon drin). Nichts davon geht an den Server. Restrisiko: eigener Code einer instrumentierten Resource (oder einer JS-Resource, ohne Herkunftsprüfung) kann so Unverwundbarkeit freischalten; die Server-Lane bleibt.
- **`AntiNoCombatDamages` mit drei Treffern und Installer-Holder (Stand 2026-10-21, Owner-Freigabe nach Regel Nr. 2; nie auf einem FXServer gelaufen).** Ein einzelner Proof-Read genügt nicht mehr: erst drei aufeinanderfolgende Treffer (`confirm`, 6000-ms-Fenster, jeder saubere Read setzt zurück). Ein Skript in einer integrierten Resource, das `SetEntityProofs` mit Bullet- oder Melee-Proof auf den eigenen Ped setzt, hält die Detection über den lokalen Holder `installedProtectionHolders` (Gruppe `combat-proofs`, an den Ped gebunden, beim Ressourcenstopp geleert), wie `SetEntityInvincible`. Der Client-Pfad schickt dafür nichts an den Server; der Holder ist kein Grant. Restrisiko wie bei AntiInvincible: eigener Code einer integrierten Resource kann sich damit Proofs erlauben. `SetEntityProofs` steht in den Provenance-Listen von `shared.lua` und `client.lua`; ohne das installiert der Client für den Native keinen Hook, und der Holder bliebe tot. `AntiNoRecoil` hat einen Installer-Holder für `SetWeaponRecoilShakeAmplitude` (Gruppe `recoil`, je Waffen-Hash, an den Ped gebunden; Wert ≤ 0 setzt ihn, ein größerer Wert löst ihn). Der Native-Hash steht nicht in der Injection-Guard-Liste, weil er nicht belegt ist. Ein injizierter Aufruf bekommt deshalb keinen Holder, wird aber weiter von `AntiNoRecoil` bewertet. Beide Detections stehen in `UNVERIFIED_DETECTIONS` (Beta-Badge) und starten seit 2026-10-21 trotzdem bei neuen Lizenzen an (Owner-Entscheidung, siehe „Standardkonfiguration neuer Lizenzen“).
- **`AntiTeleportInVehicle`s Legacy-Lane (doppeltes `CEventNetworkPlayerEnteredVehicle`) urteilt nur über das Einsteigen, nie über einen Sitzwechsel** (Stand 2026-10-04, Livefehlban durch ein Sitzwechsel-Script; Owner-Freigabe nach Regel Nr. 2, nie auf einem FXServer gelaufen). Ein Event in das Auto, in dem der Sampler den Spieler schon sah (`state.lastVehicle`) oder in das er vor ≥ 250 ms (≤ 10 s) schon eingestiegen ist, zählt nicht. Restlücke: ein Menü, das wiederholt in dasselbe Auto warpt, ohne dazwischen auszusteigen.
- **`Invisible` überspringt NUI-Fokus und Übergänge** (`IsNuiFocused`, derselbe Skip wie
  `AntiFreeCam`; ein Character-Creator dauert Minuten, der `appearance`-Grant nur 3000 ms). Restrisiko
  bekannt und selbstbegrenzend: wer NUI-Fokus hält, kann sich nicht bewegen. Der `resetStrike` im Skip ist
  tragend: ohne ihn wird der Ban nur auf den Moment des Menü-Schließens verschoben.
  **Seit 2026-11-05 (Owner-Freigabe nach Regel Nr. 2, nie auf einem Client gelaufen) zusätzlich übersprungen,
  mit demselben Strike-Reset, solange ein Skript den Ped einfriert (`IsEntityPositionFrozen`) oder die
  Kamerasteuerung nimmt (`IsPlayerCamControlDisabled`):** dieselben zwei Ausnahmen wie `AntiInvincible`, für
  Charakter- und Spawn-Auswahl ohne NUI-Fokus (Kundenserver 2026-11-05). Restwert: ein Menü, das den Ped
  einfriert, ist von dieser Lane ausgenommen, die NoClip-Lanes sehen die Bewegung. Test:
  `test-invisible-scene.mjs`.
  **Das gilt nicht, wenn der Fokus die Spieleingabe durchlässt (Stand 2026-10-21, Owner-Freigabe nach
  Regel Nr. 2; ruhend, nie auf einem FXServer gelaufen).** `SetNuiFocusKeepInput(true)` lässt den Spieler
  laufen, schießen und sich umsehen; eine fremde Resource kann damit AntiFreeCam, Invisible, AntiInvincible
  und den freeCam-Worker dauerhaft stummschalten. Alle vier Skips laufen deshalb über
  `Trusted.foreignNuiFocusExcuses` (eigener Fokus von Wails: nie entschuldigt; Fokus ohne Eingabe: wie
  bisher entschuldigt; Fokus mit Eingabe: entschuldigt nur 30 s am Stück, Lücken über 15 s starten die
  Uhr neu; fehlt `IsNuiFocusKeepingInput`, bleibt alles beim Alten). Der Schalter
  `Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT` steht auf `false`: erst nach einer Testbox, die in DevMode
  `foreign NUI focus has kept game input for over 30 s, checks would resume (not enforced)` nur für echte
  Cheats und nicht für Telefon-/HUD-/Creator-Scripts zeigt, wird er umgelegt. Offen: ob ein Creator
  `KeepInput` setzt und dabei legitim unsichtbar oder unverwundbar bleibt; das würde dann Fehlbans erzeugen.
- **`AntiPedModelChange`: Appearance-Witness-Budget 20 pro 60 s** (ein Character-Creator ist ein Fluss
  von Modellwechseln; `SetPlayerModel` ist client-only, der Witness also die einzige Ausnahme — sein Budget
  wird wie beim Waffen-Witness am ehrlichen Worst Case bemessen, es begrenzt Spam, nie einen Angreifer).
  `isAllowedPedModel` seedet unbedingt `mp_m_freemode_01`/`mp_f_freemode_01` vor dem Owner-Loop über `AllowedPedModels`
  (startet leer; der erste Schreiber gewinnt); ein Wechsel zu Tier, NPC oder Prop wird unverändert geurteilt.
- **Jede in der Doku gezeigte `add_ace`-Zeile wird gegen die Quelle geprüft**, nicht gegen eine zweite
  Liste im Test — eine hartkodierte Roster-Liste lässt den Test bei korrekter Doku fehlschlagen.
- **Owner-sichtbare Integrations-Doku lebt in `Panel/apps/web/app/docs/page.tsx`.** Wer einen
  ACE-geschützten Export hinzufügt, trägt ihn dort ein — sonst weiß kein Kunde, dass es ihn gibt.
  `AttributeWeapon` und `wails.strict.weapon-attribution` stehen dort inklusive der **Reihenfolge** (erst
  migrieren, Live-Konsole leerlaufen lassen, dann ACE setzen); die umgekehrte Reihenfolge bannt jeden
  Spieler für ein Loadout, das der Server selbst vergeben hat.
- **Script-Herkunft: Aktions-Trail, Ban-Kontext und txAdmin-Brücke (Stand 2026-11-11, von Claude; Owner-Auftrag,
  Detection-Logik nach Regel Nr. 2 mit Doppelbestätigung für alle Bausteine B1 bis B6 des Plans; nur Lua-VM,
  nie auf einem FXServer, nicht ausgerollt).** Gesamtplan mit Inventar aller Ban-Codes, Lücken und den noch
  nicht gebauten Bausteinen (Client-Halter, Halter-Spiegel, neue Hooks, Spawn-Witness, Fremdziel-Intents):
  [docs/installer-attribution-plan.md](docs/installer-attribution-plan.md). Gebaut sind nur B0 (Serverteil) und B1,
  beides in `server.lua`, ohne Client-, Panel- oder Protokolländerung:
  * **Aktions-Trail.** `noteScriptAction` führt pro Spieler und Connection-Epoch einen Ring von 32 Einträgen
    (Herkunft, Resource, Native, Kategorie, Ergebnis; gleiche Einträge in Folge zählen hoch statt den Ring zu
    füllen). Geschrieben in `grantPlayerAction`, `recordInstalledPersistentState`, im Handler
    `wails:installedActionObservation` (auch abgelehnte, nicht integrierte Resources) und für jedes
    txAdmin-Menü-Event. Jeder Aufruf steht in `pcall`, weil die Test-Harnesses diese Stellen mit einem kleinen
    `P` ausführen. Der Trail entscheidet nie etwas.
  * **Ban-Kontext.** `logBanScriptContext` läuft in `reportAndBanPlayer` neben `describeBanScene` und im
    Kick-only-Zweig: Dev-Log-Zeile `script context at ban: …` mit den Einträgen der letzten 15 s, die zur
    Kategorie der Detection passen (höchstens 8, neueste zuerst), plus dem txAdmin-Zustand. Ohne DevMode geht
    nur eine Zusammenfassung ins Panel (`emitPanelLog`, Kategorie `Ban context`): Resource-Namen und Kategorie,
    **nie** Native-Namen, höchstens eine Zeile pro Spieler und 10 s, und nur wenn ein Script beteiligt war. Alle
    Dashboard-Mitglieder sehen sie, deshalb gilt die Grenze für kundensichtbare Texte.
  * **txAdmin-Brücke.** Der Handler `txsv:logger:menuEvent` reicht jede Aktion außer `spawnVehicle` an
    `handleTxAdminMenuAction`. Geglaubt wird nur `GetInvokingResource() == 'monitor'`, laufendes `monitor` und
    `allowed == true`; die Rechteprüfung macht txAdmin. Daraus entsteht `txAdminStates[src]`: Modus
    (`noclip`, `godmode`, `superjump`), Spectate, Zeitfenster. `txAdminGrants(target, action)` beantwortet daraus
    **Kategorien** und wird an genau zwei Stellen gefragt: am Anfang von `hasActionGrant` (ohne einen Grant zu
    verbrauchen) und in `hasClientReportActionWindow` über `clientReportActionCategories`. Damit sind alle
    Server-Lanes, die einen Grant lesen, und alle Client-Reports abgedeckt, ohne Eingriff in eine Lane.
    Kategorien pro Zustand (`txAdminModeActions`): Noclip = movement, protection, appearance, camera, vehicle;
    Godmode = protection; Superjump = movement, stamina; Spectate = movement, appearance, camera. **Nie** weapon,
    entity, resource: Treffer-, Spawn- und Injection-Lanes bleiben für Admins scharf (der Test pinnt das).
    Nach dem Noclip hält ein Nachlauf von 30 s (txAdmin lässt den Ped unverwundbar fallen), nach Godmode und
    Superjump 3 s. Teleports (Koordinaten, Wegpunkt, zu Spieler, Bring für den gebrachten Spieler) öffnen 8 s
    `movement`, Heal 8 s `protection`, Fix 5 s `vehicle`. Bewusst zeit- statt zielgebunden: das Wegpunkt-Event
    kommt 250 ms nach der Anfrage, bevor der Client springt, und txAdmin springt in zwei Schritten (erst Z=100).
    Boost merkt sich netId und Modell des Fahrzeugs und entschuldigt nur `AntiVehicleModifications`, für jeden
    Fahrer dieses Autos. Spectate endet über den Netz-Event `txsv:req:spectate:end` (ungeprüft, er engt nur ein),
    sonst sobald der Server den Ped nach 30 s wieder sichtbar liest, spätestens nach 60 min; txAdmin hat einen
    Pfad ohne Ende-Event. `healAll` loggt txAdmin mit festem `true`, deshalb zählt dafür nur
    `txAdmin:events:playerHealed` mit `target == -1` aus `monitor`. Zustände sind an die Connection-Epoch
    gebunden und enden beim Stopp von `monitor`.
  * **Schalter:** `WailsSessionSecurityPrivate.ENFORCE_TXADMIN_BRIDGE` steht auf `true` (Owner-Freigabe). Auf
    `false` loggt die Brücke nur `txAdmin bridge would excuse …`.
  * **Freecam-Nachlauf nur für AntiFreeCam (2026-12-02, von Claude; Owner-Freigabe nach Regel Nr. 2 mit
    Doppelbestätigung; nur Lua-VM, nicht ausgerollt).** Anlass: zwei V70-Fehlbans auf Westside Semi Rp am 2026-11-24,
    beide Team-Mitglieder im txAdmin-Noclip, Ban-Kontext mit noch aktivem Nachlauf. Der Client meldet V70 während des
    Noclips laufend, das Meldebudget riss (`detection_report_rate_exceeded`), die Meldungen kamen erst nach Noclip-Ende
    an; der `fall`-Nachlauf kennt `camera` nicht. Jetzt setzt das Ende von Noclip und Spectate `state.freeCamUntil`
    (`txAdminLimits.freeCamTrailMs`, 30 s), und `hasClientReportActionWindow` entschuldigt damit **nur** `AntiFreeCam`.
    Die Kategorie `camera` endet weiter sofort mit dem Noclip, damit AimBot und SilentAim (beide `camera`) nach dem
    Noclip nicht 30 s frei sind. Restwert: ein Admin darf 30 s nach seinem txAdmin-Noclip eine Freecam benutzen. Test:
    `test-txadmin-bridge.mjs` (drei neue Mutationen).
  * **Grenzen.** `txsv:logger:menuEvent` ist ein internes txAdmin-Event (gelesen an txAdmin 8.1.1 und master,
    2026-11-11); ändert ein Artifact es, greift die Brücke still nicht mehr und Staff braucht wieder die
    Bypass-Gruppe. Die Kategorien sind breiter als eine Liste benannter Detections: ein Admin im Godmode ist
    auch von den übrigen `protection`-Prüfungen ausgenommen. Ein Admin, dem das Recht mitten im Noclip entzogen
    wird, behält den Halter bis `none` oder Disconnect. Nicht gebaut: Freeze und ein Grant-Push an den Client
    für dessen Rücksetzer. „Fahrzeug löschen“ und der Halter-Trail aus dem Client (B0.2) sind seit 2026-11-12 da
    (siehe „txAdmin Fahrzeug löschen“ und „Halter-Spiegel zum Server“). Die Docs-Seite sagt dazu noch nichts (Panel-Text erst mit dem Resource-Release).
  * **Prod-Zahlen als Begründung der Reihenfolge** (2026-11-11, 30 Tage): 210 Bans auf 17 Servern, 201
    aufgehoben; Teleport 25, NoClip 18, AntiLuaMenu 18, AntiCodeInjection 14, AntiReplicatedPlayerFlags 14.
  * Test: `scripts/test-txadmin-bridge.mjs` (ausgelieferte Blöcke in echter Lua-VM, 197 Fälle, 19 Mutationen).
- **Client-Halter für Script-Zustände (Stand 2026-11-11, von Claude; Owner-Auftrag, Detection-Logik nach Regel
  Nr. 2 mit Doppelbestätigung; Baustein B2 und der Textur-Halter aus B4 des Plans
  [docs/installer-attribution-plan.md](docs/installer-attribution-plan.md); nur Lua-VM, nie auf einem FXServer
  oder Client, nicht ausgerollt).** Setzt ein integriertes Script einen Zustand absichtlich, den eine Client-Lane
  sonst meldet, urteilt die Lane für diesen Zustand nicht. Rein client-lokal: nichts geht zum Server, es entsteht
  kein Grant, die Server-Lanes sind unberührt.
  * **Hooks.** 18 Natives, die `shared.lua`/`shared.js` bisher nur serverseitig beobachteten (dort nie
    aufgerufen, weil es Client-Natives sind), stehen jetzt in allen drei Listen (`provenanceCheckedNatives`,
    `clientObservedNatives`, `Trusted.ProvenanceCheckedObservationNatives`) und sind damit im Client gehookt:
    `SetEntityVisible`, `SetEntityAlpha`, `ResetEntityAlpha`, `SetPedCanRagdoll`, `NetworkSetInSpectatorMode(Extended)`,
    `SetNightvision`, `SetSeethrough`, `ModifyVehicleTopSpeed`, `SetVehicleEnginePowerMultiplier`,
    `SetVehicleCheatPowerIncrease`, `SetVehicleEngineTorqueMultiplier`, `SetVehicleHandlingFloat`,
    `SetWeaponDamageModifier`, `N_0x4757f00bc6323cfe`, `MumbleSetTalkerProximity`, `NetworkSetTalkerProximity`,
    `RequestStreamedTextureDict`. Ein Aufruf, den die Herkunftsprüfung nicht erklärt, bekommt keinen Halter
    (`unmanaged`, vom Export verworfen). Die Liste der Client-Hooks ist damit 60 Natives lang; ältere Zahlen in
    dieser Datei (26, 41) sind überholt.
  * **Halter.** `Trusted.InstalledStateRules` (Native → Gruppe, Modus, Bindung) und
    `trustedSessionState.installedStateHolders`, Schlüssel Resource, Gruppe und ggf. Scope. Der Export
    `ObserveInstalledAction` ruft `Trusted.recordInstalledState` nach der Marker-6-Prüfung und **vor** dem
    Kamera-Stempel (ein Nachtsicht-Schalter ist keine Kamera-Aktion und öffnet kein Freecam-Fenster). Die Modi
    antworten wie `evaluateInstalledPersistentState` in `server.lua`; der Test vergleicht beide über dieselben
    Werte. Gebunden an den Ped (`visibility`, `alpha`, `ragdoll`) bzw. an das gerade besetzte Fahrzeug (ein
    Halter pro Fahrzeug), `weapon-damage` pro Waffen-Hash, `menu-texture` pro Dictionary. Gelöst durch den
    Gegenwert derselben Resource oder ihren Stopp; die Frame-Natives `SetVehicleCheatPowerIncrease` und
    `SetVehicleEngineTorqueMultiplier` verfallen 5 s nach dem letzten Aufruf. Höchstens 256 Halter; ist die
    Grenze erreicht, fallen zuerst Halter gelöschter Fahrzeuge weg.
  * **Wer fragt wen.** `Invisible` (V75): `visibility`, `alpha`, mit Strike-Reset wie die Szenen-Ausnahme.
    `AntiNoRagdoll` (V84): `ragdoll`. `AntiSpectate` (V85): `spectator`. `AntiNightVisions` (V88): `nightvision`
    und `seethrough` getrennt. `AntiWeaponDamagesModifier` nur V106: `weapon-damage` für die gehaltene Waffe.
    `AntiVoiceExploits` (V119): `voice-range`. `AntiVehicleModifications` (V123, V124):
    `Trusted.installedVehiclePowerHeld` behandelt Script-Power wie den Rocket-Boost (nicht beurteilt, solange
    gehalten; danach bleibt die Top-Speed-Ausnahme, bis das Auto wieder unter der Grenze fährt). `AntiLuaMenu`
    (V152): `menu-texture`.
  * **Textur-Halter.** Nur die fünf Vanilla-Dictionaries (`Trusted.HoldableMenuTextures`: `commonmenu`,
    `commonmenutu`, `mpleaderboard`, `mpinventory`, `mplobby`; dieselbe Liste in `shared.lua` und `shared.js`, der
    Test hält sie gleich). Der Halter gilt, solange die Resource läuft; es gibt kein Lösen, weil eine
    freigegebene Textur noch eine Weile geladen bleibt. `shared.lua` hat dafür einen eigenen Hook statt des
    generischen: andere Namen kosten nur einen Tabellenzugriff, ein Name wird höchstens alle 30 s gemeldet, ein
    injizierter Aufrufer frühestens nach 1 s erneut geprüft, und eine Anfrage vor der Antwort von Wails wird
    gemerkt und nachgereicht (höchstens 5 min Warten, wie beim Tutorial-Hook). `shared.js` drosselt gleich,
    reicht aber nichts nach. Anlass: 18 AntiLuaMenu-Bans in 30 Tagen, alle aufgehoben.
  * **Zwei Hook-Details, die tragen.** (1) Im Client schickt `sendObservation` `detail ~= nil and detail or
    target`; ein Detail `false` wurde so zum Ziel (Ped-Handle bzw. `true`) und hätte „aus“ wie „an“ aussehen
    lassen. Die booleschen Natives schicken deshalb 1/0 (`hookArgument.toggle`, neu `hookArgument.flag`). Wer
    einen weiteren booleschen Client-Hook baut, nimmt einen dieser beiden. (2) Die zwei Frame-Natives werden im
    Client vor jedem Native-Read auf einen Blick pro 500 ms gedrosselt.
  * **Schalter:** `Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = true` (Owner-Freigabe). Auf `false` entschuldigt
    kein neuer Halter mehr etwas; der Client schreibt dann nur `script state would excuse <Gruppe> set by
    <Resource> (not enforced)` ins Dev-Log. Mit DevMode steht jedes Setzen und Lösen als `script state held:` bzw.
    `released: <Gruppe> by <Resource>` im Dev-Log.
  * **Abweichungen vom Plan.** Keine Höchstdauer pro Halter: jede endliche Frist wäre ein Fehlban nach Ablauf
    (Nachtsicht-Item länger als die Frist getragen), und ein Fehlban ist teurer als eine verpasste Erkennung
    (Regel Nr. 4). Die bestehenden Halter (Protection, Combat-Proofs, Recoil, Ammo, Tutorial) sind nicht
    umgezogen. Fahrzeug-Halter entstehen nur für das besetzte Fahrzeug: ein Modifier, den ein Script vor dem
    Einsteigen setzt, bekommt keinen.
  * **Grenzen.** Code, der in einer integrierten Resource läuft, kann jeden dieser Halter setzen; JS-Resources
    haben keine Herkunftsprüfung. Ein Script, das ohne Gegenwert abbricht, lässt seinen Halter bis zum
    Resource-Stopp stehen (bei `visibility`/`alpha`/`ragdoll` bis zum Ped-Wechsel wirksam). Ein Menü, das
    `commonmenu` lädt, bleibt unsichtbar, solange ein ehrliches Script dasselbe Dictionary angefragt hat (wie
    schon bei Texturen, die beim Start geladen waren). Nicht abgedeckt: die Server-Lanes derselben Zustände
    (seit 2026-11-12 über den Halter-Spiegel abgedeckt, siehe nächster Eintrag), V105 und V107 bis V112, `SetPedCanRagdollFromPlayerImpact`,
    `SetVehicleGravityAmount`. Kosten: jeder dieser Natives läuft im Client jetzt durch einen Hook, in jeder
    integrierten Resource; `bench:client` und `diff-shared-real-lua.mjs` sind dafür nicht gelaufen.
  * Test: `scripts/test-installed-state-holders.mjs` (Halter-Block, Textur-Hook und Frame-Drossel in echter
    Lua-VM, JS-Prädikat in node, 177 Fälle, 23 Mutationen), dazu Fälle in `test-invisible-scene.mjs` und
    `test-server-authority.mjs`.
- **Halter-Spiegel zum Server (Stand 2026-11-12, von Claude; Owner-Auftrag, Detection-Logik nach Regel Nr. 2,
  Bausteine B3 und B0.2 des Plans, Freigabe vom 2026-11-11 am 2026-11-12 erneut bestätigt; nur Lua-VM, nie auf einem
  FXServer oder Client, nicht ausgerollt).** Die Client-Halter helfen nur gegen Client-Reports; die Server-Lanes
  derselben Zustände bannten weiter. Der Client meldet dem Server jetzt, welche Halter gerade gelten, und die
  betroffenen Server-Lanes fragen danach. **Das ist eine neue Ausnahme vom Grundsatz „Client-Beobachtungen erzeugen
  keine Freigabe“**: der Spiegel ist nur lesbar, nie ein Grant, kein Persistent-State und kein Intent, aber eine
  Client-Aussage entschuldigt damit ein Server-Urteil.
  * **Transport.** Neue verschlüsselte Nachrichtenart `installed_holder` (Vierstellenvertrag: genau ein
    `secureSend('installed_holder')` in `client.lua`, `KIND_LIMITS` in `ingress.js` mit 2 KiB und Burst 40,
    `secureMessageHandlers.installed_holder` und `RATE_LIMITS.installedholder` 90/60 s in `server.lua`). Ein Überlauf
    heißt `installed_holder_rate_exceeded` und steht in `logOnlyTransportFaults`: nur Log, nie Session-Ersatz. Ein
    verlorener Eintrag kostet eine Entschuldigung, nie einen Join.
  * **Client** (`Trusted.HolderMirror`, Block `-- BEGIN holder mirror`): ein registrierter Thread gleicht jede
    Sekunde den Soll-Stand mit dem zuletzt gesendeten ab und schickt nur Wechsel (Setzen, Lösen), höchstens 10 pro
    10 s und 16 Halter, dazu alle 60 s eine Auffrischung. Ein abgelehntes Senden gilt nie als gesendet. Gespiegelt
    werden die Gruppen `invincible`, `undamageable`, `combat-proofs` (aus `installedProtectionHolders`), `visibility`,
    `spectator` (aus `installedStateHolders`) und `camera` (eine vom Installer zugeordnete Script-Kamera, solange sie
    rendert). An einen alten Ped gebundene und abgelaufene Frame-Halter zählen nicht. **Eine Resource mit
    JavaScript-Laufzeit wird nie gespiegelt** (`installedEventBridges[<Resource>\0js]`): JS hat keine
    Herkunftsprüfung (Plan, Entscheidung 7.3). Die Lanes des Clients selbst lesen weiter die lokalen Halter.
  * **Server** (Block `-- BEGIN client holder mirror`): `clientHolderMirror[src]`, an die Connection-Epoch
    gebunden, höchstens 24 Einträge pro Spieler. Angenommen wird nur ein wohlgeformter Eintrag (Resource-Name
    `[%w_.-]`, höchstens 64 Zeichen, bekannte Gruppe, boolesches `active`, bei Fahrzeug-Gruppen eine Netzwerk-ID
    1 bis 65535) einer integrierten, laufenden Resource (`isInstalledIntegrationResource`, beim Setzen und bei jedem
    Lesen). Ohne Auffrischung verfällt ein Eintrag nach 180 s, nach dem Lösen gilt er noch 3 s. Disconnect und
    `clearPlayerState` löschen den Spiegel. Ped-gebundene Unverwundbarkeit trägt `pedNetId`; der Server
    vergleicht sie bei der Entscheidung mit dem aktuellen Ped. `SetPlayerInvincible` bleibt spielerbezogen.
    Lua puffert vor Readiness nur die letzten geprüften persistenten Unverwundbarkeits-/Schadenssetter pro Native
    bis zu 30 s und prüft das Ziel bei der Nachlieferung. Frame-Setter werden nicht nachgeliefert.
  * **Wer fragt** (`clientHolderExcuses(target, lane, now, netId)`, Tabelle `clientHolderLanes`): V181
    `replicated-invincible` (invincible, undamageable), V289 `invincible-v2` (dazu combat-proofs), V182
    `replicated-superjump`, V183 `replicated-damage-modifier`, V184 `replicated-freecam` (spectator, camera),
    V285/V286 `replicated-invisible` (visibility, spectator), V203 getrennt nach Signal `slow-noclip-frozen` und
    `slow-noclip-collision`, V246 `vehicle-godmode` (nur für das Fahrzeug mit der gespiegelten Netzwerk-ID). Die
    Gruppen `frozen`, `collision-off`, `superjump`, `player-damage` und `vehicle-invincible` kennt der Server schon;
    der Client sendet sie seit den neuen Hooks vom selben Tag (nächster Eintrag).
  * **Zwei Plausibilitätsgrenzen.** Ein ausgehender Vorfall mit Spielervictim in `cheatIncidents` hebt die
    Unverwundbarkeits-Ausnahme für 10 s auf. V181 ignoriert dabei ein `weaponDamageEvent`, das bei der Erfassung
    bereits nachweislich abgebrochen war. V289 behält seine bisherige Incident-Regel. Ein Unsichtbarkeits-Halter
    entschuldigt V285/V286 nur ohne gehaltene Waffe; ein unlesbarer Waffen-Read urteilt nicht.
  * **Trail (B0.2).** Jedes Setzen, Lösen und jede Ablehnung (`not-integrated`, `budget`) steht mit Herkunft
    `client-holder` im Aktions-Trail und damit im Ban-Kontext; mit DevMode zusätzlich `client holder held:` bzw.
    `released: <Gruppe> by <Resource>`.
  * **Schalter:** `WailsSessionSecurityPrivate.ENFORCE_HOLDER_MIRROR = true`. Auf `false` entschuldigt der Spiegel
    nichts und schreibt `holder mirror would excuse <Lane>: <Gruppe> held by <Resource> (not enforced)` ins Dev-Log
    (höchstens einmal pro 10 s und Spieler).
  * **Restrisiko.** Wer Frames auf dem Secure-Transport senden kann (Code in Wails' eigener Runtime oder über die
    NUI-Seite) oder Code in einer integrierten Lua-Resource ausführt, kann sich einen Halter eintragen und damit die
    genannten Server-Lanes für sich stilllegen, begrenzt durch die zwei Plausibilitätsgrenzen. Die Treffer-, Spawn-
    und Injection-Lanes lesen den Spiegel nie. Eine Resource mit Lua und JS wird gar nicht gespiegelt, ihre Halter
    helfen dort weiter nur gegen Client-Reports. Der Spiegel folgt dem Client mit bis zu 1 s Verzug: eine
    Server-Lane, die kürzer als das urteilt, sieht den Halter zu spät (die betroffenen Lanes urteilen nach 5 s
    bzw. mehreren Treffern).
  * Test: `scripts/test-holder-mirror.mjs` (beide Blöcke in echter Lua-VM, 188 Fälle, 32 Mutationen, Vertrag über
    alle drei Dateien), Fälle in `test-server-lanes.mjs` und `test-secure-transport.mjs`.
- **Neue Hooks für Script-Zustände (Stand 2026-11-12, von Claude; Owner-Auftrag, Detection-Logik nach Regel Nr. 2,
  Rest von Baustein B4 des Plans, Freigabe vom 2026-11-11 am 2026-11-12 erneut bestätigt; nur Lua-VM, nie auf einem
  FXServer oder Client, nicht ausgerollt).** 20 Natives, die bisher gar nicht gehookt waren, melden ihren Zustand
  jetzt an die Client-Halter; zwei schon gehookte bekommen eine Fahrzeug-Form. Alles **nur im Client**
  (`if not isServer` in `shared.lua`, `!isServer` in `shared.js`): serverseitig entsteht dadurch kein Grant, und
  keiner dieser Natives steht in der Server-Tabelle `installedActionNativeCategories` (der Test verbietet das).
  * **Welche Natives, welche Gruppe, welche Lane.** `FreezeEntityPosition` (`frozen`: V19, V33; Server V203 über
    den Spiegel) und `SetEntityCollision` (`collision-off`: V1, V4, V15, V33; Server V203), jeweils auch auf das
    gefahrene Fahrzeug (`vehicle-frozen`, `vehicle-collision-off`: V33, V128). `SetPlayerWeaponDamageModifier`,
    `SetPlayerMeleeWeaponDamageModifier`, `SetPlayerWeaponDefenseModifier`, `SetPlayerWeaponDefenseModifier_2`,
    `SetPlayerMeleeWeaponDefenseModifier` (je eine eigene Gruppe: V107, V111, V108, V109, V110; die zwei
    Schadens-Gruppen gehen als `player-damage` an den Server, V183). `SetPedArmour`, `AddArmourToPed` (`armour`, 5 s:
    V81). `SetPedMaxHealth`, `SetEntityMaxHealth` (`max-health`, nur über 200) und `SetPlayerMaxArmour` (`max-armour`,
    nur über 100): V79. `SetSuperJumpThisFrame` (`superjump`, 5 s: V86; Server V182). Fahrzeug: `SetEntityInvincible`
    und `SetEntityCanBeDamaged` in der Fahrzeug-Form (`vehicle-invincible`, `vehicle-undamageable`: V127; Server
    V246 mit Netzwerk-ID), `SetVehicleTyresCanBurst` (`tyres`: V132), `SetVehicleFuelLevel` (`fuel`, nur über 150:
    V130), `SetVehicleCustomPrimaryColour` (`vehicle-colour`, 10 s: V133), `AttachEntityToEntity`/`DetachEntity`
    auf das gefahrene Fahrzeug (`vehicle-attached`: V135). `SetEntityVelocity` (nur schneller als 9,5 m/s) und
    `ApplyForceToEntity` auf den eigenen Ped (`velocity`, 3 s: V68).
  * **Hook-Seite.** Ein gemeinsamer Vorfilter `steady(key, target, value)` in `shared.lua` und `shared.js`: nur
    eigenes Ziel (eigener Ped, eigener Spieler, das gerade gefahrene Fahrzeug), nichts bevor Wails bereit ist, und
    derselbe Wert für dasselbe Ziel wird innerhalb einer Sekunde nicht noch einmal gemeldet. Ein Wechsel geht
    sofort durch. Das ist tragend für die Kosten: Scripts rufen Freeze, Kollision, Velocity, Fuel und Superjump in
    Schleifen. Fuel meldet eine normale Füllung gar nicht (erst nachdem dieselbe Resource eine über 150 gemeldet
    hat), Velocity unter der Schwelle liest nicht einmal den Ped. Attach und Detach teilen einen Schlüssel, damit
    Attach, Detach, Attach in einer Sekunde nichts verschluckt. Kategorien: nie `movement` (der Export verlangt
    dort Koordinaten), sondern `appearance`, `weapon`, `protection`, `stamina`, `vehicle`, `entity`.
  * **Client.** 20 neue Zeilen in `Trusted.InstalledStateRules`, neuer Modus `above` (Zahl über `rule.above`).
    `Trusted.InstalledVehicleVariantRules` ist die Fahrzeug-Form derselben Natives: der Hook schickt für ein
    Fahrzeug eine Tabelle (`entityNetId`, `value`), für den Ped einen einfachen Wert; `recordInstalledState` wählt
    danach (`rule.onVehicle`), und der Export hat für `SetEntityInvincible`/`SetEntityCanBeDamaged` einen Zweig
    direkt vor den Ped-Haltern. `shared = true` (Freeze, Kollision): das ist ein einziges Engine-Flag, also beendet
    das Lösen durch **irgendeine** integrierte Resource jeden Halter dieser Gruppe auf demselben Ped bzw. Fahrzeug.
    `Trusted.installedVehicleProtectionHeld(vehicle)` fragt beide Fahrzeug-Schutzgruppen. 25 neue Lane-Abfragen,
    jede hinter der billigen Native-Bedingung der Lane.
  * **Spiegel.** `Trusted.HolderMirror.groups` bildet Client-Gruppen auf die Namen des Servers ab; neu gesendet
    werden `frozen`, `collision-off`, `superjump`, `player-damage` und `vehicle-invincible` (mit Netzwerk-ID). Alle
    übrigen neuen Gruppen bleiben client-lokal.
  * **Bewusst nicht in der Injection-Guard-Liste.** 17 dieser Natives stehen weder in `injectionGuardNatives` noch
    (bis auf die Farbe, die in der ruhenden Tuning-Liste steht) in `Trusted.InstalledInjectionNativeNames`: ein
    injizierter Aufruf bekommt nur keinen Halter (`unmanaged`), die Lane urteilt wie vorher. Eine Aufnahme hätte
    `AntiCodeInjection` bei Bestandskunden verbreitert. `FreezeEntityPosition`, `SetEntityCollision` und die zwei
    Schadens-Modifier bleiben zusätzlich beim nur beobachtenden Dynamic Guard. `test-legacy-detection-coverage.mjs`
    führt sie als `stateHolderNatives`.
  * **Nicht gebaut.** V137 (Magneto: fremdes Fahrzeug am eigenen Ped): das Lösen bräuchte das Wissen, was getragen
    wird; bleibt beim `entity`-Grant. Ein serverseitiger Hook für `SetPedArmour` (wäre ein neues
    `protection`-Fenster pro Aufruf). Ein Nachreichen für Aufrufe, bevor Wails bereit ist: ein einmaliges Freeze
    davor bekommt keinen Halter (wie bei allen Hooks außer Tutorial und Textur). `SetPlayerWeaponDefenseModifier_2`
    ist der Name, den die Lane liest; heißt die Native auf einem Build anders, greift nur dieser eine Hook nicht.
  * **Grenzen.** Wie bei B2: Code in einer integrierten Resource kann jeden Halter setzen, JS-Resources haben keine
    Herkunftsprüfung. Ein Script, das den Ped jeden Frame per `SetEntityVelocity` über 9,5 m/s schiebt oder
    `ApplyForceToEntity` ruft, legt die Client-Lane V68 für diesen Spieler still (die Server-Lanes für Tempo lesen
    den Halter nie). Ein Script, das die Ped-Kollision dauerhaft abschaltet, nimmt V1, V4, V15, V33 und über den
    Spiegel das Kollisions-Signal von V203 für diesen Spieler heraus; die Raten-Lanes des Servers bleiben. Kosten:
    22 weitere Natives laufen im Client durch einen Hook, in jeder integrierten Resource; gemessen ist das nicht
    (`bench:client` sieht `shared.lua` nicht).
  * Test: `scripts/test-installed-state-holders.mjs` (414 Fälle, 36 Mutationen: Halter-Regeln, der Hook-Block von
    `shared.lua` in echter Lua-VM, Gleichheit der Hook-Mengen von Lua und JS, 21 Lane-Pins),
    `scripts/test-holder-mirror.mjs` (Abbildung auf die Server-Gruppen).
- **Angekündigte Client-Intents: Fremdziel-Natives und Erzeugungen (Stand 2026-11-12, von Claude; Owner-Auftrag,
  Detection-Logik nach Regel Nr. 2, Bausteine B6 und B5 des Plans, Freigabe vom 2026-11-11 am 2026-11-12 erneut
  bestätigt; nur Lua-VM, nie auf einem FXServer oder Client, nicht ausgerollt).** Zweite neue Nachrichtenart
  `installed_intent` (Vierstellenvertrag wie `installed_holder`: genau ein Sender in `client.lua`, `KIND_LIMITS`
  1 KiB und Burst 40, `secureMessageHandlers.installed_intent`, `RATE_LIMITS.installedintent` 100/60 s; Überlauf
  `installed_intent_rate_exceeded` ist log-only). Der Client sendet höchstens 12 pro 10 s.
  * **Fremdziel (B6, scharf).** Ruft ein integriertes Lua-Script `ClearPedTasksImmediately`, `ClearPedTasks`,
    `RemoveWeaponFromPed`, `RemoveAllPedWeapons` oder `GiveWeaponToPed` auf den Ped eines **anderen** Spielers,
    meldet `shared.lua` (eigene Wrapper, nur Client, nie für den eigenen Ped oder einen NPC, höchstens einmal pro
    Native und Ziel in 250 ms, nie aus Code, den die Herkunftsprüfung nicht erklärt) Native und Server-ID des Ziels
    über den neuen Export `AnnounceInstalledIntent`. Der Server hält die Ankündigung 3 s (Art `tasks`,
    `remove-weapon`, `give-weapon`, Ziel, höchstens 8 pro Sender, höchstens 16 Events pro Ankündigung).
    `clearPedTasksEvent`, `removeWeaponEvent`/`removeAllWeaponsEvent` und `giveWeaponEvent` fragen
    `consumeForeignTargetIntent`, bevor sie canceln. **Das Net-Event ist meist schneller als die Ankündigung:**
    ohne Ankündigung wird das Event wie bisher sofort gecancelt, der Ban (V211, V216, V217) wartet aber 1,5 s
    (`deferForeignTargetVerdict`, `Citizen.SetTimeout`, an die Connection-Epoch gebunden) und entfällt, wenn die
    passende Ankündigung in dieser Zeit eintrifft. Mehrere Events derselben Art auf dasselbe Ziel ergeben einen
    Ban. Warten schon acht Ziele, wird sofort gebannt (ein Sweep über viele Spieler wartet nicht).
    **Folge für alle Server:** diese drei Bans kommen 1,5 s später als vorher; das Event selbst wird weiter sofort
    gecancelt. Ein legitimes Script, dessen Ankündigung zu spät kommt, wird nicht gebannt, sein erster Aufruf wirkt
    aber nicht (wie bisher). Schalter `WailsSessionSecurityPrivate.ENFORCE_FOREIGN_TARGET_INTENTS = true`; auf
    `false` gilt das alte Verhalten (sofort Ban) und das Dev-Log sagt `foreign target intent would excuse …`.
    Carry und Attach (V251 bis V254) bleiben bewusst ohne Ankündigung.
  * **Erzeugung (B5, nur Beobachtung).** `CreateVehicle`, `CreatePed`, `CreatePedInsideVehicle`, `CreateObject`
    und `CreateObjectNoOffset` melden dieselbe Art mit `kind = 'create'`, Entity-Art und Modell-Hash, aber nur für
    vernetzte Erzeugungen (Netzwerk-Flag). **Kein Urteil hängt daran:** die drei Stellen des Spawn-Trios (V255,
    V265, V269) rufen `pcall(WailsSessionSecurityPrivate.shadowClientCreation, sender, <Art>, model)` und
    ignorieren die Antwort (der Test verlangt genau diese Form). Im Dev-Log steht `creation witness would excuse
    <Art> <Modell> by <Resource> (not enforced)`, wenn eine Ankündigung zum Urteil gepasst hätte, und `creation
    witness arrived N ms late for …`, wenn sie bis zu 5 s nach dem Urteil kam. Damit zeigt eine Testbox, ob ein
    scharfer Erzeugungs-Witness überhaupt rechtzeitig käme. Das Scharfstellen ist eine eigene Änderung (es gibt
    absichtlich keinen Schalter, den man nur umlegen müsste) und kippt den Satz „Client-Entity-Intents werden nie
    gesendet“ aus dem Spawn-Trio-Eintrag erst dann.
  * **Trail.** Jede Ankündigung und jede Ablehnung steht mit Herkunft `client-intent` im Aktions-Trail.
  * **Restrisiko.** Wie beim Halter-Spiegel: wer Frames auf dem Secure-Transport senden oder Code in einer
    integrierten Lua-Resource ausführen kann, kündigt sich selbst an und legt damit V211, V216 (fremdes Ziel) und
    V217 für sich still. JS-Resources kündigen nichts an (kein Hook in `shared.js`): ein JS-Script, das diese
    Natives auf andere Spieler ruft, wird nach 1,5 s gebannt wie vorher sofort.
  * Test: `scripts/test-announced-intents.mjs` (die Blöcke aus `shared.lua`, `client.lua` und `server.lua` samt den
    drei echten Event-Handlern in einer Lua-VM, 133 Fälle, 32 Mutationen, Vertrag über alle vier Dateien).
- **txAdmin „Fahrzeug löschen“ (Stand 2026-11-12, Rest von B1).** Die Menü-Aktion `deleteVehicle` öffnet für den
  Admin 8 s das Fenster `vehicle-delete`. Das ist **kein** Grant: `hasActionGrant` und
  `hasClientReportActionWindow` fragen nie danach, nur Lane 3 von `AntiVehicleHijack` (`entityRemoved`, V294) direkt
  vor dem Urteil, per `pcall`. Ein Fahrzeug, das ein Admin so löscht, während ein anderer Spieler kurz davor darin
  saß, bannt den Admin nicht mehr. **Per Code gelesen, nicht gebaut:** die Client-Rücksetzer (V13/V14 setzen die
  Position zurück, die Outfit-Lane die Kleidung) stören txAdmins Noclip voraussichtlich nicht, weil txAdmin den Ped
  dabei einfriert und `noClipV1V15` einen eingefrorenen Ped nicht beurteilt; bestätigen kann das nur der Livetest.
  Zeigt er das Gegenteil, braucht der Client den txAdmin-Zustand per Push. Freeze bekommt weiter keinen Halter.
  Test: Fälle in `test-txadmin-bridge.mjs` und `test-server-lanes.mjs`.
- **Server-autoritative Waffenpfade an bestehenden Schaltern, kein neuer Config-Key** (Begründung
  `fc3fa28`, `8054a92`, `9f55ad9`; ein additiver Schlüssel wäre der Vier-Stellen-Vertrag ohne Gewinn;
  beide Trägerschalter starten deaktiviert). **Seit 2026-09-24 bannen alle drei** (Owner-Entscheidung
  nach Regel Nr. 2), obwohl keiner je auf einem FXServer lief — ein Bundle erreicht die ganze Flotte
  gleichzeitig, eine falsche Annahme wäre ein Massen-Fehlban. Bei Fehlbans zuerst hier zurückstufen.
  * **Projektil-Carrier an `AntiSpoofedBullets`** (`startProjectileEvent` gegen den replizierten
    Waffenzustand). Tragende Guards: **Fahrzeuge** (ein Jet erzeugt Projektile ohne gehaltene Waffe), die
    **750ms-`weaponHistory`** (Wurfwaffen schalten direkt zurück) und der **Action-Grant**. Cancel ab
    `cancelStrikes`, Ban ab `banStrikes`; `projectileOwnerLimits` hält beide zusammen, der
    Test pinnt `banStrikes > cancelStrikes` als Beziehung und ein Fenster über mehrere Würfe.
  * **Bullet-Lane (`9f55ad9`):** ein Schadens-/Projektil-Event, dessen replizierter Waffen-Read bestätigt
    0 ergibt (`selectedWeaponOk`), wird wie jeder Mismatch geurteilt; ein unaufgelöster Read bleibt
    fail-open. Ein besitzerloser Schuss ohne OneSync-`IsPlayerFreeAiming` wird immer gecancelt, drei in 5 s
    → Ban (Native serverseitig unverifiziert). Nicht auf den Wurfpfad erweitert.
  * **`WeaponBlacklist` auf der replizierten Waffe** (derselbe owner-kuratierte `BlackListedWeapons`-Satz,
    dort durchgesetzt, wo ein Mod-Menü im anderen Prozess nicht hinkommt): drei Treffer in 15 s → Ban, ein
    sauberes Sample löscht die Serie. **Nur Gehaltenes ist sichtbar** — akzeptiert.
  * **Fahrzeugprüfung** mit `GetVehiclePedIsIn` **und** `IsPedInAnyVehicle` (ersteres liefert während
    Ein-/Ausstiegsanimationen 0). Ein fehlgeschlagener Read ist ein explizites **Unbekannt**, kein
    Nachweis „zu Fuß“ — dort wird nicht geurteilt.
  Nicht auf einem echten FXServer verifiziert (Granate/Molotov/Raketenwerfer zu Fuß, Projektil aus einem
  Fahrzeug, echter Gegentest).
- **`wails:installedActionObservation` ist nicht fälschungssicher zu machen — der Ausweg ist ein
  zweiter, beweisbarer Pfad.** FiveM liefert einem Server die aufrufende **Client**-Resource eines
  Netzwerk-Events nicht (`GetInvokingResource` gilt nur für Exports/serverseitige Events);
  `originResource` ist eine Behauptung, und eine Signatur hilft nicht, weil `shared.lua` in derselben
  Client-VM läuft wie der Angreifer. Nicht erneut versuchen, das Event abzusichern. Stattdessen
  `exports.Wails:AttributeWeapon(serverId, weaponHash)` hinter `add_ace resource.<name>
  wails.integration.weapon allow` (dort ist `GetInvokingResource` beweisbar). Geschlossen wird der
  Client-Pfad durch `add_ace resource.Wails wails.strict.weapon-attribution allow`: dann lehnt
  `recordClientWeaponWitness` **vor jedem Budget-Zugriff** ab. Standard aus (Einschalten ohne migrierte
  Loadouts bannt jeden Spieler für sein Loadout). Bewusst eine ACE und **kein**
  `RuntimeLicenseSettings`-Schlüssel (Vier-Stellen-Vertrag; der Schalter ist lokal zu einem Server und
  darf keine Flotte brechen). Er wird **einmal** aufgelöst und gecacht — eine Laufzeit-ACE-Prüfung ist
  nicht verlässlich (Bypass-Abschnitt), und ein mitten in der Session kippender Schalter würde ehrliche
  Loadouts zu bannen beginnen.
- **Ein Test-Fixture darf keinen Produktionszustand erfinden** (`announcedWeaponAttributionResources`
  war indiziert, aber nie deklariert, und der Vektor setzte es selbst). Deklarationen werden deshalb
  zusätzlich **in der Quelle** geprüft.
- **Inventory-Lane und Server-Arbitration — aktueller Ablauf** (Begründungen `12ed614`, `023cb6b`,
  `e14ae0f`, `04181c8`, `9991662`; nach Regel Nr. 2 vom Owner autorisiert; nur statisch/fengari
  verifiziert, nie auf einem FXServer):
  * **Seit 2026-11-12: eine Sichtung, Scan jeden Zyklus, Server-Gnadenfrist 1 s (Owner-Freigabe nach Regel
    Nr. 2, Owner: „max 2 s statt 10 s“; nie auf einem FXServer gelaufen, nicht ausgerollt).** Vorher dauerte es
    vom Spawn bis zum Ban bis zu ~10 s (zwei Sichtungen im ~3-s-Scan, dann 5 s Gnadenfrist plus 1-s-Tick).
    Jetzt: `scanIntervalMs` 1000 (ein `legacyMain`-Zyklus, ~1,5 s), `confirmSamples` 1 (die erste Sichtung nimmt
    die Munition **und** meldet), `weaponArbitration.graceMs` 1000 und `tickMs` 250. Typisch ~2 s, schlimmstenfalls
    ~3 s. `evictionMisses` 4 → 6, damit eine Waffe weiter mindestens ~8 s fehlen muss, bevor sie aus der
    Basislinie fällt. **Risiko (vom Owner akzeptiert):** eine Waffe, die ein Script im Client vergibt, braucht
    ihre Attribution jetzt innerhalb von ~1 s am Server; bei hohem Ping oder einem Hänger kommt sie zu spät und
    der Spieler wird gebannt. Der Waffenkatalog wird doppelt so oft gelesen (Native-Last von `legacyMain`).
    Die Absätze darunter beschreiben den Ablauf; ihre Zahlen (zwei Samples, ~3 s, 5000 ms) sind der alte Stand.
  * **Client, zwei Samples.** Die erste unattributierte Sichtung nimmt nur die Munition
    (`state.suspectWeaponAmmo`, getrennt vom Settle-Disarm `disarmedWeaponAmmo`, weil dieser auf einem
    Timer und jener auf einem Ergebnis ausläuft); erst eine zweite innerhalb von
    `weaponBaselineLimits.confirmWindowMs` meldet `Player tried to use weapon spawner (V94): <name>`. Die Waffe wird
    dabei **nicht** entfernt — der Server urteilt. Verschwindet sie, werden Verdacht **und Strike**
    gelöscht (sonst Einzel-Sample-Ban auf dem Drop-and-Restore-Pfad). Dieselbe Waffe wird erst nach
    `weaponBaselineLimits.reportRepeatMs` erneut gemeldet; diese Zahl muss die Server-Gnadenfrist
    übertreffen, `test-legacy-detection-coverage.mjs` pinnt die Beziehung, nicht die Zahlen.
  * **Scan-Takt ~3 s (2026-10-19, Owner-Auftrag nach Regel Nr. 2 mit Doppelbestätigung; nie auf einem FXServer
    gelaufen).** `weaponBaselineLimits.scanIntervalMs` = 2500 ersetzt das Literal 1500. `legacyMain` zykelte alle
    950–1050 ms (seit 2026-10-22 1450–1550 ms, der Scan bleibt bei zwei Zyklen ≈ 3 s) und scannt beim ersten Zyklus ab diesem Zeitpunkt, die reale Periode ist deshalb eine ganze Zahl
    von Zyklen: 1500 waren zwei (~2 s, nicht 1,5 s), 2500 sind drei (~3 s). Ein Wert knapp über einem Vielfachen
    wie 3000 würde zufällig zwischen drei und vier Zyklen wechseln (die dritte Wartezeit liegt bei 2850–3150 ms);
    der Test lehnt das ab und leitet jede Beziehung aus der realen Periode ab, nicht aus der Konstante.
    `confirmWindowMs` 10000 → 15000 (weiter fünf Perioden: ein übersprungener Scan zwischen zwei Sichtungen lässt
    die zweite im Fenster). `evictionMisses` bleibt 4, das sind jetzt ~12 s statt ~8 s Toleranz für kurzzeitig
    „fehlende“ Waffen (sicherer gegen Fehlbans, dafür ist das Fenster für Drop-and-Restore etwas länger; der Test
    verlangt mindestens 8 s). `reportRepeatMs` bleibt, die Server-Frist ist unverändert. **Preis:** der erste Blick
    auf eine neue Waffe kommt bis zu ~1 s später, die Bestätigung braucht einen längeren Zyklusabstand, und eine
    frisch erhaltene, noch nicht attribuierte Waffe bleibt bis zu ~1 s länger ohne Munition (die erste Sichtung
    nimmt sie). Bis zum Ban verlängert sich die Kette im Mittel um etwa 2–3 s. **Gemessen** (Bench, `legacyMain`):
    202 → 167 Natives/s (−18 %), virtualisierte Instruktionen −19 %, `jit` −10 %, `HasPedGotWeapon`-Aufrufe −31 %.
  * **Server-Spiegel.** `pushInstalledWeaponUpdate` ist der einzige Sender von
    `wails:installed-weapon:update` und schreibt jede Attribution zuerst in `weaponAttributionMirror`
    (pro Session/Connection-Epoch, Owner pro Waffe, zählt solange die Resource `started` ist;
    `RemoveWeaponFromPed`/`RemoveAllPedWeapons` entfernen den Owner). Der Spiegel ist ausschließlich
    **Ausnahmequelle**, erzeugt nie einen Report; ein Fehler dort blockiert die Zustellung an den Client
    nie.
  * **`arbitrateWeaponInventoryReport`** sitzt in beiden Report-Lanes (verschlüsselt und
    Heartbeat-Fallback) **vor** der Bypass-Prüfung, weil es die Ausnahmen selbst anwendet. Behandelt wird
    nur `Player tried to use weapon spawner (V94): <name>` (`[^%z\r\n]+`, ≤ 64 Zeichen — nur Steuerbytes
    ausgeschlossen, damit ein freier `AddonWeapons`-Name nicht auf den alten Pfad fällt); jede andere
    AntiWeaponSpawner-Form läuft unverändert den alten Pfad. Reihenfolge: Attribution im Spiegel →
    Bypass-Gruppe/offenes Grant-Fenster → sonst Gnadenfrist `weaponArbitration.graceMs` = **5000 ms** auf
    der **Server-Uhr** ab dem ersten Report derselben Waffe (wrap-sicher über `timerElapsed`/
    `timerReached`, an die Connection-Epoch gebunden). Höchstens `maxPending` = 16 offene Waffen pro
    Spieler; ein Überlauf wird **sofort** über den regulären Ban-Pfad geurteilt. Nach Ablauf prüft
    `decideWeaponSuspicion` Config, Attribution und Ausnahme erneut, dann `reportAndBanPlayer` mit dem
    Zusatz „(server arbitration: …)“. Jeder Ausgang außer „weiter warten“ — auch „Detection inzwischen
    aus“ — schickt per `resolveWeaponSuspicionOnClient` eine synthetische Attribution unter Wails' eigenem
    Resourcennamen, weil der Client die Munition genommen hat und sie erst dann zurückgibt. Der Report
    wird sofort ACKed, damit der Client nicht neu sendet.
  * **Kein Liveness-Gate (seit `04181c8`).** Ein unattribuierter Report bannt auch auf einem Server, der
    seit Boot nie eine Attribution gesehen hat. Bewusster, vom Owner nach Risikohinweis gewählter
    Trade-off: ist die waffenvergebende Resource nicht integriert (`wails install` /
    `exports.Wails:AttributeWeapon`), werden dort auch legitime Framework-Loadouts gebannt. Ebenso
    verliert seit `9991662` jede legitime Attribution, deren Round-Trip länger als 5 s dauert, das Rennen.
    `weaponAttributionSeenAt` existiert nur noch für `weaponAttributedFor`: ein Wails-eigener
    Platzhalter-Eintrag (über `recordWeaponAttribution` geschrieben) zählt nur, solange seit Boot keine echte Attribution gesehen wurde.
    **Akzeptierte Restlücke:** die Client-eigene Kopie eines solchen Platzhalters (`installedAllowedWeapons`) verfällt nie, die
    Client-Lane bleibt für dieses Waffe/Spieler-Paar bis zum Reconnect still (die Held-Weapon-Lane urteilt
    neu). Ein Fix bräuchte eine neue S2C-Widerrufsnachricht — bewusst nicht gebaut, bis Livedaten einen
    realen Missbrauch zeigen.
  * **`processWeaponSuspicions` iteriert nur über Snapshots** (Keys beider Ebenen vorab in Arrays, dann
    `ipairs`), weil `reportAndBanPlayer` bei Evidence-Capture yielden kann und ein Insert in eine Tabelle
    während `pairs()` den einzigen Treiber-Thread mit „invalid key to 'next'“ dauerhaft tötet (in fengari
    reproduziert). Vor dem Aufräumen Identitätsprüfung `P.pendingWeaponSuspicions[src] == pending`, damit
    ein während des Yields neu angelegter Eintrag (Reconnect) überlebt.
  * **Grenzen.** Ein Loadout aus einer nicht instrumentierbaren Resource (ignoriert, dynamisch
    geladen) bleibt nach der Gnadenfrist bannbar; Abhilfe sind Bypass-Gruppe oder
    `exports.Wails:AttributeWeapon`. Die übrigen Waffenpfade sind unberührt. Tests:
    `scripts/test-weapon-arbitration.mjs` fährt den ausgelieferten Server-Code in einer echten Lua-VM
    inklusive Mutationen, aber kein FXServer — vor dem ersten Kundeneinsatz gilt der Livetest-Punkt in
    TODO.md. Beim adversarialen Review (`e14ae0f`) bewusst unangetastet: ein Fund mit geteiltem Urteil
    (ESX-Ped-Caching in `shared.lua`), nie am echten es_extended-Quellcode verifiziert.
- **Held-Weapon-Abgleich bannt nur über den Widerspruch der Server-Reads.** `observeHeldWeaponClaim`
  vergleicht die per `live_state` gemeldete Waffe (`GetSelectedPedWeapon`) mit der OneSync-replizierten
  und meldet nur einen **anhaltenden** Widerspruch (`heldWeaponClaimLimits`: beide Seiten 3 s stabil,
  Unterschied 6 s ununterbrochen, Claim jünger als 3,5 s, laut Client nicht im Fahrzeug, 10 s Ruhe nach
  einer Attribution). Der Beobachter hat keinen Ban-Pfad (der Test scannt ihn darauf). Das Urteil
  (`judgeHeldWeaponMismatch`) bannt (`AntiWeaponSpawner`) nur, wenn **alle** Bedingungen aus eigenen
  Server-Reads halten: Spieler laut Server am Leben (Health > 101) und zu Fuß, die vom Server gesehene
  Waffe ist nicht `WEAPON_UNARMED`, im Spiegel **nicht** attribuiert, der Spieler nicht ausgenommen. Nur
  die Richtung „Server sieht eine unattribuierte Waffe gehalten, Client meldet etwas anderes“ kann bannen;
  die Gegenrichtung ist Replikationsverzug und wird nie beurteilt. Jede übersprungene Beurteilung steht
  mit Grund im Dev-Log; dasselbe Urteil pro Spieler höchstens einmal pro Minute. Läuft im
  250-ms-`weaponHistory`-Sampler unter `AntiWeaponSpawner` (Standard aus), denselben Bypass-Gruppen und
  ohne neuen Config-Key. Unsichtbar bleiben ein Client, der nichts meldet, und eine Waffe, die niemand
  hält. Nie auf einem FXServer gelaufen.
- **Die Baseline-Latch wartet auf die serverseitig bestätigte Admission, nicht auf „Welt sieht
  ruhig aus".** `session_gate` trägt dafür ein eigenes Feld `admitted`; die kosmetische `phase` kann das
  nicht leisten, weil sie bei `WailsConnectionLogs == false` an beiden Sendestellen `hidden` ist. Der
  Client setzt `trustedSessionState.sessionAdmittedAt` genau einmal pro Session. Markiert wird erst nach
  `weaponBaselineLimits.admitGraceMs`, und ein toter Ped markiert nie (sonst latcht ein Wails-Restart
  während des Todes eine leere Baseline). Ein Client, der das Frame zurückhält, wird von
  `weaponBaselineLimits.deadlineMs` gedeckelt; `state.weaponBaselineDeadlineAt` gehört deshalb **nicht**
  in `resetRuntimeState` — sonst verlängert jeder Ped-/Tod-/Policy-Reset den Deckel beliebig und öffnet
  die Latch durch die Hintertür.
- **Eine gültige Attribution wird in die lokale Baseline gepinnt.** `IsInstalledWeaponAllowed`
  verwirft Owner, deren Resource nicht mehr `started` ist, und ein `RemoveAllPedWeapons` derselben
  Resource löscht deren Set — beides sagt nichts über Legitimität (ohne Pin wäre `restart ox_inventory`
  ein Massenban). Ablauf über die Miss-Streak-Eviction mit `weaponBaselineLimits.evictionMisses`, das über
  normalen Transienten liegt (Weapon-Asset-Streaming, Holster-/Safezone-Script, Downed-but-not-dead-
  Revive, bei dem `IsPedDeadOrDying` false bleibt).
- **Ein abgebrochener Katalog-Walk trifft keine Entscheidung über den Rest.** Nach einem `break` des
  urteilenden Blacklist-Zweigs ist `observedWeapons` nur ein Teilbild, auch wenn dem `break` kein Kick
  folgt (abgelehnter Report: Bypass, Rate-Bucket, laufende Ban-Pipeline). `scanInterrupted` überspringt
  dann Eviction und Latch-Mark; jeder `break` im Walk muss ihn setzen, was der Test als Zählung über alle
  `break`s pinnt.
- **Zwei Fehlban-Pfade sind bekannt und bewusst NICHT gefixt (2026-09-17).** Beide sind
  owner-ausgelöste Einmalereignisse, und beide Fixes kosten mehr, als sie wert sind:
  (1) Ein neuer Eintrag in `AddonWeapons`/`BlackListedWeapons` vergrößert den Katalog; die Waffe stand nie
  in der Baseline und wird bei allen, die sie tragen, sofort geurteilt. Ein Fix bräuchte einen
  vertrauenswürdigen Speicher „welche Katalogeinträge existierten beim Latch-Mark" — als rohe Tabelle ein
  Admissions-Gate, das ein Angreifer leeren kann, also eine sechste 5-Mirror-Authority. (2)
  `AntiWeaponSpawner` aus- und wieder einschalten: in der Aus-Phase wächst die Baseline nicht mit, beim
  Einschalten urteilt ein veralteter Stand. Der Fix wäre ein Latch-Reset im Disable-Block — den verbietet
  `test-wails-security.mjs` ausdrücklich, weil die Latch einmalig pro Session sein muss. Wer einen dieser
  beiden angeht, kippt eine bewusste Entscheidung und muss den jeweiligen Pin mit ändern.
- **Die OneSync-Teleport-Lane urteilt über eine Geschwindigkeits-/Zeit-Hülle statt über eine feste
  Distanz** (ein fallender Ped behält `ON_FOOT` und legt 50–60 m pro Sekunden-Sample zurück). Die Hülle
  wird ausschließlich aus replizierter OneSync-Geschwindigkeit gebildet (auf 90 m/s und 2 s gedeckelt,
  Untergrenze 50 m), nie aus Client-Telemetrie. Ein Sinkflug-Sample (`dz < -1.5`) ist ausgenommen, wenn
  eine Fallgeschwindigkeit beobachtet wird **oder** der Abstieg vertikal dominiert (`|dz|` ≥
  horizontale Distanz), weil `GetEntitySpeed` beim Sturz hinter `GetEntityCoords` herhinken kann
  (`9991662`, `530747c`). Restlücke: ein Warp steiler als ~45° abwärts bleibt ausgenommen.
  **Erster unerklärter Sprung = Ban (2026-12-03, Owner-Entscheidung nach Regel Nr. 2 mit Doppelbestätigung,
  ausdrücklich flottenweit; nur Lua-VM, nie auf einem FXServer gelaufen, nicht ausgerollt).** Beide Stellen (zu
  Fuß V198, Statuswechsel mit Fahrzeug V196) bannen ohne Serie, sobald weder ein Server-`movement`-Grant
  (inklusive txAdmin-Brücke) noch ein passender Client-Movement-Witness den Sprung erklärt. Die Kurzserie
  (2 in 8 s) und die Langzeitserie `teleport-long` (V197, V199, beide verbrannt) existieren nicht mehr. Der Owner
  wurde vorher auf die Folgen hingewiesen: jeder Teleport einer Resource ohne Witness (C#, `IgnoredScripts`,
  nicht instrumentierte oder escrowte Scripts ohne Hook, Respawn, Aufzug, Interior) und jeder einzelne
  schlechte OneSync-Sample bannt sofort; Teleport war mit 24 von 25 aufgehobenen Bans schon vorher die
  häufigste Fehlban-Art. Test: `test-teleport-settings.mjs`, Warp-/Hop-Vektoren in `test-server-lanes.mjs`.
  **Wails' eigener NoClip-Rücksetzer ist kein Teleport (2026-12-03, mit „bau alles“ freigegeben; nur Lua-VM).** V13/V14
  setzen den Ped bei Flag 1 und 2 per `SetEntityCoords` auf die letzte geerdete Position zurück; das wäre seit dem
  ersten-Sprung-Ban auf beiden Seiten ein Ban gewesen. Client: die Rücksetzstelle legt per
  `Trusted.noteOwnMovementReset` eine Marke an, die nur die Lane `teleport` (V67) verbrauchen darf (`legacy` und
  `variants` sind vorab als verbraucht markiert, sonst würde V13/V14 auf dem eigenen Reset neu ansetzen). Server, zu
  Fuß: `returnedToRecentPosition` (Block hinter `victimSampleNearest`) beurteilt ein Bewegungs-Sample nicht, wenn der
  Ped mehr als 10 m gesprungen ist, danach steht (replizierte Speed < 3 m/s) und innerhalb von 6 m (horizontal und in
  der Höhe) eines Punkts landet, an dem `victimHistory` denselben Ped zu Fuß, nicht angehängt, in derselben
  Verbindung 250 ms bis 15 s **vor dem vorigen Bewegungs-Sample** gesehen hat. Höchstens zweimal in 30 s
  (`consumeReturnHome`, passend zu Flag 1 und 2), danach wird wieder geurteilt. Das Sample verändert keine Strike-Serie
  (weder hinzufügen noch löschen); ein Server-Grant behält Vorrang und verbraucht nichts davon. Restwert: wer auf
  anderem Weg weggekommen ist (NoClip, Speed), darf zweimal in 30 s an einen Punkt der letzten 15 s zurückspringen.
  Test: `test-return-home.mjs` (19 Fälle, 11 Mutationen), V67-Teil in `test-installed-movement-rebase.mjs`.
  **V67 (Client) liest seit demselben Tag dieselben Marken wie die NoClip-Lanes** (Lane `teleport`): ein Sprung an das
  angekündigte Ziel eines integrierten Scripts (12 m, 5 s, an den Ped gebunden, Server-Marken erst nach einem Sprung
  über 5 m) meldet nichts mehr. Vorher meldete V67 jeden solchen Client-Teleport und nur ein Server-Grant entschuldigte
  ihn; ein meldendes Script soll aber nicht gebannt werden.
  **SpeedHack-Lane:** bei beobachtetem oder unklarem Sinkflug (`fallVelocityObserved`/
  `descentVelocityInconclusive`, dieselben wie im NoClip-Zweig) steigt die Skalar-Grenze von 15 auf
  60 m/s — exakt das `maxSpeed` des Client-Detektors für `Falling`/`Parachute`; `IsPedFalling`/
  `GetPedParachuteState` existieren serverseitig nicht. `descentVelocityInconclusive` bleibt dafür
  bewusst unverändert (sonst verliert ein Gleitflug seine Decke). Akzeptierter Restwert: on-foot zwischen
  15 und 60 m/s bei `dz < -1.5` urteilt serverseitig niemand, nur der Client-Detektor. Oberhalb von
  60 m/s greift die Lane weiter — `scripts/test-detection-evasion.mjs` pinnt das als Beziehung, damit aus
  der Decke kein Skip wird. **Noch nicht auf einem echten FXServer verifiziert** (Heli-Absprung,
  Gleitflug, Sturz, danach ein echter Speedhack-Gegentest).
- **NoClip-/Tamper-Checks vom 2026-09-22 (von Claude, Owner-Freigabe nach Regel Nr. 2; nur
  statisch/fengari getestet, nie auf einem FXServer; Begründung `03725ef`, `a0d0096`, `ad2faf6`).** Alle
  laufen unter bestehenden Schaltern (`NoClip`, `SpeedHack`, `Teleport`, `AntiInfiniteRefill`), kein neuer
  Config-Key. Tests: `scripts/test-noclip-and-telemetry.mjs` (echte Lua-VM für
  `observeTelemetryDivergence`, strukturelle Regressionsanker für den Rest), Teil von
  `npm run test:security`.
  1. **Server-Drift-Akkumulator gegen langsames NoClip — entfernt** (zwei bestätigte Fehlbans auf
     sauberen Spielern, ersatzlos gestrichen statt erneut nachjustiert). `noClipDriftDistance`/
     `noClipDriftMs`/`noClipDriftCandidate`/der Strike-Key `noclip-drift` existieren nicht mehr. Die
     10-s-Admission-Grace (`noClipStableOnFoot`) bleibt und gated weiter `verticalNoClipCandidate`/
     `horizontalNoClipCandidate`.
  2. **Client-Wall-Probe „V16“ — entfernt**, bevor die Native-Annahme je an einem FXServer geprüft war.
     `StartShapeTestCapsule`/`GetShapeTestResult` sind aus `PROTECTED_DYNAMIC_FUNCTION_NAMES` entfernt,
     `state.wallProbeRun` existiert nicht mehr; V1–V15 sind unverändert. Offene Lücke: ein Menü, das den
     Ped ausschließlich per rohem Koordinaten-Teleport-Native versetzt, ohne Kollision oder einen
     Task-/Ragdoll-Flag anzufassen.
  3. **Vehicle-NoClip.** Client: Check im besetzten-Fahrzeug-Sampler (neben `AntiVehicleGodmode`/
     `AntiVehicleRepair`) auf `GetEntityCollisionDisabled` des Fahrzeugs, gebunden an Fahrersitz +
     `vehicle`-Grant, `confirm('NoClip', 'vehicle-noclip', 3, 10000, ...)`. Server:
     `readTrustedPlayerState()` liefert zusätzlich `vehicle.position` (additiv, gleicher NaN/Inf-Guard;
     ein fehlgeschlagener Read lässt nur dieses Feld `nil`), und `sampleMovement` hat eine zur
     Ped-Korrelation **parallele** (nicht darin verschachtelte) Vehicle-Korrelation mit eigenem Latch
     (`vehicleNoClipStableSince`) und Strike-Key `vehicle-noclip` (3/10s) — bewusst nicht in das
     ON_FOOT-only if/else eingebaut, um dessen Bedingungen/Reset-Semantik nicht anzufassen.
  4. **Client-Telemetrie vs. OneSync (Speed/Position/Health).** `live_state` trägt dafür zusätzlich
     Ped-`position`/`health` (`client.lua`s 2s-Live-State-Sampler; `sanitizeClientLiveState` mit gleichem
     NaN/Inf-Guard). `WailsSessionSecurityPrivate.observeTelemetryDivergence(src, kind, isDifferent, now)`
     verwaltet nur das Settle-Span-Rejudge-Bookkeeping (`spanMs=8000`, `rejudgeMs=60000`) für einen vom
     Aufrufer bereits entschiedenen `isDifferent` — Vektor- und Skalarvergleiche sind bewusst NICHT in
     eine gemeinsame Vergleichsfunktion gezwungen. Das äußere Gate des `sampleMovement`-Blocks läuft auch
     bei alleinigem `AntiInfiniteRefill`. Bewertet wird je nur eine Richtung:
     - `speed`/`vehicleSpeed` unter `SpeedHack`: OneSync repliziert `>8m/s` UND der Client behauptet
       `<2m/s`; die Gegenrichtung ist Replikationsvorlauf.
     - `position` unter `Teleport`: nur solange der Server den Spieler als nahezu stationär sieht
       (`current.speed < 2.0`); bannt, wenn der Client-Claim stabil bleibt, während OneSync über 40m
       wegbewegt ist und dort bleibt.
     - `health` unter `AntiInfiniteRefill`: `live.health` wird über dieselbe `max(0, raw-100)`-Regel wie
       `readTrustedPlayerState` normalisiert; bannt nur bei OneSync `<30` UND Client `>70`.
     Alle respektieren ein offenes Action-Grant-Fenster (`movement` bzw. `protection`) und bannen über
     `ban(...)`, das Bypass-Gruppen/Enabled-Status zentral prüft.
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
  unmoeglich schnell ist. Dazu bannt seit 2026-09-24 `SpawnVehicle` (`banUnattributedReleasedVehicle`),
  wenn eine der beiden AIv2-Signaturen haelt und weder Entity-Grant noch serverseitiger Intent existiert;
  der Intent wird erst dort verbraucht, nie vorher. Unter `SpawnVehicleAI` allein bleiben die beiden
  AIv2-Signaturen Cancel plus DEV-Log. Der Einzelproben-Ban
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
  ueberhaupt keinen Lua-Handler, ohne den Block gibt es also gar keine Abdeckung. Dazu
  `AntiPedTaskHijack` -> `GIVE_PED_SEQUENCE_TASK_EVENT`. Bewusst **nicht** in
  `fxServerDetectionProtections`: FXServer hat zwar `unblock_net_game_event` (seit demselben
  Commit wie der Block), aber keinen Weg, das aktuelle Block-Set zurueckzulesen. Wails kann also
  nicht erkennen, ob die `server.cfg` dasselbe Event sperrt, und ein Unblock beim Ausschalten oder
  Resource-Stop wuerde diesen Admin-Block still entfernen. Wails ruft `unblock_net_game_event`
  deshalb nie auf (in `test-wails-security.mjs` gepinnt, ebenso der joaat-Hash jedes Eintrags fuer
  Builds vor 16563). Nichts davon laesst sich reconcilen oder per Readback verifizieren. Daraus
  folgt beides: pro Boot wird jedes Event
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
  Abdeckung kommt dort allein aus den Convars. Das gilt ebenso fuer die unpraefixierten Namen
  `playSoundEvent`, `startNetworkedSoundEvent`, `ragdollRequestEvent`, `requestPhoneExplosionEvent`
  und `scriptEntityStateChangeEvent`: Stock-FXServer (`ServerGameState.cpp`,
  `GetGameEventHandlerWithEvent`) loest nur `weaponDamage`, `respawnPlayerPed`, `giveWeapon`,
  `removeWeapon`, `removeAllWeapons`, `vehicleComponentControl`, `fire`, `explosion`,
  `startProjectile`, `clearPedTasks`, `ptFx`, die vier Synced-Scene-Events und `givePedScriptedTask`
  als Lua-Event aus. Jedes andere Net-Game-Event wird ungefiltert geroutet, solange es nicht
  geblockt ist - dort gibt es nur Block oder nichts, nie einen Ban. `BLOW_UP_VEHICLE_EVENT`,
  `GIVE_CONTROL_EVENT`, `KICK_VOTES_EVENT` und die CRC-Events verwirft FiveM schon selbst
  (Server bzw. Client-Blacklist in `netGameEvent.cpp`).
- **Fremd-Entity-Net-Events (Stand 2026-09-23, von Claude; nach Regel Nr. 2 autorisiert; nie auf
  einem FXServer gelaufen).** `AntiPedTaskHijack`: `givePedScriptedTaskEvent` auf den Ped eines
  fremden Spielers -> Cancel + 3er-Serie -> Ban; Angriffs-Tasks (`aggressionTasks`, eTaskType) auf
  NPCs eines anderen Owners -> Cancel, Ban erst ab 8 **verschiedenen** NPCs in 10 s (ein
  migrierter Heist-Guard ist legitim, ein Sweep ueber den Ped-Pool nicht). `AntiForeignNetEvents`:
  `vehicleComponentControlEvent` mit fremdem Spieler-Ped als `pedGlobalId` -> Cancel + 3er-Serie
  -> Ban (bewusst nie `pedInSeat`, der gejackte Ped ist legitim fremd); `update/stopNetworkSynced
  SceneEvent` fuer eine Scene eines anderen Spielers -> nur Cancel, nie Ban, weil der Owner aus
  FiveMs Client-Hook `(serverId - 1) * 64 + slot` abgeleitet ist, nicht aus einem Live-Mitschnitt.
  Offen fuer den Livetest: ob `taskId` wirklich eTaskType ist, welche Task-Typen `TaskCombatPed`/
  `TaskShootAtEntity` tatsaechlich senden, ob der Empfaenger Tasks auf Spieler-Peds ueberhaupt
  annimmt, und ob die Scene-ID-Ableitung stimmt. `respawnPlayerPedEvent` hat kein Zielfeld und
  bleibt ungeprueft; `SCRIPT_WORLD_STATE_EVENT` (Looped Networked PtFX, citizenfx/fivem#4212) hat
  keinen Lua-Hook; laut dem Reporter bricht ein Block legitime World-State-Nutzung (Fahrzeuge
  verschwinden beim Fahrer), deshalb bewusst nicht geblockt.
- **SpawnPed auf der Released-Lane und AntiKill-Magic-Bullet (Stand 2026-09-24, von Claude; nach
  Regel Nr. 2 autorisiert; nie auf einem FXServer gelaufen).** Ein Menü-Ped, der sofort
  `SetPedAsNoLongerNeeded` bekommt, kommt als Population-Type 5 an und lief an SpawnPed (nur 6/7)
  vorbei. `handleUnattributedReleasedPed` bannt ihn jetzt unter `SpawnPed`, wenn die AIv2-Evidenz
  (stabiler Owner + Released-Marker) hält und weder serverseitiger Intent noch Entity-Grant existiert.
  Wie auf 6/7 zählt ein client-seitig vernetzter und freigegebener Script-Ped als unattributiert.
  **Der Released-Marker ist kein eigenes Signal (Korrektur 2026-09-30, erster Live-Fehlban).**
  FXServer berechnet `HasEntityBeenMarkedAsNoLongerNeeded` als `entity->deleting || popType ==
  POPTYPE_RANDOM_AMBIENT` (`ServerGameState_Scripting.cpp`, Kommentar GH-2203: bewusst eine Näherung).
  Die Lane läuft nur bei Population-Type 5, der Marker ist dort also immer wahr; die frühere Aussage
  „Ambient-Peds tragen den Marker nicht" war falsch. Der erste Kunde wurde im Multichar-Bildschirm
  gebannt (`A_M_Y_Salton_01`, ein sitzender Population-Ped; `um-multicharacter` enthält keinen einzigen
  Ped-Spawn): der Spieler wird in einen privaten Bucket versetzt, dort füllt das Spiel die Umgebung
  sofort mit Population. Darum wartet die Lane ein **Arrival-Fenster von 180 s** ab
  (`serverLaneState.releasedPedArrival`): es öffnet ab dem letzten beobachteten Routing-Bucket-Wechsel
  des Senders (oder dem ersten Sichten, poll 500 ms plus lazy im Urteil) und ab der Admission, nie durch
  Client-Ereignisse wie Teleport oder Respawn, damit ein Cheater es nicht bei Bedarf öffnen kann. Im
  Fenster wird weder gecancelt noch gebannt noch ein Intent verbraucht; der Ped steht gedrosselt im
  Devlog. Ein Fehler in der Fensterlogik heißt „nicht urteilen", nie „bannen". Die Ban-Reason trägt jetzt
  Kontext (`dist`, `bucket=Spieler/Ped`, `pop`, `script`, `sinceBucket`, `sinceAdmit`), damit ein
  Wiederholungsfall allein aus dem Panel diagnostizierbar ist. **Offen/akzeptiert:** ein Menü-Spawn in
  den ersten 180 s nach Join oder Bucket-Wechsel wird von dieser Lane nicht beurteilt, und auf Servern
  mit NPC-Population kann eine spätere Population-Welle (z. B. Respawn im Krankenhaus) weiterhin einen
  Type-5-Ped erzeugen, den der Ped selbst nicht von einem Menü-Spawn unterscheidet — Population-Nachweis
  (Types 1–4) wurde erwogen und nicht gewählt. **Nähe-Regel seit 2026-10-03 (Owner-Freigabe nach Regel
  Nr. 2, nie auf einem FXServer gelaufen):** Livedaten der Reason (generischer Passant `a_m_m_genfat_02`,
  `dist=29m`, `pop=5`, `script=nil`, ~0,3 s nach Ablauf des 180-s-Fensters) zeigten, dass die Lane nach dem
  Fenster den ersten Ambient-Ped bannt. `releasedPedArrival.banRadius` (10 m) hält jetzt:
  `handleUnattributedReleasedPed` urteilt nur, wenn der Ped ≤ 10 m vom Ped des Senders entsteht
  (Menü-Spawn), und läuft **vor** jedem Grant-/Intent-Zugriff, damit ein unbeurteilter Ped keinen Intent
  des nächsten echten Spawns frisst. Weiter weg: weder Cancel noch Ban, nur Dev-Log; eine unlesbare
  Position ist „nicht nah“. Restlücke: ein Menü, das den Ped erst > 10 m entfernt erzeugt, wird hier nicht
  mehr gesehen. `SpawnVehicle` (released-Lane) teilt dieselbe Marker-Annahme, hat aber echte
  Zusatzsignale (`HasVehicleBeenOwnedByPlayer`, Staged-Evidenz) und ist hier nicht angefasst.
  AntiKill cancelt zusätzlich jeden Kugeltreffer (`damageType` 3/10) auf
  einen fremden Spieler, dessen Payload-Waffe der Schütze laut Replikation nicht hält, auch mit
  `parentGlobalId ~= 0`; einzige Ausnahme ist ein Wechsel innerhalb von 750 ms (`weaponHistory`), im
  Fahrzeug wird nicht geurteilt. Drei in 10 s → Ban. Tests: `test-server-lanes.mjs`.
  **Delete Vehicle** lief über einen Warp: Der Cheater teleportiert sich in das Fahrzeug eines anderen
  Spielers, wird Owner und löscht es als ganz normaler Owner (`entityRemoved` ist nicht cancelbar). Die
  OneSync-Teleport-Lane setzte ihre Baseline bei jedem Statuswechsel zurück und sah den Sprung
  ON_FOOT → IN_VEHICLE nie. Jetzt gilt für diesen Übergang eine eigene Hülle: `max(10 m, max(Ped-, Fahrzeuggeschwindigkeit) × Zeit + 10 m)`; Ped-Speed, damit Hinsprinten (~7 m/s) nicht zählt.
  **Fahrzeug-Teleport (IN_VEHICLE → IN_VEHICLE, IN_VEHICLE ↔ ON_FOOT):** vorher ungeprüft („mit Auto zum
  Wegpunkt"). Hülle `max(50 m, schnellste Ped-/Fahrzeuggeschwindigkeit beider Samples × Zeit × 1,5 + 25 m)`,
  derselbe Grant-/Witness-Pfad wie zu Fuß (seit 2026-12-03 bannt der erste unerklärte Sprung, V196); ein
  angehängtes Fahrzeug (Cargobob, Abschlepper) wird nie beurteilt. Speed/NoClip-Serien werden bei jedem
  Statuswechsel zurückgesetzt. `shared.lua` meldet
  `SetEntityCoords(NoOffset)` auf das eigene Fahrzeug (Client) bzw. dessen Fahrer (Server) als `movement`,
  damit Garagen-/Interior-Teleports mit Auto entschuldigt sind.
  Ist das Fahrzeug von einem anderen verbundenen Spieler erzeugt (`NetworkGetFirstEntityOwner`) oder sitzt
  einer darin → sofort Ban unter `Teleport`. Nur ein serverseitiger `movement`-Grant entschuldigt das,
  bewusst **nicht** der Client-Movement-Witness. Warp ins eigene oder unbesessene Fahrzeug läuft über die Fahrzeug-Teleport-Hülle oben (V196, seit 2026-12-03 ebenfalls beim ersten Mal).
  **Drei Ausnahmen vom Sofort-Ban V195 (2026-11-12, von Claude; Owner-Freigabe nach Regel Nr. 2 mit
  Doppelbestätigung, ausdrücklich nur V195; nur Lua-VM, nie auf einem FXServer gelaufen, nicht ausgerollt).**
  Anlass: Kick-only-Meldungen `Teleport (V195)` beim Rausziehen eines Fahrers und beim Einsteigen in ein
  fahrendes Auto. Die Hülle rechnet mit dem Tempo des Autos im aktuellen Sample; ein Auto, das während der
  Animation weiterfährt und danach langsamer ist, liegt darüber. Die Ursache am Livefall ist nicht aus einem
  Log belegt. (1) **Ambient-Verkehr gehört niemandem:** `foreignVehicleVictim(vehicle, src, ped, true)` wertet
  den Ersteller nur, wenn `GetEntityPopulationType` nicht 1 bis 5 liest (unlesbar = Ersteller zählt); ein
  anderer Spieler im Auto zählt immer. Solche Warps laufen über die Hülle (V196). (2)
  **Zugestiegen statt gewarpt:** `victimHistory` merkt sich pro Sample das Fahrzeug (`vehicle`).
  `serverLaneState.boardedNearVehicle` nimmt das jüngste Zu-Fuß-Sample des Spielers (höchstens
  `boardLookbackMs` 5 s alt), dazu ältere nur, solange seine Position dabei nicht mehr als
  `boardFrozenRadius` 1 m abweicht, und sucht im Verlauf **anderer** Spieler ein Sample in genau diesem
  Fahrzeug, höchstens `boardPairGapMs` 600 ms daneben und höchstens `boardReach` 10 m entfernt. Trifft das
  zu, gibt es weder V195 noch einen Strike. (3) **Hänger:** liegt das vorige Bewegungs-Sample mehr als
  `warpStallMs` 3 s zurück oder ist der Verlauf nicht lesbar, urteilt V195 nicht (die Strike-Hülle schon).
  **Lücken:** Wer zu Fuß neben einem Auto mit Insassen stand und sich bis zu 5 s später hineinwarpt, ohne
  sich dazwischen zu bewegen, wird von V195 nicht gesehen; ein Warp in leeren Ambient-Verkehr ist nur noch
  ein Strike. Ohne anderen Spieler im Verlauf des Autos (leeres oder NPC-gefahrenes Script-Fahrzeug eines
  anderen) gilt die alte Hülle unverändert. **`AntiVehicleHijack` Lane 1 (V290) hat dieselbe Rechnung im
  250-ms-Takt und ist bewusst nicht angefasst** (Owner-Entscheidung), dort ruft `foreignVehicleVictim` ohne
  den vierten Parameter. Test: `test-server-lanes.mjs` (Abschnitt „V195“; 12 Mutationen von Hand abgelehnt, die
  Lookback-Grenze ist doppelt gesichert und deshalb einzeln nicht prüfbar).
- **Macho-Menü-Lanes (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, alle vier
  Schalter standardmäßig aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).** Grundlage
  ist die Analyse der geleakten Macho-Menüs (nicht im Repo). Die Menüs injizieren fast alles per
  `MachoInjectResource(Raw)` in **`monitor`** (txAdmin) oder in eine beliebige Resource (`any`),
  hooken Waffen-Getter per `MachoHookNative` unterhalb von Lua und töten per
  `ShootSingleBulletBetweenCoords` 0,5 m über dem Opfer mit Schaden 999999, meist nachdem sie sich
  `vehicle_weapon_subcar_mg` oder eine Stungun gegeben haben. Tests: `scripts/test-server-lanes.mjs`
  (echte Lua-VM), `test-shared-installer.mjs` (Injection-Guard), `test-legacy-detection-coverage.mjs`.
  - **Creator-Arbitrierung.** `entityCreating` merkt sich pro netId den Ersteller (60 s, max. 2048,
    nur solange `AntiSpawnIsolatedVehicles` oder `AntiMonitorInjection` an ist). Client-Reports, die
    ein Entity per `netId` benennen (V139 `<model> / <netId>`, V140 `<model> / <netId>`, V143
    `<type> / <model> / <netId>`), bannt der Server nur, wenn der Melder der
    aufgezeichnete Ersteller ist; kein Record, netId 0, Modell- oder Epoch-Abweichung heißt kein Ban.
    Grund: ein beim Opfer gespawntes Fahrzeug migriert zum Opfer, bevor dessen Client es sieht, und
    hat dort nie ein Script — vorher wurde das **Opfer** gebannt. Ersteller ist
    `NetworkGetFirstEntityOwner`, nie der aktuelle Owner: FXServer feuert `entityCreating` verzögert
    auf dem Main-Thread, ein sofort an einen fremden Ped gehängtes Fahrzeug gehört dann schon dem
    Opfer. Dasselbe gilt für `judgeRemoteSpawn`.
  - **`AntiRemoteSpawn`** (Server): Ped/Fahrzeug (Population 5–7) oder Objekt, erstellt > 150 m vom
    eigenen Ped und horizontal ≤ 10 m neben einem anderen Spieler (bis 60 m darüber, Rain) -> sofort
    Cancel. Strike erst, wenn der Ersteller 1,5 s später immer noch > 150 m weg ist (Teleport+Spawn
    im selben Frame), höchstens ein Strike pro 3-s-Burst, 3 in 60 s -> Ban. Züge nie. Ram-Player mit
    einem gekaperten Bestandsfahrzeug erzeugt nichts und wird hier nicht gesehen.
  - **`AntiRemoteKill`** (Server, `weaponDamageEvent`, Treffer auf einen anderen Spieler, Kugelschaden):
    Schaden ≥ 1000; Fahrzeugwaffe zu Fuß (`vehicleWeaponNames`); `parentGlobalId` ist der Ped eines
    anderen Spielers (Framing); Waffe mit Reichweite, Ziel ≥ 10 m, replizierte Kamera stabil (zwei
    Samples ≤ 30°) und > 100° neben dem Ziel. Jeder Treffer wird gecancelt; Ban 2 (Schaden,
    Fahrzeugwaffe) bzw. 3 (Framing) in 20–30 s. **Die Kamera-Regel (`kill-aim`) cancelt nur und bannt nie
    (Owner-Entscheidung 2026-10-07):** der Bearing nutzt die replizierte Position des Opfers, ein Schütze,
    der auf eine desynchronisierte Kopie eines lebenden Spielers zielt (Downed-/Liegend-Klon auf seinem
    Client), landet mit ehrlicher Kamera bei ~100°. Server-`weapon`-Grant nimmt aus. DevMode
    loggt jeden Treffer auf Spieler mit Rohfeldern. Offen: ob normale Treffer `weaponDamage` tragen.
  - **`AntiMonitorInjection`** (Client): Fahrzeug, Ped oder Objekt mit `GetEntityScript == 'monitor'`.
    txAdmin spawnt auf FiveM Fahrzeuge nur serverseitig (`CreateVehicleServerSetter`, der
    Client-Pfad ist RedM-only) und clientseitig nur die drei Wild-Attack-Tiere
    (`Trusted.TxAdminWildAttackModels`). **Live bestätigt (2026-09-27):** auch ein serverseitiger
    txAdmin-Spawn trägt auf dem Client `monitor`. Der Client löscht deshalb nie, er meldet nur. Der
    Server löscht und bannt ausschließlich, wenn der Ersteller-Record den Melder als den Client
    bestätigt, der das Entity erzeugt hat; ein txAdmin-Spawn löst `entityCreating` nie aus und hat
    keinen Record. `entityRemoved` löscht den Record, damit eine wiederverwendete netId nie den
    Ersteller eines gelöschten Spieler-Entities erbt. Seit 2026-09-27 trägt `monitor` zusätzlich den
    Guard-Block (siehe Legacy-Detection-Härtung): injizierter Code dort fällt dann direkt über
    `AntiCodeInjection`/`AntiThreadInjection` auf, diese Lane bleibt die Außensicht.
  - **`AntiCodeInjection`** (`shared.lua`, Client): seit 2026-09-27 jede Native, die `shared.lua`
    hookt (Liste und Ausnahmen unter „Herkunftsprüfung über den ganzen Stack“), die 35 Spawn-/Kill-/
    Übernahme-Natives auch per `Citizen.InvokeNative`-Hash. Meldung über `ReportInstalledInjection`
    (≤ 8/10 s pro Resource). Stolperdraht, keine Mauer: injizierter Code teilt den Lua-State. Der
    `Citizen.InvokeNative`-Wrapper ist zugleich der erwartete Wert der Tier-A-Wache.
- **Macho-Menü-Lanes, Runde 2 (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, alle
  drei Schalter aus; nie auf einem FXServer gelaufen).**
  - **`AntiTxAdminSpoof`** (Client): Die Menüs lösen `TriggerEvent('txcl:setPlayerMode', 'noclip')`,
    `txcl:heal`, `txcl:tpToWaypoint`, `txcl:vehicle:fix` usw. lokal aus `monitor` aus und leihen sich so
    txAdmins Noclip/Godmode. txAdmin sendet diese nur vom Server nach eigener Rechteprüfung (Quelle
    geprüft, keine lokalen Trigger). Wails registriert sie als Netz-Lane, die lokale Trigger zulässt
    (`internalRegisterNetEvent` + `allowLocalNetworkEvent`), lässt `source == 65535` ohne invoking
    resource durch und meldet alles andere. Legitime Admin-Nutzung läuft über den Server und fällt
    nie auf.
  - **`AntiFrozenNoClip`** (Client, im `noClipLegacy`-Worker, eigener Report-Typ): *[Seit 2026-10-07 kein eigener Schalter mehr, siehe „Sieben Schalter sind in NoClip und AntiFreeCam aufgegangen“; der Text darunter beschreibt den damaligen Stand.]* Menü-Noclips
    frieren den Ped ein und setzen jeden Frame Koordinaten. V1–V15 überspringen eingefrorene Peds,
    `frozen-collision` sieht erst > 15 m pro Sample. Eingefroren, zu Fuß, nicht attached/tot/Cutscene/
    Switch, Speed < 1,5, ≥ 2 m auf 3 Samples in Folge -> Report. Nutzt nie `trustedBanPlayer('NoClip')`,
    weil der Server einen Report eines abgeschalteten Typs mit einem Session-Kick beantwortet.
    Serverseitiger Steigflug ohne Geschwindigkeit ist schon durch `verticalNoClipCandidate` abgedeckt;
    offen bleibt Sinkflug ohne Fallgeschwindigkeit (bewusst ausgenommen, eigener Vorschlag).
  - **`AntiStateBagCrash`** (Server): ein Catch-all-`AddStateBagChangeHandler`, der nur existiert,
    solange der Schalter an ist (FXServer dekodiert sonst jede Änderung für diese Runtime). Beurteilt
    wird nur ein Client-Schreibvorgang (`GetInvokingResource` leer) auf `player:<id>` oder
    `entity:<netId>` (Owner). `*:progressProps`, `VehTempAttachObjects` und `ptfx*` bekommen die
    Grenzen des Client-Checks, alle anderen Keys großzügige. Überschreitung -> Wert auf nil, Ban. Der
    einzige Server-State-Bag-Read; er vergibt nie Autorität (`test-server-authority.mjs`). Offen: ob
    `GetInvokingResource` im Handler bei Server-Writes wirklich die Resource nennt.
  - **`AntiCodeInjection` meldet jetzt auch Server-Events**: `shared.lua` verwirft
    `TriggerServerEvent` ohne verwalteten Aufrufer ohnehin (`authorizeInstalledServerEvent`), meldet
    ihn jetzt aber mit Eventnamen (≤ 96 Zeichen, 5 s Drossel pro Event, Tabelle auf 256 begrenzt).
- **Macho-Menü-Lanes, Runde 3 (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, alle
  vier Schalter aus; nie auf einem FXServer gelaufen).**
  - **`AntiRemoteVehicleControl`** (Server, Scan jede Sekunde über `GetAllVehicles`, nur wenn an):
    „Ram Player“ kapert ein vorhandenes Auto, schaltet die Migration ab, setzt es vors Opfer und
    schiebt es. Leeres, nicht angehängtes Fahrzeug, dessen Owner > 150 m weg ist, ≤ 12 m neben einem
    anderen Spieler und ≥ 8 m/s schnell oder > 60 m gesprungen -> `DeleteEntity`, ein Strike pro
    Fahrzeug, 2 in 60 s -> Ban. Server-`entity`-Grant nimmt aus.
  - **`AntiRemoteDetonation`** (Server): `startProjectileEvent` speichert die OneSync-Position des
    Werfers (32 pro Spieler, 60 min). Eine Explosion der Typen Granate, Sticky, Molotov,
    Programmable AR, Proximity Mine, Pipe Bomb (0/2/3/25/40/43) ≤ 8 m neben einem Spieler, Auslöser
    > 150 m weg und nie ≤ 80 m davon geworfen -> Cancel, 2 in 60 s -> Ban. Bekannte Grenze: Sticky an
    einem Auto, das weggefahren ist.
  - **`AntiFrameworkSpawnAbuse`** (Server): ESX (`__xLib_cb_esx:spawnVehicle`, altes
    `esx:triggerServerCallback`) und QBCore (`QBCore:Server:TriggerCallback` mit `SpawnVehicle`/
    `CreateVehicle`) spawnen an Client-Koordinaten ohne Prüfung. Wails hört auf die Klartext-
    Transporte mit: Koordinaten > 150 m vom Anfragenden, neben einem anderen Spieler -> ein Strike pro
    3-s-Burst, 3 in 60 s -> Ban. Bei instrumentiertem Framework kommen legitime Aufrufe tokenisiert an;
    injizierte werden dort schon von `AntiCodeInjection` gemeldet.
  - **`AntiNoClipDescent` entfernt (Owner-Entscheidung 2026-10-02).** Schalter, Katalogeintrag und
    Server-Lane sind raus; ein Sinkflug ohne Fallgeschwindigkeit bannt nie allein.
    `test-wails-security.mjs` verbietet die Rückkehr der Lane ohne neue Entscheidung.
  - **Waffen-Freigaben aus injiziertem Code:** `shared.lua` markiert `GiveWeaponToPed`/
    `GiveDelayedWeaponToPed` ohne verwalteten Aufrufer (`unmanaged`); `ObserveInstalledAction`
    verwirft sie (seit 2026-09-27 immer, nicht mehr nur bei eingeschaltetem `AntiCodeInjection`).
- **Macho-Menü-Lanes, Runde 4 (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, alle
  fünf neuen Schalter aus; nie auf einem FXServer gelaufen).** Server-Godmode war schon da
  (`Anti-Invincible V2`) und wurde nicht dupliziert.
  - **`AntiBlinkTeleport`** (Server, 250-ms-Takt, seit 2026-10-22 500 ms, `serverLaneState.sampleBlink`): Menüs warpen zum
    Opfer, handeln und warpen innerhalb einer Sekunde zurück (Kick from Vehicle, Launch Player,
    Steal/Delete Vehicle); die 1-s-Teleport-Lane sieht das nie. Sprung über der Speed-Hülle
    (`max(25 m, Speed × Zeit × 1,5 + 15 m)`), dann Rücksprung auf ≤ 15 m an den Startpunkt in ≤ 6 s =
    ein Blink, 2 in 120 s -> Ban. Entschuldigt nur lesend: offenes Server-`movement`-Fenster oder ein
    kürzlich angekündigter Client-Movement-Witness (`clientMovementWitnessRecent`, verbraucht nichts,
    damit die Teleport-Lane ihren Single-Use-Witness behält). Tote Peds und Positionen am Ursprung
    setzen die Baseline zurück.
  - **`AntiWeaponSpoof`** (Server, am Held-Weapon-Observer): 12+ Menüs hooken alle Waffen-Getter auf
    `WEAPON_UNARMED`. Die Gegenrichtung des Held-Weapon-Abgleichs: Client meldet leere Hände, OneSync
    zeigt dieselben 6 s lang eine Waffe -> Ban, auch wenn die Waffe attribuiert ist. Fallschirm und
    `WEAPON_OBJECT` zählen nicht. Läuft nach dem `AntiWeaponSpawner`-Urteil, nie doppelt.
  - **`AntiAttachToPlayer`** (Server, Scan alle 500 ms über die Creator-Records, nicht die Welt):
    Entity, das Spieler A in den letzten 60 s (`attachFreshMs`, Lebensdauer der Creator-Records; bis 2026-10-08
    15 s, dann blieb ein verzögertes Anhängen unsichtbar) erzeugt hat, noch A gehört und an den Ped von Spieler B
    hängt (Cage, Objekt auf dem Kopf, Auto auf dem Spieler). Das Owner-Kriterium trennt es vom
    Aufheben: wer etwas an sich attached, muss es besitzen. Fahrzeug -> sofort löschen + Ban;
    Props/Peds -> Ban beim zweiten in 30 s, dann alle gelöscht. **Ausnahme vom Owner-Kriterium:**
    Ein Fahrzeug, das an einen fremden Spieler-Ped gehängt wird, migriert sofort zu diesem Spieler
    (hexmenu „Attach Vehicle“, BMX usw.). Bis `attachMigratedVehicleMs` (2 s) nach der Erzeugung zählt
    deshalb auch „gehört dem Opfer“. Ein Bike-Carry-Script des anderen Spielers braucht erst Control
    und hängt später an.
  - **`AntiReplicatedInvisible`** (Server, 1-s-Judge): `IsEntityVisible` ist repliziert. Unsichtbar und
    zu Fuß in Bewegung (> 1,5 m/s) oder unsichtbar an einem anderen Spieler -> 5 s -> Ban. Stehen
    (Charakter-Creator, Cutscene) zählt nicht. Staff-Noclip/txAdmin gehört in eine Bypass-Gruppe.
  - **`AntiReplicatedFastRun`** (Server, `sampleMovement`): horizontale Rate ≥ 11,5 m/s zu Fuß
    (über 7,1 × 1,49 der Sprint-Multiplikator-Obergrenze, unter der 15-m/s-SpeedHack-Decke), 4 Samples
    in Folge -> Ban. Nie beim Fallen, Ragdoll, Attach oder wenn ein fahrendes Fahrzeug ≤ 20 m daneben
    ist (auf dem Autodach stehen). Ein Sprint-Multiplikator allein (≤ 10,6 m/s) ist von Drogen-Scripts
    nicht zu unterscheiden und bleibt bewusst unbeurteilt.
  - **Injection-Lücken (unter `AntiCodeInjection`/`AntiMonitorInjection`, kein neuer Schalter):**
    `shared.lua`s `observe()` prüft für die Witness-Natives (Teleport, `SetPlayerModel`, Heals) den
    Aufrufer nach dem Throttle; injizierter Code meldet sich über `ReportInstalledInjection`, und
    `ObserveInstalledAction` verwirft die Beobachtung (vorher prägte ein injiziertes `SetEntityCoords`
    einen Movement-Witness, der den eigenen Teleport entschuldigte). Blockiert `guardedClientHandler`
    einen lokalen Trigger eines Net-Events, meldet `ReportInstalledForeignTrigger` ihn, wenn der
    Absender `monitor` ist (außer `chat:`/`freecam:`, die txAdmin selbst auslöst) oder eine Resource,
    die gar nicht läuft. **Bekannte Grenze (gilt für alle Provenienz-Checks seit Runde 1):** ein
    Tail-Call `return Native(...)` löscht den Frame der Resource; steht im ganzen Stack sonst kein
    Resource-Frame (Handler/Thread, der nur daraus besteht), wirkt legitimer Code wie injizierter.
    0 Treffer in 333 ESX/QBCore/txAdmin-Dateien, deshalb nicht aufgeweicht (ein „Tail-Call = unbekannt“
    wäre für jedes gegen Wails geschriebene Menü eine triviale Umgehung).
- **Macho-Menü-Lanes, Runde 5 (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert; nie auf
  einem FXServer gelaufen).**
  - **`AntiEventBlock`** (Client, im `legacyMain`-Worker, neuer Schalter, aus): Menüs schalten
    `gameEventTriggered` per `MachoBlockEvent` ab. Wails schickt sich alle 10–20 s über die gepinnte
    Raw-Bridge (`Trusted.SignalEventCanary`) ein lokales `gameEventTriggered` mit frischem Namen und
    privatem Nonce; der eigene Handler quittiert es vor `handleLegacyGameEvent`. Nicht angekommen nach
    einem Zyklus = Miss, 3 in Folge (`confirm`, 90 s) -> Report, jeder Treffer löscht die Serie.
    **Grenze:** erkennt nur einen Block auf Dispatcher-Ebene; filtert Macho engine-seitig vor der
    Lua-Zustellung, sieht der Canary nichts (Livetest). Einen Block nur von
    `CEventNetworkEntityDamage` probt er bewusst nicht: ein gefälschtes Damage-Event würde Tod- und
    Killfeed-Scripts anderer Resources auslösen.
  - **`AntiReplicatedFastRun`, Unterband:** 9,5–11,5 m/s zählt nur, wenn in den letzten 15 min keine
    instrumentierte Resource `SetRunSprintMultiplierForPlayer`/`SetSwimMultiplierForPlayer`/
    `SetPedMoveRateOverride` über 1,0 gesetzt hat (`clientSprintWitnessRecent`, nur gelesen, nie ein
    Grant). `shared.lua` beobachtet die drei als `stamina`, nur über dem Default und höchstens alle
    5 s pro Native (MoveRate läuft jeden Frame); injizierte Aufrufe werden gemeldet und verworfen.
    **Bekanntes Risiko:** escrowte Drogen-/Job-Scripts setzen den Multiplikator ohne Witness.
  - **`AntiRemoteSpawn` und Züge:** ein Zug fern vom Ersteller neben einem Spieler wird gecancelt und
    geloggt, nie gestriket. Metro-Scripts mit fernem Host können dadurch an einer Station einen Zug
    verlieren.
  - **Kick from Vehicle, Methode 1 (nur DevMode, kein Schalter, kein Urteil):** `logRemoteJack` loggt
    im 250-ms-Takt ein Enter-Vehicle-Task (`GetPedSpecificTaskType` 160–167 oder
    `SCRIPT_TASK_ENTER_VEHICLE`) ohne Fahrzeug im Umkreis von 15 m und einen Fahrer, der binnen 2 s
    danach seinen Sitz verliert. Ob die 100-ms-Task überhaupt repliziert und welche Werte sie trägt,
    zeigt erst der Livetest; danach eine Entscheidung über ein Urteil.
  - **Bewusst nicht gebaut (nicht generisch erkennbar):** Item-/Geld-/Playtime-Events escrowter
    Resources (Köder-Netzevents würden fremde lokale Events netzfähig machen), Code-Dump per
    `LoadResourceFile` (Gegenmittel: Auto-Clientloader), Voice-Abhören, No-Recoil, Stamina.
    MachoResourceStop gegen andere Resources deckt `AntiResourceStop` bereits ab (Katalog = alle
    serverseitig gestarteten Resources).
- **On-Inject-Erkennung, Runde 6 (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, zwei
  neue Schalter, aus; nie auf einem FXServer gelaufen).** Ein DLL-Attach des Executors ist aus Lua
  nicht sichtbar, ebenso Macho's eigene isolierte Runtime (DUI, Keybinds, `MachoWebRequest`).
  FiveMs Lua-Scheduler hält seine Threads seit dem 5.4-Runtime in C++ (`citizen:/scripting/lua/
  scheduler.lua` setzt nur `CreateThread = Citizen.CreateThread`), eine Thread-Liste zum Durchsuchen
  gibt es also nicht. Sichtbar ist injizierter Code nur, wenn er einen Thread über die Globals startet
  oder eine bewachte Native aufruft.
  - **`AntiExecutorApi`:** Die Menüs rufen `MachoHookNative` usw. in injiziertem Code auf, der Executor
  reicht seine API also in die Ziel-Runtime. Gesucht wird per `rawget` nach 20 exakten Macho-Namen:
  in Wails' eigener Runtime (`legacyMain`, alle 5 s), in den Globals jeder instrumentierten Resource
  (`shared.lua`-Heartbeat, alle 5 s) und im `_ENV` von injiziertem Code, der einen Thread startet
  (`MachoInjectResource2` übergibt eine eigene Umgebung). Nur `Macho`-Namen, keine generischen: kein
  legitimes Script definiert sie. Legt Macho seine API anders ab, sieht der Scan nichts (Livetest).
  - **`AntiThreadInjection`:** `shared.lua` wrappt `CreateThread`, `Citizen.CreateThread`,
  `SetTimeout` und `Citizen.SetTimeout` (nie `CreateThreadNow`, darüber dispatcht der Scheduler jedes
  Event). Ein Aufruf ohne Frame aus den Dateien der Resource wird gemeldet (5-s-Drossel pro Art), der
  Thread startet trotzdem; direkte Aufrufer aus `citizen:/` sind ausgenommen. Die Scheduler-Watch-Tier
  vergleicht gegen diese Wrapper. `MachoInjectThread` legt seinen Thread vermutlich nativ an und läuft
  dann an diesem Wrapper vorbei.
  - **Injizierte Threads bei der Arbeit (unter `AntiCodeInjection`):** Die Injection-Guard-Liste
  umfasst zusätzlich `NetworkRequestControlOfEntity`, `AttachEntityToEntity(Physically)`,
  `ClearPedTasksImmediately`, `SetEntityVelocity`, `ApplyForceToEntity`, `SetVehicleForwardSpeed`,
  `TaskEnterVehicle`, `DeleteEntity`, `NetworkSetInSpectatorMode`, `SetPedToRagdoll`,
  `SetEntityInvincible`, `SetPlayerInvincible`, `SetEntityProofs`, `SetEntityVisible` und
  `GiveWeaponComponentToPed`, auch per `Citizen.InvokeNative`-Hash. Der Stack-Walk endet beim ersten
  Resource-Frame, bei legitimem Code nach wenigen Ebenen.
  - **Gemeinsame Grenze:** Ein Tail-Call `return Native(...)` ohne weiteren Resource-Frame sieht aus wie
  injiziert. Kein legitimer `return CreateThread(...)` in 58 Thread-Starts der ESX-/QBCore-Quellen.
  Gefälschte Chunk-Namen prüft seit 2026-09-27 die Herkunftsprüfung gegen die Datei.
- **Anti-Execution-Ergänzungen (Stand 2026-10-23, von Claude; Owner-Auftrag nach Regel Nr. 2 mit Doppelbestätigung; nur
  Beobachtung, nichts bannt; nie auf einem FXServer oder Luraph-Build gelaufen, in dieser Session auch kein Test, weil
  der Owner die Node-Installation abgelehnt hat).** Aus der Analyse vom selben Tag, vier der fünf Lücken:
  * **Schalter.** `Trusted.ENFORCE_DYNAMIC_GUARDS` und `Trusted.ENFORCE_JS_GUARDS` (client.lua, hinter dem Export
    `ReportInstalledForeignTrigger`) stehen auf `false`. Die neuen Exports `ReportInstalledDynamicGuard` und
    `ReportInstalledJsGuard` prüfen Namen gegen feste Mengen und schreiben dann nur `dynamic guard (observed only): …`
    ins Dev-Log (ohne das Report-Budget zu verbrauchen). Umlegen = Konstante auf `true`; die Meldung läuft dann mit
    Marker-6-Prüfung und Budget 8/10 s als `AntiCodeInjection` bzw. `AntiExecutorApi`/`AntiThreadInjection` durch den
    normalen Pfad. Die Prüfungen in `shared.lua` laufen in `pcall`, ein Fehler dort kann `load` nie brechen. Kein
    Panel-Schlüssel, kein Vier-Stellen-Vertrag; die bestehenden Exports und ihre Test-Pins sind unverändert.
  * **`load`/`loadstring` und `LoadResourceFile`** (shared.lua, Block direkt vor dem Slot-Wächter, damit dessen Baseline
    diese Wrapper sind): Aufrufer mit Herkunftsfund (Runtime-Aufrufer erlaubt, `forged-callsite` ignoriert) und ein
    Chunk-Name, der eine nicht deklarierte Datei der eigenen Resource beansprucht (`forged-file`, über
    `clientChunkClassifier` = `provenance.classify`). `LoadResourceFile` wird höchstens viermal pro Sekunde beurteilt.
    Offenes Fehlalarmrisiko: Skripte, die eigene Dateien mit `LoadResourceFile` plus selbst gebautem Chunk-Namen laden.
  * **Neun weitere Natives** (`FreezeEntityPosition`, `SetEntityCollision`, `SetPlayerControl`, `SetVehicleDoorsLocked`,
    `SetVehicleDoorsLockedForAllPlayers`, `SetNetworkIdCanMigrate`, `NetworkSetEntityInvisibleToNetwork`,
    `SetPlayerWeaponDamageModifier`, `SetPlayerMeleeWeaponDamageModifier`) in einer eigenen Schleife, **nicht** in
    `injectionGuardNatives`: `test-legacy-detection-coverage.mjs` gleicht diese Liste mit client.lua ab, und der
    Hash-Pfad bleibt aus, weil keiner der Hashes geprüft ist. Jede Native wird höchstens alle 250 ms beurteilt (Skripte
    rufen sie in Schleifen): ein Aufruf innerhalb von 250 ms nach einem ehrlichen Aufruf derselben Native bleibt
    unbeurteilt. `monitor` ist ausgenommen, txAdmins Noclip ruft `SetEntityCollision` und `FreezeEntityPosition`
    legitim.
  * **`exports.Wails` gehört nur `shared.lua`.** `exports.Wails` wird ein Raw-Key auf einem Proxy, den Aufrufer außerhalb
    der Datei durchlaufen (Herkunftsprüfung, Name `WailsExports`); `shared.lua` selbst wechselt auf einen Zwilling der
    `exports`-Tabelle ohne den Key. Alle anderen Exports behalten den unveränderten Cfx-Weg, es entstehen dort keine
    Kosten. Wird nur installiert, wenn die Metatable von `exports` genau der erwarteten Form entspricht, sonst nichts.
    Grenze: Exports anderer Resources bleiben unbeobachtet (ein Hook auf jeden Export wäre ein Hotpath). Offen: ob
    `debug.getinfo(2)` in der virtualisierten `__index` den Aufrufer trifft; im ungünstigen Fall meldet der Guard nichts
    oder zählt Luraphs Frames mit, wie die übrigen Wächter (TODO.md).
  * **JavaScript** (shared.js, nur Client): Executor-Namen auf `globalThis` alle 5 s im vorhandenen Sekunden-Intervall
    und `setTick`/`setInterval` mit Stack-Prüfung des ersten Frames außerhalb der Datei (Resource-Skripte heißen
    `@resource/…`, Webpack- und Runtime-Frames zählen als ehrlich), höchstens zehn Stack-Aufnahmen pro Sekunde.
    `setTimeout` wird nicht gewrappt. Das V8-Stack-Format in FiveM ist nicht live geprüft. Vor dem Scharfstellen offen:
    Stack-Aufnahme und Scan laufen unabhängig von den Panel-Schaltern (kein Gate wie in Lua), und die Heuristik hält
    eine Resource mit `Error.prepareStackTrace` (Source-Maps) für injiziert.
    **Schreibgeschützte Timer (2026-10-27, Kundenticket, nie auf einem FXServer gelaufen):** In manchen Client-Runtimes
    (gesehen bei `0r-hud-v3` und `screencapture` mit `citizen:scripting:v8-v12.4`) ist `setTick` schreibgeschützt.
    `shared.js` ist strikt, die Zuweisung warf und meldete „Error loading script“; alle Hooks davor waren da schon
    installiert, es fehlte nur der Timer-Wächter. Jetzt steht die Zuweisung in `try/catch`, ein schreibgeschützter
    Timer bleibt ungewrappt. Test: Read-only-`setTick`-Vektor in `test-shared-installer.mjs`.
  * **Nicht gebaut: Aufrufe der Deny-Stubs in Wails' eigener Runtime.** `blockerHasUpvalues` (client.lua) erlaubt dem
    Stub höchstens `_ENV` als Upvalue; jede Meldung bräuchte Globals, und wie Luraph (Static Environment) das in
    Upvalues übersetzt, ist ohne Luraph-Build nicht prüfbar. Schlägt der Check fehl, löst `wails:bootstrapCompromised`
    bei **jedem** Join aus. Erst mit einem Luraph-Build auf der Testbox anfassen.
  * Es gibt keine neuen Tests. Von Hand geprüft wurden die Pins, die diese Stellen berühren: die Listengleichheit in
    `test-legacy-detection-coverage.mjs`, die Extraktionsfenster in `test-alternate-native-guard.mjs` und
    `test-slot-watch.mjs` (die neuen Blöcke liegen außerhalb) und die Fake-`exports` der Harnesses in
    `test-shared-installer.mjs` (einfache Tabellen ohne Cfx-Metatable oder mit Raw-Key `Wails`: der Guard installiert
    sich dort nicht).
- **Anti-Tamper-Review (Stand 2026-10-23, von Claude; Owner-Auftrag nach Regel Nr. 2 mit Doppelbestätigung, nur
  Selbstschutz; nie auf einem FXServer oder Luraph-Build gelaufen, kein Test ausgeführt, weil der Owner die
  Node-Installation abgelehnt hat).** Acht Durchgänge über `client.lua`, `server.lua`, `ingress.js`, `shared.lua`/
  `shared.js` und `ui.js`. Umgesetzt ist, was entweder nichts an einer Entscheidung ändert oder nur beobachtet; jede
  Verschärfung steht hinter einer Quelltext-Konstante auf `false`.
  * **Aktiv, ändert keine Entscheidung gegen einen ehrlichen Spieler.** (1) `lazy-native-loader-provenance` und
    `event-registration-provenance` tragen einen Zusatz `:<Buchstaben>` (Quelle, Eindeutigkeit, Exaktheit, Anzahl 7,
    Identität der gefangenen Primitive, `LoadNative`, Tabellen bzw. Add/Register/Remove/Metatable-Brücke; Großbuchstabe
    = ok, Kleinbuchstabe = Teilprüfung fehlgeschlagen). Der Server trennt ihn im Handler `wails:bootstrapCompromised` ab,
    und zwar nur für genau diese zwei Namen (andere Signale wie `primitive-provenance:pcall` bleiben im Kick-Text
    unverändert): der Kick-Text bleibt der Basisname, die Buchstaben stehen nur im Dev-Log (`rejecting client
    bootstrap … [SUECILT]`). Zweck: ein Fehlverhalten auf einem Kundenclient, das heute jeden Join an dieser Stelle
    beendet, ohne zu sagen welche Teilprüfung. (2) `Trusted.measureRuntime` schreibt eine weitere Messzeile
    (`runtime: type metatables … pcall-transparent=…`), nur Beschreibung. (3) `reportServerTamper`: scheitert der
    Panel-Report dreimal, merkt sich die Resource eine kurze Klasse (`rename`, `debug-tool`, `artifact`, `manifest`,
    `metatable`, `other`, nie den Grund) im Resource-KVP `wails:tamper:pending`; sobald der Ingress verbunden ist, erscheint
    **eine** Support-Notiz `Protection finding` **ohne** die Klasse (Tamper-Arten erreichen das Panel nie roh, siehe
    `supportGateText`), die Klasse steht nur im Dev-Log, danach wird der Schlüssel gelöscht. Die Lizenz wird dadurch nicht
    verändert. (4) `WailsSessionSecurityPrivate.observeTamperSurface` (alle 30 s aus dem
    periodischen Tamper-Thread): Manifest-Abweichungen (`shared_script`, `ui_page`, nicht ausgelieferte `file`-
    Einträge), Zählung der Handler auf vier internen Exports (mehr als einer = Überlagerung), Drift verwalteter
    FXServer-Convars (zwei aufeinanderfolgende Lesungen, dann **eine** Support-Notiz `Server setting changed`), und die
    Beobachtungscodes von `ingress.js`.
  * **Nur Dev-Log (`[observe] …`, höchstens eine Zeile pro Schlüssel und 5 Minuten, nie ein Ban, nie ein Kick).**
    Vier Kicks nach `ready` innerhalb von 30 Minuten pro Lizenz; Bootstrap- und Readiness-Timeout (zählen heute nicht als
    Zulassungsfehler); ein bewiesener Tamper-Fund im Heartbeat, hinter dem ein anderer Kick binnen 15 s lag
    („maskiert“); Heartbeats im Vor-Zulassungs-Takt (unter 2,5 s) lange nach der Zulassung; `live_state`-Zähler, die dem
    Server um mehr als 12 voraus bleiben (Gegenrichtung zu `noteLiveStateCounterLead`); ein Tamper-Ban, der wegen
    `EnableBans == false` ein Kick wurde. `ingress.js`: **I1** die dem Panel gemeldeten Integritäts-Digests weichen von
    den Dateien auf der Platte ab (Vergleich über einen eigenen Lesevorgang, zweiter Blick nach 2 s), **I2** eine beim Boot
    verifizierte Datei hat sich danach geändert (alle fünf Minuten im Interlock-Sweep, derselbe zweite Blick), **I3** Wanduhr
    und `process.hrtime()` driften um mehr als 15 s auseinander. `Date.now()` bleibt die Uhr des Interlocks
    (`test-interlock.mjs` fährt dessen Fake-Uhr). Export `wailsTamperObservations` (kommaseparierte Codes, nur gleiche
    Resource). Keine der Beobachtungen reicht ans Panel.
  * **Ruhende Schalter (`WailsSessionSecurityPrivate.ENFORCE_*` in `server.lua`, dazu `Trusted.ENFORCE_FRESH_TAMPER_COUNT`
    in `client.lua`; Quelltext-Konstanten, kein Panel-Schlüssel, kein Vier-Stellen-Vertrag; umlegen heißt Code ändern, Pin
    ergänzen, Resource ausrollen).** `Trusted.ENFORCE_FRESH_TAMPER_COUNT` liest `tamperCount` im Heartbeat erst nach dem
    Config-Fingerprint und den vier Pulse-Reader-Prüfungen neu. Heute kann ein dort gelatchter Fund (`wails-private-state-
    leak`) hinter einem Zähler von 0 reisen, der Server lehnt das Paket als formfalsch ab
    (`(tamperCount == 0 and tamperFinding ~= '-')`) und der Fall endet als Kick statt als Ban. Umgelegt wird aus Kick
    ein Ban: erst nach einer Testbox, die zeigt, dass diese Prüfungen bei ehrlichen Clients nie auslösen.
    `ENFORCE_EARLY_TAMPER` wertet einen bewiesenen Fund im Heartbeat **vor** den ~14 Kick-Toren aus (heute entscheidet
    das erste greifende Tor, ein Cheater mit Fund und zweiter Auffälligkeit wird nur gekickt);
    `ENFORCE_TAMPER_BAN_WITHOUT_BANS` lässt einen `AntiCheatTamper` auch bei `EnableBans == false` bannen;
    `ENFORCE_POST_READY_COOLDOWN` und `ENFORCE_JOIN_TIMEOUT_FAILURES` schalten die beiden Zähler oben auf die
    bestehende Zulassungs-Abkühlung (`recordAdmissionFailure`, 10 Minuten, nie ein Ban);
    `ENFORCE_SOFT_ENVIRONMENT_TAMPER` behandelt Umgebungsbefunde (`resource renamed`, Debug-Tool, `data.json`) als
    `lockProtectionGate` mit Support-Notiz **ohne** `wailsBlacklist` (Gegenstück: heute sperrt ein Debug-Tool-Fund
    ausnahmslos die Lizenz; ein Fehlalarm kostet dort einen Kunden die Lizenz). Jede Umlegung braucht vorher Testbox-
    Zeilen aus dem Dev-Log.
  * **Bewusst nicht gebaut.** Eine Protokolländerung am Heartbeat, die den Client stärker an den Server bindet (Dreier-/
    Vierervertrag, Flotteneingriff, Regel Nr. 4); Änderungen an den Gameplay-/Legacy-Fences, am Bootstrap-Selbstcheck
    und an der Ban-Pipeline; Jitter für die Watchdog-Takte (Falle Nr. 5 und `test-watchdog-cadence.mjs`); ein
    generischer Kick-Text (der Basisname hilft dem Support); die Toleranz von Einzel-Sample-Bans für `debug-hook` und die
    `_ENV`-Befunde und die Cfx-Pins (erst Messdaten); die Drift der Debug-Tool-Liste; der Ersatz der Wanduhr im Interlock
    durch eine monotone Uhr (nur Beobachtung I3); das Entfernen des zweiten Honeypot-Blocks in `client.lua`
    (nachweislich toter Code: `RegisterNetEvent` steht nicht in `PROTECTED_DYNAMIC_FUNCTION_NAMES`, `protectedDynamic
    Functions` wird nur für diese Liste gefüllt).
  * **Von Hand geprüfte Pins:** die zwei geänderten Regexe in `test-wails-security.mjs` (Suffixe der Bootstrap-Signale),
    Heartbeat-Reihenfolge (`if tamperCount > 0 then` bleibt vor `handleHeartbeatDetectionReportWitness` und dem
    Readiness-Block), die Watchdog-Kick-Fenster (`emitSupportNotice(…)` unverändert vor `DropPlayer`), die Extraktion von
    `recordAdmissionFailure … disconnectClientSession` (`test-admission-loop.mjs`: neue Aufrufe sind `pcall`s auf Felder,
    die dort fehlen), die Extraktion von `reportServerTamper` bis `local reported = false` (`test-debug-tool-scan.mjs`),
    `test-interlock.mjs` (erstes 10-s-Intervall bleibt der Tick, der Ein-Zeilen-Pin der Integritätsfreigabe bleibt, zweiter
    Blick über Timeouts mit `delay == 2000`) und `test-tamper-enforcement.mjs`.
- **Export-Besitz: `AntiResourceHijack` und der Export-Teil von `AntiResourceStop` (Stand 2026-10-08, von
  Claude; nach Regel Nr. 2 autorisiert, Schalter aus und in der Beta-Liste; nie auf einem FXServer oder
  Client gelaufen, Checkliste in TODO.md).** Ein Cfx-Export ist ein lokales Event `__cfx_export_<res>_<name>`,
  dessen Handler jeder die eigene Funktion an den übergebenen Callback reicht. Ein zweiter Handler auf
  einem Wails-Export (oder auf dem `WailsIsAlive` einer Resource) lässt anderen Code an Wails' Stelle
  antworten — ein Hijack, ohne dass ein versiegelter Global berührt wird. `Trusted.ProbeExportHandlers`
  (`client.lua`, gepinnter `TriggerEventInternal`, nur der Namensraum `__cfx_export_`, Nutzlast ist ein
  Zähler) fragt ein Export-Event und zählt die Antworten. Zwei Urteile im `resourceLiveness`-Worker,
  beide über `confirm()` (zwei Treffer, kein eigener Ban-Pfad):
  * **Eigene Exports:** `Trusted.registerInstalledActionExport` zählt jede Registrierung in
    `Trusted.ExportRegistrations`; jeder Scan (8,5–11,5 s) fragt jeden dieser Exports, mehr Antworten als
    Registrierungen oder keine ist ein Fund (`export-owner:<name>`, Fenster 45 s).
  * **`WailsIsAlive` pro Resource:** ein Sechstel der instrumentierten Resources pro Scan
    (`resourceRotation`, Fenster 150 s). Mehr Antworten als das Manifest Kopien des Shared-Scripts deklariert
    (`shared.lua` und `shared.js` je eine, `client_script` und `shared_script` zählen) ist `hijack`; ein
    nicht lesbares Manifest verurteilt nie. Antwortet eine Resource nicht mehr, die vorher geantwortet
    hat (`ExportOwnership.seen`, gelöscht bei Start, Stopp und Katalogwechsel), und `GetResourceState` sagt
    noch `started`, ist das `vanished` und ein Treffer für `AntiResourceStop` (Server-`resource`-Grant nimmt
    aus). Das ist unabhängig von `GetResourceState` und vom Export-Cache, den der bestehende Heartbeat-Pfad
    nutzt.
  Grenzen, offen gesagt: Event-Handler leben pro Lua-VM, ein Cheat kann Wails' Handler nicht aus seiner VM
  entfernen — er kann nur welche hinzufügen, und das sieht die Zählung. Wer in Wails' eigene VM oder die VM
  einer instrumentierten Resource injiziert, ist ein Injection-Fall (Herkunftsprüfung, Slot-Wächter), keiner
  dieser Lane. Ein Hook unterhalb von Lua (`MachoHookNative`) auf `TriggerEventInternal` o. Ä. bleibt
  unsichtbar. **Bewusst nicht gebaut:** (1) ein Pulse pro `CreateThread` mit `Wait`-Zeit an den Server —
  jeder Wait jedes Threads jeder Resource wäre ein Hook mit Kosten auf dem Hauptthread, und der
  Resource-Puls (eigener Thread in jeder instrumentierten Resource) deckt den Tod der Resource ab, nicht den
  eines einzelnen fremden Threads; (2) eine servergetriebene Resource-Liveness-Challenge — der Client kennt
  den Katalog und die Antwort, die der Server verlangen könnte, bereits, ein Beweis aus der Resource-VM ist
  gegenüber einem Angreifer mit Prozesskontrolle nicht möglich; (3) eine Server-Variante der Zählung:
  ein kompromittierter Server-Resource ist keinem Spieler zuzuordnen, ein Fund könnte nur das Gate für alle
  schließen. Test: `scripts/test-export-hijack.mjs` (echte Lua-VM mit nachgebautem Event-Dispatcher, 14
  Mutationen). **Messen vor dem Einschalten:** die Zählung ist Event-Dispatch an alle VMs; resmon mit
  Schalter an auf einem Server mit 200+ Resources. **Kosten aus einer Luraph-Aufnahme (2026-10-25, Testserver mit ~8 Resources):**
  ein Scan kostete 2,5–3,7 ms in einem Frame, davon ~0,08 ms je Wails-Export-Probe im eigenen Handler (rund 20 Probes) und
  ~1,6 ms, die die Aufnahme keinem Scope zuordnet; ob der Rest mit der Zahl der Resources wächst (Dispatch an jede Runtime), ist
  ungemessen. Seit dem 25.10. abends laufen die Export-Probes in Fünfergruppen und der Resource-Scan in Gruppen zu 25, je durch ein
  `resumeOnly`-Crossing getrennt (Regel 2, siehe „Hänger-Diagnose und zwei weitere Teilungen“).
- **Herkunftsprüfung über den ganzen Stack (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert;
  läuft unter `AntiCodeInjection`/`AntiThreadInjection`, beide aus; nie auf einem FXServer gelaufen).**
  `provenance.check` in `shared.lua` (Client) ersetzt für die Wächter den Erste-Treffer-Walk von
  `managedCallerInfo`. Der Walk nimmt für Event-Intents seit 2026-10-10 dieselben Dateien an wie die Natives
  (siehe unten); Event-Intents hängen weiter an Datei und Zeile.
  - **Jeder Lua-Frame muss erklärbar sein:** eigene, im Manifest deklarierte Datei (`client_script`,
    `shared_script`, `file`, Globs), Dateien einer deklariert eingebundenen Resource (`@ox_lib/init.lua`
    öffnet `@ox_lib/`), Clientloader-Chunks, der deklarierte Clientloader-Stub, `citizen:/` und
    `shared.lua` selbst (Quelle beim Laden per `debug.getinfo` ermittelt, nicht als Name angenommen). Ein
    fremder Frame irgendwo im Stack ist `injected`; das fängt auch injizierten Code, der eine Native über
    einen Helfer der Resource ruft. Der direkte Aufrufer muss eine Resource-Datei sein (Thread-Starts
    dürfen auch aus `citizen:/` kommen). Ist das Manifest nicht lesbar, wird die Deklaration nicht
    beurteilt.
  - **Importierte Bibliotheken zählen zum Konsumenten (Stand 2026-10-10, Owner-Entscheidung „Intents
    folgen den Natives“).** Dateien einer deklarierten externen Resource (`@gg_lib/init.lua` öffnet
    `@gg_lib/`) gelten als Aufrufer für Bridge-Intents, wenn die Datei lesbar ist, die Frame-Kopfzeile
    passt und die Aufrufzeile den Native (oder einen Alias) nennt. Ein Chunk-Name allein genügt nicht.
    Die serverseitige Callsite-Prüfung gegen das Installer-Inventar bleibt unverändert. Ein Event aus
    Bibliothekscode wird deshalb verworfen, aber nicht mehr gebannt, bis das Inventar importierte Dateien
    und dynamische Callback-Namen (`__gg_cb_<Ressource>:…`) auflöst. Gleiche Regel für JS (`shared.js`,
    2026-10-10): eine Datei einer deklarierten externen Ressource zählt, wenn sie lesbar ist und die zitierte
    Zeile den Sender nennt (`emitNet`, `TriggerServerEvent`, `TriggerLatentServerEvent`; für den lokalen
    Netz-Event-Pfad `emit`/`TriggerEvent`). JS-Frames haben keinen Header, gegen den man prüfen könnte; das
    ist eine reine Zeilenprüfung.
    **Callbacks über die Bibliothek (`__gg_cb_<Ressource>:…`) bleiben serverseitig verworfen (Entscheidung
    2026-10-10, vom Owner delegiert, von Claude getroffen).** Eine Freigabe für den Namensraum der Ressource
    würde alle ihre Callbacks über die Bibliothek erreichbar machen, auch die sensiblen: FiveM stellt
    Server-Events nur an registrierte Handler zu, eine Registry der Handler-Namen verengt also nichts, und
    die Sperre für kritische Wörter griffe auf diesem Pfad nicht, ohne Injection-Report. Ein Callback, den
    ein Server braucht, wird stattdessen pro Name über `IgnoredEvents` freigegeben (bestehende Muster-Liste
    im Panel, eine ausdrückliche Entscheidung des Lizenzinhabers). Für diesen Namen entfällt dann die
    Callsite-/Intent-Prüfung auf Client und Server (Lua: Client sendet am Bridge-Pfad vorbei, Server nimmt
    die Klartext-Route an; JS: der Dispatcher überspringt `ConsumeInstalledServerEvent`), nur per
    Code-Lesung belegt, nicht live. Wird das zum Regelfall, ist der saubere Weg eine lizenzbezogene
    Callback-Liste (neuer Settings-Schlüssel, Vier-Stellen-Vertrag, Regel Nr. 2 und 4).
  - **Ein Frame muss zu seiner Datei passen** (`LoadResourceFile`, beim Laden gecaptured): Pfad nicht
    deklariert → `forged-file`; Zeile oder `linedefined` hinter dem Dateiende → `forged-line`; auf
    `linedefined` steht kein `function` → `forged-function`; die Zeile des direkten Aufrufers nennt weder
    die Native noch `InvokeNative` noch einen Alias, den die Datei ihr zuweist (`local spawn =
    CreateVehicle`, `Citizen.CreateThread`) → `forged-callsite`. Nicht beurteilt wird die Aufrufstelle,
    wenn der Wrapper per Tail-Call erreicht wurde oder die Datei die Native nirgends nennt (obfuskiert
    oder dynamisch gebaut); eine nicht lesbare Datei bleibt ganz unbeurteilt. Urteile werden pro
    Frame/Aufrufstelle gecacht.
  - **Owner-Entscheidung:** auch `forged-callsite` bannt, trotz Hinweis auf Aliase in Tabellen, Wrapper
    und obfuskierten Code, der den Namen noch irgendwo enthält.
  - **Roher Hash-Aufruf (`Citizen.InvokeNative(<Hash>)`): 63 Natives (Stand 2026-10-21, Owner-Auftrag nach
    Regel Nr. 2; nie auf einem Client gelaufen).** Vorher 35 (Spawn/Kill/Übernahme), seit dem Datum zusätzlich die
    Bewegungs-, Aussehens-, Gesundheits-, Ausdauer-, Fahrzeug-Leistungs- und Munitions-Natives, die ein Menü am
    ehesten per Hash ruft (`SetEntityCoords`, `SetEntityHealth`, `SetPedIntoVehicle`, `SetPlayerModel`, `ResurrectPed`,
    `ModifyVehicleTopSpeed`, `AddAmmoToPed`, `RemoveAllPedWeapons` u. a., 28 Stück). Die Hashes stammen aus der
    citizenfx/natives-Dokumentation (jeweils der erste Hash der Seite, mit einer Kontrollnative gegengeprüft) und sind
    in `test-injection-hash-guard.mjs` einzeln festgenagelt. Ein falscher Hash meldet nichts statt falsch zu melden.
    Es greift hinter demselben Schalter `AntiCodeInjection` und derselben Herkunftsprüfung wie der Aufruf per Name;
    benannte Aufrufe laufen nie durch `guardedInvokeNative`, weil Cfx' Native-Stubs `Citizen.InvokeNative` beim Laden
    in einen lokalen Wert kopieren, die Laufzeitkosten gewöhnlicher Scripts ändern sich also nicht.
    `SetVehicleEnginePowerMultiplier` hat keine eigene Doku-Seite (Alias von `ModifyVehicleTopSpeed`) und bleibt ohne
    Hash. Noch ohne Hash: Partikel-, Kamera- und UI-Natives sowie die übrigen Setter ohne belegten Hash.
  - **Bewacht** sind die 63 Natives mit Hash plus jede Native, die `shared.lua` hookt, außer denen, die
    Scripts jeden Frame rufen: `SetPedMoveRateOverride` (meldet stattdessen die gedrosselte Beobachtung),
    `SetVehicleEngineTorqueMultiplier`, `SetWeaponDamageModifierThisFrame`, `DrawSprite`,
    Control/Cursor/Keyboard-Update, Scaleform- und Texture-Dict-Requests. `client.lua`s
    `InstalledInjectionNativeNames` und die Guard-Liste sind dieselbe Menge
    (`test-legacy-detection-coverage.mjs` prüft das und dass jede neu gehookte Native bewacht wird).
  - **ox_lib-Module haben keinen echten Dateinamen.** ox_libs eigener Loader (`resource/init.lua`) lädt
    `imports/<m>/` als `@ox_lib/<m>/client.lua`, das `init.lua` der Konsumenten als
    `@ox_lib/imports/<m>/client.lua`, jeweils über `shared.lua .. '\n' .. client.lua`. `provenance`
    bildet genau diesen Text nach (virtueller Pfad `\1<m>/<context>`) und prüft Zeilen/Funktionsköpfe
    dagegen; ein Modul ohne Text bleibt `forged-file`. Vorher meldete das Ersetzen von `rawset` durch
    `imports/table/shared.lua` jeden ox_lib-Client als `forged-file` (Kunden-Fehlban 2026-10-03).
    **Dasselbe gilt für `esx_lib` (ESX' ox_lib-Fork „xLib“, Fehlban 2026-10-23, von Claude; Owner-Freigabe nach
    Regel Nr. 2; nie auf einem FXServer gelaufen).** Gemeldet wurde `Code the provenance check rejects
    (forged-file) triggered local event xLib:cache:weapon inside resource esx_lib` (AntiCodeInjection, permanent).
    Ursache: der Cache-Thread von esx_lib ist kein Manifest-Skript, sondern das Lazy-Modul `imports/cache/client.lua`
    (`resource/cache/client.lua` enthält nur `local _ = xLib.cache`), geladen von `resource/init.lua` als
    `@@esx_lib/cache/client.lua` (ohne `imports/`); die Konsumenten laden über `@esx_lib/imports.lua` als
    `@@esx_lib/imports/<m>/<side>.lua`, beides über `shared .. '\n' .. side`. Die Sonderbehandlung hing
    wörtlich an `'@ox_lib/'`, `cache/client.lua` ist im Manifest nicht deklariert, also `forged-file` bei
    **jedem** `xLib:cache:*`-Event (`ped`, `vehicle`, `seat`, `weapon`) jedes Spielers eines `esx_lib`-Servers mit
    eingeschaltetem AntiCodeInjection (bei neuen Lizenzen seit 2026-10-21 Standard). Heute:
    `provenance.moduleLibraries` (`@ox_lib/`, `@esx_lib/`) steuert beide Zweige (eigene Resource und Konsument),
    die Prüfung gegen den echten Dateitext bleibt. Layout aus esx_core `main` gelesen (`[core]/esx_lib`, 37 Module,
    mit `shared.lua` **und** `client.lua` nur `colors` und `validation`); ältere oder abweichende esx_lib-Versionen
    sind ungeprüft. Eine weitere Bibliothek mit demselben Lazy-Loader-Muster braucht einen Eintrag in dieser Tabelle,
    sonst ist jeder ihrer Frames `forged-file`. Test: `test-shared-installer.mjs` (esx_lib-Cache-Modul im
    TriggerEvent-Pfad, Konsumenten-Komposition, Pin auf die Tabelle).
  - **Escrow-Resources (`.fxap`) werden instrumentiert und über einen Platzhalter-Callsite beurteilt (Stand
    2026-10-05, Owner-Freigabe; nie auf einem FXServer mit Wails gelaufen, Debug-Werte gemessen).**
    **Gemessen** (`test/escrow_probe`, Client und Server identisch): jeder Frame einer escrowten Datei meldet
    `source="=?"`, `short_src="?"`, `currentline=-1`, aber echte `linedefined`/`lastlinedefined`; Fehlerposition
    und Traceback tragen keine Datei und Zeile; `LoadResourceFile` einer escrowten Datei liefert Ciphertext mit
    `FXAP`-Header, `fxmanifest.lua` und `escrow_ignore`-Dateien Klartext, und diese lesbaren Dateien behalten
    ihren normalen Chunk-Namen samt Zeile (Issue citizenfx/fivem#1309 beschreibt dasselbe). Ein erster Entwurf
    nahm normale `@res/datei.lua`-Namen an und hätte jeden Escrow-Frame als `injected` gemeldet; die
    Test-Fixture hatte diese Annahme geteilt. **Heute:** der Installer schreibt in den Block zusätzlich
    `wails_shared_escrow '1'` (`ESCROW_MARKER_KEY`, von `removeManagedManifestEntries` mit entfernt).
    `shared.lua` liest den Marker einmal (`isEscrowResource`); nur in einer so markierten Resource klassifiziert
    `classifyUncached` ein `"=?"`-Frame als `opaque` (Resource-Name, kein Pfad, kein Frame-Urteil, kein
    Callsite-Urteil), in jeder anderen bleibt `"=?"` `foreign`, also `injected`. `provenance.check` nimmt
    `opaque` als erklärten Frame und als direkten Aufrufer an. `managedCallerInfo` liefert für einen
    `"=?"`-Frame `{file = '?escrow', line = 1, opaque = true}`; `server.lua` ehrt diesen Platzhalter
    (`ESCROW_CALLSITE_FILE`) in `installedEventCallsiteVerified` ausschließlich für eine live installierte
    Resource mit Escrow-Marker (`isEscrowInstalledResource`), `installedEventDestinationVerified` und die
    RPC-Zielprüfung gelten für Handler einer solchen Resource als verifiziert (ihre Handler sind für den
    Scanner Ciphertext); Bucket-/Payload-Policy (`allowInstalledEventPolicy`) bleibt unverändert. **Lesbare
    Dateien einer Escrow-Resource werden wie jede andere beurteilt** (Zeile, Funktionskopf, Callsite);
    `provenance.file` überspringt nur Dateien mit `FXAP`-Header oder NUL-Byte. Der Installer scannt lesbare
    Dateien weiter und überspringt Ciphertext; die Inventur ist trotzdem dynamisch (nie „exact“), und der
    Auto Clientloader lässt Escrow aus (er lädt Dateibytes per `load()`). **Bewusster Tausch:** in einer
    Escrow-Resource ist Code, der sich den Chunk-Namen `"=?"` gibt, von Escrow-Code nicht zu unterscheiden
    (kein Resource-Name, keine Zeile, keine Datei); er kann dort Witnesses erzeugen und Events über die
    Resource senden. Vorher hatte Escrow gar keine Instrumentierung. Die Budgets der Witnesses und die
    Server-Lanes bleiben die zweite Schicht. Injection-Reports für Server-Events aus escrow-markierten
    Ressourcen werden wie bei jeder anderen Ressource gemeldet, ohne Ausnahme (Stand 2026-10-10). Fremder
    Code aus deklarierten Bibliotheken wird dabei über die Attribution zugeordnet (siehe „Importierte
    Bibliotheken zählen zum Konsumenten“); Code aus nicht deklarierten Quellen bannt. **Offen:** (1) ob FiveM eine Escrow-Resource startet, deren
    `fxmanifest.lua` zusätzliche Zeilen hat, und ob Wails' `shared.lua` dort den Marker lesen kann — der Probe
    lief ohne Wails; schlägt es fehl, bricht nach dem Release jedes Escrow-Script der Flotte gleichzeitig;
    (2) der erste Boot schreibt die Escrow-Manifeste neu, also einmaliger FXServer-Neustart pro betroffenem
    Kundenserver; (3) JS/C#-Escrow existiert laut Cfx nicht, `shared.js` wurde nicht angepasst; (4) der
    Panel-Docs-Text („Escrow-protected resources are excluded on their own“, `app/docs/page.tsx`) stimmt dann
    nicht mehr und wird erst mit dem Resource-Release umgeschrieben (Regel Nr. 4: Panel-Text nie vor der
    Resource). Test: `test-shared-installer.mjs` (Client-Vektor mit echten `"=?"`-Frames inkl. markiert/
    unmarkiert, Server-Vektor, Mutationen geprüft); fengari kann `currentline=-1` nicht nachbilden, kein
    Frame liest bei `opaque` die Zeile. `test-escrow-real-lua.mjs` fährt das ausgelieferte `shared.lua` in
    echtem Lua 5.4 (aus dem `bench:client`-Cache, sonst SKIPPED) mit **gestripptem Bytecode** — genau die
    Form escrowter Frames — in einer Coroutine unter dem Scheduler-Chunk-Namen; der Stand `30c747a` fällt
    dort durch. Ein Treiber, der auf dem Hauptthread läuft, taugt nicht: sein eigener Chunk ist ein
    fremder Frame.
  - **`provenance.classify` ist pro Chunk-Name gecacht** (höchstens 512 Namen, darüber wird gerechnet):
    das Ergebnis hängt nur vom Chunk-Namen und von Manifest-Daten ab, die genau einmal beim Laden
    gelesen werden. Wer künftig Klassifizierungs-Eingaben zur Laufzeit ändert, muss den Cache leeren.
  - **Der Stack-Walk und die Eventnamen laufen über Zwischenspeicher (Stand 2026-10-23, zwei Runden, von Claude;
    verlustfrei, nie unter Luraph oder auf einem FXServer gelaufen).** `provenance.check` ruft für einen Frame, dessen
    Quelle und (Zeile, Funktionskopf) schon im Cache stehen, weder `classify` noch `frameVerdict` auf, liest die
    Cache-Zeile direkt in Locals, prüft schlechte Klassen über eine Tabelle, hält den direkten Aufrufer in Locals und
    merkt die Aufrufstellen zweistufig (Pfad, Zeile). Das frühere `accounted`-Flag ist entfallen: der direkte Aufrufer
    ist an der Stelle, an der es gelesen wurde, immer schon eine der fünf akzeptierten Klassen (oder `runtime` bei
    `allowRuntimeCaller`), das Flag konnte nie ein anderes Ergebnis liefern. `eventNameMemo.records` hält pro
    Eventname genau eine Antwort (`false` ungültig, `true` gültig ohne Besonderheit, sonst ein Record mit `exact`,
    `prefix`, `ox`, `xlib`, `export`, `rpc`); `validEventName`, `isCfxLocalExportEvent`, `installedRpcName` und der
    statische Teil von `isIgnoredEvent` lesen nur noch diesen Record (höchstens 2048 Namen, nur Namen bis 160
    Zeichen). Die Framework-Callback-Stack-Prüfung läuft wie vorher nur, wenn der Name zu einem **aktivierten**
    Protokoll passt; die beiden Protokoll-Flags werden bei jedem Aufruf live gelesen, nie gecacht. Stack-Prüfung und
    Wails-Export von `isIgnoredEvent` laufen unverändert bei jedem Aufruf. `managedCallerInfo` merkt sich, welche
    rohen Chunk-Namen Dateien der eigenen Resource sind (`ownSourceFiles`, höchstens 512), die Zeilenprüfung läuft
    weiter bei jedem Aufruf. `observationDetailKey` verlässt Nicht-Tabellen nach einem Typtest, `playerPedTarget` ist
    auf dem Client direkt `clientPed`, `generateRoutingSignature` baut kein Closure pro Aufruf, und der Executor-Scan
    liest mit `rawget` direkt (auf einer Tabelle wirft es nie). Gemessen in fengari als VM-Instruktionen pro Aufruf
    (ein Proxy, kein Luraph-Wert), `f879692` → jetzt: lokales `TriggerEvent` 680 → 409, Net-Event-Handler 266 → 117,
    bewachter Native 352 → 265, `TriggerServerEvent` 525 → 284 (mit aktiver Tokenisierung 592 → 347), `CreateThread`
    350 → 263, je eigener Stack-Frame 62 → 43. `scripts/test-shared-provenance-walk.mjs` hält jede dieser Stellen gegen
    den eingefrorenen alten Code (zufällige Stacks aus allen Frame-Arten inkl. Tail-Call-Wrapper und Cache-Reset
    mitten im Walk, 9000 Namens-Operationen samt 6000-Namen-Flut, 2500 Aufrufer-Stacks, Detail-Werte samt
    Zugriffsreihenfolge, 15 Uhrenverhalten, Executor-Umgebungen mit Metatables; 48 Mutationen), das Splice-Paar in
    `test-shared-installer.mjs` zusätzlich Ergebnis und Stack-/Export-Spur von `isIgnoredEvent` über 14720 Fälle.
    **Nicht gebaut, weil es Erkennung ändert (Owner-Entscheidung nach Regel Nr. 2):** (a) die Injection-Guard-Prüfung
    pro Native wie bei den neun dynamischen Natives auf höchstens alle 250 ms drosseln (heute läuft für jeden Aufruf
    einer bewachten Native ein voller Walk, auch bei Natives, die Skripte jeden Frame rufen, etwa `SetEntityHealth`;
    ein injizierter Aufruf kurz nach einem ehrlichen bliebe dann ungesehen), (b) Slot-Wächter und
    `InstalledGuardState`-Abfrage von 5 s auf 10 s (der Slot-Check ist der Großteil der rund 310 Instruktionen/s
    Dauerlast pro instrumentierter Resource), (c) Executor-Scan von 5 s auf 10 s.
    **Dritte Runde (2026-10-23, nur Performance, kein Takt und keine Erkennung angefasst).** Die Bereitschaftsprüfung
    `wailsRuntimeBootstrapPending()` ist entfallen, ihr Ausdruck steht inline an den acht Wrappern, und der
    `TriggerEvent`-Wrapper liest den Namens-Record einmal statt drei Funktionen zu rufen (`validEventName`,
    `isCfxLocalExportEvent`, `isIgnoredEvent` bleiben für alle anderen Aufrufer). Unter Luraph kostet jeder gesparte
    virtualisierte Aufruf mehr als die Instruktionszahl zeigt. `TriggerEvent` 409 → 356, ignoriert 101 → 61, Präfix 107 → 67,
    `TriggerServerEvent` 347 → 335 (ohne Tokens 284 → 272), Net-Event-Handler 117 → 105. **Geprüft und am Boden:** die
    Slot-Wächter-Schleife (~11 Instruktionen pro Slot, ~87 Slots, zwei Drittel der 1498 pro 5 s), der Stack-Walk pro Frame
    (`tonumber` ist ein C-Aufruf, Inlining brächte nichts), der Server-Eingang tokenisierter Events (~200, der Rest ist
    Replay-Schutz und Entschlüsselung), `ingress.js` (OpenSSL dominiert den Frame-Pfad), die Native-Reads der
    500-ms-Spielerschleife (Natives sind billig, der Rest wäre geteilter Zustand über Yield-Grenzen). **Nicht gebaut:**
    (d) die Replay-Tabelle des Servers in zwei Generationen statt O(n)-Aufräumen: die Haltezeit der Einträge würde sich
    ändern (Sicherheitsverhalten), (e) die Anti-Backdoor-Exports `CheckInstalledConvarAccess`/`CheckInstalledHttpRequest`
    durch einen Vorfilter in `shared.lua` sparen: das wäre ein Umbau der Detection mit doppelt geführter Musterliste.
    **Werkzeug `scripts/diff-shared-real-lua.mjs <a|git:REV> <b|git:REV> [--mode plain|hostile] [--side client|server]`:**
    fährt zwei Stände von `shared.lua` im echten Lua 5.4 (das `bench:client` baut) durch eine Szenario-Matrix (277 Client-,
    321 Server-Szenarien: eigener, injizierter und gefälschter Code in allen Stack-Formen, Tail-Calls, Coroutinen,
    Ereignisnamen jeder Art, Throttle-Wiederholungen, Executor-Namen, ersetzte Slots, tokenisierte Ankünfte mit Replay,
    veraltetem und fehlendem Stempel) und vergleicht jeden Export-Aufruf samt Argumenten; `hostile` biegt vorab
    `debug.getinfo`. `f879692`, `2985d1f` und `f424cdc` gegen diesen Stand: identisch in allen drei Modi. Selbsttest mit
    vier absichtlich veränderten Kopien (Walk gekürzt: 56 Szenarien weichen ab, ein Verdikt ausgelassen: 1,
    Präfix-Ignore weg: 40 Client und 42 Server, Replay-Prüfung weg: 9). Bewusst nicht in `test:security`: der
    Vergleichsstand ist eine wandernde Revision.
    **Runde 4 (Stand 2026-10-24, von Claude; verlustfrei bis auf eine Folge unten; nur fengari-VM geprüft).** (1) Der
    Net-Handler fragt zuerst `authoritativeServerCallback()`, dann `isIgnoredEvent`: für Events, die der Server sendet,
    entfällt die Abfrage samt `IsInstalledEventIgnored`-Export-Aufruf; alle Urteile bleiben gleich. Einzige sichtbare
    Folge: eine geänderte `IgnoredEvents`-Liste greift für diese Events sofort statt erst nach dem 5-s-Cache-Fenster.
    (2) Die neun Dynamic-Guard-Natives prüfen den 250-ms-Takt im Wrapper selbst, ohne `pcall` und zwei Funktionsaufrufe pro
    Aufruf; Takt, Zeitrücksprung-Verhalten und Reports unverändert. Test: `scripts/test-shared-net-gate.mjs` (eingefrorene
    Fassung gegen ausgelieferte, zwei Zufallsprogramme plus feste Taktfolge, sechs abgelehnte Mutationen).
    **Offen, bewusst nicht gebaut:** der `IsInstalledEventIgnored`-Antwortcache wird alle 5 s ganz verworfen, danach kostet
    jeder Name pro Resource wieder einen Export-Aufruf. Ein Generationszähler als vierter Rückgabewert von
    `InstalledGuardState` (das fragt der Sekunden-Thread ohnehin alle 5 s) würde das auf einen Aufruf pro Resource und 5 s
    senken, ändert aber das Protokoll zwischen `client.lua` und `shared.lua` und braucht einen Livetest.
  - **Die NUI liest den Game-Canvas nur im DevMode zurück (Stand 2026-10-23, von Claude).** Der 5-s-Health-Check von
    `web/ui.js` (fünf `drawImage`/`getImageData`-Proben vom WebGL-Canvas, ein GPU-Synchronpunkt) lieferte sein Ergebnis
    nur an die Konsole (`lastHealthCheckOk` wird nirgends gelesen) und läuft jetzt nur bei `window.__wailsDevMode ===
    true`. Der „context lost“-Hinweis und die Proben beim Capture-Aufbau (`waitForGameViewFrame`, Screenshot-Pfad) sind
    unverändert. Wirkung nur auf die Konsole eines Spielers ohne DevMode; nie auf einem echten Client gemessen.
  - **Grenzen:** Aufrufe über Exports anderer Resources laufen in deren Lua-State und zeigen dort nur
    deren Frames. Code in Machos isolierter Runtime (`MachoIsolatedInject`) und Hooks unterhalb von Lua
    sieht keine Stack-Prüfung. Fehlalarm-Risiko: Code, der per `load()` ohne Chunk-Namen oder aus nicht
    deklarierten Dateien läuft.
  - **Slot-Wächter (`slotWatch`, ersetzt die drei 2026-09-22 gebauten, nie eingeschalteten
    Scheduler-/Citizen-Stufen samt `ReportInstalledSchedulerTamper`).** Am Ende von `shared.lua`, nach
    allen eigenen Wrappern, wird ein Satz globaler Slots festgehalten: `print` und die Lua-Grundfunktionen,
    die FiveM-Event-/Thread-/NUI-Globals, jedes Funktionsmitglied von `Citizen`, `debug`, `string`,
    `table`, `math`, `coroutine`, `os`, `io`, `utf8`, `json`, `msgpack`, alle bewachten Natives und die
    Getter, die Menüs fälschen (Waffe, Health, Coords, Kamera…; per `rawset` in `_G` gepinnt, weil Natives
    sonst lazy über die Metatable kommen). Die bestehende Sekunden-Schleife vergleicht sie auf jedem fünften
    Tick (alle 5 s seit 2026-10-02, Owner-Freigabe nach Regel Nr. 2; vorher jede Sekunde); ändert sich ein
    Slot, beurteilt `provenance.judgeFunction` die **ersetzende Funktion** über ihren eigenen Chunk wie
    einen Stack-Frame (`foreign`/`forged-file`/`forged-line`/`forged-function`). Ein Wrapper aus einer
    deklarierten Datei der Resource oder einer eingebundenen Resource (ox_lib ersetzt `require`) ist
    legitim; eine native Ersatzfunktion (`print = Citizen.Trace`) hat keinen Chunk und wird nicht
    beurteilt. Meldung über `ReportInstalledGlobalHook` unter `AntiCodeInjection` (schaltbar, nicht mehr
    `AntiCheatTamper`), einmal pro Slot. Läuft auch in `monitor`. Grenze: ein Hook, der vor der nächsten
    Prüfung (bis zu 5 s) wieder zurückgesetzt wird, und `MachoHookNative` unterhalb von Lua bleiben
    unsichtbar.
  - **Der Slot-Wächter ist nach Container gruppiert (2026-10-09, Owner-Auftrag „alle Probleme angehen“;
    verlustfrei, nie auf einem FXServer gelaufen).** Eine F8-Aufnahme zeigte `shared.lua` in jeder instrumentierten
    Resource mit 0,22–0,34 ms pro Sekunde (ein Aufwachen pro Sekunde, der Slot-Durchlauf alle 5 s als größter
    Posten); das skaliert mit der Resource-Zahl eines Kunden (200–300) und übersteigt dort den ganzen Wails-Kern
    (~13 ms/s). `slotWatch.add` legt die Slots jetzt in Gruppen pro Container ab (Globals, je eine Bibliothek, mit
    parallelen Arrays `keys`/`names`/`knowns`), `check` liest den Container einmal pro Gruppe und macht pro Slot ein
    `rawget` und einen Vergleich; nur ein Treffer läuft über `slotWatch.judge` (dasselbe Urteil, dieselbe
    Einmal-pro-Slot-Meldung wie vorher). Unterschied zur alten Fassung: die Reihenfolge mehrerer gleichzeitiger Funde
    (Globals und Natives zuerst, dann die Bibliotheken); Funde und Dedup sind gleich. `scripts/test-slot-watch.mjs`
    fährt Alt (eingebettet) und Neu über dieselben Slots und Ersetzungen, verlangt gleiche Reports und zeigt −46 % VM-
    Instruktionen pro sauberem Durchlauf (4156 → 2242, Lua-VM-Zählung, kein Luraph-Wert). **`slotWatch.check` und
    `executorGuard.scan` tragen seit 2026-10-09 `PRESET(FAST)`** (Owner-Freigabe, bewusste Senkung der
    Sicherheitsstufe gegenüber der Entscheidung vom 2026-10-02): sie bleiben in der VM, nur mit leichteren
    Bytecode-Pässen, was den Aufwand je Resource nochmal deutlich senken soll (ungemessen unter Luraph). Sie
    dürfen nie `VM(NONE)` werden. `slotWatch.judge` (der Fund-Fall) und die Herkunftsprüfung bleiben voll
    virtualisiert. `test-shared-installer.mjs` pinnt das.
  - **Die Wächter laufen nur, solange ihr Schalter an ist (Stand 2026-10-02).** `shared.lua` fragt alle
    5 s (bis 2026-10-02 alle 2 s) `exports.Wails:InstalledGuardState()` ab (drei Booleans aus `trustedIsEnabledBody`:
    `AntiCodeInjection`, `AntiThreadInjection`, `AntiExecutorApi`) und überspringt für einen
    ausgeschalteten Schalter Stack-Walk, Slot-Wächter und Executor-Scan. Das ändert kein Ergebnis, weil
    Wails jede Meldung eines ausgeschalteten Schalters ohnehin ablehnt. Startwert ist „an“, und nur eine
    wohlgeformte Antwort schaltet ab (fail-safe). Ein Wächter, der eingeschaltet wird, greift bis zu 5 s
    später; der Slot-Wächter beurteilt dann auch einen Hook, der in der Aus-Phase gesetzt wurde (`known`
    bleibt stehen). **Ausgenommen**, weil sie unabhängig vom Schalter wirken: die Herkunftsprüfung in
    `observe()` (verworfene Witnesses) und die Event-Intent-Prüfung `managedCallerInfo`. Der
    Thread-Wächter läuft, solange `AntiThreadInjection` **oder** `AntiExecutorApi` an ist (er liefert die
    `env`-Funde). Test: `test-shared-installer.mjs` (Guard-Switch-Vektor, echte Lua-VM).
  - **`IgnoredEvents`-Antwort wird pro Eventname gecacht (Stand 2026-10-02).** `isIgnoredEvent` in
    `shared.lua`/`shared.js` fragte für jedes Event außerhalb der festen Listen per Export
    `IsInstalledEventIgnored` bei Wails nach, also bei jedem eingehenden Netz-Event pro Handler, jedem
    `TriggerEvent` und jedem `TriggerServerEvent`, in jeder instrumentierten Resource. Die Antwort hängt
    nur von der aufrufenden Resource und der Policy-Liste `IgnoredEvents` ab; sie wird deshalb pro Name
    gecacht und alle 5 s, beim Wails-Stopp und ab 1024 Namen verworfen. Eine `IgnoredEvents`-Änderung im
    Panel wirkt damit nach höchstens 5 s. Ein fehlgeschlagener Export-Aufruf wird nicht gecacht. Wer die
    Antwort von `IsInstalledEventIgnored` künftig von etwas anderem abhängig macht (Spielerzustand, Zeit),
    muss den Cache mitziehen. Test: Cache-Vektor in `test-shared-installer.mjs`.
  - **`shared.lua` trägt seit 2026-11-05 gar kein Luraph-Attribut mehr (Owner-Auftrag, nicht ausgerollt, nie auf einem
    FXServer gelaufen).** Weg sind alle `LPH_ATTRIBUTES(PRESET(FAST))`, die Datei-Attributzeile und der markierte
    Dev-Shim; die Datei beginnt mit echtem Code, die Funktionsrümpfe sind unverändert. Der Grund ist die Obfuskation mit
    dem Wails Obfuscator (siehe „Build & Obfuscation“), der keines davon liest; der Build reicht die Quelle unverändert
    durch (`inputForWailsObfuscator` verwirft nur noch eine übrig gebliebene `LPH_`-Referenz). Mit `--legacy-luraph`
    kopiert der Build `shared.lua` (und seit 2026-11-05 `clientloader.lua`) unverändert nach `dist/luraph-v15/` (kein
    Shim- oder Attribut-Zwang mehr wie bei `client.lua`/`server.lua`): Luraph virtualisiert dann die ganze Datei, ohne `PRESET(FAST)`-Stufen. Die Tests prüfen
    die Abwesenheit (`test-shared-installer.mjs`, `test-shared-obfuscated.mjs`). Die Absätze darunter und bei „VM(NONE)
    nur für Rechnen und Vergleichen“ beschreiben, welche Funktionen früher welche Klasse trugen.
  - **Überholt am 2026-10-22: `shared.lua` hat keine einzige `VM(NONE)`-Funktion mehr, die ganze Schicht läuft
    `PRESET(FAST)` (Regel unter „VM(NONE) nur für Rechnen und Vergleichen“). Der Rest dieses Absatzes ist der alte Stand.
    Alt: `shared.lua` hatte eine unvirtualisierte Durchreich-Schicht (Owner-Entscheidung 2026-10-02).**
    `shared.lua` läuft in jeder instrumentierten Resource, jeder Aufruf durch einen Wrapper war voll
    virtualisierter Code. `VM(NONE)` tragen jetzt nur die Teile, die fremden Traffic
    durchreichen und nichts entscheiden: Bereitschafts-, Namens- und Ignore-Prüfungen
    (`validEventName`, `isIgnoredEvent` samt Cache, `isCfxLocalExportEvent`, `authoritativeServerCallback`),
    die äußeren Wrapper von `TriggerEvent`/`TriggerServerEvent`/`TriggerLatentServerEvent`, Event-Handler,
    `CreateThread`/`SetTimeout`, Native-Hooks und Injection-Guard samt `Citizen.InvokeNative`, die
    Entitäts-Helfer und Argument-Picker (`hookArgument`) der Hooks, die Beobachtungs-Drosselung
    (`observe`) und serverseitig `dispatchProtectedEvent`/`fanoutProtectedEvent`. Die Wrapper lesen den
    Guard-Schalter selbst und rufen den Prüfteil nur, wenn er an ist (der Prüfteil kehrte bei
    ausgeschaltetem Schalter ohnehin sofort zurück). **Virtualisiert bleibt alles, was entscheidet oder
    meldet:** `managedCallerInfo`, `provenance.*`, `sendObservation`, `injectedLocalTriggerBlocked`,
    `reportInjectedCall`, `foreignLocalDispatchBlocked`, `triggerNetEventLocally`,
    `sendManaged(Latent)ServerEvent`, `plaintextRouteRejected`, Signatur erzeugen/prüfen,
    `slotWatch`, `executorGuard`. **Regel:** Ein Durchreicher ruft Code mit `provenance.check` nie per
    Tail-Call (`return f(...)`), sonst ist der äußerste `shared.lua`-Frame ein Tail-Call und die
    Aufrufstellen-Prüfung entfällt. Am Dateianfang steht derselbe Dev-Shim wie in `client.lua` (nur
    ohne `LPH_OBFUSCATED`). `test-shared-installer.mjs` pinnt Zuordnung, Tail-Call-Verbot und Shim.
    **Offen (nur am obfuskierten Build prüfbar):** Joins und Server-Events laufen (die Aufrufer-Suche von
    `managedCallerInfo` ist frame-tiefen-robust, aber nur fengari-geprüft), dann resmon.
- **`AntiSlowNoClip` *[Seit 2026-10-07 kein eigener Schalter mehr, siehe „Sieben Schalter sind in NoClip und AntiFreeCam aufgegangen“; der Text darunter beschreibt den damaligen Stand.]* (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, aus; nie auf einem
  FXServer gelaufen).** Die Rate-Lanes (`NoClip` horizontal ab 12 m/s, vertikal ab 8 m/s,
  `AntiReplicatedFastRun` ab 9,5 m/s) sehen langsames Noclip nicht. Diese Lane urteilt im
  `sampleMovement`-Takt: zu Fuß, ≥ 2 m/s (3D), keine beobachtete Fallgeschwindigkeit, und der Ped ist
  laut Replikation **eingefroren** (`IsEntityPositionFrozen`) **oder ohne Kollision**
  (`GetEntityCollisionDisabled`, beide CFX-Server-Natives). Jedes Sample ist ein Flag, das zweite in
  Folge bannt (Owner-Vorgabe: max. ~2 s); jedes andere Sample löscht die Serie. Entschuldigt:
  Server-`movement`-Grant, ein in den letzten 5 s angekündigter Client-Movement-Witness (nur gelesen,
  Spawn-Selector frieren ein und setzen Koordinaten), Ragdoll, Attach und ein fahrendes Fahrzeug
  ≤ 20 m (`fastRunUnexplained`). **Nicht der entfernte Drift-Akkumulator:** der urteilte Distanz gegen
  replizierten Speed allein und bannte zwei saubere Spieler; ein laufender Spieler ist nie eingefroren
  und hat immer Kollision. Risiko bleibt bei escrowten Scripts, die den Spieler einfrieren und ohne
  Instrumentierung per Koordinaten bewegen (Cutscene-Kamerafahrt, Aufzug-Animation). Offen für den
  Livetest: ob beide Natives den replizierten Zustand auf dem Server wirklich liefern.
- **`AntiMovementStateAbuse` *[Seit 2026-10-07 kein eigener Schalter mehr, siehe „Sieben Schalter sind in NoClip und AntiFreeCam aufgegangen“; der Text darunter beschreibt den damaligen Stand.]* (Stand 2026-10-01, von Claude; nach Regel Nr. 2 autorisiert, Schalter
  aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).** Jeder „legitime Bewegungszustand“, den
  die NoClip-Lanes entschuldigen (V13/V14 überspringen Jumping/Falling/Ragdoll, V15 und die Legacy-Lane
  alle davon), war unbegrenzt: wer einen davon hält — per Hook oder weil ein Menü ihn dauernd neu setzt —
  legt die NoClip-Checks dauerhaft still. Die Lane sitzt als Geschwisterblock von `AntiFrozenNoClip` im
  `noClipLegacy`-Worker (kein neuer Gameplay-Worker, sonst müsste das Roster an allen Stellen mit),
  eigener Schalter, eigener Report-Typ, nie `NoClip`. `STATE_CAPS` (Client): `jump` 4 s, `fall` 20 s,
  `ragdoll` 15 s, `climb` 20 s, `vault` 8 s, `getup` 8 s, jeweils **und** eine Mindestzahl aufeinander-
  folgender Samples (ein langer Worker-Stall darf nie wie ein langer Zustand aussehen); ein Lauf endet
  bei Ped-Wechsel, Skip-Zustand (Fahrzeug, attached, tot, Cutscene, Switch) oder Lücke > 3 s. Die Limits
  sind **geschätzt, nicht gemessen.** Drei bewusste Einschränkungen, jede ein Fehlban-Schutz:
  * **Jump zählt nur in der Luft mit kaum vertikaler Geschwindigkeit** (`IsEntityInAir`, |vz| < 2 m/s).
    Ein Bunny-Hopper landet alle ~1,3 s; mit ~1-s-Takt träfe er rein zufällig vier Luft-Samples in Folge
    und würde ohne diese Bedingung bei Dauerhüpfen irgendwann gebannt.
  * **Ragdoll zählt nur in Bewegung (≥ 3 m/s).** Ein „Taste drücken zum Ragdollen“-Script lässt Spieler
    minutenlang am Boden liegen; ein stiller Ragdoll ist nie Evidenz.
  * **Fallschirm wird nicht verfolgt** (`IsPedInParachuteFreeFall` oder `GetPedParachuteState > 0` →
    kein Fall-Lauf); ein Fallschirmflug dauert weit länger als jede Obergrenze hier.
  Neuer Schlüssel steht in `CONFIGURATION_KEYS_SINCE_WIDE_POLICY` (Detection-Key-Grenze). Der Server
  trägt ihn nur in `clientReportActionCategories` (`movement`, ein offenes Grant-Fenster nimmt aus); es
  gibt keinen serverseitigen Gegenpart, das Urteil bleibt clientseitig und ist damit spoofbar (ein Hook
  auf `IsPedJumping` & Co. belügt auch diese Lane; der Gegenpart wären OneSync-Reads, nicht gebaut).
  Test: `test-legacy-detection-coverage.mjs`.
- **`SpawnObject` bannt nur in Reichweite des Spawners (Stand 2026-10-05, von Claude; nach Regel Nr. 2
  autorisiert; nie auf einem FXServer gelaufen).** Livebericht 2026-09-29: ein Cheater-Objekt riss das Opfer
  mit in den Kick, gleiches Modell, zwei Kick-only-Treffer hintereinander. Ursache nicht belegt; wahrscheinlich
  führt der Client des Opfers ein ausnutzbares Script aus, das ohne Intent ein Netz-Objekt erzeugt. Heute
  urteilt `serverLaneState.judgeUnattributedObject` nach der Attributionsprüfung (Intent/Grant, für jedes
  Objekt, damit ein legitimer Server-Spawn seinen Intent verbraucht): ein Objekt bis `objectSpawn.banRadius`
  (15 m) vom Ped des Senders wird gecancelt **und** gebannt, ein weiter entferntes oder ein Objekt bei
  nicht lesbarer Position nur gecancelt und im Dev-Log des Senders vermerkt (gedrosselt). Die Ban-Reason trägt
  Kontext (`dist`, `bucket`, `script`, `owner=aktuell/erster`, `attachedTo`, `nearestOther`), damit ein
  Wiederholungsfall allein aus dem Panel diagnostizierbar ist. Restlücke: ein Menü, das das Objekt erst
  weiter als 15 m entfernt erzeugt, wird nicht mehr gebannt. Test: `test-server-lanes.mjs`.
  **Whitelist-Modelle sind davon und vom `ObjectLimiter` ausgenommen (2026-10-20, Owner-Auftrag nach
  Regel Nr. 2 mit Doppelbestätigung; nie auf einem FXServer gelaufen).** Ein Prop in `WhiteListedObjects`
  wurde trotzdem gebannt, weil nur `ObjectBlacklist`/`ObjectWhitelist` die Liste auswerteten: ein
  Client-Script, das ein Whitelist-Prop ohne Server-Intent erzeugte, traf `SpawnObject`, viele davon den
  Limiter. Der Eintrag `objectAllowed` im `entityCreating`-Objektzweig gilt jetzt für alle vier. Der
  Ban-Typ des Falls war nicht bekannt, deshalb sind beide Lanes ausgenommen. Gemeint ist die wirksame
  Whitelist, also Owner-Liste plus der fest eingebaute `RESOURCE_MODEL_ALLOWLIST_SEED` (Pylonen, Telefone,
  dpemotes-Props bei laufender Resource). Der Provenance-Intent wird weiterhin verbraucht. Restwert: ein
  Cheater kann Whitelist-Modelle unbemerkt spawnen; geflutet wird ein Modell nur bis zum
  Aggregat-Guard (240 Entity-Creations/min → Cancel, kein Ban). Gleiche Lücke besteht für `SpawnVehicle`/
  `SpawnPed` und `VehicleLimiter`/`PedLimiter` gegenüber ihren Whitelists, dort nicht angefasst.
- **`AntiVehiclePlateChanger` hat einen Plate-Witness (Stand 2026-10-07, von Claude; Owner-Auftrag nach
  Regel Nr. 2; nie auf einem FXServer gelaufen).** Livefehlban „Occupied vehicle plate changed from … to …“:
  ein Kennzeichenwechsel in einer Client-Resource (Garage, Mechaniker, Fahrzeugshop) erreichte den
  Server nie als Aktion, und der Client-Check kannte keine Ausnahme. Gleiche Bauart wie der
  Outfit-Witness: `SetVehicleNumberPlateText` steht jetzt in `provenanceCheckedNatives`
  (`shared.lua`), `clientObservedNatives` (`shared.js`) und `ProvenanceCheckedObservationNatives`
  (`client.lua`); der Export `ObserveInstalledAction` stempelt für diese Native als Erstes
  `installedPlateActionAt` (`Trusted.recordInstalledPlateAction`: nur integrierte Resource mit Marker `6`,
  laufend, nie `unmanaged`, nie Wails selbst). Der Stempel bleibt lokal, geht nie zum Server und ist nie ein
  Grant; der Hook trifft nur das gerade besetzte Fahrzeug. Die Lane meldet einen Wechsel nur, wenn kein
  Stempel jünger als 5 s ist und keine Client-Resource läuft, die der Installer nicht sieht
  (`Trusted.UninstrumentedClientCode`). Bekannte Grenzen: Code in der Runtime einer instrumentierten
  JS-Resource hat keine Herkunftsprüfung und kann den Stempel fälschen; ein Menü, das direkt nach einem
  legitimen Plate-Aufruf wechselt, wird 5 s lang nicht gemeldet. Test: `test-plate-witness.mjs`.
  **Einsteige-Fenster (2026-10-07, Gangwar-Fall):** setzt ein Server das Kennzeichen direkt nach
  `CreateVehicleServerSetter`, hat das Fahrzeug beim Aufruf weder Owner noch Fahrer, der Server-Hook
  findet kein Ziel und es gibt keine Freigabe; der Wechsel kommt am Client erst an, nachdem der Spieler
  schon sitzt. Deshalb zählen die ersten 8 s nach dem Einsteigen in ein Fahrzeug nie als Wechsel
  (`state.plateSettleAt`, startet bei jedem neuen Fahrzeug). Bewusst akzeptiert: ein Plate-Changer
  innerhalb dieser 8 s wird nicht gesehen; der Cheat hat kaum Wert und Fehlbans sind teurer.

- **Unendliche Munition und Ausdauer, die ein Script sich selbst gibt (Stand 2026-10-07, von Claude;
  Owner-Auftrag nach Regel Nr. 2, Anlass Arena-/Gangwar-Server; nie auf einem FXServer gelaufen).**
  Solche Server rufen `SetPedInfiniteAmmo`/`SetPedInfiniteAmmoClip` beim Spawn und
  `RestorePlayerStamina` alle paar Frames auf; `InfiniteAmmo`/`AntiNoReload` und `AntiInfiniteStamina`
  bannten dafür jeden Spieler, weil die Aufrufe clientseitig passieren und keinen Grant erzeugen. Beides
  läuft über den Installer, rein client-lokal, nie zum Server, nie ein Grant, alles hinter
  `Trusted.managedObservationResource` (integrierte laufende Resource mit Marker `6`, nie `unmanaged`, nie
  Wails): **Ammo** ist ein Halter pro Resource und Scope (`ammo:<Waffe>` bzw. `clip`), an den Ped gebunden,
  der ihn gesetzt hat; ein `false`, ein Ped-Wechsel oder der Stopp der Resource löst ihn, und
  `InfiniteAmmo`/`AntiNoReload` urteilen für diese Waffe bzw. diesen Ped nicht. **Ausdauer** ist ein
  5-s-Stempel (`installedStaminaActionAt`), den jeder Aufruf erneuert. Die vier Natives stehen in
  `provenanceCheckedNatives` (`shared.lua`), `clientObservedNatives` (`shared.js`) und
  `ProvenanceCheckedObservationNatives`; die Ammo-Natives bleiben wie die Kleidungs-Natives bewusst
  außerhalb der Injection-Guard-Liste. Grenzen: JS-Resources haben keine Herkunftsprüfung; eine
  integrierte Resource, die sich selbst unendliche Munition gibt, ist per Definition ausgenommen. Nicht
  betroffen: `AntiNoRecoil` liest die Waffendaten (`GetWeaponRecoilShakeAmplitude`), ein Script, das nur
  die Kamera zurücksetzt, löst es nicht aus. Test: `test-plate-witness.mjs`.
- **`AntiChangeOutfit` (Stand 2026-10-05, von Claude; nach Regel Nr. 2 autorisiert, Schalter aus und in der
  Beta-Liste; nie auf einem FXServer gelaufen, Checkliste in TODO.md; Ban-Pfad seit 2026-10-05 auf
  Owner-Wunsch nach erneuter Risikobestätigung).** Ein Menü-"Change Outfit" schreibt
  die Kleidung aus einer Runtime um, die der Installer nicht sieht. `shared.lua`/`shared.js` hooken auf dem
  Client sieben Kleidungs-Natives (`SetPedComponentVariation`, `SetPedPropIndex`, `ClearPedProp`,
  `ClearAllPedProps`, `SetPedRandomComponentVariation`, `SetPedRandomProps`,
  `SetPedDefaultComponentVariation`) nur auf dem eigenen Ped; der Export `ObserveInstalledAction` stempelt
  daraus `installedOutfitActionAt` (rein lokal, nie zum Server, nie ein Grant). Ein Aufruf, den die
  Provenance-Prüfung nicht erklärt (Menü, in die Resource injiziert), stempelt nichts. Die Lane sitzt als
  Geschwisterblock im `noClipLegacy`-Worker (kein neuer Worker, kein Roster-Eintrag): sie liest alle
  Komponenten (außer 5) und die Props 0/1/2/6/7 des eigenen Peds (seit 2026-10-22 in jedem zweiten Worker-Zyklus,
  siehe „B1 bis B3“ unten); eine Änderung, die kein Stempel der letzten
  5 s erklärt (vorher 4 s), wird auf den zuletzt akzeptierten Stand **zurückgesetzt und danach als `AntiChangeOutfit` gemeldet**
  (`trustedBanPlayer`, beim ersten unerklärten Treffer; Bypass-Gruppen, ein offenes Server-`appearance`-
  Grant-Fenster und `EnableBans` entscheidet die normale Report-Pipeline, kein eigener Ban-Pfad). Das Urteil
  ist clientseitig, und ein Kleidungs-Script, das der Installer nicht sieht, ist der einzige Weg, wie eine
  ehrliche Änderung unerklärt aussieht (Fehlban-Risiko, vom Owner akzeptiert). Deshalb urteilt die Lane nur, solange jede gestartete Resource mit
  Client-Code integriert ist (`Trusted.UninstrumentedClientCode`, derselbe Check wie bei `AntiFreeCamInput`);
  C# oder `IgnoredScripts` pausieren sie. Weitere Fehlalarm-Schutzmaßnahmen: Prop 0 im Fahrzeug und 5 s danach
  (das Spiel setzt Helme selbst), ein Hut oder eine Brille (Prop 0/1), die wegfällt (seit 2026-12-02, Owner-Freigabe
  nach Regel Nr. 2: das Spiel schlägt sie bei Treffern und Faustschlägen selbst vom Kopf, Fehlkick auf Crimelife
  direkt nach zwei Schlägen; ein Menü kann diese zwei Teile damit unbemerkt entfernen, Aufsetzen und Tauschen
  werden weiter beurteilt), Komponente 5 nie, Ped-/Modellwechsel, Tod, Cutscene, Charakterwechsel und
  jede Lücke > 3 s setzen nur die Baseline neu; nach 3 Resets pro Minute parkt sich die Lane 5 min, damit sie nie
  gegen ein Script ankämpft, das sein eigenes Outfit immer wieder setzt (oder gegen einen Spieler in einer
  Bypass-Gruppe, dessen Report der Server verwirft). Die sieben Natives bleiben bewusst
  **außerhalb** der Injection-Guard-Liste (Skin-Loads rufen sie in Bursts; ein Eintrag dort hätte
  `AntiCodeInjection` bei Bestandskunden verbreitert). Bekannte Grenzen: ein Menü-Wechsel innerhalb von 4 s
  nach einer legitimen Änderung bleibt verborgen; JS-Resources haben keine Stack-Prüfung (ein Witness kann dort
  gefälscht werden, wie bei den anderen JS-Hooks); Haare/Overlays/Head-Blend werden nicht beobachtet. Neuer
  Schlüssel steht in `CONFIGURATION_KEYS_SINCE_WIDE_POLICY`. Tests: `test-outfit-lane.mjs` (echte Lua-VM,
  Mutationen geprüft), `test-legacy-detection-coverage.mjs`, `test-shared-installer.mjs`.
  **Der Ressourcen-Scan hinter „unerklärt“ läuft nur bei Bedarf (2026-10-19, Owner-Freigabe nach Regel Nr. 2,
  verlustfrei; nie auf einem FXServer gelaufen).** `Trusted.UninstrumentedClientCode` geht über alle gestarteten
  Resources (3–5 Natives je Resource, einmal pro 10-s-Cache) und wurde bis dahin bei **jedem** Sample des Outfit-Checks
  ausgewertet, obwohl `OUTFIT.step` das Ergebnis erst nach einer erkannten Änderung braucht. Der Worker übergibt jetzt
  die Funktion (`ctx.uninstrumentedFn`) und `OUTFIT.step` ruft sie nur an dieser Stelle; die Antwort ist beim Bedarf
  so alt wie vorher (höchstens der 10-s-Cache). Gemessen im Bench: größter `noClipLegacy`-Frame 95.100 → ~34.000
  Instruktionen. **Der Gewinn ist der entfallene Native-Burst, nicht Lua-Rechenzeit:** von den 95.100 waren ~71.000
  emulierte Natives (`harness.lua`, dort ist `GetResourceState` eine O(n)-Schleife und überzeichnet die Zahl), und der
  Wails-eigene Lua-Anteil blieb im Rauschen (~59k → 56–58k Instr./s, Läufe schwanken um ±2 %). Real entfallen alle
  10 s etwa 3 Natives je gestarteter Resource in einem Frame (Harness 99 Resources, echte Server 200–300), nur mit
  eingeschaltetem `AntiChangeOutfit` (Beta, Standard aus).
- **Sieben Schalter sind in `NoClip` und `AntiFreeCam` aufgegangen (Owner-Entscheidung 2026-10-07, nach
  ausdrücklicher Rückfrage; nie auf einem FXServer gelaufen).** `AntiFrozenNoClip`,
  `AntiMovementStateAbuse`, `AntiSlowNoClip` und die zwei neuen Checks (Heading, No-Ground, siehe unten)
  laufen unter dem normalen `NoClip`-Schalter und melden als `NoClip` mit eigenem Begründungstext;
  `AntiFreeCamInput` und `AntiFreeCamLookAway` laufen unter `AntiFreeCam` und melden als `AntiFreeCam`.
  Die sieben Schlüssel gibt es weder im Katalog (`DETECTION_GROUPS` 146 → 139), in den Defaults, der
  Beta-Liste, `CONFIGURATION_KEYS_SINCE_WIDE_POLICY`, der Konfigurationsseite noch in
  `clientReportActionCategories`; `test-heading-ground.mjs`, `test-legacy-detection-coverage.mjs` und
  `test-freecam-v2.mjs` pinnen, dass sie nicht zurückkommen. **Das ist ein bewusster Bruch von Regel
  Nr. 2/4 („neue Detections starten deaktiviert“):** mit dem Release der Resource, die diese Checks
  trägt, sind sie bei **jeder** Lizenz mit `NoClip` bzw. `AntiFreeCam` an scharf (und bei neuen Lizenzen
  sowieso, `NEW_LICENSE_CONFIGURATION` hat beide an), ohne eigenen Schalter zum Abschalten und ohne
  Beta-Badge pro Check. Gebannt wird als `NoClip`/`AntiFreeCam`, Bypass-Gruppen, `movement`-/`camera`-
  Grants und ein Fehlalarm-Rollback laufen damit über diese zwei Typen. Bereits ausgerollte Resources
  lesen die alten Schlüssel weiter, bekommen sie aber nicht mehr (`toLicensePolicySnapshot` filtert auf
  den Katalog): ihre Beta-Checks sind dort aus, wer sie eingeschaltet hatte, verliert sie still. Ein Fix
  bei Fehlbans heißt jetzt Check entfernen oder den Release zurückrollen, nicht einen Schalter ausknipsen.
  Bisher ausgerollt ist davon nichts: das Panel in Produktion kennt noch die alte Schalterliste
  (Deploy vom 2026-10-07 mit `AntiHeadingNoClip`/`AntiNoGround`), es muss mit dem Release nachgezogen werden.
- **Heading- und No-Ground-Check (Stand 2026-10-07, von Claude; Detection-Logik des Owners, nach Regel Nr. 2
  mit Doppelbestätigung eingebaut; nie auf einem FXServer gelaufen, Checkliste in TODO.md).** Zwei kleine
  Client-Checks im Zyklus des `noClipV1V15`-Workers, unter dem `NoClip`-Schalter (siehe oben, vorher eigene
  Schalter `AntiHeadingNoClip`/`AntiNoGround`). Sie laufen im `NoClip`-Zweig des Workers; der Leerlauf
  (9 s) ist unverändert der des `NoClip`-Schalters. Beide laufen in einem eigenen `pcall`: ein Native-
  Fehler in einem noch ungetesteten Check darf kein Worker-Fault (`reportScriptError`, Isolation) werden,
  er startet nur die Serie neu.
  * **Heading:** nicht laufend/rennend/sprintend, nicht in First Person, nicht am Zielen, Ped **und**
    Kamera haben sich seit dem letzten Sample gedreht, und das Ped-Heading liegt innerhalb
    `toleranceDeg` (0,6°) der Kamera; 3 solche Samples innerhalb von `hitWindowMs` (4 s, über zwei Polls)
    bannen. **Weites Band (2026-10-08, Owner-Freigabe nach Regel Nr. 2, nie live gelaufen):** zusätzlich zählt
    eine Lücke bis `wideToleranceDeg` (8°), solange der Ped steht (`GetEntitySpeed` unter `wideMaxSpeed`,
    0,5 m/s). Grund: ein öffentliches Noclip-Menü hält das Heading zufällig 3,5–5,5° neben der Kamera und
    würfelt den Versatz alle 1–3 s neu, das schmale Band wurde damit jedes Mal zurückgesetzt. Das Speed-Gate
    ist tragend (ein gehender Spieler, der die Kamera dreht, hängt mehrere Grad hinterher) und, als Client-Read,
    wie die übrigen Gates hookbar; die acht Grad sind geschätzt, nicht gemessen. **Seit 2026-11-05 ruhend
    (`HEADING.wideBand = false`, Owner-Freigabe nach Regel Nr. 2):** auf einem Kundenserver trafen Lücken von 2,5° und
    6,6° ehrliche Spieler (Fehlbans), die Werte stammen aus dem Log eines einzigen Menüs. Es zählt nur das
    schmale, gemessene Band; wieder einschalten heißt die Konstante umlegen, erst mit gemessenen Daten
    (`test-heading-ground.mjs` fährt das Band über `installWide`). Ein Sample, in dem sich nur
    eines von beiden gedreht hat, hält die Serie. Die schmale Toleranz ist
    gemessen, nicht geraten: am Noclip-Menü des Owners (100-ms-Takt) liegen Ped und Kamera in Ruhe um ein
    Float-Bit (1,5e-5°) auseinander und beim Drehen um 0,06–0,5°, weil das Heading der Kamera einen Frame
    hinterherläuft; ein exakter `==` traf nur in Frames mit stehender Kamera. Winkel werden im Kreis
    verglichen (die Kamera liefert −180..180, das Heading 0..360). **Owner-Entscheidung:** kein
    Falling-/Ragdoll-/Climbing-/Attach-Skip im Heading-Check, weil ein Noclip-Menü den Ped genau in diese
    Zustände bringt (im Log stand `falling` im Noclip) und ein vom Menü schaltbarer Skip eine Umgehung ist.
    Schwimmen ist nur **im Wasser** ausgenommen (`IsEntityInWater`, auf Land nicht fälschbar). Fahrzeuge,
    Tote, Cutscene und Charakterwechsel werden nicht beurteilt; Cover, Nahkampf, Emotes und Szenarien sind
    **nicht** ausgenommen (offenes Fehlalarm-Risiko, steht in TODO.md). **Kampf (2026-10-09, Owner-Freigabe
    nach Regel Nr. 2, Livefehlban beim Schießen mit `gap 0.000`):** zusätzlich ausgenommen sind Lock-on,
    Aim-Cam (auch First Person), Schießen, Nachladen und `combatGraceMs` (5 s) nach dem letzten eigenen Schuss
    (`Trusted.ownShotAt`, gesetzt im `CEventGunShot`-Handler). Ein Schuss in der Hand eines Noclippers hält den
    Check 5 s still; Zielen ohne Schuss zwischen zwei Samples sieht er weiterhin nicht.
  * **Boden:** neun Rays (Mitte + acht Punkte auf 3 m) von 5 m über bis 20 m unter dem Ped, Flags
    `1 | 2 | 16` (Map, Fahrzeuge, Objekte: Boot, Zug und Custom-Props als Boden zählen); ein Treffer genügt
    als Boden. Kein Boden auf 2 aufeinanderfolgenden Samples bannt. Ausgenommen: ragdollend (seit 2026-11-12,
    Owner-Freigabe nach Regel Nr. 2: ein weggeschleuderter Spieler wurde als V18 gebannt; nur `IsPedRagdoll`,
    keine Nachlaufzeit, ein Noclip, der den Ped im Ragdoll hält, ist für V18 unsichtbar), fallend, schwimmend,
    kletternd, Fallschirm (Freifall oder Schirmzustand), angehängt/getragen, eingefroren, Bildschirm
    ausgeblendet und **Kollision um den Ped nicht geladen** (Spawn/Teleport). Das ist dieselbe Klasse wie
    das entfernte `AntiNoClipDescent` und der V16-Wall-Probe (beide vom Owner gestrichen); der Owner hat sie
    trotzdem ausdrücklich wieder gewollt. **Restlücken:** ein Noclip knapp über dem Boden wird nie gesehen,
    und die `falling`-Ausnahme verschluckt den Check, wenn das Menü den Ped in `falling` hält.
  * **Takt:** die Heading-Schwellen wurden bei 100 ms gemessen, der Worker pollt im ~1-s-Takt
    (950–1050 ms, seit 2026-10-22 1425–1575 ms, in `test-wails-security.mjs`/`test-detection-evasion.mjs` gepinnt); drei Treffer
    heißen hier also etwa drei Sekunden Kamerabewegung am Stück. Ein schnellerer Takt bräuchte die
    Batch-Form von `internalCheat`/`freeCam` (`resumeOnly`-Waits) und ändert den gepinnten Worker.
  * Server: `NoClip` hat schon `movement` in `clientReportActionCategories`, ein offenes Server-Grant-
    Fenster nimmt also aus. Tests: `test-heading-ground.mjs` (echte Lua-VM, 67 Fälle, 10 Mutationen).
- **`AntiNativeHookSpoof` (Stand 2026-09-27, von Claude; nach Regel Nr. 2 autorisiert, Schalter
  aus; nie auf einem FXServer gelaufen).** Hooks unterhalb von Lua (`MachoHookNative`) belügen jede
  Runtime gleich. hexmenu setzt beim Laden, vor jeder
  Menüaktion, `GetEntitySpeed` für jedes Entity auf `0.0` und `HasPedGotWeapon` für den eigenen Ped auf
  `false`. Client (`legacyMain`): `GetEntitySpeed == 0` bei `|GetEntityVelocity| > 5` bzw.
  `HasPedGotWeapon(ped, WEAPON_UNARMED) == false`, je drei Samples in Folge, nie tot. Server
  (`sampleMovement`): `live_state`-Speed exakt `0.0`, während OneSync > 3 m/s repliziert, 5 s -> Ban.
  Wirken Machos Hooks nur in der injizierten Runtime (`monitor`), bleibt die Lane stumm.
- **`AntiVehicleTelekinesis` (Stand 2026-09-28, von Claude; nach Regel Nr. 2 autorisiert, Schalter
  aus; vom Owner am 2026-09-28 live mit phantom bestätigt: Erkennung, Ban und Zurücksetzen bei 150 ms/
  2 Samples (seit 2026-10-22 Scan 250 ms, siehe „Takt-Runde 2026-10-22“). Offen laut TODO.md: Gegentests und resmon auf einem vollen Server).** phantom/Macho „Hulk“, „Physic(s)
  Gun“ und „Black Hole“ laufen in Machos eigenem Runtime (kein Client-Check sieht sie), bewegen
  **vorhandene** Autos (`AntiThrowVehicles` urteilt nur bei `entityCreating`) und der Owner steht
  daneben (`AntiRemoteVehicleControl` verlangt > 150 m). Server-Scan alle 150 ms über `GetAllVehicles`
  (Owner-Vorgabe 2026-09-28, vorher 250 ms; Owner-Entscheidung 2026-10-22: wieder 250 ms):
  **Launch** = leeres Auto gewinnt ≥ 20 m/s mit ≥ 40 m/s² auf ≥ 25 m/s (freier Fall: 10 m/s²) ->
  sofort Ban. **Drag** = 2 Samples in Folge (~300 ms) ≥ 6 m/s Bewegung per
  Position bei replizierter Geschwindigkeit < 1 m/s, gleicher Owner -> sofort Ban. Ein Scan ohne neue
  Position vom Owner (bei 150 ms häufig) hält die Serie, höchstens `telekinesisDragHoldMs` (400 ms)
  nach dem letzten echten Drag-Sample; länger, und zwei einzelne Sprünge (Garage, Impound) würden zu
  einem Drag. Ein Auto ohne Positionsänderung behält seinen letzten Speed statt eines zweiten
  Native-Reads, höchstens `telekinesisSpeedReuse` (3) Scans in Folge: geparkte Autos kosten so ein
  Viertel der Speed-Reads, und ein Auto, das nur Geschwindigkeit bekommt (an einer Wand), wird
  trotzdem nach spätestens 4 Scans (600 ms) gelesen. Ein ruhendes Auto (bitgleiche Position, Anker vergeben, keine Serie, kein Urteil, kein offener
  Strike) wird seit 2026-10-08 in place fortgeschrieben, statt eine neue Sample-Tabelle samt Entscheidungskette zu
  bauen (-28 % der Scan-Kosten im Bench, wächst mit der Fahrzeugzahl); alles andere läuft den vollen Weg. Der
  Differenztest in `test-server-hot-paths.mjs` vergleicht das gegen den alten Scan, inkl. Fahrzeugen, die stehen und
  trotzdem Geschwindigkeit melden. Restrisiko der kurzen Serie: ein Script, das ein leeres Auto zweimal kurz hintereinander
  per Koordinaten versetzt. **Nie
  löschen** (Owner-Vorgabe 2026-09-27: das sind Autos normaler Spieler): das Auto geht per
  `SetEntityCoords`/`SetEntityRotation`/`SetEntityVelocity` (Server-RPC an den Owner) zurück auf seinen
  letzten Parkplatz (3 s Stillstand, vergessen sobald es mit ≥ 3 m/s gefahren wird), ersatzweise auf
  die Position vor dem Wurf bzw. Drag-Beginn. Wiederholt bei 0–8 s, weil das Menü bis zum Kick weiter
  Koordinaten setzt; ein Auto, in das inzwischen jemand eingestiegen ist, bleibt, wo es ist. Schon das
  erste Auto bannt. Blockieren vor der Bewegung geht nicht: der Server sieht sie erst, wenn sie auf dem
  Client des Cheaters schon passiert ist. Nie beurteilt: besetzt, angehängt, Zug, kein Spieler-Owner,
  Server-`entity`-Grant, Bypass; beim Launch zusätzlich eine Explosion ≤ 20 m in den letzten 3 s
  (`explosionEvent` schreibt dafür einen 64er-Ringpuffer, vor jedem Cancel) oder ein **besetztes**
  bzw. Zug-Fahrzeug ≥ 10 m/s ≤ 20 m daneben (ein leeres zählt bewusst nicht, sonst entschuldigen sich
  die Blackhole-Autos gegenseitig). Restrisiko: Lag-Spike beim Rollen den Berg runter, Spawn-Überlappung
  ohne Fahrer daneben. Tests: `test-server-lanes.mjs`.
- **phantom „Lag Players“ und beide „Revive“ (Stand 2026-09-28, von Claude; nach Regel Nr. 2
  autorisiert; zwei neue Schalter, aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).**
  - **Framework-Revive (`AntiCodeInjection`, kein neuer Schalter):** Die Menüs injizieren
    `TriggerEvent('esx_ambulancejob:revive')` in `es_extended` oder das Ambulance-Script. Der Empfänger
    vertraut einem lokalen Event einer instrumentierten Resource, der Handler belebt dann aus der echten
    Datei mit gültigem Witness; nur der Stack des **Senders** verrät es. `shared.lua` schickt deshalb jeden
    lokalen `TriggerEvent` durch `provenance.check` (nach den Pass-throughs für `__cfx_export_` und
    `IgnoredEvents`, `allowRuntimeCaller`), auch im `monitor`-Guard. Ein Fund geht über
    `ReportInstalledInjection('TriggerEvent', eventName, finding)`; der Export antwortet `true` nur bei
    eingeschaltetem `AntiCodeInjection`, und nur dann wird das Event verworfen. Ein ausgeschalteter
    Server verliert also nie ein Event an diese Prüfung. Meldung gedrosselt pro Event und Fund (5 s),
    Prüfung und Block-Entscheidung pro Aufruf.
  - **`AntiTaskSpam`** (Server, 250-ms-Takt, seit 2026-10-22 500 ms): „Lag Players“ startet alle 10 ms ein Scenario und löscht
    es. Gezählt werden Wechsel des replizierten `GetPedScriptTaskCommand`, jede Art, nicht nur
    Scenarios; 16 in 10 s -> Ban. Ein Wechsel alle 700 ms (Emotes von Hand) bleibt darunter. Ein neuer
    Ped startet die Zählung neu. Offen: wie oft der Server den Task-Stand eines eingefrorenen Peds
    wirklich bekommt; bei seltener Sync bleibt die Lane stumm.
  - **`AntiSelfRevive`** (Server, 1-s-Judge): replizierte Health ≥ 2 s ≤ 100, dann > 100, und 3 s später
    (ein Witness kann nach dem Health-Update ankommen) gibt es keinen Grund: kein
    `ResurrectPed`/`ReviveInjuredPed`/`NetworkResurrectLocalPlayer`-Witness aus einer instrumentierten
    Resource im Fenster −15 s…+3 s (`P.reviveWitnesses`, gelesen, nie verbraucht; `SetEntityHealth`
    zählt bewusst nicht, jedes Heil-Item ruft es), kein txAdmin-Heal (`txAdmin:events:healedPlayer`/
    `playerHealed`, nur mit `GetInvokingResource() == 'monitor'`, `-1` = alle), kein Server-
    `protection`-Grant -> Ban. **Gate:** geurteilt wird nur, wenn der Server in den letzten 7 Tagen
    überhaupt einen Witness-Resurrect gezeigt hat (Resource-KVP `wails:revive:witnessedAt`, höchstens
    stündlich geschrieben). Ein Server mit escrowtem Ambulance-Script (wasabi, ak47) liefert nie einen
    Witness und wird deshalb nie beurteilt; wechselt ein Server dorthin, urteilt die Lane noch bis zu
    7 Tage weiter. Ein Menü-Revive aus injiziertem Code in einer instrumentierten Resource prägt keinen
    Witness (`ProvenanceCheckedObservationNatives`). Neuer Ped (Charakterwechsel) und Reconnect vor dem
    Urteil zählen nie. Fenstervergleich vorzeichenbehaftet über `timerDelta`: `timerElapsed` klemmt
    negative Spannen auf 0 und hätte jeden alten Witness durchgelassen.
    **Tod nur nach gesehenem Leben (2026-10-08, Owner-Freigabe nach Regel Nr. 2; Livefehlban beim Reinladen,
    nie auf einem FXServer gelaufen).** Ein Ped, den die Lane zum ersten Mal mit Health ≤ 100 liest
    (Charakterauswahl, Ladephase, noch nicht gespawnt), galt als „tot seit jetzt“; sein Spawn auf 200 wurde als
    Selbst-Revive gebannt, sobald keine instrumentierte Resource einen Witness lieferte. Jetzt zählt ein Tod
    erst, wenn die Lane diesen Ped in dieser Verbindung vorher mindestens einmal lebendig (> 100) gesehen hat
    (`state.seenAlive`); ein späteres echtes Sterben und Selbst-Wiederbeleben wird weiter beurteilt. **Lücke:**
    wer schon tot einsteigt und sich dann ohne Beleg wiederbelebt, wird nicht gesehen.
- **Opfer-Wiederherstellung nach einem Ban (Stand 2026-09-28, von Claude; Owner-Auftrag; kein
  Detection-Feature, sondern Ban-Pipeline-Side-Effect wie das Hologramm, kein Schalter; nie auf einem
  FXServer gelaufen).** `reviveRecentVictims(attacker)` (aus `reportAndBanPlayer`) setzt jeden Spieler
  zurück, den der Gebannte in der letzten Minute verletzt hat: tot -> Framework-Revive über
  `ClientReviveEvent` (Default `esx_ambulancejob:revive`, QBCore-Server tragen `hospital:client:Revive`
  ein) plus Eintrag in `reviveWitnesses`, damit `AntiSelfRevive` den eigenen Revive nicht wertet;
  verletzt -> `victim_restore` (S2C, ein registrierter Thread in `client.lua` setzt `SetEntityHealth`,
  weil es dafür kein Server-RPC gibt); weggeschleudert (≥ 3 m, vorher und jetzt zu Fuß) ->
  `ClearPedTasksImmediately` + `SetEntityCoords` serverseitig, vorher `movement`/`protection`-Grant.
  Opfer: direkt getroffene Spieler (jeder `weaponDamageEvent` auf einen Spieler, Attach, Ram-Lane,
  alte `deadPlayersByAttacker`-Kills) und jeder, der laut **eigener Historie zum Vorfallzeitpunkt**
  ≤ 60 m von einem Vorfallort stand (Telekinese-, Ram- und Throw-Autos). Angefasst wird nur, wer
  danach tot war, Health verloren hat oder ragdollte; ein weitergelaufener Unbeteiligter nie.
  Ausgangszustand ist das letzte Historien-Sample ≥ 0,5 s vor dem Vorfall (`victimHistory`, 250 ms,
  20 s, Ringpuffer mit `first`/`last`, Nähe per Binärsuche `victimSampleNearest`). Wer schon vor dem
  Vorfall tot war, bleibt tot; ein namentlich getroffenes, jetzt totes Opfer
  ohne Historie (Kill > 20 s alt) wird wie früher wiederbelebt. Zwei Durchläufe (1,5 s und 5 s nach
  dem Ban); die Vorfallliste wird per Referenz gehalten und erst beim Durchlauf gelesen, weil ein
  Blackhole die meisten Autos erst nach dem Ban-Aufruf desselben Scans meldet. Tests:
  `test-server-lanes.mjs`.
- **`SilentAimV2` (Stand 2026-12-02, von Claude; Owner-Auftrag nach Regel Nr. 2 mit Doppelbestätigung, eigener
  Beta-Schalter, aus, auch für neue Lizenzen über `UNTESTED_NEW_DETECTIONS`; nie auf einem FXServer oder Client
  gelaufen).** Anlass: `SilentAim` (V49–V53) urteilt nur im `CEventGunShotBulletImpact`-Zweig und nur, wenn der
  Einschlag ≤ 3 m neben einem Spieler liegt und dessen Schaden ≤ 50 ms alt ist; ein Silent Aim, der nur das
  Schadensziel umlenkt, schlägt dort ein, wo der Spieler wirklich zielt, und wird nie beurteilt. V2 folgt einem
  älteren, nach Owner-Angabe wirksamen Script: Jeder eigene Schuss (`CEventGunShot`, vor dem 25-ms-Duplikat-Return)
  merkt sich `GetEntityPlayerIsFreeAimingAt` (Ring von 8). Ein Kugeltreffer auf einen Spieler
  (`CEventNetworkEntityDamage`, zu Fuß, ab 5 m, nicht Schrotflinte/Wurf/Schwer/Nahkampf, kein Ragdoll, kein Drive-by,
  kein offener `weapon`-Grant) ist erklärt, wenn ein Schuss der letzten 300 ms auf das Opfer oder sein Fahrzeug
  zeigte, das Fadenkreuz beim Treffer darauf liegt oder ein Lock-on (`IsPlayerTargettingEntity`, neu gepinnt) es hält.
  Ohne eigenen Schuss in den 300 ms wird nicht geurteilt (fail-open). 6 unerklärte von den letzten 8 Treffern binnen
  30 s melden V297 (Server: `clientReportActionCategories` wie `SilentAim`). Grenzen (`suite.silentAimV2`) sind
  geschätzt, nicht gemessen. **Offen:** Fehlalarme durch Streuung, Ping, Treffer durch einen Spieler hindurch auf einen
  zweiten; ein Menü, das `GetEntityPlayerIsFreeAimingAt` fälscht, entgeht V2; ob `CEventGunShot` bei Dauerfeuer jeden
  Schuss liefert. Die alte Lane schreibt im DevMode (höchstens alle 2 s pro Grund) `SilentAim skipped a hit: …`, V2 bei
  jedem unerklärten Treffer `SilentAimV2 hit on a player the crosshair was not on (k/6 …)`. Test:
  `scripts/test-silent-aim-v2.mjs` (echte Lua-VM, 22 Fälle, 10 Mutationen).
- **Anti-Kill-Erweiterung (Stand 2026-09-28, von Claude; nach Regel Nr. 2 autorisiert, drei neue
  Schalter, alle aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).** Server:
  `serverLaneState.judgeIllegalHit` im `weaponDamageEvent`, nur Kugeltreffer auf einen anderen Spieler,
  direkt nach `judgeRemoteKill`; jeder Treffer wird gecancelt, ein Server-`weapon`-Grant nimmt aus.
  `AntiIllegalHits`: anderer Routing-Bucket oder über 600 m (2 in 30 s), Schütze tot (Health ≤ 100)
  oder im Ragdoll (3 in 10 s, höchstens ein Strike pro Sekunde, damit eine gegen die Sync umsortierte
  Salve beim Sterben nie allein reicht), unsichtbar ohne `appearance`-Grant (2 in 30 s), mehr als 25
  Treffer pro Sekunde mit einer bekannten Handwaffe außer Schrotflinten und Minigun (2 Fenster in 10 s),
  4 verschiedene Spieler tödlich getroffen in 3 s (sofort Ban). `AntiAimlessHits` (nur Handwaffen aus
  `weaponRangeNames`, nur zu Fuß): `IsPlayerFreeAiming` false ab 10 m, Opfer mehr als 120° hinter der
  Ped-Blickrichtung ab 5 m, stabile Kamera mehr als 45° über/unter dem Opfer ab 10 m (Pitch mit dem
  90°-Versatz aus AntiTelemetrySpoof, `killCamera` zeichnet dafür auch den Pitch auf), je 3 in 20 s.
  **Die Kopfschuss-Quote (V237: 17 von 20 Treffern ab 20 m am Kopf) ist seit 2026-12-02 entfernt** (Owner-Freigabe
  nach Regel Nr. 2, Fehlkick eines ehrlichen Spielers auf Crimelife, dessen Kopfschuss-System Kopftreffer belohnt):
  sie maß nur Treffsicherheit und trennt einen guten Spieler nicht von einem Aimbot. Ein Aimbot, der nur Kopftreffer
  landet und sonst sauber zielt, bleibt für diesen Schalter unsichtbar. V237 ist verbrannt. Die Dev-Zeile
  `hit player …` trägt seitdem `component=`. Client im `CEventNetworkEntityDamage`-Zweig, nach den bestehenden Bullet-/Fuß-Filtern:
  `AntiAimlessHits` wenn weder Free-Aim noch Lock-on (`IsPlayerTargettingAnything`, das der Server
  nicht sieht) noch Aim-Cam noch Schuss; `AntiWallHits` wenn Map-Kollision (Flag 1) jede Linie von Kopf
  und Mündung zu Kopf, Brust und Becken des Opfers blockiert (je 3 in 10/20 s). `AntiIllegalHits` im
  `CEventGunShot`-Zweig: Schuss dieses Peds mit `WEAPON_UNARMED` zu Fuß (3 in 10 s). **Seit 2026-10-09**
  (Livefehlbans beim normalen Schießen, Owner-Freigabe nach Regel Nr. 2) zählt das nur, wenn auch
  `IsPedArmed(ped, 7)` und `GetCurrentPedWeapon` unbewaffnet sagen (ein fehlgeschlagener Read ist kein Beleg)
  und der Ped in den letzten 5 s nicht bewaffnet gesehen wurde (`Trusted.ownArmedSeenAt`, gesetzt bei jedem
  Schuss mit echter Waffe und vom 1-s-Live-State-Sampler): das Event kommt nach dem Schuss, und bis dahin kann
  das Spiel oder ein Inventar schon auf unbewaffnet gewechselt haben. Ursache des Livefalls nicht belegt.
  `StartExpensiveSynchronousShapeTestLosProbe`/`GetShapeTestResult` sind dafür wieder gepinnt; der
  V16-Pin in `test-noclip-and-telemetry.mjs` verbietet nur noch `StartShapeTestCapsule`. Tests:
  `test-server-lanes.mjs` (echte Lua-VM), `test-legacy-detection-coverage.mjs`.
- **`AntiVehicleExplode` (Stand 2026-10-08, von Claude; nach Regel Nr. 2 autorisiert, Schalter aus und in der
  Beta-Liste; nie auf einem FXServer oder Client gelaufen, Checkliste in TODO.md).** Ein Cheat, der Fahrzeuge
  explodieren lässt (vermutet: eine sehr schnell erzeugte Kugel mit Schadens-Override auf das Auto), blieb
  unentdeckt, weil kein Server-Lane ein Fahrzeug als Ziel einer Kugel beurteilte; `AntiRemoteKill`, die
  Magic-Bullet-Lane und `AntiLongRangeHits` laufen nur bei Spielern als Ziel. Gebaut ist
  `serverLaneState.judgeVehicleHit` im `weaponDamageEvent`, mit denselben Signaturen wie `judgeRemoteKill`:
  Schaden ab `killOverrideDamage` (1000), Fahrzeugwaffe zu Fuß, Framing über `parentGlobalId`. Jede Signatur
  cancelt den Treffer, **der erste Treffer bleibt Cancel, der zweite in 30 s bannt** (Owner-Vorgabe). Ein
  Handgewehr-Treffer jenseits der Waffenreichweite (dieselbe Formel wie `AntiLongRangeHits`) cancelt nur und
  bannt nie. Ausgenommen: Server-`weapon`-Grant, Bypass-Gruppe, und das eigene Fahrzeug des Schützen (nur der
  Damage-Override gilt dort weiter). Vierte Signatur (2026-10-08, auf Owner-Wunsch): mehr als 25 Handwaffen-
  Treffer pro Sekunde auf Fahrzeuge (`rapidFireHitsPerSecond`, wie bei den Spieler-Treffern; Schrotflinten und
  Minigun zählen nie), jeder Treffer darüber wird gecancelt, ein schnelles Fenster ist ein Strike, das zweite
  bannt. Der Owner schließt einen Eigentümerwechsel des Autos aus: der Cheat schießt nur die kugel, das
  explodierende Auto meldet dann der Owner-Client (oft das Opfer). Dazu zwei **reine DevMode-Logzeilen ohne
  Eingriff**: jeder Fahrzeug-Treffer mit Rohpayload und Fahrzeug-Health
  (`hit vehicle owner=… weapon=… damage=… override=… flags=… parent=… body=… engine=…`) und jede Explosion (Typ,
  Waffe, Abstand zum Sender). Explosionen werden bewusst nicht beurteilt: das explodierende Auto meldet der
  Owner-Client, oft das Opfer, und legitime Unfälle/Feuer sehen gleich aus. Die Schwellen sind vom
  Spieler-Lane übernommen, nicht an einem echten Fall gemessen; ob der Cheat überhaupt ein
  `weaponDamageEvent` mit `hitGlobalId` auf das Fahrzeug erzeugt, ist ungeprüft. Neuer Schalter in
  `CONFIGURATION_KEYS_SINCE_WIDE_POLICY`. Tests: `test-server-lanes.mjs` (echte Lua-VM, Mutationen
  geprüft), Katalog-Pin in `test-wails-security.mjs` (141).
  **Ausbau zu drei Schichten (2026-10-08, Owner: „bauen wir alles“; nie auf einem FXServer gelaufen).**
  (1) *Whitelist am Damage-Event* (`judgeVehicleHit`): zusätzlich zu den Signaturen oben gilt ein Treffer nur,
  wenn die Waffe im Payload zur Waffe in der Hand des Schützen passt (zu Fuß, 750-ms-Wechsel als einzige
  Entschuldigung; bannt nach dem zweiten Treffer), und ein Schadensbudget pro Schütze und Sekunde
  (`vehicleDamageBudget` 3000) cancelt den Rest, **ohne je zu bannen** (ein Server mit erhöhtem Waffenschaden
  verliert nur Fahrzeugschaden). (2) *Wirkungs-Wächter* (`noteVehicleHit`/`scanVehicleCollapse`, 250-ms-Takt,
  nur solange ein getroffenes Fahrzeug verfolgt wird): ein Fahrzeug, das mit Body und Engine je ≥ 800 startet und
  innerhalb von 2 s nach dem ersten Treffer und mit höchstens 10 Treffern auf ≤ 25 % fällt, wird per
  `SetVehicleBodyHealth`/`SetVehicleEngineHealth` zurückgesetzt (best effort, nur mit vorhandenen Natives), der
  Schütze bekommt einen Strike (zweiter in 120 s bannt), und eine Fahrzeug-Explosion (`vehicleExplosionTypes`)
  daneben oder in den 4 s danach wird im `explosionEvent` gecancelt. Das wirkt unabhängig davon, wie die Kugel
  erzeugt wurde, solange sie als `weaponDamageEvent` ankommt; der Wächter wird nur von Treffern gestartet. Die
  schnelle Grenze ist der Schutz vor einem angeschossenen Tank, der ein Auto legitim nach Sekunden sprengt.
  (3) *Client-Beweis mit Server-Urteil:* der Fahrzeug-Pool-Pass in `client.lua` meldet
  `Player tried to explode vehicle (V136): <netId>`, wenn ein Fahrzeug zwischen zwei Pässen von ≥ 800 auf ≤ 0 fällt,
  der lokale Ped es beschädigt hat (`HasEntityBeenDamagedByEntity`, nirgends wird ein Schadens-Eintrag gelöscht)
  und er eine Kugelwaffe hält (`GetWeaponDamageType == 3`). `arbitrateVehicleCollapseReport` auf beiden
  Report-Pfaden lässt nur einen Ban durch, wenn der Server selbst einen Einbruch gesehen hat oder das Fahrzeug
  jetzt zerstört ist (Body + Engine ≤ 250), der Melder per Server-Read eine Handwaffe in Reichweite hält; der
  erste bestätigte Report bannt nie, der zweite in 120 s schon. Alles Unbestätigte wird ohne Ban quittiert.
  **Offen:** ob Server-Natives `SetVehicleBodyHealth`/`SetVehicleEngineHealth` den Besitzer-Client wirklich
  zurücksetzen und ob der Owner-Client die eigene Explosion trotz Cancel noch lokal auslöst; ob die Kugel
  überhaupt ein `weaponDamageEvent` erzeugt (sonst trägt nur Schicht 3); die Schwellen sind ungemessen.
- **`AntiVehicleHijack` / `RestoreHijackedVehicles` (Stand 2026-09-28, von Claude; nach Regel Nr. 2
  autorisiert, zwei neue Schalter, beide aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).**
  Menüs warpen in ein fremdes Auto, holen sich so die Kontrolle (normales RequestControl blockt
  `AntiRequestControl`), warpen zurück und löschen oder klauen es. Server-Scan alle 250 ms
  (`scanVehicleHijack`), verfolgt werden nur Fahrzeuge, in denen in den letzten 10 s ein Spieler saß (Züge
  nie). **Lane 1:** zu Fuß → in einem fremden oder besetzten Fahrzeug (`serverLaneState.foreignVehicleVictim`,
  derselbe Helfer wie der Warp-in-Check der Teleport-Lane), weiter als `max(10, Speed·dt + 10)` -> Ban;
  nur ein Server-`movement`-Grant entschuldigt, nie der Client-Witness; 30 s Admission-Grace.
  **Lane 2 (Übernahme, ≥ 750 ms, Server-`entity`-Grant nimmt aus):** Owner A ≠ Fahrer B, **aber nur wenn B
  das Auto in dieser Fahrt schon selbst besessen hat** (`drivenOwned`), oder A ist > 150 m weg, das Auto
  ist leer, ein anderer Spieler stand ≤ 15 m daneben **und** ein anderer Spieler hat es im Fenster benutzt
  und besessen. Beide Zusätze sind Abweichungen vom Auftrag: ohne sie bannt „Fahrer bekommt das Auto nicht
  migriert“ (Einsteigen, Sitzwechsel, Cheater sitzt im Auto des Opfers) den Owner, also oft das Opfer, und
  ein im Auto wartender Beifahrer den weggegangenen Fahrer. **Lane 3 (`entityRemoved`, nicht abbrechbar):**
  ein anderer, noch verbundener Spieler (gleiche Connection-Epoch) saß ≤ 5 s vorher drin, der Owner beim
  Löschen ist nicht er und > 50 m weg -> Ban. Nie beurteilt: das eigene Auto, ein Auto, dessen Nutzer
  gedroppt ist (Cleanup beim Disconnect), Löschen nach 5 s. **Restore** (nur mit beiden Schaltern): ein
  von Lane 1/2 getroffenes Auto wird vor dem Ban markiert (30 s); verschwindet es oder schlägt Lane 3 an,
  erzeugt `CreateVehicleServerSetter` es aus dem Snapshot neu (Modell, Typ, Position, Heading bei jedem
  Scan; Kennzeichen/Farben alle 2 s, nur mit Restore an). Der letzte Fahrer (≤ 15 s, ≤ 50 m, lebt, zu Fuß)
  kommt nach einem `movement`-Grant per `SetPedIntoVehicle` zurück. Tuning und Schaden gehen verloren.
  Unverifiziert: ob der Owner in `entityRemoved` noch lesbar ist, ob der Fahrer beim Einsteigen unter
  `sv_filterRequestControl 4` überhaupt Owner wird, ob die RPC-Setter auf dem frisch erzeugten Auto
  greifen. Tests: `test-server-lanes.mjs`.
  **Isolierte Spieler zählen in Lane 2 nicht (2026-10-09, Owner-Freigabe nach Regel Nr. 2, Livefehlban
  „Held control of an empty vehicle 168m away next to player 2“).** Ein Spieler, dessen Ban-Pipeline läuft,
  sitzt im Solo-Bucket, ist noch verbunden und steht noch an seinem Auto; das Auto bleibt im alten Bucket und
  migriert an den nächsten Spieler dort, auch weit weg. Wer in einem anderen Routing-Bucket als das Fahrzeug
  ist, `banInProgress` hat oder nicht mehr verbunden ist, ist weder Opfer noch Fahrer, und seine frühere
  Nutzung oder Ownership macht das Auto nicht zu dem eines anderen (`outsideOf`).
- **`AntiPedClipping` (Stand 2026-09-28, von Claude; nach Regel Nr. 2 autorisiert, Schalter aus; nie auf
  einem FXServer gelaufen).** Ein Spieler steckt seinen Ped in den eines anderen, die Physik schleudert
  den anderen weg. `scanPedClipping` (eigener 250-ms-Thread) liest nur `victimHistory`, das dafür jetzt
  auch `attached` speichert. **Wurf:** zwei aufeinanderfolgende Samples desselben lebenden, nicht
  angehängten Peds zu Fuß, ≥ 3 m und ≥ 12 m/s horizontal, Ragdoll ab dem zweiten (Lookback 4 Samples,
  weil das Flag nachhinken kann). **Clipper:** ein anderer Spieler stand direkt davor oder direkt danach
  ≤ 0,5 m horizontal (≤ 1,5 m Höhe) im Startpunkt des Opfers (Kapseln ~0,3 m, zwei kollidierende Peds
  bleiben ~0,6 m auseinander), selbst zu Fuß, lebend, kein Ragdoll, nicht angehängt. Jeder Wurf ist ein
  Strike und ein Incident zum Wurfzeitpunkt (`recordCheatIncident` hat dafür einen optionalen
  `at`-Parameter), 2 in 60 s -> Ban; die Opfer setzt `reviveRecentVictims` zurück. Nie beurteilt:
  Opfer kam in den 5 s davor per Respawn, neuem Ped oder Sprung ≥ 10 m ohne Ragdoll dorthin (Spawnpunkt,
  Aufzug), Clipper per Respawn/neuem Ped oder per Teleport mit Movement-Witness, Admission-Grace (30 s)
  beider, Server-Grant (`movement`/`protection`) eines der beiden, Bypass-Gruppe. **Ein unbezeugter
  Teleport des Clippers zählt**, weil das die Menü-Technik ist; ein escrowtes Aufzug-Script, das zweimal
  in einer Minute jemanden auf einen wartenden Spieler setzt, bannt deshalb. Tests:
  `test-server-lanes.mjs` (echte Lua-VM, alle Gegenfälle, 9 Mutationen).
- **Bug Player (alle Bauarten), Stand 2026-10-08, von Claude; nach Regel Nr. 2 mit Doppelbestätigung
  autorisiert; kein neuer Config-Key (alle Lanes hängen an bestehenden, standardmäßig ausgeschalteten
  Schaltern); nie auf einem FXServer gelaufen, Livetest-Punkt in TODO.md.** Grundlage ist die Analyse der
  geleakten Macho-Menüs: ein Menü hängt sein Ped (Bauart A, 999-Offset-Constraint, ein bis zwei Frames)
  oder ein Auto (Bauart C, sitzen, `SetPedIntoVehicle`, zurück an die alte Position, das Auto drei bis fünf
  Sekunden per `AttachEntityToEntityPhysically` ans Opfer) an einen anderen Spieler. Bauart B teleportiert
  sich auf das Opfer. Kein Installer-Freibrief für Attach-Natives: ein Client-Witness dafür wäre eine fünfte
  Ausnahme vom Grundsatz „Client-Beobachtungen erzeugen keinen Grant“ und wurde bewusst nicht gebaut.
  Stattdessen tragen die Lanes ihre Fehlbanvermeidung strukturell, und Server-Grants (`entity`),
  Aktionsfenster und Bypass-Gruppen nehmen aus.
  * **`AntiVehicleHijack`, Lane 4 (Bauart C), ein Sample:** ein Fahrzeug, dessen `GetEntityAttachedTo` der
    Ped eines Spielers ist (oder das Auto, das ein Spieler fährt), und ein *anderer* Spieler hat laut
    Belegungsrecord (`hijackVehicles`) in den letzten `hijackAttachFreshMs` (8 s) darin gesessen und sitzt
    noch oder steht nicht innerhalb von `hijackAttachBystander` (6 m) des Opfers. Nie beurteilt: das Opfer
    saß selbst frisch darin (mehrdeutig), ein Auto am eigenen Ped (Carry). Ein Treffer löscht das Auto
    **nur mit `RestoreHijackedVehicles`** (dann kommt es aus dem Snapshot zurück), sonst bleibt es stehen.
    Restlücken: ein Angreifer, der das Auto vor dem ersten 250-ms-Sample wieder verlässt und neben dem Opfer
    steht; eine Belegung unter 250 ms (kein Record); das Opfer im eigenen Auto, wenn das Menü gerade dieses
    wählt (kein Fremd-Insasse). Der Scan läuft jetzt auch bei eingeschaltetem `Magneto` oder
    `AntiAttachVehicles`, urteilt aber nur mit `AntiVehicleHijack`.
  * **Opfer-Schutz:** das hängende Auto erzeugt auf dem Client des *Opfers* denselben Zustand wie der Cheat
    (`Magneto`: Fahrzeug am eigenen Ped, `AntiAttachVehicles`: besetztes Fahrzeug angehängt).
    `arbitrateForeignAttachReport` (beide Report-Lanes, nach der Kollaps-Arbitrierung) quittiert diese zwei
    Reports ohne Ban, solange Lane 4 das Opfer in den letzten `attachedVictimMs` (20 s) erfasst hat. Sie
    entfernt nur Bans, erzeugt nie einen. **Offen:** wählt das Menü das Auto, in dem das Opfer selbst sitzt,
    gibt es keinen Fremd-Insassen und damit keinen Schutz.
  * **`AntiPedClipping`, harter Pfad (Bauart B):** ein Clipper, der per unbezeugtem Sprung (`pedArrival ==
    'teleport'`) in den Startpunkt des Opfers kam, bannt beim **ersten** Wurf mit ≥ `clipHardRate` (25 m/s).
    Weniger heftige oder zu Fuß erreichte Würfe brauchen weiterhin `clipStrikes`. Der Test für „ein Wurf
    allein bannt nicht“ wurde dafür auf eine weiche Variante umgestellt.
  * **`AntiAttachToPlayer`, Ped-Hälfte (Bauart A), ein Sample:** die Opfer-Historie (`victimHistory`, jetzt
    mit `parent`) zeigt einen Wurf (`findPedLaunch`: ≥ 3 m, ≥ 12 m/s, Ragdoll), und ein anderer Spieler hing
    mit seinem Ped im Fenster `attachLaunchLeadMs`/`attachLaunchTrailMs` (750 ms) um den Wurf am Ped des
    Opfers, aber **nicht** schon `attachCarryMs` (1,5 s) davor (Carry, Cuff, Drag hängen seit Sekunden).
    Fehlt eine alte Probe, gibt es kein Urteil. Der Angriff hängt ein bis zwei Frames, der Server pollt alle
    250 ms: **die Lane feuert nur, wenn ein Sample den Attach zufällig erwischt**, ein Fehlschuss ist kein
    Urteil (bewusst fail-open). Nicht erfasst: Bauart A gegen ein Opfer im Fahrzeug (das Ziel ist das Auto),
    und ein dauerhaft festgeklebter Angreifer (test2 „Freeze Player“) sieht aus wie ein Piggyback-Script.
- **`AntiFreeCamInput` / `AntiFreeCamLookAway` *[Seit 2026-10-07 kein eigener Schalter mehr, siehe „Sieben Schalter sind in NoClip und AntiFreeCam aufgegangen“; der Text darunter beschreibt den damaligen Stand.]* (Stand 2026-09-28, von Claude; nach Regel Nr. 2
  autorisiert, beide aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).** Eigener
  Gameplay-Worker `freeCam` (200–300 ms, seit 2026-10-22 800–1200 ms), steht in allen Roster-Stellen (`gameplayWorkers`,
  `knownWorker`, `captureProgress`/`commitProgress`, Hint-Schwelle = Rostergröße 12, Profiler-Lane).
  Ein neuer Worker muss dort überall rein, sonst meldet der Fence `gameplay-roster` als Tamper.
  Beide urteilen nach 3 zusammenhängenden Samples (Lücke ≤ 450 ms, Fenster 1500 ms), das
  AntiFreeCam-Grant `camera` nimmt aus. **Input:** Kamera bewegt sich horizontal ≥ 0,75 m pro Sample in
  die Richtung, in die die Bewegungstasten zeigen (`GetDisabledControlNormal` 31/30, Ausrichtung ≥ 0,8),
  der Ped < 0,3 m; auf der Gameplay-Cam zusätzlich ohne Maus-Look-Input (die orbitet nur damit).
  **Look-Away:** Ped-Kopf (bzw. gefahrenes Fahrzeug, nur Fahrersitz) liegt hinter der Kamera und ist
  nicht auf dem Bildschirm, ab 2 m (Fahrzeug 15 m); First Person, Scope und Fahrzeug-View-Mode 4 nie.
  **Gemeinsame Ausnahmen:** tot, Spectate, Switch, Cutscene, NUI-Fokus, Fades, Cinematic/Hint-Cam,
  eine vom Installer zugeordnete oder per `FreeCamWhitelist` freigegebene Script-Cam, 2000 ms nach
  jeder Kamera-Aktion einer instrumentierten Resource und 2000 ms nach jeder Script-Cam (Ease zurück).
  **Script-Cam ohne Urheber** zählt nur zusammen mit einer Signatur. Läuft irgendeine gestartete
  Resource mit Client-Code ohne Marker `6` (`IgnoredScripts`, C#; `monitor` zählt nicht, dort
  sind txAdmins Kameras Noclip/Spectate und damit anders ausgenommen), urteilt nur Input und nur
  außerhalb der AntiFreeCam-Distanz (25/50 m), weil deren Kameras nie zugeordnet werden können.
  **Installer:** `CreateCam*`/`DestroyCam`/`DestroyAllCams`/`RenderScriptCams` sind jetzt in beiden
  Provenance-Sets (`shared.lua` und `ProvenanceCheckedObservationNatives`); injizierter Code bekommt
  weder Zuordnung noch Fenster. Zuordnung und Fenster laufen vor dem 80/10-s-Bucket.
  **Bestandsfehler behoben:** `DoesCamExist` fehlte in `PROTECTED_DYNAMIC_FUNCTION_NAMES`, dadurch brach
  `TrackInstalledCamera` immer ab und die `FreeCamWhitelist` hat nie eine Kamera freigegeben; ab jetzt
  wirkt sie. Grenzen: ein Hook unterhalb von Lua auf `GetFinalRenderedCam*`, eine per
  `Citizen.InvokeNative` erzeugte Kamera (nie zugeordnet), eine wiederverwendete Kamera-Handle-Nummer
  nach nicht beobachtetem `DestroyCam`. Test: `scripts/test-freecam-v2.mjs` (echte Lua-VM, 13 Szenarien).
- **`AntiInternalCheatV1` / `V3` / `V4` (Stand 2026-09-29, von Claude; nach Regel Nr. 2 autorisiert, alle
  drei aus; nie auf einem FXServer gelaufen, Checkliste in TODO.md).** Input-Sonden gegen Cheat-Overlays
  ("Internal"-Menüs), Vorbild ist der Vorgänger-AC (`Anticheat`/FiveSecurity). Ein Worker `internalCheat`
  (im Roster, 100 ms, 40 ms im Fenster) hält alle drei plus das gemeinsame Tab-out-Flag. Die NUI-Seite
  (`web/ui.js`) meldet `mousedown`/`mousemove` nur, solange Lua sie per `internal_cheat_probe` scharf
  schaltet; die Callbacks (`internal_cheat_mousedown`/`_mousemove`) prüfen die Page-Capability und
  schreiben nur Zähler/Zeitstempel, jedes Urteil fällt im registrierten Worker.
  * **Fokus:** höchstens 1,5 s unsichtbarer, cursorloser NUI-Fokus (`SetNuiFocus(true,false)` + KeepInput)
    alle 6–10 s; V4 zeigt alle 20–40 s ~0,4 s einen Cursor. Nie, wenn schon ein anderes NUI fokussiert
    ist, vor Admission + 30 s, bei Pause/Cutscene/Tod/Spectate/Fade/Script-Kamera oder getabbtem Fenster.
    Zurückgegeben wird immer mit `KeepInput=false` (der Vorgänger ließ es an). `SetNuiFocus` steht
    bewusst **nicht** in `PROTECTED_EXEC_NATIVES` (sonst wäre jedes fremde NUI ein Fund).
    `trustedSessionState.nuiFocusOwned` sagt den drei bestehenden `IsNuiFocused`-Skips (AntiFreeCam,
    Invisible, freeCam), dass dieser Fokus kein Menü ist — sonst wären sie ~1/4 der Zeit blind.
  * **Tab-out-Flag** (Code aus dem Vorgänger): OS-Cursor bewegt sich, Gameplay-Kamera steht -> getabbt;
    Kamera bewegt sich wieder -> nicht mehr. Es **unterdrückt** nur (der Klick, der das Fenster wieder
    fokussiert, erreicht die NUI ohne Fire-Input) und ist kein Selbstschutz: wer den Cursor bei stehender
    Kamera bewegt, schaltet V1 für sich ab.
  * **V1:** NUI-Klick ohne Control 24 (gepollt alle 40 ms) innerhalb von 3 s davor bzw. 120 ms danach;
    2 in 60 s -> Ban. **V3 (repariert):** Kamera + Cursor bewegen sich mit Mouse-Look-Input (nur Maus und
    Tastatur), die NUI sieht ≥ 1 s keinen `mousemove`; eigener 200-ms-Takt, 8 Treffer in 30 s über mehrere
    Fenster. Der Vorgänger-Zähler lief über die ganze Session und wurde nie zurückgesetzt (Fehlbans).
    **V4:** Cursor-Sprung per `SetCursorLocation`; Engine muss ihn annehmen (Cursor + Spiel-Achsen 239/240),
    dann muss die NUI ihn als `mousemove` sehen; 3 Fehlschläge in 5 min -> Ban, nie beim Zielen/Schießen.
    **V4-Fehlban „Maus bewegt“ (Stand 2026-10-23, Owner-Freigabe nach Regel Nr. 2; nie auf einem FXServer gelaufen):**
    Ein Spieler, der beim aufblitzenden Cursor die Maus bewegte, wurde gebannt. Zwei Maßnahmen, keine schaltet V4
    ab: (1) `ui.js` sendet einen gedrosselten `mousemove` nach dem 100-ms-Fenster nach, statt ihn zu verwerfen (vorher
    verschluckte eine Handbewegung kurz vor dem Sprung dessen eigenes Event). (2) Hat im Probenfenster eine Hand an der
    Maus gelegen (Cursor bewegt sich außer durch den eigenen Sprung, Mauslook vor dem Sprung oder nach 120 ms
    Einschwingzeit, Frame-Lücke über 200 ms), ist die Probe unbeurteilbar: kein Strike, kein Reset, Wiederholung nach
    3–6 s (höchstens dreimal hintereinander, danach wieder 20–40 s). Eine Probe öffnet nur bei ruhiger Maus, spätestens
    30 s nach Fälligkeit. Eine Handbewegung, die die NUI sieht, zählt weiter als Antwort. Kameradrehung allein ist kein
    Handsignal (die Follow-Cam dreht beim Laufen und Fahren selbst). **Offen (Livetest):** liefert die Engine bei
    sichtbarem Cursor Mauslook, ändert `SetCursorLocation` den Cursor sofort und bleibt er danach stehen, und bleibt V4
    mit den Guards überhaupt erreichbar. Ein Dauer-Wackeln der Maus macht Proben unbeurteilbar (nur V1/V3 greifen dann).
  * **Kalibrierung ist der Fehlban-Schutz für V3/V4** (beide urteilen über eine *Abwesenheit*): scharf erst,
    nachdem die NUI in dieser Session mindestens einmal (V3) bzw. zweimal (V4) tatsächlich Bewegung geliefert
    hat. Ein Client, dessen NUI das strukturell nie tut, wird nie gebannt — ein Overlay, das von Anfang an
    offen ist, allerdings auch nie erkannt.
  * **Bekannte Risiken:** ein fremdes NUI, das genau im Fenster den Fokus nimmt, wird beim Zurückgeben
    geschlossen (Chat, Inventar); Steam-/Discord-/NVIDIA-Overlay und Capture-Tools liefern Eingaben
    möglicherweise ebenfalls am Spiel vorbei; V4 unterbricht die Kameradrehung kurz. Test:
    `scripts/test-internal-cheat.mjs` (echte Lua-VM, 11 Szenariengruppen plus V4-Handszenarien und 13 Mutationen).
- **`fireEvent` kommt als Array an.** `CFireEvent` ist `MSGPACK_DEFINE(fires)`, kein Map: Lua bekommt
  `{ fires }`, jedes Feuer mit `isEntity`/`entityGlobalId`. `AntiBurnPlayer` las bis 2026-09-23
  `data.entityId` auf oberster Ebene und konnte deshalb nie ausloesen; jetzt gelesen werden
  `data[1]` und `data.fires`, hoechstens 16 Eintraege.
- **Server-Lanes ueber replizierten Zustand (Stand 2026-09-23, von Claude; nach Regel Nr. 2
  autorisiert; nie auf einem FXServer gelaufen).** Eigene Schalter, alle standardmaessig aus
  und in der Panel-Sektion „Server-side Checks". **Zustandslanes urteilen nach 5 s (Owner-Vorgabe
  2026-09-27, nach Regel Nr. 2 freigegeben: nie langsamer als 5 s).** Dafuer sendet `live_state` im 1-s-Takt,
  und ein Claim zaehlt nur 2,5 s frisch,
  damit ein veralteter Wert die Spanne nicht allein traegt. Zaehllanes („3 Treffer in X s") behalten ihr
  Fenster: sie bannen ohnehin beim N-ten Treffer, ein kuerzeres Fenster machte sie nur umgehbar.
  `test-server-lanes.mjs` pinnt die 5-s-Obergrenze und die Frische als Beziehung. Bewusst **nicht** an die bestehenden Client-Schalter
  gehaengt: sonst waeren sie bei jedem Kunden mit eingeschaltetem `AntiInvincible` usw. mit dem
  naechsten Bundle ungetestet scharf. Jede Lane respektiert zusaetzlich Bypass-Gruppen und
  Installer-Fenster (`hasClientReportActionWindow`, nicht verbrauchend) der Client-Detection, die sie
  spiegelt. Quelle der Werte: die Sync-Nodes, die der Spiel-Client an den Server schickt
  (`ServerGameState_Scripting.cpp`); ein Hook, der Wails' eigene Client-Checks beluegt, aendert sie
  nicht, ein Cheat, der die Sync-Daten selbst faelscht, schon.
  - `AntiReplicatedPlayerFlags`: `GetPlayerInvincible`, `IsPlayerUsingSuperJump`,
    Weapon/Melee-Damage-Modifier > 5,0 jeweils 5 s ununterbrochen -> Ban. 30 s Admission-Grace,
    tote Spieler nie. Ein Ped-Wechsel startet eine neue Bestätigung. DevMode erfasst bei der Entscheidung
    V181/V182/V183 mit Messwerten und der Holder-Ablehnung, `scene at ban` auch im Kick-only-Pfad.
    **Login-Bühne (2026-10-07, Owner-Freigabe nach Regel Nr. 2, nie auf einem FXServer gelaufen; seit
    2026-11-05 ohne Sichtbarkeitsbedingung, Owner-Freigabe nach Regel Nr. 2):** ein Ped, den der Server als
    eingefroren liest (`IsEntityPositionFrozen`) und der keine Waffe hält, wird für `replicated-invincible`
    nicht beurteilt (Livefehlban: Gangwar-Login hält `SetEntityInvincible` clientseitig bis zum Spawn; am
    2026-11-05 trafen Fehlbans auf einem Kundenserver Spieler in der Charakterauswahl, die sichtbar bleiben). Nur die
    Unverwundbarkeit, keine Client-Claims; ein unlesbarer Read entschuldigt nichts, und beim Verlassen der
    Bühne startet die Spanne neu. Der Helfer ist `serverLaneState.sceneHeld(ped, needHidden)`. **Seit 2026-10-08 nur ohne Waffe in der Hand** (Owner-Freigabe nach Regel Nr. 2, nie live
    gelaufen): ein Menü erzeugt denselben Zustand mit NoClip + Invisible + Godmode, und ein Ped in diesem
    Zustand mit gehaltener Waffe (`GetSelectedPedWeapon` weder 0 noch `WEAPON_UNARMED`) ist ein Schütze, keine
    Bühne. Ein unlesbarer Waffen-Read behält die Ausnahme, die Änderung kann also nur Urteile über eine
    Waffe hinzufügen, die der Server wirklich gesehen hat. Restwert: wer sich einfriert, darf dabei ohne
    Waffe unverwundbar sein. Der Damage-Modifier-Zweig hat keine Bühnen-Ausnahme (Kundenserver 2026-11-05: 50,04, Setzer
    ungeklärt).
  - `AntiReplicatedFreeCam`: `IsPlayerInFreeCamMode` + `GetPlayerFocusPos` > 150 m vom Ped fuer 5 s.
    Admin-Spectate (auch txAdmin) sieht identisch aus -> Staff in eine Bypass-Gruppe. **Seit 2026-11-05
    (Owner-Freigabe nach Regel Nr. 2, nie auf einem FXServer gelaufen) nicht beurteilt, solange der Ped
    eingefroren, unsichtbar und ohne Waffe ist** (`sceneHeld(ped, true)`): die Spawn-Auswahl hält eine feste
    Skript-Kamera weit vom Ped, auf einem Kundenserver viermal exakt 1316 m (Fehlbans). Jede Hälfte allein
    entschuldigt nichts, eine gehaltene Waffe macht es zum Schützen. Restwert: wer sich einfriert, versteckt
    und entwaffnet, darf eine ferne Freecam halten. Lässt eine Auswahl den Ped sichtbar, greift die Ausnahme
    dort nicht (dann wäre „eingefroren“ allein der nächste Schritt, eine eigene Entscheidung).
  - `AntiLongRangeHits` (`weaponDamageEvent`): Treffer auf einen Spieler jenseits
    `WeaponRange * 1,25 (max. Komponenten-RangeModifier) * 2 + 30 m` -> Cancel, 3 in 15 s -> Ban.
    Reichweiten aus vanilla `weapons.meta` (Pistolen/SMGs/Gewehre/MGs 120 m, Schrotflinten 30-50 m),
    Scharfschuetzen, Werfer und Fahrzeugwaffen nie. Server mit laengeren Reichweiten im eigenen
    `weapons.meta` muessen den Schalter auslassen.
  - `AntiRemoteExplosions` (`explosionEvent`): nur Fahrzeug-, Prop- und Handeffekt-Tags
    (`remoteExplosionTypes`), neben einem anderen Spieler (8 m), Sender > 300 m entfernt, zu Fuss,
    ohne Scharfschuetzen-/Werferwaffe -> Cancel, 3 in 20 s -> Ban. Liest das `entity`-Fenster nur,
    verbraucht keinen Intent (der gehoert `SpawnExplosion`). Position nahe dem Ursprung = vermutlich
    Offset, nie geurteilt.
  - `AntiReplicatedVehicleGodmode` (`weaponDamageEvent`): bannt den **Fahrer**, wenn sein eigenes
    Fahrzeug 8 Treffer von mindestens 2 Schuetzen (je <= 250 m) in 20 s (mindestens 3 s) nimmt und
    Body+Engine-Health nie sinken. Skript-unverwundbare Fahrzeuge ohne Wails-Integration sehen gleich aus.
    **Insassen des Fahrzeugs zählen nie als Schütze (2026-10-07):** wer aus dem Fenster schießt, trifft
    sein eigenes Auto, das dadurch keinen Schaden nimmt — der Fahrer wurde dafür gebannt. Ein Treffer
    eines Insassen (`GetVehiclePedIsIn` oder Sitzscan −1…8, beides nötig wegen Ein-/Ausstiegsanimation)
    zählt weder als Treffer noch als Schütze.
    **Gepanzerte Vanilla-Fahrzeuge werden nie beurteilt (2026-11-05, Owner-Freigabe nach Regel Nr. 2, nie
    auf einem FXServer gelaufen):** Panzer und Läufer nehmen von Kugeln von Haus aus keinen Schaden
    (Kundenserver: Ban durch zwei Schützen auf einen Panzer). `serverLaneState.armoredVehicle` vergleicht das
    Modell mit `armoredModelNames` (rhino, khanjali, apc, scarab, scarab2, scarab3, minitank, chernobog), ein
    nicht lesbares Modell heißt „beurteilen“. Restwert: ein Cheater im Panzer ist von dieser Lane
    ausgenommen, eigene gepanzerte Modelle eines Servers deckt die Liste nicht ab (dort bleibt der Bypass).
  - **Diagnose beim Ban (2026-11-05, nur DevMode, ändert kein Urteil):** `reportAndBanPlayer` schreibt vor der
    Isolation eine Devlog-Zeile `scene at ban: …` (`WailsSessionSecurityPrivate.describeBanScene`: eingefroren,
    sichtbar, Kollision, Waffe, Unverwundbarkeit, Health, Speed, Bucket, Freecam-Abstand, Damage-Modifier,
    Fahrzeug, Attach, Zeit seit Admission). Jede Native läuft im `pcall` (ein Fehler wird zu `?`), ohne
    DevMode werden keine Natives gelesen. Zweck: aus dem Log zu sehen, in welchem Zustand der Ped bei einem
    Ban war, wenn niemand selbst auf dem Server joinen kann.
  - `AntiTelemetrySpoof`: `live_state.camRot` (Client, `GetGameplayCamRot(2)`, Grad) gegen
    `GetPlayerCameraRotation` (Server, Radiant, 10 Bit ~ 0,7 Grad). **Erste Live-Messung (2026-09-23):**
    Heading weltabsolut und gleich (-172 vs. 187,4, 0,6 Grad), der Server-**Pitch liegt 90 Grad hoeher**
    (Client -13,6 vs. Server 76,0). Roh verglichen bannte das jeden Spieler, der 10 s zu Fuss stillstand
    (Owner-Fehlban nach Alt-Tab); der Server-Pitch wird deshalb um 90 Grad zurueckgerechnet. Das beruht
    auf **einem** sauberen Messpunkt: bleibt aus, bis weitere Samples (nach oben/unten schauen) denselben
    Versatz zeigen. Das DevMode-Sample loggt den korrigierten und den rohen Server-Pitch. Geurteilt wird
    nur, wenn beide Seiten zwischen zwei Frames stillstehen, ohne Script-/Freecam und zu Fuss: > 20 Grad
    fuer 5 s -> Ban.
  - `AntiSkipStateSpoof` (Stand 2026-09-24, Owner-Freigabe nach Regel Nr. 2): Die Client-Lanes
    pausieren bei `IsCutscenePlaying`/`IsPlayerSwitchInProgress`/`NetworkIsInSpectatorMode` — ein
    Cheat, der eine davon auf
    `true` spooft, legt sie still. `live_state.skip` meldet beide über dieselben gepinnten Referenzen.
    Geurteilt wird ein Paar **aufeinanderfolgender** Claims desselben Zustands mit einem Treffer des
    Spielers per Handwaffe (`serverLaneWeaponInfo`) auf einen Ped **dazwischen**, je ≥ 500 ms Abstand
    zu beiden Claims, Claims ≤ 5 s auseinander; 3 in 30 s -> Ban. Beide Zustände lassen keinen Schuss
    zu. Das Paaren kopiert Felder (`previousSkip`/`previousReceivedAt`/`previousHitAt`), nie die
    Tabelle — sonst hängt jede Session eine Claim-Kette. Bewusst nicht abgedeckt: `IsScreenFadedOut`
    (Controls bleiben aktiv, Schießen im Fade ist legitim möglich) und `IsEntityPositionFrozen`
    (eingefrorene Peds können schießen, Bewegung bräuchte Attach-Prüfung). Ein Hook, der **nur**
    Wails' Aufrufe belügt und den `live_state`-Read verschont, bleibt unsichtbar.
  - `AntiVehicleStateSpoof`/`AntiDeathStateSpoof` (Stand 2026-09-24, Owner-Freigabe nach Regel Nr. 2):
    dieselben Skip-Claims, aber mit direkt lesbarer Server-Wahrheit statt Waffentreffer.
    `live_state.skip.inVehicle` (`IsPedInAnyVehicle`) gegen `GetVehiclePedIsIn == 0` und
    `IsPedInAnyVehicle` serverseitig; `skip.dead` (`IsPedDeadOrDying(ped, true)` oder `IsEntityDead`)
    gegen replizierte Health > 101. Jeweils frischer Claim, 5 s ununterbrochen
    (`skipClaimSpanMs`), dann Ban. **Lokale Fahrzeuge werden clientseitig nie als Claim gemeldet**
    (`NetworkGetEntityIsNetworked`, dafür neu gepinnt): Autohaus-Vorschauen wie `esx_vehicleshop`
    setzen den Spieler in ein nicht vernetztes Fahrzeug, das der Server nie sieht — ohne diese
    Ausnahme ein sicherer Fehlban. Ein Cheat, der zusätzlich `GetVehiclePedIsIn` auf ein lokales
    Handle fälscht, entgeht dem bewusst.
  - `AntiSwimStateSpoof`/`AntiModelStateSpoof`/`AntiAttachStateSpoof` (Stand 2026-09-24, Owner-
    Freigabe nach Regel Nr. 2), gleiches Schema, 5 s: `skip.swimming` gegen serverseitiges
    `IsPedSwimming` (nur zu Fuß); `skip.model` gegen `GetEntityModel % 2^32`, **nur wenn zwei
    Claims hintereinander dasselbe Modell nennen** (ein Character-Creator ist der Replikation immer
    voraus); `skip.attached` gegen `GetEntityAttachedTo == 0`, nur zu Fuß — clientseitig nie
    im Fahrzeug und nie an einen lokalen Parent (Sitz-/Emote-Props), aber ein Attach **ohne** Parent
    zählt, das ist der reine Spoof. Modell-Hashes in Ban-Reasons mit `%.0f`, nicht `%d`: fengari hat
    keine 64-Bit-Integer und wirft bei Hashes über 2^31. **Bewusst nicht gebaut:** Ragdoll (kippt
    im Schusswechsel mehrfach, die Paar-Prüfung setzt einen durchgehenden Zustand voraus),
    `IsPedFalling`/Fallschirm (keine Server-Native), `IsEntityPositionFrozen` (Server-Native
    unverifiziert).
  - `AntiNativeSpoof` (Runtime-Parity-Lane) **ist aus der Resource entfernt (2026-10-22, Owner-Entscheidung nach
    Regel Nr. 2 mit Doppelbestätigung; nur statisch getestet, nicht ausgerollt, kein Livetest).** Die Lane las
    in einer zweiten Laufzeit (V8, `shared.js` als `client_script` im Wails-Manifest) dieselben Natives wie der
    `live_state`-Sampler und verglich sie serverseitig mit Lua. Grund: FiveM tickt jede Script-Laufzeit einer
    Resource in jedem Frame, auch ohne Arbeit. Ein `profiler record`-Mitschnitt (35,7 s, 140 FPS, unobfuskierter
    Build) zeigte pro Frame einen leeren `tick (Wails)` (Median 32 µs, 4,5 ms/s, rund 40 % der Wails-Zeit),
    zusätzlich zum Lua-Tick; die Probe selbst kostete etwa 0,3 ms/s (ein Tick von 160-200 µs im Abstand von
    etwa 1 s). Das zahlte jeder Client jeder Lizenz, auch bei ausgeschaltetem Schalter. Heute: `fxmanifest.lua`
    hat nur `client.lua` als `client_script` (`test-wails-security.mjs` pinnt das), `shared.js` bleibt in `files`
    (andere Resources laden es) und in `ALLOWED_CLIENT_SCRIPTS`, weil ein vor dem Schreiben von `fxmanifest.lua`
    abgebrochenes Update sonst das Gate schließen würde. Server-Handler, Rate-Klasse und Urteil sind gelöscht.
    Der Schlüssel `AntiNativeSpoof` bleibt im Katalog und im Panel (Regel Nr. 4: ausgerollte Resources lesen ihn
    weiter; derselbe Test verlangt, dass die Resource ihn nicht mehr referenziert), bei Resources ab dieser
    Version ist der Schalter wirkungslos. Offen: Schlüssel samt Panel-Schalter entfernen, sobald die Flotte die
    neue Resource hat (Detection-Key-Grenze und Regel Nr. 4 beachten). **Kommt die Lane zurück, kostet jede
    zusätzliche Script-Laufzeit (V8, vermutlich auch C#) wieder diesen Frame-Tick.** Die Lane war nie auf einem
    FXServer gelaufen, ihre Trefferquote ist nie gemessen worden; ihre Tests (`test-runtime-parity.mjs`, Abschnitte
    in `test-server-lanes.mjs` und `test-server-hot-paths.mjs`) sind mit gelöscht, die Historie steht im Git-Log.
  `observeTelemetryDivergence` hat dafuer einen optionalen `spanMs`. Verhaltenstest:
  `scripts/test-server-lanes.mjs` (echte Lua-VM, ausgelieferte Bloecke, gestubbte Welt).
- **Die serverweiten Nebenwirkungen stehen sichtbar am Panel-Schalter, nicht im Tooltip.**
  `AntiRequestControl` schaltet `sv_enableNetworkedScriptEntityStates` ab und trifft damit jedes
  Script, das Entity-Statebags repliziert; das ist aus dem Schalternamen nicht ableitbar. Solche
  Schalter tragen deshalb ein `Server-wide`-Badge und eine sichtbare Warnzeile
  (`DETECTION_WARNINGS` in der Konfigurationsseite). Wer einen neuen Schalter mit Convar- oder
  Engine-Wirkung hinzufuegt, traegt ihn dort ein. **Nur diese** (Owner-Vorgabe 2026-09-27: zu viel
  Text): die Warnzeile ist ein kurzer Satz, alles andere steht im Info-Hint, und noch nie live
  gelaufene Detections zeigen nur das `Beta`-Badge (`UNVERIFIED_DETECTIONS`) statt eines Absatzes.
- **Kundensichtbare Panel-Texte erklären nie, WIE erkannt wird (Owner-Vorgabe 2026-10-07).** Das gilt für
  jeden Text der Konfigurationsseite (`optionDescription`, Labels, Warnzeilen, Pencil-Editoren,
  Abschnittsbeschreibungen) und jeden künftigen Schalter. Erlaubt: gegen welche **Art** Cheat ein Schalter
  gerichtet ist, und was der Owner tun oder erwarten muss (Staff in eine Bypass-Gruppe, vorher auf Staging
  testen, Listen/Pencil, Voraussetzungen wie Version oder Integration, serverweite Nebenwirkungen). Nicht
  erlaubt: Signale, Natives, Schwellen, Zeiten und Zähler, Ausnahmen und bekannte Lücken, interne Begriffe
  (instrumentiert, repliziert, Routing-Bucket, Convar-Namen), Namen von Cheat-Executors und „noch nicht
  gemessen“-Hinweise (dafür gibt es das Beta-Badge). Ein ausführlicher Text hilft einem Cheat-Entwickler
  beim Umgehen genauso wie dem Kunden beim Verstehen; die Mechanik gehört in diese Datei und in
  Commit-Bodies. Dieselbe Grenze gilt für die Docs-Seite (`Panel/apps/web/app/docs`), den Bypass-Editor, die
  Health-Karte, `docs/customer-setup.md` und `discord-bot/src/support-knowledge.js` (dort schon vorher als
  harte Regel). Am 2026-10-07 wurden alle Beschreibungen der Konfigurationsseite und die genannten Stellen
  darauf durchgesehen und gekürzt; ein NoClip-Text, der die Mechanik aufzählte, und ein Docs-Satz, der die
  Fälschbarkeit der Client-Waffenattribution beschrieb, waren über Deploys kurz live. Offen: die ToS
  (`lib/tos-content.ts`) nennen „scheduler files“ als manipulationsüberwachten Bereich — Vertragstext, nicht
  eigenmächtig geändert.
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
    `WaveShieldV4` enthält keine Default-Config (`WaveShield.Config` kommt vollständig aus
    `GET /api/license/<key>/config`, `autoWhiteList.lua` ist nur der Aufsatz). Die Quelle sind die
    Panel-Repos `waveshield-v3/packages/config/src/defaultConfig.ts` und
    `WaveShield_Panel_API_v2/src/defaultConfig.json`; unsere Defaults stammen 1:1 von dort
    (`BlackListedWeapons` 18, `WhiteListedProjectiles` 3, `BlackListedVehicles` 146,
    `BlackListedExplosions` 59; `WhiteListedVehicles`/`WhiteListedPeds`/`WhiteListedObjects`/
    `WhiteListedParticles`/`BlackListedPeds`/`BlackListedObjects` jeweils **leer**). `VehicleWhitelist`,
    `PedWhitelist` und `ParticleWhitelist` sind dort also genauso unbenutzbar wie hier, und
    `BlackListedObjects` deckt WaveShield nur über den immer-an `PreBlackListedObjects`-Pfad ab (die 212
    Props oben). Wer die Whitelists schließen will, muss die Daten selbst erheben; es gibt keine Vorlage.
    **Nicht aus `WaveShieldV4` allein schliessen**, was WaveShield an Listen mitbringt.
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
  Varianten bannen bewusst auf einem einzigen Sample ohne Strike-Serie (2026-08-10 entschieden und in
  `test-wails-security.mjs`/`test-legacy-detection-coverage.mjs` festgepinnt; V6/V10 entfernt, V13/V14
  siehe unten) — haltbar nur, solange der Ped nicht durch eine Übergangsphase läuft. Spawn, Respawn,
  Character-Switch, Fahrzeugausstieg und ein framework-eingefrorener Ped erzeugen exakt die
  Task-/Flag-Kombinationen, die hier als Signatur gelten (landender Ped = `IsPedFalling` +
  `IsPedRunningRagdollTask` + `not IsPedRagdoll`; eingefrorener Spawn-Ped = `IsPedFalling` mit Velocity 0).
  Deshalb gehört `IsEntityPositionFrozen` zur Skip-Menge, und jedes Verlassen des eingeschwungenen
  Zustands — inkl. Ped-Wechsel und dem ersten Zyklus nach dem Policy-Snapshot — armiert ein
  8s-Settle-Fenster, in dem nur die Kontinuitäts-Baselines mitgeführt und keine Variante bewertet wird.
  Die Fix-Richtung ist bewusst „Übergänge ausschließen" statt „Prädikate aufweichen"; wer hier Strikes
  wieder einführen will, kippt eine dokumentierte Entscheidung und muss die beiden Test-Pins mit ändern.
- **V6 und V10 entfernt (V6 Stand 2026-09-20, Begründung `481d2f6`; V10 Stand 2026-10-08, Owner-Entscheidung).**
  Die Einzel-Sample-Entscheidung gilt weiter für V1/V2/V4/V5/V7/V8/V9/V11/V15; V13/V14 siehe unten.
  * **V6 ist gelöscht.** Es bannte auf `IsPedFalling and not GetIsTaskActive(ped, 423)`; Task 423 ist
    `CTaskNMHighFall` (nur **hoher** Sturz), die Signatur war also schlicht Springen. Keine Abdeckung
    verloren: `noClipLegacy` macht denselben Vergleich als `fall-bypass`, mit Ragdoll-Ausschluss und
    Bestätigungsserie.
  * **V10 ist gelöscht (2026-10-08).** Die Signatur (bewegt sich UND fällt UND ragdollt) beschreibt ein
    Stolpern; sie war seit 2026-09-20 über drei aufeinanderfolgende Samples bestätigt und hat trotzdem einen
    Fehlban erzeugt. Die Bewegung selbst sehen die Server-Lanes (NoClip-Raten, `AntiSlowNoClip`); ob V10 einen
    Treffer hatte, den sonst nichts sieht, ist nicht belegt. `NOCLIP_RAGDOLL_MOTION_SAMPLES` und
    `state.ragdollMotionRun` existieren nicht mehr, die Pins verbieten die Rückkehr.
  * **Ein Ragdoll von außen ist ein Übergang (Stand 2026-09-28, von Claude; nach Regel Nr. 2
    autorisiert; nie auf einem FXServer gelaufen).** Geschrieben für V10 (ein Spieler, in dessen Ped ein
    anderer clippte, flog länger als drei Samples). Beim **ersten** Ragdoll-Sample prüft `externalBodyNear`
    die Umgebung der aktuellen und der vorigen Position (~1 s alt): fremder Ped ≤ 2,5 m, Fahrzeug ≤ 8 m oder
    fahrendes Fahrzeug (≥ 5 m/s) ≤ 25 m. Trifft das zu, armiert jedes weitere Ragdoll-Sample dieser Episode
    das 8-s-Settle, höchstens 20 s lang (`EXTERNAL_RAGDOLL_MAX_MS`). **Seit V10 weg ist, schützt es nur noch
    die übrigen Varianten und hat keinen eigenen VM-Test mehr** (statischer Pin in
    `test-noclip-and-telemetry.mjs`); die Pool-Scans beim Ragdoll-Beginn kosten weiter. Kann mit raus, wenn
    ein Livetest zeigt, dass keine verbleibende Variante es braucht.
- **Die direkten `legacyNcStrike`-Fenster hängen an der Poll-Rate, nicht an einer Zahl.**
  `LEGACY_NC_CONFIRM_WINDOW_MS` gilt für die neun Checks, bei denen jeder Sample-Treffer direkt zählt.
  Hergeleitet: `noClipLegacy` pollt 850–1150ms (seit 2026-10-22 1275–1725ms, Fenster 6000), die höchste Schwelle (3) braucht bis zu 2300ms bis zum
  entscheidenden Treffer — ein Fenster nahe dieser Zahl setzt den Zähler bei einem langen Tick jedes Mal
  knapp vor der Schwelle zurück, und die Detection feuert lautlos nie mehr. Der Test pinnt diese
  Ungleichung, nicht den Wert. **Ausdrücklich ausgenommen** sind `displacement-mismatch`,
  `universal-height` und `universal-envelope`: sie gaten auf einen inneren Zähler bzw. eine akkumulierte
  Zeitspanne, ein kurzes Fenster würde deren Serie mitten in der Bestätigung abschneiden.
- **V13/V14: drei Flags, Reset bei Flag 1 und 2 (Stand 2026-10-08, Owner-Freigabe nach Regel Nr. 2;
  nie auf einem FXServer gelaufen).** Jede Anomalie-Probe (zu Fuß, mehr als 5 m über dem Boden, nicht
  springend/ragdoll/im Wasser) zählt als Flag im gemeinsamen `universalWarns`-Zähler (30-s-Fenster).
  Flag 1 und 2 setzen den Ped per `SetEntityCoords` auf `safeCoords` (letzte geerdete Position) zurück,
  ohne Ban. Flag 3 bannt: als V13, wenn die Probe mehr als 10 m von `safeCoords` entfernt ist, sonst als
  V14. Vorher bannte V13 bereits auf der ersten solchen Probe. Der Reset selbst wird seit 2026-12-03 weder von V67
  noch von der OneSync-Teleport-Lane als Teleport gewertet (siehe „Wails' eigener NoClip-Rücksetzer ist kein Teleport“).
- **Script-Teleports und NoClip.** `ObserveInstalledAction` merkt sich das Ziel integrierter Movement-Natives lokal.
  Server-Natives und erlaubte txAdmin-Aktionen mit Ziel senden zusätzlich `wails:movement-rebase` an das betroffene
  Ped. Der Client prüft Server-Herkunft, Sitzungstoken, Sequenz und Ped-Netz-ID; die Marke gilt erst bei einem
  beobachteten Positionssprung zum Ziel. `teleportWaypoint` sendet keine Marke: txAdmin protokolliert dort die Position
  250 ms nach der Anfrage, also vor dem abgeblendeten Sprung; das 8-s-Fenster der Brücke bleibt. Ein Treffer innerhalb von 5 s und 12 m horizontal wird je einmal von
  `legacyNoClipCheck` und V13/V14 verbraucht. Legacy setzt seine Positionsbaselines neu, V13/V14 verwerfen die alte
  Rücksetzposition und warten am Ziel höchstens 3 s auf Boden. Der vorhandene Report-Grant ist davon unabhängig.
  Der serverseitige Fahrzeug-Reportpfad liest einen separaten einmaligen Client-Witness nur für V66 und V125.
  Native-Typ, aktuelle Fahrzeug-Netz-ID, Position, Verbindung und Resource müssen passen. Das Budget beträgt
  vier Reports in 60 s mit eigenem Fenster ab dem ersten verbrauchten Report. Die OneSync-Teleport-Lane verbraucht
  ihren Witness unabhängig. Kommt eine Server-Marke erst nach der Landeprobe an, verbraucht sie keine ruhende Probe;
  dort entschuldigt nur der Report-Grant des Servers. Tests in
  `scripts/test-installed-movement-rebase.mjs`, `scripts/test-txadmin-bridge.mjs` und `scripts/test-server-authority.mjs`.
- NoClip-Proben dürfen den Spielerzustand nicht verändern. Insbesondere kein `SetEntityCoords` als
  Detection-Test. Einzige Ausnahme ist der Flag-Reset von V13/V14 (siehe „V13/V14: drei Flags, Reset bei
  Flag 1 und 2“ unten): er setzt die Position zurück und ist Durchsetzung, kein Test. Einzelne Client-Native-Mismatches brauchen zeitliche Bestätigung; Teleport,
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

### Detection-Key-Grenze (Stand 2026-09-27)

Resources bis `0.3.71` lehnen einen Policy-Snapshot mit mehr als **128** Detection-Keys ab, in
`ingress.js`, `server.lua` und `client.lua`, und zwar durch einen kompletten Auth-Ausfall
(`auth_protocol_malformed`); die Selbstheilung rettet das nicht. Am 2026-09-27 hat der 129. Key
(`AntiNativeHookSpoof`) mit einem Panel-Deploy jeden verbundenen Server offline genommen, Rollback nötig.
Seit `0.3.72` liegt die Grenze bei 1024 (`MAX_POLICY_CONFIGURATION_KEYS`, in beiden Lua-Dateien als
Literal). Jeder neue Detection-Key kommt in `CONFIGURATION_KEYS_SINCE_WIDE_POLICY`
(`packages/types/src/index.ts`); `toLicensePolicySnapshot` schickt ihn nur an Resources ab
`WIDE_CONFIGURATION_MIN_VERSION`. Ohne Versionsangabe gilt „alt“. `test-secure-transport.mjs` prüft das
dateiübergreifend, `policy.test.ts` mit vollem Katalog. **Folge:** Der erste Release ab `0.3.72` muss
aus einem Stand mit der 1024er-Grenze gebaut sein, sonst trifft ein veröffentlichtes Bundle ohne sie
auf ein Panel, das ihm 129 Keys schickt.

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
`IsPrincipalAceAllowed` zur Laufzeit `no` auf `resource.Wails`/`command`, obwohl genau diese ACE beim
Boot nachweislich `true` war (`server.lua` stoppt ohne sie sofort); alle anderen Abfrageformen sagten
ebenfalls `no`. Ein Grant, der beim Boot gilt und später nicht mehr, kann keine Enforcement-Ausnahme
tragen; innerhalb von Wails ist das nicht reparierbar. **Nicht erneut auf ACEs umstellen**, ohne diesen
Befund zu widerlegen. (WaveShield V4 hing ebenfalls nicht an der ACE, sondern zuerst an
`Player(src).state["WS:isBypass"]` aus seinem Backend; Details: `13705cd`, `fb7d564`.)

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

**Bypass-Cache der Gameplay-Lanes: 5 s (Owner-Entscheidung 2026-10-05, vorher 1 s).** `bypassed()` in der
Legacy-Suite merkt sich die Antwort pro Spieler und Scope höchstens `BYPASS_SCOPE_CACHE_TTL_MS`. Eine
Policy-Änderung (`gameplayBypassPolicyGeneration`, also jede Bypass-Gruppe aus dem Panel) und ein Reconnect
(Connection-Epoch) verwerfen den Eintrag sofort; die 5 s betreffen nur ACE-Objekte einer Gruppe, deren
Mitgliedschaft sich zur Laufzeit über `server.cfg`/txAdmin ändert. Die kleingeschriebene
`GetPlayerIdentifiers`-Menge eines Spielers wird pro Verbindung einmal gebaut (`bypassIdentifierSet`,
Schlüssel ist die Connection-Epoch, gelöscht mit ihr in `playerDropped`), weil FXServer die Identifier einer
Verbindung beim Annehmen festlegt. Temporäre `playerConnecting`-Handles (> 65535) werden nie gecacht.

**Gruppenlisten werden nie in place geändert (Stand 2026-10-04).** `hasGameplayBypass` läuft über den
Bypass-Cache der Gameplay-Lanes für jeden Scope jedes Spielers alle 5 s neu und vergleicht
`identifiers`/`detections` deshalb über Sets, die einmal pro Liste gebaut und an der Listen-Tabelle
(weak key) gemerkt werden (`bypassListSet`). Das ist nur exakt, weil `validateRuntimeSettings` jede Liste
frisch kopiert und danach niemand hineinschreibt; `test-server-hot-paths.mjs` pinnt das. Wer eine Gruppe
künftig zur Laufzeit bearbeiten will, ersetzt die Liste durch eine neue Tabelle.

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
- Das Modell erhaelt ausschliesslich das serverseitige Tool `request_human_support` mit einem festen
  Reason-Enum. Das Modell kann keine Guild-/Channel-/Kategorie-/Rollen-IDs waehlen und erhaelt weder
  generisches HTTP/SQL/Code-Execution noch Panel-Schreibtools. Die vorhandenen Wails-API-Aufrufe
  bleiben feste read-only Slash-Commands und werden nicht automatisch Modell-Tools.
- Der Chat-Client (`nvidia-client.js`) spricht jeden OpenAI-kompatiblen Endpoint; die `NVIDIA_*`-
  Env-Namen sind Legacy. Produktiv laeuft seit 2026-10-27 `nvidia/nemotron-3-ultra-550b-a55b` auf
  NVIDIA (der Code-Default; mit dem vollen ~7.600-Token-Prompt 15-17 s pro Antwort, Handoff-Tool
  funktioniert, Prod: `NVIDIA_MAX_RETRIES=4`, `NVIDIA_TIMEOUT_MS=60000`). Vorher lief
  `nvidia/nemotron-3-super-120b-a12b`; NVIDIA beantwortet es (wie `nemotron-nano-3-30b-a3b`,
  `kimi-k2.6`, `mistral-large-2-instruct`) inzwischen mit 404 „Function … Not found for account“,
  obwohl es in `/v1/models` noch steht; laut Owner antwortete der Bot deshalb etwa eine Woche lang
  nicht (seit wann NVIDIA es abgeschaltet hat, ist nicht belegt).
  `z-ai/glm-5.3(-flash)` und `deepseek-ai/deepseek-v4.1-flash` nehmen Anfragen an, antworten aber
  gar nicht (Timeout schon bei „Say hi“ mit 8 Tokens). Funktionierende Ausweichmodelle am
  2026-10-27: `nvidia/nemotron-3.5-lightning-30b-a3b` (~11 s), `nvidia/nemotron-3.5-super-vl-120b-a12b`
  (~28 s). Bei einem Ausfall zuerst eine Mini-Anfrage pro Modell vom Bot-Host aus schicken (404 vs.
  Hängen unterscheiden), nicht am Prompt suchen. Der Bot laeuft auf dem Panel-Host unter
  `/home/wails-bot` als systemd-Dienst `wails-bot.service` (seit 2026-11-10, `enabled`, `Restart=always` mit
  Backoff bis 15 min; Neustart und Log: `systemctl restart wails-bot`, `journalctl -u wails-bot -f`), nicht als
  Container. Davor lief er in einer tmux-Session und blieb nach jedem Hoster-Neustart offline (VM-Poweroffs am
  2026-11-10), weil nichts ihn wieder startete.
  Gemini (`https://generativelanguage.googleapis.com/v1beta/openai`, verworfen 2026-09-23) hat im
  Free-Tier nur 20 Anfragen pro Modell und ist sonst 20-80 s langsam bzw. 503. Nur `*.nvidia.com`
  bekommt `chat_template_kwargs` (Gemini lehnt das Feld mit HTTP 400 ab), alle anderen
  `reasoning_effort: "minimal"`. Ein Timeout wird nie wiederholt, 429/5xx/Netzwerkfehler schon; ein
  404 auch nicht (die Fehlermeldung im Log lautet dann `rejected the request (HTTP_404)`).
- Aufrufe verwenden standardmaessig 30 (maximal 100) Discord-Nachrichten Kontext, 8192
  Ausgabetokens und 120 Sekunden Timeout (Prod: 60 s, Mindestwert der Config 60 s). Ein
  `finish_reason: length` wird hoechstens zweimal mit einer serverseitigen Fortsetzungsanweisung
  weitergefuehrt. Im Ticket wird waehrenddessen eine Platzhalternachricht angelegt und danach
  bearbeitet; laengere Antworten werden begrenzt auf mehrere Discord-Nachrichten aufgeteilt statt
  nach 1900 Zeichen mitten im Satz abgeschnitten.
- **`src/support-knowledge.js` enthaelt nie Detection-/Schutz-Interna** (Funktionsweise, Schwellen,
  Transport, Selbstschutz): nur Links, Setup und Faehigkeiten auf Kategorie-Ebene. Das Modell soll
  Nachfragen dazu ablehnen; `test/support-knowledge.test.js` sucht Interna-Begriffe und prueft, dass
  genau die Preise aus `plans.ts` genannt werden (siehe naechster Punkt). Der Text ist seit 2026-10-21
  eine Funktion (`buildSupportKnowledge(now)`, `ai-support-service.js` baut den System-Prompt pro
  Anfrage): Setup, Dashboard-Seiten, Bypass, Script-Integrationen und Fehlerbilder stehen darin, die
  Konsolenbefehle und ACE-Namen gleicht der Test mit der Docs-Seite ab. Nicht aufnehmen: Escrow-Support
  (aendert sich mit dem naechsten Resource-Release), Standard-Konfiguration neuer Lizenzen und alles,
  was noch nicht ausgerollt ist (Anti ESP, Ban-Hologramm: der Test pinnt ihre Abwesenheit, erst mit dem
  Release aufnehmen). Seit 2026-10-21 zusaetzlich: Spieler-Rauswurfmeldungen, Webhook-Anleitung,
  Datenschutz-Zusammenfassung, Deinstallation, Konto, Wegweiser durch die Configuration-Seite und
  Einstellungs-Glossar. Die Adresse des Lizenzservers (`ingress.wailsac.eu`) nennt der Bot bewusst nicht
  und eine Regel verbietet private/interne Infos (Owner-Vorgabe 2026-10-21, der Test pinnt beides). Der Test
  gleicht die zitierten Meldungen mit `server.lua`, Tabs, Abschnitte, Einstellungs-Labels, Listen- und
  Webhook-Namen mit der Configuration-Seite und die Aufbewahrungsfristen mit `/privacy` ab; aendert
  sich dort ein Text, muss der Bot-Text nachgezogen werden. Bewusst offen (Owner-Wissen, der Bot sagt
  „weiss ich nicht“): Windows/Linux, offiziell unterstuetzte Frameworks, Betrieb neben anderen
  Anticheats, Reaktionszeiten, Wiedereroeffnung des Shops.
- **Lizenzen sind nicht kaeuflich (Owner-Entscheidung 2026-10-09, nach Rueckfrage; nur Frontend,
  nicht ausgerollt).** Bisher hat niemand gezahlt. `/shop` und `/dashboard/shop` zeigen nur noch
  „not for sale right now“ mit Discord-Link, Preise/Zahlarten sind aus Landingpage, Footer, Nav, Ticker
  und Bot-Wissen entfernt. **Nur ausgeblendet:** `plans.ts`, `payments.ts` (Heleket) und
  `checkout-dialog.tsx` bleiben im Code; der Checkout-Endpunkt ist serverseitig weiter erreichbar und
  liefert nur `payments_not_configured`, solange `HELEKET_*` leer ist. Wieder verkaufen heisst
  `plan-grid.tsx`, `dashboard/shop/page.tsx`, ToS Abschnitt 3 und `support-knowledge.js` zurueckbauen.
  Neue Seite `/privacy` (`lib/privacy-content.ts`), Footer-Link, ToS ohne Kauf-/Refund-Klauseln.
  **Bewusst kein Impressum (Owner-Entscheidung 2026-10-09)**; `/privacy` nennt deshalb nur den
  Discord-Ticketweg als Kontakt. Ob das fuer Art. 13 DSGVO und § 5 DDG reicht, ist offen und nicht
  geprueft. Die Datenschutzseite stuetzt sich auf `docs/datenschutz-bestandsaufnahme.md`; Hoster und
  Cloudflare-Rolle sind dort als ungeklaert vermerkt und stehen auch auf der Seite nur allgemein.
  **Startseite und `/shop` werben seit 2026-10-29 (Owner-Auftrag, nicht deployt) fuer die Gratis-Testphase
  und zeigen die Beta-Preise** (15/30/80 € aus `plans.ts`, `lib/trial.test.ts` vergleicht) neben den
  erwarteten Preisen nach der Beta (15–20/40/120 €, als „nicht final“ markiert, Owner: „oder zumindest
  irgendwie so“). Texte nur in `components/landing/copy.ts` (`trial`, `pricing`, `trialParagraphs` an der
  Lizenz-FAQ), gerendert werden sie nur bis `TRIAL_ENDS_AT` (`lib/trial.ts`): danach zeigen Startseite,
  FAQ samt FAQPage-Daten und `/shop` von selbst wieder den „not for sale“-Stand ohne Preise. Der Shop bleibt
  zu, kein Kaufversprechen. `/dashboard/shop` ist unveraendert.
- **Gratis-Testphase (Stand 2026-10-03, Owner-Entscheidung).** `/trialsetup` postet einen Button;
  ein Klick holt über `POST /internal/trial-keys` (`apps/server/src/routes/trial-keys.ts`) einen
  TRIAL-Redemption-Code. Auth ist ein eigenes Shared-Secret `TRIAL_KEY_BOT_SECRET` (Panel und Bot),
  bewusst **kein** `/v1`-API-Key: den kann sich jeder Kunde selbst erzeugen. Der Code ist 1 h
  einlösbar (`RedemptionKey.redeemBy`), die Lizenz endet für alle fest am Kampagnenende
  (`licenseExpiresAt`, Default `2026-12-31T23:59:59+01:00`, `TRIAL_CAMPAIGN_ENDS_AT`), danach
  antwortet der Endpunkt 410. Pro Discord-ID höchstens 3 eingelöste Trials, und solange ein Code
  offen ist, liefert ein weiterer Klick denselben Code (Advisory-Lock pro Discord-ID). Der Bot
  verlangt die Verified-Rolle und ein Discord-Konto ab `TRIAL_MIN_ACCOUNT_AGE_DAYS` (Default 7).
  Am Ende läuft die Lizenz einfach ab wie jede andere (`license_expired`, Gate zu, Spieler fliegen);
  das ist so gewollt, die Server-Owner sind selbst zuständig.
  **Verlängert bis Silvester (Owner-Entscheidung 2026-10-27):** Dankeschön an die Community, die
  Beta-Phase endet nach Neujahr, danach wahrscheinlich ein Sale (angekündigt ohne Datum oder
  Betrag; das Bot-Wissen nennt es genauso, ein Test verbietet Zahlen in dem Satz). Am selben Tag
  ausgerollt: `TRIAL_CAMPAIGN_ENDS_AT` steht in den `.env.production` der laufenden Releases (Deploys
  kopieren die Env des laufenden Server-Release), nur `server` neu erstellt, und die 52 schon
  eingelösten Kampagnen-Lizenzen plus 67 Trial-Keys per DB von 31.10. auf 31.12. gesetzt (Backup
  `/srv/wails-panel/backups/trial-extend-20261027T152127Z.dump.gz`). **Eine Lizenz trägt ihr Ende ab
  dem Einlösen selbst**: eine Verlängerung braucht immer auch dieses DB-Update, sonst laufen die
  bestehenden Trials zum alten Datum ab. **Das Datum steht an drei Stellen:** `DEFAULT_CAMPAIGN_ENDS_AT`
  in `trial-keys.ts` (in Prod gewinnt die Env), `TRIAL_ENDS_AT`/`TRIAL_END_EN`/`TRIAL_END_DE` in
  `discord-bot/src/support-knowledge.js` und `TRIAL_ENDS_AT` in `Panel/apps/web/lib/trial.ts` (dazu die
  Datumstexte in `components/landing/copy.ts`); `support-knowledge.test.js` und `lib/trial.test.ts`
  vergleichen sie und die Datumstexte. Alles, was der Bot zur Testphase sagt (Wissen, `/licensede`, `/licenseen`, Trial-Panel),
  leitet sich daraus ab. **Das Trial-Panel im Discord pflegt sich selbst:** der Bot merkt sich jedes
  gepostete Panel in `data/trial-panels.json` (ein älteres findet er einmalig per Scan der lesbaren
  Textkanäle), bringt es beim Start und alle 10 min auf den Stand der Kampagne und schaltet den Button
  nach dem Ende ab („Trial ended“). Ein nicht editierbares Panel bleibt in der Liste und wird erneut
  versucht, ein gelöschtes fällt raus.
- **Support nur noch über Discord (Owner-Entscheidung 2026-10-04).** Panel-Chat und Panel-Tickets
  sind entfernt (Seiten, Sidebar, Routen, Cleanup-Job). Die Tabellen `Ticket`/`TicketMessage`/
  `TicketTranscript`/`ChatMessage` und `User.chatMutedUntil` bleiben in der DB (Regel 4: keine
  verengende Migration), es liest und schreibt sie nur niemand mehr.
- **Customer-Rolle (Stand 2026-10-04, Owner-Entscheidung).** `customer-role-service.js` hält die
  Rolle `CUSTOMER_ROLE_ID` (Default `1507720359284051978`) auf genau den Discord-Konten, die
  `GET /internal/customer-discord-ids` (`apps/server/src/routes/customer-discord-ids.ts`, gleiches
  Secret wie die Trial-Keys) liefert: das Discord-Konto (`Account.providerId = "discord"`) jedes nicht
  gebannten Users, dem eine nicht gebannte, nicht abgelaufene Lizenz gehört (Trial eingeschlossen).
  Sync alle `CUSTOMER_ROLE_SYNC_MINUTES` (5), beim Join sofort aus dem letzten Stand. Das Panel ist die
  Autorität; von Hand vergebene Customer-Rollen ohne Lizenz nimmt der nächste Sync wieder weg. Keine
  Panel-Antwort heißt „nichts ändern“, und eine leere Liste entzieht niemandem die Rolle.
- **Staff-Zugriff auf Tickets (Stand 2026-10-29, von Claude; nicht ausgerollt).** Jede Rolle aus
  `SUPPORT_ROLE_IDS` und `ADMIN_ROLE_IDS` bekommt in jedem Ticket View/Send/Read/Attach/Embed; Support-
  Rollen werden bei Human-Tickets und beim Handoff gepingt und gelten als Staff (`isStaff`: Close,
  `/closeall`, Panels, `/wails`). Neue Rolle = Eintrag in der Env-Liste und Bot-Neustart: `initialize()`
  gleicht beim Start alle offenen Tickets aus `data/tickets.json` ab und ergänzt fehlende Overwrites
  (nur hinzufügen, nie entfernen; eine aus der Env gestrichene Rolle behält ihre Overwrites in
  bestehenden Tickets). Eine Rolle, die es in der Guild nicht gibt, oder ein fehlgeschlagenes Edit wird
  geloggt und hält den Start nicht auf. Der Ping erreicht eine Rolle nur, wenn sie erwähnbar ist oder der
  Bot „Alle Rollen erwähnen“ hat. Owner-Auftrag 2026-10-29: `1565079619512836136` soll in
  `SUPPORT_ROLE_IDS` (Prod-Env noch nicht geändert).
- Benoetigte Gateway-Intents: Guilds, GuildMembers, GuildMessageReactions, GuildMessages und
  MessageContent. Keine Administrator-Rolle verlangen; `ManageChannels` nur fuer Tickets/Handoff,
  `ManageRoles` nur fuer Verifikation und die Customer-Rolle, dazu View/Read/Send/Embed/Attach.
- Bot-Regressionen liegen unter `discord-bot/test/` und muessen Ticket-Erstellung, Close,
  Verifikation, Owner-/Staff-Filter, natürliche Uebergabe, Handoff-Race, Move-Fehler, Prompt-
  Injection und Human-Silence abdecken.

## Arbeiten an `client.lua`: fünf bestätigte Fallen

  **Ausnahme Bot (Owner-Entscheidung 2026-10-21, nicht ausgerollt):** der Wissenstext des Discord-Bots
  nennt die Preisliste aus `plans.ts` wieder (1 Monat 15, 3 Monate 30, Lifetime 80 EUR, API-Upgrades
  5/10/20 EUR), sagt aber ausdruecklich, dass der Shop geschlossen ist; keine Zahlarten, Rabatte oder
  Kaufversprechen. Aendert sich `plans.ts`, schlaegt der Bot-Test fehl, bis der Text nachgezogen ist.
  Die Website zeigt die Preise seit 2026-10-29 nur waehrend der Testphase (siehe „Lizenzen sind nicht kaeuflich“).
Diese haben jeweils schon einmal echten Schaden angerichtet (False-Bans auf jedem Join, eine
Resource, die gar nicht mehr lädt, bzw. eine Detection, die lautlos nie wieder auslöst). Vor jeder
Änderung an `client.lua` gegenprüfen:

1. **200-aktive-Locals-Grenze pro Function.** Die fusionierte Datei ist aus Compiler-Sicht EINE
  **Ausbau 2026-10-21 (Owner: „alles was geht, keine privaten Infos“):** Seiten-Details, Team-Rechte,
  Feinjustierung gegen Fehlalarme (`ClientReviveEvent`, Stift-Symbole, leere Whitelists), empfohlene
  Einfuehrung, Schalter-Leitfaden, Discord-Server (Customer-Rolle, Tickets), Glossar und die Folgen eines
  Lizenzablaufs (Schutz schliesst, Spieler fliegen; wichtig fuer Trial-Server am 31.10.). Der Leitfaden
  stuetzt sich auf die kundensichtbaren Hinweise der Configuration-Seite (`optionDescription`): der Test
  leitet die Schalter von dort ab und verlangt, dass jeder im Leitfaden steht (neue Hinweise zwingen zum
  Nachziehen; nicht ausgerollte stehen in der Ausnahmeliste des Tests). Bewusst ohne Cheat-, Menue- oder
  Executor-Namen (der Test pinnt das, auch wenn ein Panel-Hinweis sie nennt). Der Text ist ~32 KB gross
  (ca. 8k Tokens pro Antwort); waechst er weiter, sollte der Bot nur die zur Frage passenden Abschnitte laden.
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
   **Luraph v15.1 ist der einzige Standard (Owner-Entscheidung 2026-10-09, weil v14 öffentlich entschlüsselt
   wurde; die v14-Makros und der Konverter sind entfernt).** Die drei Quellen (`client.lua`, `server.lua`,
   `shared.lua`) sind in v15-Syntax geschrieben: pro Funktion `function(...) LPH_ATTRIBUTES(VM(NONE)) ... end`
   (kein Virtualisieren, früher `NO_VIRTUALIZE`) bzw. `LPH_ATTRIBUTES(PRESET(FAST))` (bleibt in der VM, nur
   leichtere Sicherheitspässe, früher `JIT_MAX`), dazu `LPH_ATTRIBUTES(ERROR_HANDLING(false))` als erste
   Anweisung der Datei; `clientloader.lua` hat keine Attribute. Ein **markierter Dev-Shim** am Dateianfang
   (`-- BEGIN LPH DEV SHIM` … `-- END LPH DEV SHIM`) definiert `LPH_ATTRIBUTES`/`VM`/`PRESET`/`ERROR_HANDLING` als
   No-ops (nur wenn `LPH_OBFUSCATED` fehlt) sowie `NONE`/`FAST` als `false`, damit unobfuskierte Läufe (Dev-Build,
   Tests, Bench) funktionieren; v15 reserviert diese Namen, der Build entfernt den Shim deshalb aus dem Upload.
   **Wichtig für den Dev-Shim:** (1) `NONE`/`FAST` müssen definierte Globals sein: ein Lesezugriff auf ein
   undefiniertes Global löst nach dem Bootstrap das öffentliche `deny`-Tor aus, und `deny` trägt selbst einen
   Attribut-Aufruf, was endlos rekursiert (so im Bench gesehen). (2) Es sind Globals und keine Locals, weil
   `client.lua` und `server.lua` am 200-Locals-Limit stehen. (3) Im unobfuskierten Lauf ist jeder Attribut-Aufruf
   ein echter Aufruf mit Global-Zugriff; die Prüfung `chunkEnvironmentGuard` mit `_ENV = nil` testet der Vektor
   deshalb mit lokalen Attributnamen (im obfuskierten Build gibt es diese Aufrufe nicht mehr). Der Dev-Build ist
   gegen einen böswilligen `_ENV = nil` damit schwächer als der obfuskierte; der Dev-Build wird nie ausgeliefert.
   Gemessen im echten FXServer-Lua (`scripts/luraph-bench`, `tune.mjs`): virtualisiert 13,6x; `PRESET(FAST)` 7–9x;
   `VM(NONE)` 1,4x; `VM(NONE)` + alle Transformationen 4,0x, `VM(NONE)` + `EXTRACT` 1,8x; `ONYX` mit FAST 19x,
   `SECURE` 49x; Init einer Bench-Datei 462 ms (v15 lädt langsam, relevant für `shared.lua` pro Resource).
   Rauschen ±5 % im Mittel, bis ±30 % pro Zelle. Die v15-Ausgabe läuft **nicht** außerhalb von FiveM
   (Endlosschleife). Offen: Verhalten von `_G`/`_ENV`-Änderungen unter dem erzwungenen Static Environment
   (Smoke-Test), Bundle-Größe gegen 12/18 MiB, Frame-Spitzen im Spiel.
   **Der Zyklus-Body von `legacyMain` trägt `PRESET(FAST)`** (`Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
   ...`, Owner-Entscheidung 2026-10-09, wie schon `aimBot` und `executorDetection`): der größte virtualisierte
   Posten des Clients, bleibt in der VM, nur die zusätzlichen Bytecode-Security-Passes entfallen. Sicherheitsstufe
   bewusst für Laufzeit gesenkt. Yields mitten im Body wurden **nicht** gebaut: das Fence-Crossing muss aus der
   Funktion kommen, die das Ticket genommen hat (`record.ticketCaller`), und ein rohes `Citizen.Wait` im Body
   würde die Atomarität aufheben, auf der die Fence-Prüfung am Zyklusanfang beruht.
   **Der Build erzeugt die Upload-Dateien automatisch.** `npm run build:resource` (prod) schreibt die vier
   Upload-Eingaben nach `dist/luraph-v15/` (die drei Quellen ohne Dev-Shim, `clientloader.lua` unverändert); fehlen
   die Shim-Markierungen, steht noch ein v14-Makroaufruf oder fehlt die Datei-Attributzeile, bricht der Build ab.
   `dist/Wails` behält die unobfuskierten Originale mit Shim: wer vergisst, die Luraph-Ausgabe einzusetzen,
   scheitert an der Obfuskations-Prüfung statt eine unobfuskierte Datei auszuliefern. Der Upload selbst bleibt ein
   manueller Web-UI-Schritt (`dist/Wails/OBFUSCATION-TODO.txt` beschreibt Node und Einstellungen).
   **Gemessen am Heartbeat (2026-10-09, `bench:client`, Instruktions-Proxy, nicht obfuskiert):** der Thread
   kostet ~4,3k Instruktionen/s, davon nur ~100 virtualisiert; der größte Frame (~46k) besteht zu 2/3
   aus dem Config-Fingerprint-Walk (unvirtualisiert, nur bei Neuberechnung) und zu knapp 1/4 aus Poly1305.
   Weitere Einsparungen wären Abschwächungen, keine Optimierung. Der Owner hat sie am 2026-10-09 ausdrücklich
   für den Fingerprint gewählt: Wiederverwendung jetzt bis zu vier Heartbeats in Folge (vorher zwei), Neuberechnung
   mit Wahrscheinlichkeit 1/4 (vorher 1/3); eine manipulierte Config fällt damit nach höchstens fünf Heartbeats
   (~25 s, vorher ~15 s) auf, Neuberechnungsanteil von etwa 47 % auf etwa 30 %. Geschätzter Gewinn nur ~1 % der
   Client-Instruktionen (unvirtualisiert). Bei `legacyMain`/`noClipLegacy` besteht der Löwenanteil aus den
   Native-Reads der Detections selbst (je Worker bewusst eigene Reads, damit die Fences unabhängig bleiben);
   verlustfrei kürzbar war dort nichts, ein Eingriff ginge nur über Takt oder Gating (Falle 5).
   **Der `liveState`-Sampler trägt `PRESET(FAST)` (Owner-Freigabe 2026-10-10).** Er ist das einzige strikt
   periodische Element des Clients (1/s ohne Jitter, sichtbar als regelmäßiger Puls im Resmon, ~0,35 ms plus ~0,6 ms
   für das Paket durch die NUI, das Paket ist Engine-Übergang und nicht optimierbar). Nur der Sampler-Body
   (`Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))`) wird leichter; Werte und Reihenfolge bleiben, ein
   Aufteilen in zwei 500-ms-Hälften wurde bewusst nicht gebaut (Position und Gesundheit kämen aus verschiedenen
   Zeitpunkten, die Server-Lanes vergleichen genau diese Werte mit OneSync). Gepinnt in `test-wails-security.mjs`.
   **Lua-GC steht fest auf `incremental`, Pause 200, stepmul 10, stepsize 13 (Owner-Entscheidung 2026-10-25, vorher Pause 600
   seit 2026-10-10 und 800 seit 2026-10-09; nicht ausgerollt).** Grund: die
   DevMode-Aufnahme vom 2026-10-25 zeigt mit Heap- und GC-Markern, dass Pause 600 den Heap von ~16,5 MB auf ~98 MB wachsen lässt und
   das Zyklusende alle ~41 s 150–165 ms Wails-Zeit kostet (siehe „Hänger-Diagnose und zwei weitere Teilungen“, Punkt (e)). Im Modell
   sinkt der schlimmste Tick mit Pause 200 auf ~26–35 ms, ein Zyklus alle ~8 s, etwa 15 % mehr GC-Zeit gesamt. **Gemessen mit Pause 200
   und stepmul 100** (Luraph, DevMode, 196 s): Heap 16,4 → 33 MB, ein Zyklus alle 8,8–9,7 s, sein Ende kostet einen einzigen Tick von
   35–40 ms; Zeit in diesen Ticks 4,1 ms/s (mit Pause 600 waren es 3,7 ms/s). Ursache des Klumpens: Lua 5.4 rechnet die GC-Schuld eines
   Ticks in Arbeitseinheiten (`stepmul` × Bytes/16); ein Wails-Tick allokiert ~80 KB, das deckt fast den ganzen Zyklus (Markieren und
   Sweep) in einem Tick ab. **Deshalb stepmul 10:** im Modell (echtes Lua 5.4, 1,7 MB/s, 22 Ticks/s) fällt der schlimmste Tick von 21 auf
   8 ms (stepmul 5: 5 ms), die GC-Zeit gesamt bleibt gleich, die Heap-Spitze steigt von 34,0 auf 35,6 MB. Der Lua-Hinweis „unter 100
   wird der Kollektor zu langsam“ trifft hier nicht zu: der Zyklus endet im Modell nach ~2,4 MB Allokation. In FiveM ungemessen. Der Text darunter
   beschreibt die Messung vom 10.10., die zur Pause 600 geführt hat. Eine F8-Profiler-Aufnahme des obfuskierten Builds zeigte etwa eine
   3–14-ms-Pause pro Sekunde in zufälligen Wails-Messpunkten und keine in anderen Resources. Ein Vergleich vier
   Einstellungen in einer Session (je ~37 s, ein Lauf): Pause 400 hatte ~40 % weniger Zeit in Ticks über 3 ms als
   FiveMs Standard, `generational` nichts, feine Schritte größere Ausreißer (33–48 ms); 800 war nicht besser als 400,
   der Owner wählte 600 (der Wert selbst ist nicht gemessen): eine Collection startet erst beim Sechsfachen des Überlebenden.
   `client.lua` setzt das beim Laden über das früh gecapturte `Trusted.collectgarbage` (`incremental`, 600, 100, 13);
   es betrifft nur den Lua-State dieser Resource. **Kosten:** der Heap darf bis auf das Sechsfache seiner Grundgröße
   wachsen, die Grundgröße ist ungemessen. Im DevMode schreibt der Client dafür jede Sekunde-Probe `gc probe: heap …KB`
   in die Dev-Konsole. Ist der Speicher bei Kunden ein Problem, ist `600` in dieser einen Zeile zu senken.
   Ob das GC wirklich die ganze Ursache der Spitzen ist, ist **nicht** bewiesen; die Messung zeigt nur, dass die
   GC-Einstellung sie verschiebt. Der übrige Aufwand (Zyklus-Bodies, Watchdogs, Startspitzen direkt nach dem Join)
   bleibt.
   Upvalue-**Namen** werden von Luraph gestrippt – nichts darf Zellen über ihren Namen identifizieren (siehe die
   positionsgebundene Bindung der `callbackA/B/C`-Zellen in `internalAddEventHandler`).
   **Auch der Call-Stack ist unter Virtualisierung nicht beobachtbar:** `debug.getinfo(2)` liefert
   Luraphs Dispatcher-Closure, nie die aufrufende Wails-Funktion. Der Gameplay-Cycle-Fence nutzt deshalb
   die Coroutine als Autorität (`ownerThread == runningThread`, der Owner-Slot muss weiterhin eine echte
   registrierte Funktion halten) – eine Eigenschaft jeder virtualisierten VM, kein v15-Sonderfall.
   Bewusst aufgegeben: zu bemerken, dass eine *andere Funktion innerhalb des bereits besessenen
   Coroutine* den Fence betritt. Ein `if LPH_OBFUSCATED then überspringen` ist ausdrücklich verworfen –
   es legt die Schicht für 100% des Produktivtraffics still. Ebenso: Luraph deaktiviert `string.dump`
   funktional; ein Fehlschlag dort darf nur über die Identitätsprüfung der Primitive verziehen werden,
   nie über ein pauschales `if LPH_OBFUSCATED then return true end`. Vor jedem neuen Stack- oder
   Closure-Introspektions-Check dieselbe Frage stellen, sonst ist es der nächste Massen-Fehlalarm.

   **Welche Blöcke wie behandelt werden.** Messreihen und Herleitung stehen in den Commits (`91b11e1`,
   `d498fa4`, `7a48f1e`, `5ccd65b`, `55f9cfe`, `521b77d`, `49a78f1`, `f90acca`, `97bcee3`, `8717854`) und
   im Archiv.
   - **`PRESET(FAST)`** lässt den Block in der VM und senkt nur die Bytecode-Security-Passes. Er steht auf
     hochfrequenter, geteilter Sicherheitsinfrastruktur ohne Detection-Semantik: Gameplay-Cycle-Fence
     (am häufigsten ausgeführt: `aimBot` und `executorDetection` je 75–135ms solange ihre Policy an ist,
     die übrigen Gameplay-Worker ~2s), Native-Exec-Watchdog, globaler Integritäts-Watchdog (`globalIntegrityWatchdog`),
     `privatePinnedNative` und `native` (sie lösen nur einen Namen auf und `pcall`en ihn),
     `verifyTrustedPublicClosures`, `restoreNamedUpvalue` und der aktive Mess-Tick des optionalen
     Native-Watch. **Ausdrücklich nicht `VM(NONE)`** — weder für Fence/Watchdogs noch für den
     Native-Dispatcher: devirtualisiert
     wäre er das Wertvollste im Chunk zum Auffinden und Stubben, ein Patch dort legt alle Detections auf
     einmal still.
   - **`PRESET(FAST)` reicht bei engen Rechenschleifen nicht** (jede Elementaroperation bleibt ein
     VM-Dispatch; `detectionConfigFingerprint` kostete damit 7,783 ms pro Heartbeat). Deshalb stehen auf
     **`VM(NONE)`**: clientseitig `detectionConfigFingerprint`, die Ledger-`validateSequence` und
     die sieben Poly1305-Funktionen (`polyBytesToLimbs`, `polyLimbsToBytes16`, `polyClampR`, `polyBlock`,
     `polyLimbsGE`, `polyLimbsSub`, `poly1305Mac`) sowie `Trusted.poolNewEntities` (reine Set-Differenz
     über einen Game-Pool für die Monitor-Pool-Scans; das Urteil über die neuen Entities fällt im
     virtualisierten Aufrufer); serverseitig dieselben sieben Poly1305-Funktionen
     (der MAC läuft dort pro Heartbeat pro Spieler und ist nicht cachebar). Kriterium für diese Ausnahme:
     **kein Geheimnis und keine Detection-Semantik** (ungeschlüsselter Hash über Policy, die der Server
     ohnehin hält; struktureller Sequenz-/Seal-Walk; RFC-8439-Arithmetik, deren Sicherheit im
     serverseitig ausgestellten Einmalschlüssel liegt). Virtualisiert bleibt alles, was *entscheidet*:
     Tamper-Witnesses, Enforcement-Pfade und die Detection-Bodies. Wer eine dieser Funktionen zurück auf
     `JIT_MAX` stellt, holt sich Faktor 13–15 auf dieser Strecke zurück.
   - **`VM(NONE)` nur für Rechnen und Vergleichen (Owner-Entscheidung 2026-10-22; Anlass: Luraph-Support nannte
     `VM(NONE)` praktisch unobfuskiert; auf keinem Luraph-Build gelaufen).** Erlaubt ist `VM(NONE)` nur noch (a) für
     Code, der viel rechnet (Poly1305, Config-Fingerprint samt `visit`/`orderedKeys`, `validateSequence`, die Mengen-
     und Eviction-Schleifen, Base64/Hex, Zeit-Arithmetik und `normalizeWeaponHash` am Server, `CL.hash`) und (b) für
     Code, der gespeicherte Originale mit dem Jetzt-Zustand vergleicht oder seine eigene Closure untersucht und
     deshalb nicht virtualisiert sein darf (`debugProbe`, der `string.dump`-Test, `chunkEnvironmentGuard`, die
     upvalue-freien `deny`-Stubs, `sameObject`, `keyText`, `wrappedCallback`, dessen Upvalue-Kopien der Watchdog
     positionsweise liest, siehe Falle 3). **Alles andere ist mindestens `PRESET(FAST)`.** Das sind 24 Stellen in
     `client.lua` und 13 in `server.lua`; **`shared.lua` hat keine mehr** (vorher 57, die komplette Durchreich-Schicht
     der Event-/Thread-/Native-Wrapper und Hooks, die in jede Kundenresource kopiert wird und für jeden lesbar ist).
     `scripts/test-client-glue-classes.mjs` hält die Liste fest: eine neue `VM(NONE)`-Funktion fällt dort auf und
     muss mit ihrem Grund eingetragen werden; `test-shared-installer.mjs` verbietet `VM(NONE)` in `shared.lua`.
     **Preis (Bench, `bench:server --resources 40 --players 16`, nur der Server-Zweig von `shared.lua`):** die
     gewichtete Last der Schicht verdoppelt sich (etwa 41k auf 80k Einheiten, gewichtet 13,6/8/1,4), grob +1 ms/s je
     40 Resources am Server, hochgerechnet etwa +5 ms/s bei 200 Resources mit dem synthetischen Verkehr des
     Benchs. **Der Client-Zweig (Event-Wrapper, Native-Hooks, `Citizen.InvokeNative`-Guard auf dem Spieler-PC) ist
     nicht gemessen;** dort wird jeder Aufruf durch die Schicht etwa 5,7-mal teurer und die Kosten wachsen mit dem
     Event-Verkehr der Resource. **Nicht in Tests prüfbar, nur am Luraph-Build:** die Aufrufer-Suche und die
     Herkunftsprüfung gehen die Frames durch (`for level = 3, 100`); virtualisierte Wrapper liefern dort Luraphs
     Interpreter-Frames statt der Wrapper. Vor einem Release also Join, Events zwischen Resources, Hooks und
     `AntiCodeInjection` (Fehlalarme!) auf einer Box mit Luraph-Build prüfen (TODO.md). Rückweg bei Fehlalarmen:
     in `shared.lua` die betroffene Funktion wieder auf `VM(NONE)` stellen, den Test dafür anpassen (seit 2026-11-05 trägt
     `shared.lua` keine Attribute mehr; dieser Rückweg bräuchte sie samt Dev-Shim neu und griffe nur mit `--legacy-luraph`).
     **Nicht auf FAST gestellt:** die Mathe-Schleifen. Auf FAST kostet der Client dort etwa +19 % Lua-Last
     (11.663 Instruktionen/s, +1,9 ms/s), und der Config-Fingerprint hat auf `JIT_MAX` 7,8 ms pro Neuberechnung gebraucht.
   - **Alles, was messbar Last trägt, läuft in Client und Server `PRESET(FAST)` (Owner-Auftrag 2026-10-22: „so viel
     wie es geht, nicht nur die shared“; auf keinem Luraph-Build gelaufen).** Gemessen wurde mit dem Bench, jede
     voll virtualisierte Funktion nach Instruktionen pro Sekunde sortiert (Skript-Idee: `bench:client` mit
     `BENCH_FT=1` und der Klassenzeile `ft virt|jit|novirt`, `bench:server` mit `BENCH_FT=1 BENCH_TOPF=400`).
     **Server:** 59 Funktionen (alles ab etwa 100 Instruktionen/s; die größten sind `scanVehicleTelekinesis`,
     der 250-ms-Spielerloop, `judgeReplicatedPlayerState`, `sampleBlink`, `recordVictimHistory`,
     `scanVehicleHijack`, `findPedLaunch`, `sanitizeClientLiveState`, `observeTelemetryDivergence`,
     `observeHeldWeaponClaim`) von voll virtualisiert auf FAST. Gewichtete Server-Last (13,6/8/1,4) 4,47 → 2,98
     Mio. Einheiten, also etwa **−33 %**; voll virtualisiert bleiben nur noch ~2.000 Instruktionen/s. **Client:** 44
     Funktionen (alles ab etwa 35 Instruktionen/s: Samples von `internalCheat`/`freeCam`/Outfit, die Thread-
     Körper von `legacyMain`, `resourceLiveness`, `nativeInvariant`, `freeCam`, `internalCheat`, `noClipLegacy`,
     Kapsel-Leser, `privateWrapper`) gewichtet **−12 %** (409k → 360k). Kalte Funktionen bleiben voll virtualisiert,
     sie kosten nichts und sind so schwerer zu lesen. **Bewusst nicht angefasst:** die Closures, die der Upvalue-
     Abgleich namentlich liest (`trustedIsEnabledBody`, `isDetectionEnabled`, `trustedBanPlayerBody`, `secureSend`,
     `chunkEnvironmentGuard`, `heartbeatTamperReason`, `internalTriggerServerEvent`; ihre Klasse bestimmt, was
     `debug.getupvalue` liefert, das braucht einen Luraph-Build), die `antiPlayerCrasher`-Körper (ein Pin verbietet
     FAST ohne Profil) und `checkNativeShapes`. **Keine Verhaltensänderung:** nur das Attribut an der Kopfzeile, die
     Funktionsrümpfe sind unverändert, der Dev-Shim macht die Attribute zu No-ops, alle 72 Tests der Sicherheitskette
     bleiben grün. Die Test-Anker, die Thread-Köpfe als Text suchen, tragen jetzt das Attribut mit
     (`scripts/test-client-glue-classes.mjs` pinnt die wichtigsten Köpfe, die Mindestzahlen und die nicht angefassten
     Closures). **Regel für neue Funktionen:** läuft sie mehrmals pro Sekunde oder pro Spieler, gehört sie auf FAST;
     erst der Bench (`BENCH_FT=1`) sagt, ob sie ins Gewicht fällt. **Rückweg bei Fehlalarmen oder Auffälligkeiten:**
     das Attribut an der betroffenen Kopfzeile entfernen (eine Zeile, keine Logik betroffen). **Offen, nur am
     Luraph-Build prüfbar:** dass Join, Heartbeat und alle Detections wie vorher laufen und kein `closure-upvalue`-
     Tamper entsteht; der Gewinn selbst ist ein Instruktions-Proxy, keine resmon-Zahl.
   - **Server-Helfer auf jedem Spieler-Tick (2026-10-20, Owner-Freigabe „verlustfrei"; Wirkung nur als
     Proxy gemessen, nie am obfuskierten Build).** `npm run bench:server` (32 Spieler, alle Detections,
     Windows mit w64devkit) zeigte `bypassed`, `activeFor`, `hasGameplayBypass` und `timerElapsed` mit zusammen
     ~22 % der virtualisierten Instruktionen. Die Zeitarithmetik (`timerDelta`, `timerElapsed`,
     `timerReached`) trägt jetzt `VM(NONE)` (reine Arithmetik, kein Geheimnis). `bypassed`, `activeFor` und
     `hasGameplayBypass` tragen `PRESET(FAST)`: sie sind der Schalter für alle Gameplay-Lanes, ein gestubbtes
     `activeFor` würde alle auf einmal stilllegen, also bleiben sie virtualisiert und werden nie `VM(NONE)`
     (`test-server-hot-paths.mjs` pinnt beide Klassen). Funktionsrümpfe unverändert. Virtualisiert
     491.547 → 386.095 Instr./s (−21 %), `PRESET(FAST)` 117 → 105.223, unvirtualisiert 50.885 → 74.840 (die
     Dev-Shim-Aufrufe der Attribute blähen diese beiden Zahlen im Dev-Lauf auf, Luraph entfernt sie). Mit den
     dokumentierten Faktoren (13,6 / ~8 / 1,4) etwa −8 % der gewichteten Server-Last; **erst ein Luraph-Build
     mit resmon bestätigt das.** Die Bench-Wandzeit gilt dem unobfuskierten Code. Wer weitere Helfer so
     einstuft, wählt nur solche ohne Schwellen und ohne Schalterfunktion.
   - **Entscheidungs-Glue des Clients auf `PRESET(FAST)` (Owner-Entscheidung 2026-10-21, „auf fast machen“;
     nie unter Luraph gelaufen).** Der `enabled`-Wrapper, das Strike-Ledger (`decode`, `access`, `resetStrike`) und
     die Waffen-/Textur-Authority (`verifyContainers`, `gateOperation`, `applyKey`, `access`, `accessBatch`) laufen
     bei jedem Sample jedes Workers. Bench (120 s, mit WebRTC-Handshake): virtualisiert 18.791 → 14.811 Instr./s,
     `PRESET(FAST)` 28.098 → 33.058 (enthält die Dev-Shim-Aufrufe der Attribute, die Luraph entfernt); mit den
     dokumentierten Faktoren (13,6 / 7–9) etwa −4 bis −5 % der gewichteten Client-Last, zusammen mit dem Leerlauf-Umbau
     vom selben Tag ca. −8 %. **Bewusst nicht in der Liste:** `trustedIsEnabledBody` und `isDetectionEnabled`. Der
     Closure-Integritäts-Watchdog liest ihre Upvalues namentlich (`captureStableUpvalues`/`restoreNamedUpvalue`,
     Baselines `IsEnabled`/`isDetectionEnabled`), und was `debug.getupvalue` für eine Closure liefert, hängt von ihrer
     Luraph-Klasse ab; eine falsche Annahme wäre ein `closure-upvalue`-Tamper bei jedem Client. Ändern erst mit einem
     Luraph-Build, an dem man es prüfen kann (≈ weitere −3 %). Nie `VM(NONE)` für diese Kette: ein gestubbter Schalter
     legt alle Detections still. Test: `test-client-glue-classes.mjs`.
   - **Der Server-Fingerprint bleibt `PRESET(FAST)`, ist aber gecacht**
     (`WailsSessionSecurityPrivate.cachedDetectionConfigFingerprint`, läuft nur bei Policy-Wechsel statt
     32×/s auf einem 64-Slot-Server). Der Cache hängt an **beiden Tabellen-Identitäten und der
     Revision** — die Revision allein reicht nicht: `applyPolicySnapshot` ersetzt beide Tabellen, kehrt
     bei `broadcast == false` aber vor dem Hochzählen von `detectionConfigRevision` zurück; ein reiner
     Revisions-Key würde jeden Client mit „fingerprint mismatched" trennen. Der **Client cacht nur
     begrenzt** (Owner-Entscheidung 2026-10-09: der Heartbeat darf etwas schwächer sein): nach der
     Zulassung darf der Heartbeat-Thread den letzten Fingerprint höchstens zwei Heartbeats hintereinander
     wiederverwenden, nur bei gleichen Tabellen und gleicher Revision, und jeder Heartbeat rechnet mit
     Wahrscheinlichkeit 1/3 neu (nicht vorhersagbar). Eine manipulierte Tabelle fällt damit nach höchstens
     drei Heartbeats (~15 s) statt nach einem auf; gemessen sinkt der unvirtualisierte Heartbeat-Anteil im
     Mittel um etwa 40 %, die Spitze eines Neuberechnens bleibt. Die Guards stehen in
     `test-wails-security.mjs`.
   - **Überholt am 2026-10-22 (Owner-Auftrag „so viel wie es geht“): die heißen Detection-Bodies laufen jetzt
     `PRESET(FAST)`, siehe die Regel unter „Alles, was messbar Last trägt“; kalter Code bleibt voll virtualisiert.
     Der Rest dieses Absatzes ist der alte Stand.** Alt: **Detection-Bodies bleiben voll virtualisiert und ohne JIT** — sie sind das, was ein Angreifer am
     ehesten lesen will. Ausnahme: `executorDetection` und `aimBot` tragen `PRESET(FAST)`; das
     Verhältnis JIT_MAX zu voller Virtualisierung wurde in diesem Repo **nie gemessen** (gemessen ist nur
     NO_VIRTUALIZE gegen JIT_MAX mit 13–15×). Zahlt es sich im obfuskierten Profil nicht aus, ist der
     Commit einzeln revertierbar.

   **Obfuskierte Performance ist ein eigenes Problem (Stand 2026-08-31).** Derselbe Client läuft
   unobfuskiert gut und obfuskiert nicht akzeptabel. Optimiert wird deshalb nicht an Algorithmen, sondern
   daran, **wie viele virtualisierte Operationen überhaupt ausgeführt werden** und welche davon die volle
   Behandlung brauchen. Größter Einzelhebel: **Lua-Schleifen über Strings durch einen C-Aufruf
   ersetzen** (der Schleifenkörper ist virtualisiert, die C-Funktion nicht). `hexToBytes` nutzt
   `string.gsub` mit einer 1024-Einträge-Paartabelle statt einer Byte-Schleife; die Validierung ist
   **äquivalent, nicht ähnlich**, weil der Code die **Trefferzahl** (`#hex/2`) prüft — ohne die
   Zählprüfung akzeptiert der Dekoder `"zz"`. `test-heartbeat-crypto.mjs` fährt beide ausgelieferten
   Kopien gegen die ersetzte Implementierung über 532 Eingaben.
   Weitere Hotpaths lesen private Caches/Kapseln direkt statt über Wrapper (Commits vom 2026-09-04 bis
   2026-09-08, u.a. `66d1397`, `e0c9a5b`, `213e238`, `b1c2f4d`, `fe6e22e`; Einzelheiten im Archiv).
   Allen gemeinsam: Semantik, Validierung, Fehlergrenzen, Reihenfolge und Prüftakt bleiben unverändert.
   Die dabei festgelegten Invarianten:
   - `native`/`legacyNcNative` lesen direkt die private `protectedDynamicFunctions`-Tabelle mit
     Typprüfung und `pcall`; der optionale Native-Watch ruft seine 57 Getter ebenfalls direkt (nur die
     Waffen-ID-Konvertierung behält ihren Lua-Callback).
   - `verifyTrustedPublicClosures`/`restoreNamedUpvalue`: der Namensindex pro Closure gilt nur innerhalb
     eines synchronen Prüfdurchlaufs, Werte werden frisch gelesen; Prüftakte, Reparaturen und
     positionsgebundene Callback-Prüfungen bleiben erhalten.
   - Gameplay-Cycle-Fence, Cycle-/Progress-Reader und Ledger-`record`/`active` dekodieren ihre Kapseln
     direkt, aber **jede Kapsel behält ihren eigenen frischen `pcall`**, die Validierung und die
     Reihenfolge (inkl. Werte mit zustandsabhängigem `__eq`, bis zum ersten Treffer/beschädigten Eintrag).
   - Worker-Source-Metadaten werden nur im Fehlerpfad gelesen (Referenzen aus demselben Aufrufbeginn);
     laufende Caller- und Herkunftsprüfungen bleiben frisch. Die gesunde Coroutine-Kontextprüfung lässt
     Fehlerpfade, aufeinanderfolgende Fehlbeobachtungen und Meldeschwelle unverändert.
   - `shared.lua` tokenisiert Events per `gsub`-Ersetzungstabelle (Datenformat bytegleich, genau ein
     Rückgabewert); der Event-Namenskonverter behält beide `tostring`-Aufrufe und den dazwischen
     gelesenen Substitution-Snapshot. `shared.js` verwirft gedrosselte Duplikate vor der
     Export-Auflösung; ein fehlender Export verbraucht weiterhin keinen Drossel-Slot. Der
     Lua-Event-Authorizer übernimmt nur Status und erstes Ergebnis aus `pcall`, der Dispatch bewahrt
     alle Argumente und Rückgabewerte.
   - Der Legacy-Report-Wrapper (Agreement-Fastpath über seine fünf Funktionszellen wie `enabled`)
     bindet den gewählten Report-Target **vor** dem Toggle-Aufruf lokal. Die RPC-Namensprüfung liest
     nur das erste Argument der privaten Argumenttabelle. Ohne ein für die jeweilige Resource-VM
     freigeschaltetes Callback-Protokoll entfällt der Framework-Ignore-Helfer; Namensvalidierung,
     Ignore-Regeln und aktive Herkunftsprüfungen bleiben.
   - Serverseitige Heartbeat-Key-Batches nutzen je einen frischen CSPRNG-Puffer mit disjunkten
     32-Byte-Sichten, die beim Key-Wipe vollständig gelöscht werden. Poly1305 tauscht pro Block zwei
     aufruflokale Limb-Puffer und faltet die 100 Teilprodukte direkt in zehn Akkumulatoren
     (13-Bit-Float-Limbs und Carry-Kette unverändert; ein BigInt-Test prüft alle 100 Limb-Paare).
   - Der NUI-Evidence-Uploader hält nur einen 32-KiB-Restpuffer; Byte-Limit, Slice-Grenzen,
     Capture-Qualität und Übertragungsreihenfolge bleiben gleich. Der Config-Witness cached die
     kanonische Key-Reihenfolge pro Tabellenidentität (validiert beim Neuaufbau alle Schlüssel) und die
     Digests pro Wert; die Werte selbst liest er bei jedem Heartbeat frisch aus der Tabelle.
   Vergleichswerkzeuge (fengari, nur das Verhältnis ist aussagekräftig, ersetzt keine FXServer-Messung):
   `npm run bench:shapes` (`native()` pro Iteration vs. gehobene Referenz **3,6×**, Authority-Aufruf pro
   Key vs. Batch **2,0×**), `scripts/bench-heartbeat-mac.mjs <Commit>`.

   **Temporäre Instrumentierung läuft nicht mit.** Die Profiler-Scopes hängen an
   `Trusted.PROFILER_SCOPES_BUILD` (ausgeliefert `false`) oder an DevMode der Lizenz (aus dem
   authentifizierten Envelope und dem Policy-Snapshot, an **beiden** `clientDevMode`-Zuweisungen). Zwei
   Flaggen, nicht eine: mehrere Worker halten einen Scope über ihr `Citizen.Wait` offen, ein gemeinsamer
   Schalter würde beim Live-Umschalten ein `End` zu einem erfolgten `Begin` verschlucken und die
   Verschachtelung zerstören. `PROFILER_SCOPES_ANY` wird beim ersten tatsächlich geöffneten Scope gesetzt
   und nie gelöscht. Gepinnt: die Flagge liefert `false` aus, kein Scope-Aufruf steht außerhalb des
   Gates. Aktive Scopes lesen den Native-Cache direkt (ein fehlendes Native-Paar bleibt als `false`
   gecacht); die Diagnose-`record`-Aufrufe prüfen den Native-Watch-Schalter am Aufrufort.
   **`legacyMain` ist im Profil in 25 Abschnitte geteilt (2026-10-22, nur Messpunkte, Owner-Auftrag nach einem
   `profiler record` mit 3,5 ms Selbstzeit pro schwerem Zyklus ohne erklärenden Scope).** Unter
   `wails-body:legacyMain` erscheinen `legacy:setup`, `movement`, `speedHack`, `freeCam`, `invisible`, `invincible`,
   `health`, `animation`, `combatProofs`, `spectateJumpStamina`, `pedChecks`, `pickups`, `weaponScan`,
   `weaponHeld`, `weaponDamage`, `hitbox`, `executorApi`, `nativeHookSpoof`, `eventBlock`, `soloSession`,
   `vehicleMods`, `inVehicle`, `vehiclePool`, `isolatedVehicle` und `voice`, jeweils vom Anfang des Abschnitts bis
   zum nächsten. Der Helfer `legacySection(name)` schließt den offenen Abschnitt und öffnet den nächsten; das
   Schließen nach dem `pcall` fängt Fehler und frühe `return` ab (ein offener Abschnitt würde sonst den
   Body-Scope vom `commitFn`-End verdrängen). Jede Stelle ist `if Trusted.PROFILER_SCOPES then legacySection(...) end`,
   ohne DevMode kostet das 25 Feldzugriffe pro Zyklus. `profilerScopeBegin` liefert dafür `true`, wenn der Scope
   offen ist. Wer einen Abschnitt einfügt, muss ihn in `scripts/test-legacy-sections.mjs` eintragen; der Test
   fährt den ausgelieferten Text mit Fehler, frühem Ende und Live-Umschalten in einer Lua-VM.
   **Auch die Zwischen-Samples der Batch-Worker haben Scopes (2026-10-22, nur Messpunkte).** Ein Gameplay-Zyklus
   von `aimBot`, `freeCam` und `internalCheat` nimmt mehrere Samples hintereinander und kreuzt dazwischen den Fence
   nur als `resumeOnly`-Aufruf; diese Läufe (bei `internalCheat` alle 100 ms, seit 2026-10-22 im Leerlauf 250 ms) standen im Profil als unbeschrifteter
   Thread-Rest (~0,9 ms/s). Jetzt öffnet `waitFn` im `resumeOnly`-Zweig `wails-resume:<Worker>` (schließt vor dem
   `return true`), und jedes Sample liegt in `sample:aimBot`, `sample:freeCam` bzw. `sample:internalCheat`. Die
   Sample-Scopes merken sich lokal (`sampleScope`), ob ihr Begin lief, und enden nur dann: der Body-Scope des
   Zyklus ist während des Batches offen, ein End ohne Begin (Schalter zwischendurch aus, `PROFILER_SCOPES_ANY`
   steht schon) würde ihn sonst abräumen. Test: `scripts/test-sample-scopes.mjs`.
   **Stall-Diagnose (2026-10-22, nur DevMode, keine Detection; nur Lua-VM-Test, nie auf einem Client).** *(Seit 2026-10-25 messen die
   Helfer mit `os.clock` statt `GetGameTimer`: `GetGameTimer` steht vermutlich innerhalb eines Frames still (der Client prüft das jetzt
   selbst, `diag:calibration`), dann hat die Diagnose einen Hänger innerhalb eines Frames nie gemeldet. Siehe „Hänger-Diagnose und zwei
   weitere Teilungen“.)* Anlass: in jeder `profiler record`-
   Aufnahme des Tages steht einmal ein 120–150-ms-Freeze im Wails-Tick, jedes Mal in einem anderen Abschnitt (zuletzt `noClipLegacy`),
   dazu ein 15,8-ms-Nachbeben im Fence von `aimBot`; im Bench taucht er nicht auf, ein voller Lua-Collect des Bench-Zustands dauert nur
   4 ms, und mit allen Panel-Schaltern aus war er weg (ein Minuten-Capture kann ihn aber auch verfehlen). `Trusted.stallBegin`/`stallEnd`/
   `stallSection` (hinter `Trusted.PROFILER_SCOPES`, also ohne DevMode ein Boolean-Test) messen jede Arbeitsscheibe eines Workers von
   direkt nach `Citizen.Wait` (der Fence liegt damit in der Scheibe) bis zum nächsten Wait oder Commit und jeden `legacyMain`-Abschnitt;
   ab 30 ms (`Trusted.STALL_NOTE_MS`) schreibt `Trusted.devLog` eine Zeile `stall: <Worker>[/<Abschnitt>] held the game thread for N ms
   (heap A -> B KB, +-D KB)`, höchstens eine pro Sekunde. **Lesen:** ein starker Heap-Rückgang (mehrere MB) in derselben Zeile heißt
   GC-Pause; ein unveränderter Heap bei einem langen Worker heißt Engine/OS oder eine langsame Native (dann den Abschnitt im Trace
   ansehen). Test: `scripts/test-stall-diagnostic.mjs`. Bench ohne DevMode: 295.666 → 295.978 (Rauschen).

   **Selbstschutz erkennt und bannt, er repariert nicht (Owner-Entscheidung 2026-10-01).** Die
   Mehrfach-Redundanz (drei Kapsel-Tabellen, fünf gewählte Referenzen, Mehrheitswahl bei jedem Crossing)
   existierte nur, um zu wissen, *was* zurückzuschreiben ist; ein Angreifer mit vorab gesichertem
   Debug-Primitiv erreicht jede Kopie auf demselben Weg. Sie war der Großteil der Client-Kosten. Heute:
   - **Gameplay-Cycle-Fence:** ein privater Record pro Worker (Owner-Coroutine, Ticket, Pulse). Die
     Coroutine bleibt die Autorität, jedes Wait braucht genau ein Ticket, jeder Commit verbraucht es.
     Der Aggregat-Puls rückt nur vor, wenn die **literale** 13er-Roster-Liste komplett vorgerückt ist
     (antiPlayerCrasher im Quorum, nie zurückgesetzt — bewusst unverändert übernommen); ein exakter
     Zähler entscheidet nur, *wann* der Walk läuft. Ein Widerspruch ist ein Finding plus fehlgeschlagenes
     Crossing (der Worker stirbt, sein Puls steht, der Server beendet die Session).
   - **Legacy-Authority-Fence-Kette** (Basis, späte Helfer, NoClip-Helfer): jede Schicht hält ihre
     Erwartungswerte als eigene Upvalues, einmal bei der Konstruktion gefangen, und vergleicht sie mit
     einer einzigen `and`-Kette bei jedem Crossing und jedem Event. Ein getauschter Local wird benannt
     (`legacy-caller-local:<name>` usw.) und **nicht** zurückgeschrieben. Die Basis vergleicht auch
     `isDetectionEnabled`/`trustedBanPlayer` direkt (statt `report()` mit unmöglichem Policy-Namen
     aufzurufen). Die drei Fence-Spiegel werden verglichen, nicht neu gewählt.
   - **Detection-State-Kapseln** (Strike-Ledger, Allowed-Weapons, Texture-Baseline): zwei private
     Kopien statt fünf. Zwei reichen, um jede Ein-Kopie-Manipulation zu sehen; Entscheidungen bei
     Widerspruch sind fail-safe (höherer Strike-Zähler gewinnt, eine Freigabe braucht beide Kopien).
     Strike-Einträge sind eine gepackte Zahl (`count * 2^32 + Fensterstart`, unter 2⁵³).
   - **Slot-Watchdogs** (Integritäts-Sweep, Native-Exec-Slot/Record-Audit): ein voller Durchlauf pro
     `Trusted.WATCHDOG_SWEEP_PERIOD_MS` (10s). Abdeckung unverändert, Puls und Tamper-Flush laufen
     einmal pro Fenster `NATIVE_SLOT_GUARD_INTERVAL_MS` (10s seit 2026-10-22, Owner-Vorgabe „kein
     Selbstschutz-Intervall über 10s"), im 30s-Stall-Fenster; die Periode muss
     ein Vielfaches des Fensters sein. Wails liest eigene private Referenzen, ein getauschter
     öffentlicher Slot ist ein Stolperdraht, kein funktionierender Bypass — die längere Latenz ist der
     bewusste Tausch. **Fenster 5s → 10s (2026-10-22, nur Selbstschutz, kein Gameplay-Takt; nie auf
     einem FXServer gelaufen):** Fenster und Periode sind jetzt gleich lang, ein Durchlauf hat 8
     (Integrität) bzw. 4 (Native-Exec) Ticks statt 16 bzw. 8; der Slot-Walk ist je Tick doppelt so groß.
     *(Native-Exec seit 2026-10-25 wieder 8 Ticks, siehe „Overhead der Scheiben und Watchdog-Ticks“ bei den Takt-Runden: größter Tick
     −35 %, Grundlast +2,8k Instruktionen/s; die Zahlen in diesem Absatz gelten für 4 Ticks.)*
     Bench: gewichtete Client-Kosten −2,9 % (4 Seeds, Rauschen ±0,25 %), größte Einzelspitze des
     Native-Exec-Watchdogs 18,4k → 27,9k Instruktionen, des Integritäts-Watchdogs 7,4k → 9,2k (beide
     unter der `legacyMain`-Spitze von 45k). Der Server wartet 30s auf einen Puls: die Reserve ist damit
     3× statt 6× (Pin in `test-watchdog-cadence.mjs` von 5× auf 3×; weiter senken oder das Fenster
     verlängern geht nur nach Anhebung von `HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS`). Ein gefundener
     Tamper wird bis zu 10s später gemeldet; ein längerer Stall (> 20s Spielstand-Hänger) endet als
     Reconnect-Kick, nie als Ban. Gemessen und bewusst nicht umgesetzt (Rauschen oder Kopplung):
     `legacyLocalGuard`/`resourceLiveness`-Zwischenwecker auf 10s (kein messbarer Gewinn), Heartbeat auf 10s
     (−1,0 %, bräuchte `CLIENT_HEARTBEAT_MISS_THRESHOLD_MS` ≈ 24s und verdoppelt Kick- und Tamper-Latenz),
     `nativeInvariant` auf 10s (−0,7 %, die engste Regel hat 12s Fenster bei 3 Bestätigungen und wäre
     unerreichbar).
   - **2 s → 5 s (Owner-Vorgabe 2026-10-02: „was jede 2 Sek. ist, auf jede 5 verlegen").** Fenster
     `NATIVE_SLOT_GUARD_INTERVAL_MS` 5s (Slot-/Closure-Checks, Tamper-Flush, Watchdog-Pulse), Periode
     8s → 10s, Client-Heartbeat nach der Admission `HEARTBEAT_SEND_INTERVAL_MS` 5s (vor der Admission
     unverändert 1s) und damit auch die NUI-Liveness (5 Misses = 25s). Serverseitig
     `CLIENT_HEARTBEAT_MISS_THRESHOLD_MS` 4,8s → 12s (wieder „etwas über 2× Sendetakt", ein verlorener
     Heartbeat isoliert nicht) und `heartbeatMissConfirmations` 5 → 2: ein Heartbeat-Ausfall führt
     nach 14–16s zum Reconnect-Kick (Owner-Vorgabe ~15s; der Test pinnt das Fenster als Beziehung aus
     Schwelle, Prüftakt und Bestätigungen). `HEARTBEAT_SEND_INTERVAL_MS`
     in `server.lua` bleibt bewusst 2000: dort ist er nur der Divisor des Zählerbudgets, und ein
     langsamerer Client bleibt immer darin. Ein manipulierter Slot oder eine Closure-Zelle wird jetzt
     nach bis zu 5s statt 2s erkannt. Nach Owner-Freigabe nach Regel Nr. 2 (2026-10-02) ebenfalls auf
     ~5s: die Detection-Worker `vanity`, `nativeInvariant` und `executorSampler` (1s bis zur Admission,
     siehe Admission-Handshake) und der `shared.lua`-Slot-Wächter. `nativeInvariant`s engste Regel
     (`armed-selected-weapon-implication`) ging dafür von 8s auf 12s Fenster; der Test pinnt Fenster >
     (Bestätigungen − 1) × langsamster Takt für jede Regel. Unverändert: die Leerlauf-Takte von
     `freeCam`/`internalCheat` (2s, nur solange die Detection aus ist).
   - **Leerlauf-Taktungen nach der Admission (Stand 2026-10-03, von Claude; nach Regel Nr. 2
     autorisiert; nie auf einem FXServer gelaufen).** `legacyLocalGuard` 1,25s → 5s (vor der Admission
     unverändert 1,25s; die Authority-Fence selbst läuft weiter bei jedem Crossing jedes Workers).
     `resourceLiveness` schläft bis zum nächsten fälligen Scan (`nextScanAt`, höchstens 5s, mindestens
     100ms) statt jede Sekunde aufzuwachen; der Scan startet zur selben Zeit wie vorher, vor der Admission
     bleibt der 1-s-Zyklus. `victim_restore` wartet im Leerlauf 1s statt 250ms. Das Live-State-
     Ausweichfenster um den Heartbeat leitet sich von `HEARTBEAT_SEND_INTERVAL_MS` ab und gilt nur nach
     der Admission (vorher fest 1600–2250ms, aus der 2-s-Zeit). Gleichwertige Abkürzungen im selben Zug:
     `internalCheat` überspringt im Leerlauf (kein Fenster offen, kein Strike, nichts fällig) die
     Block-Reads, die dort nur zu einem wirkungslosen `IC.clear()` führen konnten; `noClipV1V15` liest
     `IsPedRagdoll`/`IsPedFalling`/`IsPedClimbing` einmal pro Sample, `noClipLegacy` `IsPedSwimming` und
     die fünf Bewegungsflags (der Sample läuft synchron, jeder weitere Read gäbe denselben Wert, ein
     inkonsistenter Hook bekommt dadurch eher weniger Ausweichchancen); `noClipLegacy`s zweites
     `IsCutscenePlaying` entfällt, weil eine laufende Cutscene vorher schon zurückkehrt. Der
     Clientloader entfernt erledigte Einträge aus `CL.order`; der Fahrzeug-Pool liest die vier
     `enabled()`-Werte einmal pro Durchlauf und überspringt Reads abgeschalteter Lanes.
     **Bewusst nicht gegatet:** `populationPedCreating` bleibt registriert (dynamisches Ab-/Anmelden
     bräuchte einen Remove-Pfad durch die Handler-Record-Audits; der Handler liest nur ein Feld).
   - **Kleine Ticks statt Teiltakt-Bursts (Owner-Vorgabe 2026-10-02: „durchgehend kleine Checks, bis
     alles durch ist").** Der Integritäts-Watchdog tickt 16× pro Periode (625 ms), der Native-Exec-
     Watchdog 8× (1250 ms); die Tick-Zahl ist `WINDOW_STEPS × Fenster pro Periode`, nie ein Literal.
     Die Listen werden pro Tick gesliced wie vorher pro Teiltakt. Was früher einmal pro Teiltakt
     komplett lief, läuft einmal pro Fenster, aber auf eigene Ticks verteilt: Integrität
     Schritt 0–3 feste Slot-Checks, Schritt 4–7 die vier Teile von `verifyTrustedPublicClosures(part)`
     (BanPlayer-Upvalues, IsEnabled/secureSend/heartbeatTamperReason, Config-Snapshot, Closure-
     Baselines + Kontextprüfung); Debug-Wurzeln und geteilte Zellen repariert jeder Teil zuerst. Der
     Integritäts-Puls rückt am Fensterende vor, nur wenn kein Tick des Fensters scheiterte. Native-Exec:
     Records auf der ersten Hälfte der Ticks (`AUDIT_SLICES`), Cross-Check auf der zweiten,
     Kontextprüfung und Library-Member einmal pro Fenster. Nur der Burst pro Frame ist weg (vorher lag
     z. B. der ganze Closure-Verifier, ~80 `pcall(debug.getupvalue)`, in einem Frame). Wer etwas Neues
     in einen Watchdog hängt, gibt ihm einen eigenen Schritt statt es an jeden Tick zu hängen — sonst
     läuft es 8× bzw. 4× so oft wie gemeint. Die Testvektoren lesen die Tick-Zahlen aus `client.lua`.
   - **Was weiterhin zurückschreibt:** die Slot-Watchdogs und die `enabled`/`report`-Wrapper reparieren
     im (seltenen) Manipulationszweig noch. Das kostet auf einem sauberen Client nichts und wurde deshalb
     nicht angefasst; ein Finding entsteht dort genauso.
   Tests: `scripts/test-lean-fences.mjs` (ausgelieferte Blöcke in echter Lua-VM: Aggregat-Timing gegen die
   ungegatete Referenz über 6000 Zufalls-Crossings, Fälschung von Tickets/Commits/Coroutines, jede
   bewachte Zelle erkannt und unrepariert), `scripts/test-watchdog-cadence.mjs` (Periode gegen
   Stall-Fenster). Die Partitions-Beweise der Sweeps (jeder Slot/Record genau einmal pro Durchlauf,
   Key-Snapshot statt `next`-Cursor bei löschenden Walks, Cross-Check nur gegen einen vollständigen und
   aktuellen Record-Satz) gelten unverändert: der Cross-Check löscht Handler, die kein Record deckt —
   überspringen findet nichts, ein veralteter Lauf löscht lebende Handler.

   **Tamper-Kill (Owner-Entscheidung 2026-10-01, nur AntiCheatTamper).** `reportAndBanPlayer` schickt
   bei einem AntiCheatTamper-Ban zuerst ein verschlüsseltes `tamper_enforce`
   (vor `markTerminal()`, danach nimmt `sendSecureControl` nichts mehr an) und bannt/droppt wie bisher.
   Der Client handelt **nur** auf dieses Server-Frame, nie auf eigene Findings: 5s danach `QuitGame`
   (gepinnte Native, registrierter Thread), läuft er 2s später noch, hört der Thread auf zu yielden und
   friert die Lua-Runtime ein. **DevMode nimmt davon nichts aus** (Owner-Entscheidung 2026-10-01: Selbstschutz
   hat keine Ausnahme; Tester, die absichtlich Tamper auslösen, werden gekickt und der Client beendet).
   Gameplay-Bans lösen das nie aus.
   `scripts/test-tamper-enforcement.mjs`. **Nie auf einem echten Client gelaufen.**

   **Messen statt raten: `npm run bench:client` (Stand 2026-10-01).** Bootet das echte `client.lua` in
   einer nachgebauten FiveM-Client-Runtime (Cfx' eigene `scheduler.lua`/`natives_loader.lua`/
   `deferred.lua`, Host-Primitive als echte C-Closures, Fake-Server und Klartext-NUI bis zur Admission,
   alle Detections an) und zählt **VM-Instruktionen pro Thread und Funktion**, getrennt nach
   virtualisiert/`PRESET(FAST)`/`VM(NONE)`. Unter Luraph ist das der brauchbare Kostenproxy,
   nicht die Wandzeit des unobfuskierten Chunks. `--compare <rev>` misst zusätzlich eine andere Revision.
   Lua 5.4 und die Cfx-Dateien landen nur im Cache (`node_modules/.cache`), nichts davon ist committed.
   Grenzen: Idle-Spieler zu Fuß, keine Kampf-Events, keine Export-Aufrufe anderer Resources, kein V8 —
   zum Vergleichen zweier Stände, nicht als absolute resmon-Vorhersage. Kostenverteilung beim ersten
   Lauf (virtualisierte Instruktionen): Legacy-Authority-Fence ~37 %, Gameplay-Cycle-Fence ~21 %,
   Integritäts-Watchdog ~11 %, Native-Exec-Watchdog ~8 %; die Detection-Bodies selbst unter 20 %.
   Nach Batching und dem Detect-only-Umbau (2026-10-01): 449.100 → 94.270 virtualisierte Instruktionen/s
   (−79 %), kein Tamper-Fund auf dem sauberen Client. Danach der Config-Witness mit Digest-Cache pro
   Wert: gesamte gemessene Client-Zeit 11,8 → 6,0 ms/s, unvirtualisierte Instruktionen 299.720 →
   78.560/s (der Heartbeat-Thread allein 6,9 → 1,4 ms/s), virtualisierte unverändert. Der Harness meldet jeden Heartbeat, der einen
   gelatchten Tamper-Fund trägt (`[server] heartbeat tamper count=…`) — ein Lauf mit Fund ist kein Gewinn.
   `--profile none` misst mit allen Detections aus, also den Sockel, den jeder Server zahlt.
   Spitzen statt Mittelwert (2026-10-08): `max instr/resume` pro Thread und die zehn schlimmsten Frames (`worst frame`) stehen
   im Bericht; mit `BENCH_HOOK=20 BENCH_SPIKE=<Instr.>` zerlegt er jeden Frame darüber nach Funktion. Die Zeit-Spalten sind auf
   Windows nur auf 15,6 ms genau, für Spitzen zählt die Instruktionszahl. Funktionen aus `harness.lua` sind emulierte Natives
   (in FiveM C-Code), nicht Wails-Kosten.
   Zwei weitere Messoptionen (2026-10-19): `BENCH_COUNTS=1 BENCH_NATIVES_BY_THREAD=1` zählt die Natives pro Thread und Name
   (`tnative`), `BENCH_ALLOC=1 BENCH_HOOK=10` hält den Collector an und schreibt das Heap-Wachstum pro Thread und Funktion
   (`alloc`, `allocfn`). Befund damit: `client.lua` selbst erzeugt im Leerlauf nur ~30 KB/s Müll (größte Einzelposten 2–4
   KB/s), der Rest der ausgewiesenen Allokation ist Harness-Emulation. Tabellen-Pooling o. ä. ist deshalb kein Hebel;
   größte Native-Last ist der Waffenkatalog-Durchlauf von `legacyMain` (vor 2026-10-19 ~104 Natives/s: je ~52
   `HasPedGotWeapon` und `GetAmmoInClip` pro Sekunde bei ~108 Katalogeinträgen alle ~2 s, etwa die Hälfte der ~200
   Natives/s dieses Workers und rund ein Sechstel aller ~650), danach `ToggleUsePickupsForPlayer` (~20/s). Beide
   sind Detection (Fallback `GetAmmoInClip`, Re-Assert ohne Getter); mehr Einsparung geht nur über Intervalle und ist
   ein Latenz-Tradeoff, keine Optimierung (der Waffen-Scan ist deshalb seit 2026-10-19 auf ~3 s, siehe dort).
   **Falle beim Lesen der Messung (2026-10-19):** Bench-Raten sind pro Sekunde des Messfensters (nach 30 s Warmup)
   gerechnet. Ein Zähler, der das Warmup mitzählt, aber durch die Messsekunden teilt, überzeichnet jede Rate um das
   Verhältnis beider (hier 4×) — so entstand eine erste, falsche Angabe von ~410 Natives/s. `BENCH_NATIVES_BY_THREAD`
   zählt deshalb nur noch im Messfenster; `BENCH_BURST_NATIVE=<Name>` gibt die reale Periode und die Aufrufe pro Burst
   einer Native an, ohne der Konstante zu trauen, die sie steuern soll.
   **Das Bench-NUI führt seit 2026-10-21 auch den WebRTC-Capability-Handshake aus** (`webrtc_browser_ready`/
   `webrtc_browser_confirm`). Ohne ihn blieb `webrtcBrowserCapability` nil, der `internalCheat`-Worker war in jedem
   Sample „blockiert“ und wurde in einem Zustand gemessen, den ein echter Client nie hat (sein Leerlauf fehlte ganz).
   Werte aus der Zeit davor taugen für diesen Worker nicht als Vergleich. Kurze Läufe (10 s Messfenster) treffen
   zufällig ein Fokusfenster oder nicht: für Worker mit Zufallstakt `--seconds 150` oder mehr nehmen.
   **`internalCheat` und `freeCam` fragen im Leerlauf die Schalter nicht mehr (2026-10-21, verlustfrei).** Ein Sample
   ohne offenes Fenster, ohne Treffer und ohne fälligen Termin kehrte erst nach drei `enabled(...)` zurück
   (je ~58 virtualisierte Instruktionen über `enabled` → `isDetectionEnabled` → `trustedIsEnabledBody`); die
   Fälligkeit wird jetzt zuerst geprüft. `freeCam` rechnet die Trigonometrie der Eingabe-Prüfung erst, wenn eine
   Bewegungstaste gehalten wird. Bench (120 s, mit Handshake): `internalCheat` virtualisiert 4.619 → 3.572 Instr./s,
   `freeCam` 2.050 → 1.802, Client gesamt virtualisiert −5,6 %, gewichtet ca. −3 %. Der Puls
   `securityThreadPulses.gameplayDecision` zählt dadurch langsamer, die Server-Frist verlangt nur ein Vorrücken
   innerhalb von 30 s. Test: `test-internal-cheat.mjs` (Abschnitt 1b).
   **Unvirtualisierte Instruktionen sind unter Luraph um Größenordnungen billiger** als virtualisierte
   und JIT-Instruktionen; für resmon zählen vor allem `virt`/`jit`.

   **Gegenstück für den Server: `npm run bench:server` (Stand 2026-10-04).** Bootet das echte `server.lua`
   in derselben Lua 5.4.7 mit Cfx' Runtime-Dateien (`scripts/bench/runtime-setup.mjs` teilt das Setup mit
   bench:client). `ingress.js` ist ein Fake, der jeden Export bedient und Ergebnisse über
   `wails:internal:result` liefert (Auth mit Policy-Snapshot aus dem Panel-eigenen
   `toLicensePolicySnapshot`, Integrität `VERIFIED`, 400 Bans, Key-Batches, Transport-Sessions). N Spieler
   (`--players`, Default 32) durchlaufen `playerConnecting`/`playerJoining` und die echte Admission und
   schicken danach live_state und Poly1305-gesicherte v9-Heartbeats im echten Takt; ein
   Teil steht, ein Teil läuft, einige fahren, dazu geparkte Fahrzeuge, Peds und Objekte für die Pool-Scans.
   Der Snapshot enthält zwei Bypass-Gruppen (Staff mit einem der Spieler, eine Gruppe mit Scope), weil
   echte Server sie haben und `bypassed` sonst nie den teuren Pfad nimmt. Der simulierte Client ist ein
   kooperativer Ghost, der erwartete Werte (Fingerprint, Key, Tag) über Upvalues aus dem ungehookten
   Main-Thread liest; gezählt wird nur, was `server.lua` in seinen eigenen Coroutines tut. Feste Seeds und
   virtuelle Uhren (`os.clock`/`os.time`) machen die Instruktionszahlen reproduzierbar: dieselbe Revision
   ergibt dieselbe Zahl, die CPU-Zeit schwankt um ~10 %. Jeder Ban, Kick, Tamper-Fund und jedes
   geschlossene Gate wird laut gemeldet und macht den Lauf ungültig (Exit ≠ 0). Grenzen (Kopf von
   `scripts/bench/server-runtime/harness.lua`): keine Kampf-/Entity-Events, keine Panel-Pushes nach dem
   Boot, andere Resources und deren `shared.lua` nur mit `--resources` (siehe unten), kein V8 (die echten `ingress.js`-Kosten
   fehlen), Natives zählen als Host. `--profile none`, `--compare <rev>`, `--seconds` wie bei bench:client.
   Erste Runde gleichwertiger Abkürzungen damit (2026-10-04, je mit Differenztest gegen den alten Code in
   `test-server-hot-paths.mjs`): Bypass-Gruppenlisten als Sets (s. Bypass-Abschnitt), `bypassed()` prüft das
   Cache-Alter für dasselbe `now` nur einmal, der Telekinese-Scan liest seine Grenzen einmal pro Scan und die
   Distanz einmal pro Fahrzeug. 32 Spieler, alle Detections: virtualisiert 1.998.403 → 1.449.785 Instr./s;
   `--profile none` 325.097 → 308.937.

   **Instruktionszahlen vor dem 2026-10-05 sind nur relativ vergleichbar.** Lua 5.4 zieht die Instruktionen
   der Count-Hook-Funktion selbst vom Hook-Zähler der Coroutine ab; beide Harnesses haben dadurch jede Zahl
   um die Größe des eigenen Hooks aufgebläht (bench:server ~×2,08). Seit dem Commit „Stop the bench count
   hook from counting itself“ stellt der Hook den Zähler als letzte Anweisung neu (`HOOK_EVERY + 1`, eine
   Instruktion für das eigene `return`). Ältere Zahlen in dieser Datei und in Commit-Bodies (auch die oben)
   taugen nur noch als Verhältnis zweier Stände aus derselben Zeit, nicht als Absolutwert und nicht im
   Vergleich mit neuen Läufen. Ein zweiter Zählfehler fiel am selben Tag auf: der Hook feuerte erstmals nach
   festen `HOOK_EVERY` Instruktionen, jede Coroutine darunter (fast jeder Event-Handler, jeder
   CreateThreadNow) fehlte ganz. Der erste Zählwert ist seitdem eine zufällige Phase 1..`HOOK_EVERY` aus
   einem privaten LCG (erwartungstreu, reproduzierbar).

   **bench:server mit Kundenresources und 2048 Spielern (Stand 2026-10-05).** `--players` geht bis 2048
   (FiveMs Slot-Grenze; ab 65 Spielern 25 ms Join-Abstand statt 250 ms). `--total-resources` (Default 250,
   die meisten Server laufen mit 200–300) ist die Zahl gestarteter Resources, `--resources N` lässt N davon
   als eigene Runtime laufen (eigener Cfx-Scheduler, echter `shared.lua`-Server-Zweig, synthetische
   ESX-Last aus `scripts/bench/server-runtime/workload.lua`), höchstens `--total-resources − 74`.
   `--shared both` (Default mit `--resources`) misst mit und ohne `shared.lua` und druckt die Differenz:
   das sind die Instrumentierungskosten, inklusive Cross-Runtime-Calls (msgpack) und zusätzlicher
   CreateThreadNow, die als Host-Kosten in den Instruktionszahlen fehlen. Die Server-Last steuern
   `BENCH_NET_RATE` (pro Spieler) und `BENCH_LOCAL/BROADCAST/NATIVE/CONVAR/HTTP_RATE` (pro Sekunde, für
   2048 Spieler sinnvoll ×8 der Defaults). Jeder Lauf druckt zusätzlich Boot-Phase und Kosten pro Join
   (alles, was ein Spieler bis zur Admission auslöst), `BENCH_TOPJ`/`BENCH_TOPS` begrenzen die
   Funktionslisten. Ein 2048er-Lauf mit 200 Runtimes braucht ~9 min pro Modus. `npm run bench:ingress`
   misst das echte `ingress.js` (Boot-Handshake, Join, C2S/S2C-Frames, Panel-Socket) und rechnet auf N
   Spieler hoch; immer unter Node 22 laufen lassen (FXServer-Version, das Skript warnt sonst).

   **Der Resource-Katalog pro Join ist gecacht (2026-10-21, verlustfrei; nie auf einem FXServer gelaufen).**
   `buildStartedResourceCatalog` lief bei jedem Join und jedem Lifecycle-Broadcast über alle Resources (zwei
   Natives je Resource, im Bench ~11.700 virtualisierte Instruktionen und ~4.000 Natives pro Join).
   Die Antwort wird jetzt wiederverwendet, solange `startedResourceGeneration` (hochgezählt von
   `onResourceStart`/`onResourceStop`), `GetNumResources()` und ein Höchstalter von
   `startedResourceCatalogMaxAgeMs` (15 s) unverändert sind; das Höchstalter fängt einen Start oder Stopp ab, zu dem
   FXServer kein Event auslöst (der Client wertet den Katalog für `AntiResourceInjection`/`AntiResourceStop` aus, deshalb
   bewusst kurz: ein Join-Schub nach einem Neustart rebuildet nur alle 15 s statt pro Spieler). Alle Aufrufer übergeben
   die Liste nur an `TriggerClientEvent`, sie wird nirgends verändert.
   Bench, 32 Joins: virtualisiert pro Join 30.966 → 19.384, Host 7.644 → 3.756. Test: `test-resource-catalog-cache.mjs`
   (echte Lua-VM gegen den alten Scan, drei Mutationen geprüft).
   **Server-Hotpath-Runde, Teil 2 (2026-10-21, verlustfrei; nie auf einem FXServer gelaufen).** `bench:server`
   (32 Spieler, alles an): virtualisiert 366.573 → 340.613 Instr./s (−7,1 %), `PRESET(FAST)` 126.372 → 91.182
   (−27,8 %), gewichtet (13,6/8/1,4) rund −10 %, Selbstzeit 83,3 → 70,6 ms/s. Drei Änderungen, jede gegen
   eingefrorenen Altcode mit Zufalls- und Handszenario plus Mutationen in `test-server-hot-paths.mjs`:
   (1) `activeFor` beantwortet einen frischen Cache-Treffer selbst (`freshAt == nowHint`, Revision und Epoche
   gleich) statt `bypassed` als zweite `PRESET(FAST)`-Funktion zu rufen; `nil` und `false` bleiben getrennte
   Antworten. (2) Telekinese-Scan: ein parkendes Auto, das auf dem Scan mit nativem Speed-Read weiter parkt
   (`moved == 0`, Anker, kein Strike, `0 < Lücke ≤ telekinesisMaxGapMs`, Anker nicht neu zu setzen), wird in
   place fortgeschrieben statt eine neue Sample-Tabelle samt aller Zweige zu bauen. Die Prüfungen auf `kind`
   und `rammer` sind Absicherung (laut Test unerreichbar), das Re-Anker-Verhalten ist erreichbar und gepinnt.
   (3) Parity-Lane (`judgeRuntimeParity`, seit 2026-10-22 entfernt, siehe `AntiNativeSpoof`): `'parity-'..field` wird einmal gebaut,
   Skalarfelder werden inline verglichen, und ein Feld ohne Abweichung und ohne offenes Mismatch (`lane.armed`)
   geht nicht an `observeTelemetryDivergence` (97.851 → 2.249 Aufrufe über 9000 Urteile, dieselben 23 Bans).
   **Was die Messung nicht sieht:** `weaponDamageEvent`, `explosionEvent` und `ptFxEvent` fehlen im Bench
   (`entityCreating` seit Teil 3 über `BENCH_ENTITY_RATE`), auf einem vollen Server dürften sie einen großen
   Teil der echten Last stellen. Dafür zuerst ein Bench-Szenario bauen, nicht
   geraten optimieren. **Boden:** der Telekinese-Scan bleibt der größte Posten (~109k von 340k virtualisierten
   Instr./s). Verlustfrei wäre noch ein `rest`-Flag am Sample (geschätzt −7 Instr. je Fahrzeug und Scan); alles
   darüber ist Policy: `scanVehicleTelekinesis` auf `PRESET(FAST)` (geschätzt −11 % gewichtet) oder ein
   250-ms-Takt statt 150 ms (ebenfalls ca. −11 %). Das Client-Profil ist flach (größte Einzelfunktion, die Legacy-
   Authority-Fence, 3,9 % aller im Bench gezählten Instruktionen, der Rest unter 3,5 %): verlustfrei gibt es dort
   nichts Nennenswertes mehr, weniger hieße seltener oder schwächer prüfen.
   **Server-Hotpath-Runde, Teil 3 (2026-10-21, verlustfrei; nie auf einem FXServer gelaufen).** Neues
   Bench-Szenario: `BENCH_ENTITY_RATE=<n>` (Erzeugungen pro Sekunde für den ganzen Server, Standard 0 = aus,
   dann bleibt der Standardlauf unverändert) feuert `entityCreating` und danach `entityRemoved` für eine
   Mischung aus Umgebungs-Peds/-Fahrzeugen (Population 1–4), freigegebenen (5), Script-Fahrzeugen/-Peds (6/7) und
   Objekten, 5 % mit anderem ersten Besitzer. Mit dem Szenario läuft der Lauf mit ausgeschaltetem Spawn-Trio
   (wie bei neuen Lizenzen; das Trio bannt Script-Entities ohne Intent und macht den Lauf ungültig), die
   Policy-Datei heißt dann `server-policy-<profil>-entities.lua`. Gemessen vorher: 301 virtualisierte und 365
   `PRESET(FAST)`-Instruktionen je Erzeugung, davon fast alles die Bypass-Kette (`activeFor`, `bypassed`,
   `hasGameplayBypass`). Zwei Änderungen: (1) `activeFor` liest für einen Aufruf ohne Zeitangabe (jeder
   Event-Handler) den Timer einmal selbst und beantwortet einen frischen Treffer damit, statt in `bypassed` noch
   einmal den Timer zu lesen. (2) Der Antwort-Cache eines Spielers wird nach 5 s nicht mehr verworfen und neu
   aufgebaut, wenn kein Eintrag in `BypassGroups` ein ACE-Objekt hat (`bypassGroupsUseAce`, je Gruppenliste
   gemerkt): dann ändert sich eine Antwort nur mit Policy-Revision oder Verbindung, beides verwirft den Eintrag
   weiter sofort; der Eintrag wird nur erneuert (`checkedAt`, `freshAt`). Nicht erneuert wird ein Eintrag ohne
   Verbindungsepoche (`connectionEpoch == 0`, ein noch nicht verfolgtes Verbindungs-Handle, das ein anderer Spieler
   bekommen kann), und die Prüfung `validPlayer` läuft vor der Erneuerung wie vor dem Neuaufbau. Gemessen
   (32 Spieler, alles an): `PRESET(FAST)` 126.880 → 62.855 Instr./s (−50 % gegenüber dem Stand vor Teil 2),
   virtualisiert 366.118 → 335.325 (−8,4 %), Selbstzeit 82,8 → 69,5 ms/s (−16 %), gewichtet rund −15 %. Mit
   40 Erzeugungen/s: Handler je Erzeugung 269 virtualisiert + 184 `PRESET(FAST)` (vorher 301 + 365).
   Tests: `test-server-hot-paths.mjs` (Abschnitt 2b: der Fall mit ACE-Objekten muss Aufrufe und Cache auf den
   Buchstaben gleich halten, der ACE-freie Fall nur die Antworten, mit Mutationen für Epoche, Revision,
   Epoche 0 und ACE-Policy; `bypassGroupsUseAce` einzeln mit Zähler für die Memo).
   **Server-Hotpath-Runde, Teil 4 (2026-10-21, verlustfrei bis auf eine benannte Luraph-Klasse; nie auf einem
   FXServer gelaufen).** Neues Bench-Szenario `BENCH_DAMAGE_RATE=<n>` (Treffer pro Sekunde für den ganzen Server,
   ein Schusswechsel mit Pistole auf Spieler, Umgebungs-Peds und Fahrzeuge; der Schütze hält die Waffe nur für
   die Dauer des Events, ein getroffener Spieler verliert Leben, geheilt wird erst nach einer Treffer-Pause, sonst
   sähe er für `Anti-Invincible V2` unverwundbar aus). Vor dieser Runde fehlte der Posten, der auf Kampfservern
   (Gangwar/Arena) am häufigsten läuft, im Bench ganz: ein `weaponDamageEvent` kostete 816 virtualisierte + 396
   `PRESET(FAST)`-Instruktionen und 59 Engine-Abfragen. Fünf Änderungen, jede gegen den eingefrorenen Altcode in
   fengari bewiesen:
   (1) `activeFor` prüft den Zeitparameter mit `== nil` statt mit `type(...)`: das ist der meistgerufene Server-Helfer
   (rund 3.200 Aufrufe/s bei 32 Spielern), der Aufruf mit einem Nicht-Zahl-Hinweis nimmt denselben Weg über
   `bypassed` und endet im selben Ergebnis und Cache-Zustand (`test-server-hot-paths.mjs`, Abschnitt 2b, mit dem
   Hinweis `'bad'`). (2) Der Telekinese-Scan (150 ms über alle Fahrzeuge, größter Einzelposten des Servers) merkt
   sich pro Sample lazy, ob das Fahrzeug „ruht“ (`rest`: Anker gesetzt, keine Drag-Serie, kein Urteil) und ob die
   Anker-Distanz über 0,5 m liegt (`anchorFar`), statt es für jedes geparkte Fahrzeug in jedem Scan aus drei Feldern
   bzw. einer Vektordifferenz neu zu rechnen. Beide Werte gelten nur für den Sample, in dem sie stehen (Position und
   Anker ändern sich nur in einem neuen Sample), und werden erst im ersten Scan gebildet, der sie braucht. **Einzige
   Abweichung vom Buchstaben des Altcodes:** `moved == 0` war schon vorher „Länge der Differenz ist 0“; ein Positions-
   wechsel unterhalb von etwa 1e-19 m (die Quadratsumme läuft in Float32 auf 0) würde `anchorFar` aus der Position des
   Vorscans statt der des aktuellen Scans lesen, und das nur, wenn dabei zufällig genau die 0,5-m-Grenze überschritten
   wird; erreichbar ist das mit OneSync-Koordinaten nicht. Der Test prüft jeden Sample auf frische Caches (`stale`)
   und fängt 19 Mutationen. (3) Der `weaponDamageEvent`-Handler liest, was er über das getroffene Entity und den
   Schützen wissen will (existiert es, ist es ein Spieler-Ped, wem gehört es, welchen Typ hat es, existiert der
   Schützen-Ped), einmal in `hitLive`/`hitIsPlayerPed`/`hitOwner`/`senderPedLive`/`hitType`, statt es bis zu siebenmal
   zu erfragen. **Tragend ist die Yield-Grenze:** der einzige Aufruf im Handler, der den Thread unterbrechen kann
   und danach weiterläuft, ist `ban(driver, 'AntiReplicatedVehicleGodmode', ...)` (Evidence-Capture); danach ist die
   Welt womöglich eine andere, deshalb setzt der Zweig `mayHaveYielded = true`, und `senderPedExists` und das Ziel von
   `Anti-Invincible V2` werden dann frisch gelesen wie vorher. Wer im Handler eine weitere Stelle einbaut, die ein
   Urteil fällt und danach nicht zurückkehrt, setzt dasselbe Flag. Test: `test-damage-handler.mjs` (Handler gegen
   `scripts/reference-lua/weapon-damage-handler.lua` in einer simulierten Welt, 3.000 Treffer, davon 500 gezielt
   gebaute Paare für den Yield; der Ban verändert die Welt wie ein suspendierter Thread; 15 Mutationen). Die
   Pins in `test-server-lanes.mjs` (`hitFacts`) und `test-wails-security.mjs` folgen dem neuen Text.
   (4) Die Transport-Wächterschleife (alle 100 ms über alle Spieler) verlässt einen Spieler mit abgeschlossenem
   Handshake und bestätigter Readiness nach zwei Tabellenzugriffen: jede ihrer Prüfungen braucht einen fehlenden
   Handshake oder eine fehlende Bestätigung, und `reassertBootstrapIsolation` kehrt für einen bestätigten oder
   bannenden Spieler ohnehin sofort zurück (der Test pinnt diese zwei Zeilen). `test-transport-watch.mjs` gegen
   `scripts/reference-lua/transport-watch-loop.lua`, 6.000 Runden. (5) **Luraph-Klasse, nicht Verhalten:**
   `normalizeWeaponHash` (Wertebereichsprüfung und ein Modulo, 3,9k virtualisierte Instruktionen/s) läuft jetzt
   `VM(NONE)` nach demselben Kriterium wie die Zeitarithmetik (kein Geheimnis, keine Detection-Semantik); die
   Klasse ist in `test-server-hot-paths.mjs` gepinnt und mit einer Zeile rückgängig zu machen.
   **Gemessen** (32 Spieler, alles an, `--compare HEAD`, 60 s, gleicher Bench): Leerlauf virtualisiert
   335.706 → 313.531 Instr./s (−6,6 %), `PRESET(FAST)` 63.200 → 56.543 (−10,5 %), unvirtualisiert 74.705 → 79.819
   (+6,9 %, `normalizeWeaponHash`), gewichtet (13,6/8/1,4) 5,18 → 4,83 Mio. (−6,7 %); Telekinese-Scan 109.159 →
   97.469 (−10,7 %), `activeFor` 56.497 → 49.872 `PRESET(FAST)` (−11,7 %), Transport-Wächterschleife 12.046 →
   5.473 virtualisiert (−54,6 %). Mit 71 Treffern/s: ein Treffer 816 → 735 virtualisiert (−9,9 %), 396 → 360
   `PRESET(FAST)` (−9,1 %), Engine-Abfragen je Treffer 58,7 → 41,1 (−30 %). **Nicht gebaut, weil Owner-Entscheidung
   (Regel Nr. 2/4, Stand dieser Runde unverändert offen):** `scanVehicleTelekinesis` auf `PRESET(FAST)` (rechnerisch
   −5,6 × 97.469 virtualisierte Instr./s, etwa −10,5 % gewichtet) oder sein 150-ms-Takt auf 250 ms (etwa −10 %);
   der Körper des 250-ms-Spielerloops auf `PRESET(FAST)` (der Körper allein 40k virtualisiert/s, etwa −4 %
   gewichtet; mit seinen Helfern `judgeReplicatedPlayerState`, `sampleBlink`, `recordVictimHistory`,
   `observeTelemetryDivergence`, `readTrustedPlayerState`, zusammen 130k/s, etwa −14 %). Der Loop selbst ist flach
   (jede Zeile unter 6 %), weitere verlustfreie Kürzungen dort sind je unter 1 %. Auf Clientseite
   steht außerdem `EVIDENCE_PREROLL_ENABLED = true` in `web/ui.js` (Testbox-Stand): die dauerhafte Frame-Beschaffung
   ist der größte nicht gemessene Client-Posten und gehört vor einem Flotten-Release auf einer Testbox mit FPS-Anzeige
   gemessen.
   **Server-Start: der Luraph-Prolog von `shared.lua` ist der Kostenblock (gemessen 2026-10-05).**
   FXServer startet Resources nacheinander auf dem Main-Thread, und jede instrumentierte Resource
   kompiliert und initialisiert die komplette obfuskierte `shared.lua` (Client- und Server-Zweig in einer
   Datei). Luraph-Build (damals noch v14.9), echtes Lua 5.4, 200 Resources: Kompilieren 1,7–2,3 ms, Ausführen
   **~92 ms pro Resource** (unobfuskiert 0,16 ms), davon **~81 ms vor der ersten Zeile von `shared.lua`**:
   Luraph dekodiert bei jedem Laden seinen Bytecode-Blob (257 von 310 KB der Datei) in reinem Lua. Der
   Prolog wächst mit der Menge virtualisierten Codes, nicht mit dem, was `shared.lua` beim Laden tut;
   Optimierungen an `shared.lua`s Setup erreichen höchstens die übrigen ~10 ms. Messen mit
   `BENCH_HOOK=0 BENCH_SHARED_PROBE=1 npm run bench:server -- --resources 200 --players 8 --seconds 5
   --shared on --shared-file dist/Wails/stuff/shared/shared.lua` (Zeilen `SHARED LOAD`). Windows-Uhr hat
   15,6-ms-Ticks, deshalb über viele Resources mitteln. Absolutwerte auf FXServer (LuaGLM) können
   abweichen, die Größenordnung deckt sich mit dem beobachteten langsameren Start.

   **Gleichwertige Abkürzungen (Stand 2026-10-02, Owner-Freigabe nach Regel Nr. 2: „solange Detections und
   Selbstschutz nicht schlechter werden“).** Jede liefert exakt dasselbe Ergebnis und dieselben Reparaturen
   wie der volle Pfad; Takt, Abdeckung und Prüfumfang bleiben gleich:
   - Config-Witness: Schlüssel und skalare Einträge einer Tabelle werden inline gefaltet (gleicher Digest,
     gleiche Reihenfolge), nur verschachtelte Tabellen rekursieren. Deshalb sechs statt vier Fold-Stellen
     im Client (`test-wails-security.mjs` pinnt beide Zahlen und die Digest-Regeln).
   - Poly1305 (Client **und** Server): ein voller 16-Byte-Block (und r) wird direkt aus vier 32-Bit-Wörtern
     in die zehn Limbs zerlegt, Float-Arithmetik wie der allgemeine Pfad; `polyBlock` rechnet in Locals
     und schreibt `h` nicht zurück (der Aufrufer nutzt es nur noch als nächsten Ausgabepuffer).
   - Ledger-`validateSequence`: läuft nur bis zum höchsten Slot, den ein Schlüssel oder ein Reverse-Eintrag
     belegt (statt immer 512), eine Vorwärts-Reparatur weiter oben hebt die Grenze an
     (`test-ledger-sequence.mjs`, Differenz gegen die 512er-Fassung).
   - Strike-Reset eines Schlüssels, den nichts hält, und Batch-Remove eines Waffenschlüssels, den keine Kopie
     hält: kein Schreiben, `intact` ist nur die Container-Hälfte. Integritäts-Watchdog: die Extra-Key-Suche
     im öffentlichen Config-Backing läuft nur, wenn es mehr Einträge als die Baseline hat
     (`test-detection-state-shortcuts.mjs`, Differenz gegen die vollen Pfade inkl. Manipulation).
   - `legacyMain`: die beiden Durchläufe nach dem Waffen-Katalog-Walk sind einer (Miss-Streak der
     gesehenen, Unowned-Sammlung der übrigen Waffen, disjunkter Zustand).
   Gemessen: alle Detections an 7,19 → 5,91 ms/s (virt 46.717 → 43.717/s, novirt 78.690 → 53.097/s); alle
   aus 3,65 → 2,93 ms/s. **Was übrig bleibt, ist die Prüfung selbst** (Fences pro Crossing, Watchdog-Sweeps,
   Sample-Takt der Detections); weniger davon wäre ein schwächerer Schutz, nicht eine Optimierung.

   **Hochfrequente Gameplay-Worker bündeln Samples pro Fence-Zyklus (Stand 2026-10-01).** `aimBot`
   (75–135ms beim Zielen), `internalCheat` (500/40ms, bis 2026-10-22 100/40ms) und `freeCam` (800–1200ms, bis 2026-10-22 200–300ms) committen einen
   Gameplay-Zyklus pro `Trusted.GAMEPLAY_SAMPLE_BATCH_MS` (1000ms) statt pro Sample; der Abstand
   zwischen zwei Samples ist unverändert. Jeder Yield zwischen zwei Samples ist ein `resumeOnly`-Crossing
   (`waitForGameplayDetection(name, ms, true)`), **nie** ein roher `Citizen.Wait`: die Post-Yield-Fence
   erkennt einen getauschten Worker-Local vor dem nächsten Sample (der TOCTOU-Pfad aus dem
   Inline-Legacy-Authority-Vektor); ein roher Wait würde einen Tausch-und-Zurücktausch innerhalb eines
   Batches unsichtbar machen. `scripts/test-gameplay-sample-batching.mjs` pinnt beides und das
   Budget gegen das 30s-Stall-Fenster des Servers. Gemessen −20 % virtualisierte Instruktionen im
   Idle-Profil. Wer einen weiteren schnellen Worker baut, bündelt genauso.

   **`legacyMain` liest den Waffenkatalog in Scheiben vor (Stand 2026-10-09, Owner-Freigabe nach Regel Nr. 2;
   nie auf einem FXServer gelaufen).** Der Katalog-Durchlauf (zwei Native-Reads pro Eintrag eines Katalogs
   von weit über hundert, damals alle ~2 s; seit 2026-10-19 alle ~3 s, siehe Waffen-Ablauf) war der größte Einzelposten des Workers und lief in einem Frame. Der
   Thread liest die Besitz-Antworten jetzt VOR dem Zyklus-Body in Scheiben zu je 40 Einträgen
   (`WEAPON_PREFETCH_SLICE`, `weaponPrefetchSlice`), jeweils getrennt durch ein `resumeOnly`-Fence-Crossing, und der
   Durchlauf im Body verbraucht das Ergebnis. Das Crossing muss aus der Thread-Funktion selbst kommen (der
   Fence bindet ein Resume an die Funktion, die das Ticket genommen hat, also nicht aus dem pcall des
   Bodys); der Prefetch-Block enthält deshalb bewusst keine Closure. Gelesen wird nur, wenn der Katalog
   schon existiert (die erste Runde baut und liest live), eine Waffen-Detection an ist und der Durchlauf
   in den nächsten 50 ms fällig ist. Nach jedem Yield wird das Ped und die Katalog-Tabelle neu geprüft; bei
   Abweichung wird der Prefetch verworfen. Der Body benutzt ihn nur für dasselbe Ped und dieselbe Tabelle,
   fehlende Einträge liest er live — ein fehlender Prefetch kostet also nur den alten Ein-Frame-Burst.
   Gemessen (Bench, Idle-Profil): der größte `legacyMain`-Frame fällt von ~47.700 auf ~31.000 Instruktionen
   inklusive emulierter Natives. Die Wartezeit eines Zyklus wächst bei einem Prefetch um die Scheiben-Frames
   (drei bis fünf), die Sample-Abstände der übrigen Lanes ändern sich nicht. Die hohe `noClipLegacy`-Spitze im
   Bench (78.000) besteht zu etwa drei Vierteln aus emulierten Natives des Harness und wurde deshalb nicht
   umgebaut. Test: `scripts/test-weapon-prefetch.mjs` (echte Lua-VM, ausgelieferter Text, 13 Mutationen).

   **Rest der `legacyMain`-Spitzen (Stand 2026-10-10, Owner-Freigabe „alles davon“ nach Regel Nr. 2; verlustfrei,
   nie auf einem FXServer gelaufen; Test `scripts/test-weapon-baseline-helpers.mjs`).** Eine zweite Aufnahme zeigte im
   Steady State nur noch `legacyMain` mit ~5,8 ms alle ~10 s (statt ~1,7 ms) und einen 152-ms-Ausreißer beim
   Katalog-Neuaufbau. Vier Maßnahmen, keine ändert Takt, Schwelle oder Urteil:
   (1) **Hash-Cache im Waffenkatalog:** `buildWeaponCatalog` fragt `GetHashKey` pro Name nur einmal
   (`weaponNameHashes`, nur echte Zahlen, höchstens 1024 Einträge, darüber live wie vorher); ein Neuaufbau bei
   Ped-/Policy-Wechsel kostet damit kaum noch Natives. (2) **Die zwei mechanischen Schleifen des Baseline-Scans**
   (`Trusted.weaponCatalogPartition`: Miss-Streak löschen, Unowned sammeln, Suspect-Ammo/Reported-At verwerfen;
   `Trusted.weaponMissEvictions`: Misses zählen) sind `VM(NONE)`-Helfer wie `poolNewEntities`: reine Tabellenarbeit ohne
   Geheimnis und Urteil. Was urteilt, bleibt virtualisiert im Aufrufer: `resetStrike` (einmal pro verworfenem Suspect, in
   Katalogreihenfolge), das Eviction-Tor (`transitionSettling`/`dead`), `allowedWeaponsBatch('remove')` und der Latch.
   (3) **Phasenversatz der 10-s-Prüfungen:** Invisible, Night Vision, AFK, Waffenschaden/-komponenten liefen nach dem
   ersten Durchlauf ewig im selben Zyklus. Der erste Lauf bleibt sofort, nur der Folgetermin wird einmal verschoben
   (Night Vision +2 s, Invisible +4 s, AFK +6 s, Waffenschaden +1 s); jede Prüfung bleibt bei 10 s Periode.
   Invisible bleibt mit 14 s unter seinem 15-s-Bestätigungsfenster (`confirm('Invisible', …, 2, 15000)`), das der Test
   als Beziehung pinnt. (4) **Pickup-Unterdrückung in Scheiben:** `AntiPickupSpawn` rief alle ~10 s rund 300-mal die
   geschützte Native `ToggleUsePickupsForPlayer` auf (jede mit Source-/Stack-Prüfung des Native-Exec-Guards), das war
   der Löwenanteil der ~5,8 ms. Jetzt trägt jeder Zyklus seinen Anteil (`Trusted.pickupSliceCount`, Cursor
   `state.pickupCursor`, `pickupNextCheckAt` ist nun die Zeit, bis zu der die Hashes abgearbeitet sind und rückt um genau die
   Zeit vor, für die die Hashes stehen): jeder Hash wird weiter etwa alle 10 s gesetzt, der erste Durchlauf nach dem Armieren
   oder einem Reset (`pickupNextCheckAt == 0`) setzte alle sofort, ein langer Stall holte alles in einem Zyklus nach
   *(überholt am 2026-10-25, siehe unten)*. Der Aufruf bleibt ein direkter, literaler
   `togglePickupForPlayer(playerId, state.pickupHashes[index], false)`.
   **Der Durchlauf nach Armieren, Reset und Stall ist ebenfalls verteilt (2026-10-25, Owner-Auftrag; Detection-Logik nach Regel Nr. 2 mit
   bestätigtem Risiko; nie auf FXServer/Client gelaufen, nicht ausgerollt).** Ursache der Messung: eine Aufnahme des Dev-Builds zeigte
   35 Läufe von `legacy:pickups` mit im Schnitt 3,75 ms und einmal 30,2 ms (bei 183 Hashes, 115 Waffen- plus 68 weitere Pickups); im Dev-Build
   kostet jeder Aufruf der geschützten Native die 25-Frame-Stack-Prüfung (`gatherStack` + `validateNativeCallStack`, ~100 µs; im Luraph-Build
   entfällt sie). Jetzt: nach `pickupNextCheckAt == 0` läuft ein **Warm-up** über `Trusted.PICKUP_WARMUP_CYCLES` (3) Zyklen mit
   `ceil(Rest / Zyklen übrig)` Hashes pro Zyklus (`state.pickupWarmupLeft`/`pickupWarmupDone`), danach der normale 10-s-Umlauf; ein Stall
   zahlt mit demselben Deckel pro Zyklus zurück (`ceil(Gesamt / 3)`), nie in einem Zyklus. Die Folge ist eine kurze Lücke: nach einem Reset
   sind bis zu ~6 s lang noch nicht alle Pickup-Typen unterdrückt (vorher sofort). Es ist keine Ban-Logik, ein Fehlban entsteht dadurch
   nicht. `Trusted.PICKUP_WARMUP_CYCLES` auf 5 gäbe den flachsten Verlauf (dann ≤ ~10 s Lücke). Das Abschalten von `AntiPickupSpawn` stellt
   weiterhin alle Hashes in einem Zug zurück (selten, nicht angefasst). Test: `test-weapon-baseline-helpers.mjs` (Abschnitt 4).
   Bench (Instruktions-Proxy, Idle-Spieler): größter `legacyMain`-Frame 82.900 → 39.100 Instruktionen. Nicht angefasst, weil
   in der Aufnahme nicht auffällig: `noClipLegacy`/`noClipV1V15`/`freeCam` (steady < 3 ms), die 12-/13-ms-Ausreißer von
   `antiPlayerCrasher` und der `legacyLocalGuard`-Fence (beide exakt im globalen Stall bei 148 s, in dem auch `monitor`
   und `shared.lua` hängen) und die Startspitzen direkt nach dem Join. **Offen:** `shared.lua`s Sekunden-Thread im
   Wails-Resource zeigt weiter 3–4,5 ms alle ~10 s (Ursache ungeklärt, möglicherweise GC), und die tatsächliche
   Wirkung aller Punkte unter Luraph ist ungemessen.

   **Luraph-Profil und zwei weitere verlustfreie Kürzungen (Stand 2026-10-22, Owner-Freigabe „nur verlustfrei“; nie auf
   einem FXServer gelaufen; Tests `scripts/test-weapon-component-slices.mjs`, `scripts/test-internal-cheat-idle.mjs`).**
   Erste Aufnahme des Luraph-Builds (21 s, DevMode-Messpunkte, `AntiPickupSpawn` und `internalCheat` an, ~144 FPS):
   Wails 18,2 ms/s von 27,5 ms/s Skriptzeit (1,8 % eines Threads, im Dev-Build waren es 3,15). `AntiPickupSpawn` kostet
   dort nur 0,32 ms/s; die 3,4 ms aus dem Dev-Profil waren die 25-Frame-Stack-Prüfung, die es nur im Dev-Build gibt.
   Inklusive Zeit je Worker in ms/s: `internalCheat` 4,2, `legacyMain` 3,8, `freeCam` 2,1, `noClipLegacy` 1,8, Integritäts-
   Watchdog 1,1. 18 von 3000 Frames hatten einen Wails-Tick über 3 ms (Frame im Median 7,5 statt 7,0 ms), kein Frame über
   12 ms trug Wails-Zeit. Die Spitzen (4–5,7 ms) entstehen, wenn der `legacyMain`-Zyklus (~2 ms) mit `legacy:weaponComponents`
   (1,7 ms, alle ~10 s) oder einem anderen Worker im selben Frame zusammenfällt. Zwei Änderungen, keine ändert Takt, Schwelle
   oder Urteil:
   (1) **Komponenten-Scan in Scheiben:** `AntiWeaponComponentModifier` las 64 Komponenten in einem Frame. Der Durchlauf
   startet weiter am 10-s-Tor, prüft aber in fünf aufeinanderfolgenden Zyklen je höchstens 13 Komponenten
   (`Trusted.weaponComponentSliceEnd`, `Trusted.WEAPON_COMPONENT_SLICES`, Cursor `state.weaponComponentCursor`). Gleich
   bleiben Reihenfolge, Urteil und Abbruch beim ersten Fund (der Fund beendet den Durchlauf wie vorher); Ausschalten des
   Schalters, Ped-/Policy-Reset (`resetRuntimeState`) und ein Stall mitten im Durchlauf (kein Neustart, nichts doppelt)
   sind gepinnt. Die Komponenten werden weiter einmal pro ~10 s gelesen, nur nicht mehr zum selben Zeitpunkt; der
   Schalter `AntiWeaponDamagesModifier` wird je Scheibe gelesen statt einmal je Durchlauf. (2) **`internalCheat`-Leerlauf:**
   `IC.sample` liest `GetFinalRenderedCamRot` erst, wenn das Ergebnis gebraucht wird (Fenster offen, `hot` oder fällig; im
   Leerlauf eine Native weniger von sieben), `IC.prev` trägt nur noch die gelesenen Felder, und Cursor-Lesen,
   Contiguity-Test und die zwei Fälligkeitstests stehen inline statt in vier Hilfsfunktionen (`IC.cursor` entfällt, `IC.elapsed`/
   `IC.reached` bleiben für die übrigen Stellen). Ein nicht lesbarer Winkel gilt weiter als nicht beurteilbar (Fenster zu,
   Serie zurückgesetzt); nur im Leerlauf wird er nicht mehr geprüft, weil er dort nichts entscheidet. Der Differenztest fährt
   den ausgelieferten Block und den alten Block durch zufällige Verläufe (Fenster, Tab-out, Klicks, Blocker, Ped-Wechsel,
   Lesefehler, Zeitsprünge an der 400-ms-Grenze) und verlangt gleiche Fokus-Aufrufe, Reports, Strikes, Nachrichten und Waits in
   jedem Tick. **Messung (nur Proxy, `bench:client` 90 s, vorher/nachher):** `internalCheat` 27.098 → 25.770 virtualisierte
   Instruktionen/s (−4,9 %), Client gesamt virtualisiert −1,2 %. Unter Luraph geschätzt 0,3–0,6 ms/s, nicht gemessen; die
   Spitzen verlieren die 1,7 ms des Komponenten-Scans. **Bewusst nicht gebaut (Owner-Entscheidung, Regel Nr. 2/Falle 5):** ein
   langsamerer Leerlauf-Takt (100 ms halten Contiguity, Tab-out und `lastFireAt` frisch; **am selben Tag vom Owner freigegeben, siehe „B1 bis B3“**), `PRESET(FAST)` auf `IC.sample`/
   `IC.trackTabOut` (senkt die Sicherheitsstufe) und alles am Fence-Crossing zwischen den Samples (rund 0,87 ms/s plus
   0,79 ms/s Thread-Wrapper, das ist der Gameplay-Cycle-Fence). **Offen:** ein neues Luraph-Profil nach dem Release zeigt, ob
   die Kürzungen dort ankommen.

   **Native-Referenzen einmal auflösen (Stand 2026-10-22, Owner: „alles, verlustfrei“; nie auf einem FXServer gelaufen).**
   Jeder `native(name, fallback, …)`-Aufruf ist ein virtualisierter Funktionsaufruf mit Tabellenzugriff, Typtest und `pcall`;
   bei rund 600 Native-Aufrufen pro Sekunde (Bench) ist das der größte einzelne Posten von Wails, nicht der Wrapper-Körper
   (der ist schon schlank). `internalCheat` (`IC.sample`, `IC.blocked`, Schleife), `freeCam` (`FC.sample`, Schleife),
   der Outfit-Lauf (`OUTFIT.read`, 43 Natives pro Sekunde) und `noClipV1V15` (88 Aufrufstellen) lösen ihre Natives jetzt beim
   Thread-Start bzw. beim ersten Lesen über `privatePinnedNative` auf und rufen sie als `local ok, v = pcall(ref, …)` mit
   demselben Fallback wie vorher; `noClipV1V15` nutzt `PN.Name(…)` statt `privatePinnedNative('Name')(…)`. Eine fehlende
   Native bleibt ein Fehlschlag (`pcall(nil)` ist `false`, der Fallback greift wie bei `native()`). Eine vorab aufgelöste
   Referenz ignoriert einen späteren Austausch des Tabelleneintrags und ist damit nicht schwächer als der Tabellenzugriff.
   **Exec-Natives bleiben literal** (`SetEntityCoords` in `noClipV1V15`): ihr Aufruf muss auf einer eigenen Zeile mit dem Namen
   stehen, sonst scheitert im Dev-Build das Stack-Gate. Selten laufende Zweige (Fahrzeug, Script-Kamera, Fenster schließen,
   Probe) und `noClipLegacy` (105 Aufrufstellen mit der Fallback-Regel `ok and value or fallback`) blieben bewusst auf dem
   Wrapper. **Stille Fehlerrichtung:** ein vertippter oder nicht gepinnter Name löst zu `nil` auf, der Read liefert still den
   Fallback und die Prüfung sieht nichts mehr. Dagegen `scripts/test-native-hoisting.mjs` (Quelltext: jeder `NR.`/`PN.`-Zugriff
   steht in der Auflösungsliste, jeder Name ist ein gepinntes Native und kein Exec-Native, die gehobenen Reads kommen nicht über
   den Wrapper zurück) und `scripts/trace-natives-diff.mjs`.
   **`scripts/trace-natives-diff.mjs <a|git:REV> <b|git:REV>`** bootet beide `client.lua` im Bench mit gleichem Seed und
   vergleicht jeden Native-Aufruf in Reihenfolge (Thread, Name, Argumente); identisch heißt Exit 0, sonst erste Abweichung und
   Aufrufzahlen je Thread/Native. Dafür bekam der Harness `BENCH_SEED` und `BENCH_TRACE_NATIVES`, und `runtime-setup.mjs` baut
   Lua mit festem String-Hash-Seed (`lstate.c`, nur im Cache): sonst unterscheiden sich `pairs()`-Reihenfolgen und die
   JSON-Schlüsselfolge je Prozess. Die Hoisting-Runde ist gegen den Stand davor über 90 s und 50.822 Aufrufe identisch; das
   Orakel sieht nur die Pfade eines ruhenden Spielers zu Fuß (Fahrzeug, Kampf, Script-Kamera nicht), dafür gelten die
   Worker-Tests mit eigenen Stubs. Die Test-Stubs für `privatePinnedNative` schlagen den Wert beim Aufruf nach, weil die Testwelt
   (anders als ein echtes Native) ihre Werte ändert. **Messung (Bench-Proxy, 90 s, vorher/nachher dieser Session):** Client gesamt
   149.817 → 138.583 Instruktionen/s (−7,5 %, gewichtet 13,6/8/1,4 rund −7 %); `internalCheat` −27 %, `freeCam` −17 %,
   `noClipV1V15` −15 %, `noClipLegacy` −8 %. Unter Luraph ungemessen.
   **Was verlustfrei nicht mehr geht (Stand dieser Runde, mit Zahlen aus dem Luraph-Profil vom 2026-10-22):** das Wails-Gerüst ist
   flach (größte Einzelposten: Authority-Fence 4 %, Native-Wrapper und `enabled`-Kette je ~3 %); Fence und Thread-Wrapper
   (4,8 ms/s) sind Selbstschutz. Weitere Senkung kostet Erkennung oder Sicherheitsstufe und braucht Owner-Entscheidungen:
   Takte (`internalCheat`-Leerlauf, `freeCam` und Outfit sind seit B1 bis B3 unten gesenkt; offen: Waffen-Scan ~3 s), Beta-Defaults neuer Lizenzen
   (**bleiben an**, Owner 2026-10-22: damit sichtbar wird, was Fehlbans macht),
   `PRESET(FAST)` auf Detection-Bodies (server: Telekinese-Scan ~30 % der gewichteten Last, −12 % bei FAST). Ungemessen und
   wahrscheinlich größer als alles in Wails: `shared.lua` je instrumentierter Resource (~0,15–0,2 ms/s je Resource im Profil,
   Hochrechnung 25–45 ms/s bei 150–250 Resources) samt Luraph-Prolog beim Laden, und die NUI-Seite (`EVIDENCE_PREROLL_ENABLED`
   hält zwei Encoder dauerhaft, gemessen ~4 % eines Kerns je Encoder).

   **B1 bis B3: langsamere Takte für `internalCheat`, `freeCam` und den Outfit-Lauf (Stand 2026-10-22; Owner hat die Risiken
   nach Regel Nr. 2 ausdrücklich bestätigt und autorisiert; nie auf einem FXServer gelaufen; nicht ausgerollt, Defaults
   unverändert, alle Detections bleiben an wie bisher).** Die Takte sind Detection-Verhalten, deshalb stehen hier die
   gekoppelten Grenzen, die mitwandern mussten (Falle Nr. 5: eine Per-Sample-Distanz ist eine Geschwindigkeit, ein Fenster
   unter zwei Polls macht die Detection unerreichbar).
   (B1) `internalCheat`: Leerlauf-Takt `IC.pollMs` 100 → 250 ms; Fenster bleiben bei 40 ms. `maxGapMs` bleibt 400 (Reserve für
   einen Frame-Hitch auf dem Leerlauf-Takt: 150 ms statt 300 ms, ein längerer Hitch bricht die Contiguity und setzt die
   Serien zurück, löst nie einen Ban aus). Das Probe-Fenster hing zufällig an `IC.pollMs` als Reserve für sein letztes
   Sample (80 + 350 + pollMs); dafür gibt es jetzt `probeCloseMarginMs = 100`, die Fensterlänge bleibt 530 ms. Der Fehlalarm-
   Weg, der entsteht: `lastFireAt` kann im Leerlauf bis zu 250 ms alt sein; ein Schuss in dieser Lücke vor dem Öffnen des
   Fensters fehlt in der 3-s-Rückschau von V1. Ein Klick im Fenster wird mit 40 ms gesehen und bringt seinen eigenen Schuss
   mit; betroffen wäre nur ein Fenster, das direkt nach einem kurzen Schuss aufgeht und dann einen Klick ohne Schuss sieht.
   Tab-out wird einen Sample später erkannt.
   (B2) `freeCam`: Poll 200–300 → 400–600 ms, `maxGapMs` 450 → 900, `windowMs` 1500 → 3000 (drei Samples im größten Abstand),
   `camStepMin` 0,75 → 1,5 und `pedStepMax` 0,3 → 0,6: beide sind Distanzen pro Sample und behalten damit ihre Geschwindigkeit
   (3 m/s Kamera, 1,2 m/s Ped); ohne diese Anpassung hätten die doppelten Schritte mehr ehrliche Kamera-Bewegungen als
   Freecam gezählt. Zeit bis zum Ban nach drei zusammenhängenden Treffern: etwa 1,2–1,8 s statt 0,6–0,9 s; `samples = 3`
   bleibt. `test-freecam-v2.mjs` pinnt die Geschwindigkeits-Beziehungen und rechnet die Szenarien mit `POLL`/`FLY`.
   (B3) Outfit: `OUTFIT.everyCycles = 2` (Tor am Anfang der Stichprobe, bevor irgendeine Native gelesen wird; ein
   ausgeschalteter Schalter setzt den Zähler zurück, der erste Zyklus danach läuft sofort). Abstand zweier Samples damit
   1,7–2,3 s; `maxGapMs` 3000 → 5000 und `witnessWindowMs` 4000 → 5000 (je mindestens zwei Sample-Abstände; das längere
   Zeugenfenster entschuldigt eine Änderung, die bis zu 5 s nach einer ehrlichen Skript-Änderung kommt, statt 4 s). Der
   Helm-/Fahrzeug-Schutz (Prop 0) sieht Ein- und Ausstieg jetzt im Abstand von 2 s statt 1 s; ein Wechsel von unter 2 s
   zwischen zwei Samples sieht er nicht, dafür gilt weiter die Nachlaufzeit von 5 s nach dem letzten gesehenen Fahrzeug.
   **Messung (Bench-Proxy, 90 s, gegen den Stand vor dieser Session):** Client gesamt 150.092 → 123.635 Instruktionen/s
   (−17,6 %, gewichtet 13,6/8/1,4 etwa −17 %); `internalCheat` −43 %, `freeCam` −58 %, `noClipLegacy` −31 %. Unter Luraph
   ungemessen. Tests: `test-internal-cheat.mjs` (Beziehungen und Leerlauf-Fenster aus `pollMs` abgeleitet),
   `test-internal-cheat-idle.mjs`, `test-freecam-v2.mjs`, `test-outfit-lane.mjs` (Gate als ausgelieferter Text in der VM).
   **Livetest offen:** mit einem echten Client prüfen, dass Tab-out und Fokusfenster wie vorher greifen, ein Freecam
   (WASD) weiter gemeldet wird (jetzt nach 1,2–1,8 s) und ein Helm-/Fahrzeugwechsel keinen Outfit-Rücksetzer auslöst.

   **Takt-Runde 2026-10-22 (Owner-Tabelle; nach Regel Nr. 2 mit Doppelbestätigung: der Owner hat die Risiken je Punkt ausdrücklich
   verstanden und freigegeben; nie auf einem FXServer oder Client gelaufen; nicht ausgerollt, Defaults unverändert).** Freigegeben
   waren S1 (Selbstschutz), D2, D4, D5, D9 (1,5 s), D10 (1,5 s), D11 (1,5 s), V1 (250 ms) und V2 (500 ms); ausdrücklich **nicht**
   freigegeben und nicht gebaut: D3 (Waffen-Scan), D6 (Outfit), D7 (`luaMenu`), D8 (`antiPlayerCrasher`), D12 (`liveState`),
   S2–S5, die Fence-Skips F1/F2 und das 20-s-Watchdog-Fenster. Die gekoppelten Werte wanderten mit (Falle Nr. 5), jeweils so, dass
   eine Schwelle ihre Geschwindigkeit, ein Fenster ihre Probenzahl und eine Detection ihre Erreichbarkeit behält:
   * **Client.** `aimBot` Leerlauf 400–600 → 900–1100 ms (schneller Takt und 1-s-Aufwärmzeit unverändert; das Aufschalten wird
     bis zu 1,1 s statt 0,6 s später bemerkt). `freeCam` 400–600 → 800–1200 ms, `maxGapMs` 1800, `windowMs` 6000, `camStepMin` 3,0
     und `pedStepMax` 1,2 (Geschwindigkeiten 3 und 1,2 m/s wie zuvor), Ban nach ~2,4–3,6 s. `internalCheat` Leerlauf 250 → 500 ms,
     `maxGapMs` 800 (die Test-Schwellen des Idle-Tests stehen auf 0,8/0,99, weil der Leerlauf-Anteil sinkt). `noClipLegacy`
     850–1150 → 1275–1725 ms mit `LEGACY_NC_CONFIRM_WINDOW_MS` 6000 (wie zuvor ≈ 1,7× die doppelte Poll-Zeit), `FROZEN_FLIGHT_MIN_STEP` 3,0
     (2 m/s), `STATE_CAPS.jump.samples` 4 (Haltezeit ≈ 4–5 s statt 6 s), `frozen-collision` > 22,5 m (15 m/s) und
     `OUTFIT.everyCycles` 1 (Probenabstand 1,3–1,7 s; der Outfit-Lauf wird nie langsamer als die freigegebenen ≈ 2 s, `maxGapMs` und
     `witnessWindowMs` 5000 behalten ihre zwei-Proben-Reserve). `noClipV1V15` 950–1050 → 1425–1575 ms (V15 und die Boden-/
     Heading-Serien sind zeit- bzw. lückenbasiert und brauchen keine Anpassung; die Boden-Serie braucht 2 Proben = ~3 s).
     `legacyMain` 950–1050 → 1450–1550 ms: die vier `+1500`-Timer (FreeCam-Legacy, `AntiInvincible`, `AntiNoCombatDamages`,
     `AntiPedModelChange`) stehen auf `+1400`, sonst würfelte der ±50-ms-Jitter jeden Zyklus zwischen 1,5 und 3 s (Alias-Effekt);
     alle neun `3-in-6000`-Fenster stehen auf 9000 (gleiche Probenzahl pro Fenster), `AntiSpectate` 4 → 3 und `AntiInfiniteStamina`
     8 → 6 Proben (Zeit bleibt ≈ 3 bzw. 8 s), Fahrzeug-Teleport > 400 → 600 m und Fahrzeug-NoClip > 2 → 3 m pro Probe (Geschwindigkeit
     bleibt), `AntiVehicleModifications` verwirft Proben erst ab 3 statt 2 s Abstand. Bewusst unverändert: Waffen-Scan
     (`scanIntervalMs` 2500 = weiterhin zwei Zyklen ≈ 3 s, die Toleranzen bleiben), Health-/Armour-/Munitions-/Motor-Sprünge (Ereignis-,
     keine Raten-Schwellen), `hitWindowMs` 4000, die 10–30-s-Fenster, die Teleport-Hülle (auf 3000 ms gedeckelt, größer als der Poll).
     Ein Zeitraum, der sich ändert: Invisible, Night Vision, AFK, Waffenschaden und Pickups laufen weiter alle ~10 s (auf Zyklusgrenzen
     gerundet, 10,2–10,9 s).
   * **Server.** Telekinese-Scan 150 → 250 ms, `telekinesisSpeedReuse` 3 → 2 (Alter eines wiederverwendeten Speeds bis ~750 ms statt
     600 ms; `telekinesisDragHoldMs` 400 ms ist zeitbasiert und bleibt). Die Spielerschleife (Replikations-Lanes, Blink, TaskSpam,
     Kamera-Verlauf, Opfer-Verlauf) 250 → 500 ms, `clipLookbackSamples` 4 → 2 (1 s wie zuvor); die `sampleMovement`-Lane bleibt bei
     850–1150 ms und fällt damit auf Vielfache von 500 ms (1,0 oder 1,5 s, Mittel ~1,2 s). Folgen: ein Warp-und-zurück unter 500 ms
     Verweildauer wird von Blink nicht gesehen, `AntiTaskSpam` hat höchstens 20 Proben in 10 s (Schwelle 16 bleibt), Ped-Clipping und
     die Attach-Lane sind gröber (`clipPairGapMs` 400 ms trifft mit 500-ms-Proben weiter, weil die nächstgelegene Probe höchstens
     250 ms entfernt ist), die Kamera-Stabilität (zwei Proben ≤ 30°) wird seltener erfüllt (weniger Urteile, kein Fehlbanrisiko).
   * **Messung (Bench-Proxy, 4 Seeds, 600 s, Rauschen ±0,3 %):** Client gewichtet 357.435 → 295.666 (−17,3 %; davon S1 −2,9 %), Server
     (32 Spieler) 2.979.766 → 2.160.883 (−27,5 %). Unter Luraph und auf einem FXServer ungemessen.
   * **Tests, die mitgewandert sind:** `test-watchdog-cadence` (Reserve zum 30-s-Pulsfenster 5× → 3×), `test-gameplay-sample-batching`,
     `test-internal-cheat-idle` (Kontiguitäts-Grenze aus der Quelle, Schwellen), `test-outfit-lane`, `test-detection-evasion`,
     `test-legacy-detection-coverage`, `test-wails-security`, `test-server-authority`, `test-weapon-ownership`, `test-heading-ground`,
     `test-server-lanes` (Speed-Reuse aus der Quelle) und `test-server-hot-paths` (die Telekinese-Läufe schreiten in Scans der
     ausgelieferten Periode und überspannen die Anker-Schwelle aus `telekinesisAnchorMs`).
   **Zwei-Sekunden-Runde 2026-10-22 (spätere Freigabe am selben Tag, Owner: „Risiken verstanden und freigegeben: legacyMain,
   noClipLegacy und noClipV1V15 auf ~2 s, inklusive der automatisch auf ~4 s steigenden Waffen-Prüfung (D3 hiermit auch freigegeben)“;
   nie auf einem FXServer oder Client gelaufen; nicht ausgerollt).** Löst die 1,5-s-Werte der Takt-Runde oben für diese drei Worker ab:
   `legacyMain` 1450–1550 → 1900–2100 ms, `noClipLegacy` 1275–1725 → 1700–2300 ms, `noClipV1V15` 1425–1575 → 1900–2100 ms.
   * **Waffen-Prüfung ≈ 4 s statt ≈ 3 s:** `scanIntervalMs` 2500 bleibt, sind jetzt zwei Zyklen (3,8–4,2 s, ohne Münzwurf).
     `confirmWindowMs` 15000 → 18000 (der Test verlangt ≥ 2 × Proben × schlechteste Periode = 16,8 s). Die Kette bis zum Ban wird um etwa
     4 s länger (erste Sichtung bis 4 s spät, bestätigende Sichtung 4 s danach, dann die Server-Gnadenfrist von 5 s).
   * **Mitgewandert (`noClipLegacy`, `noClipV1V15`):** `LEGACY_NC_CONFIRM_WINDOW_MS` 6000 → 8000, `FROZEN_FLIGHT_MIN_STEP` 3,0 → 4,0 m und
     `frozen-collision` 22,5 → 30 m (Geschwindigkeiten 2 und 15 m/s bleiben), `STATE_RUN_MAX_GAP_MS` 3000 → 5000 (der Test verlangt ≥ 2 ×
     langsamster Poll), Heading-`hitWindowMs` 4000 → 5000. `STATE_CAPS.jump.samples` 4 → 3 (Owner-Wunsch, danach: die einzige Ausnahme von der
     Test-Regel „mindestens vier Proben“): drei Proben im 2-s-Takt spannen 3,4–4,6 s, die 4000-ms-Obergrenze trägt wieder, die Haltezeit
     liegt bei ≈ 4–5 s. Ein einzelner Hänger kann den Lauf nicht füllen, weil `STATE_RUN_MAX_GAP_MS` (5000) ihn beendet und alle drei
     Proben „in der Luft, kaum vertikal“ lesen müssen. Der Outfit-Lauf sampelt weiter jeden Zyklus
     (Abstand 1,7–2,3 s, ≈ die freigegebenen 2 s).
   * **Mitgewandert (`legacyMain`):** Die 10-s-Prüfungen (Invisible, Night Vision, AFK, Waffenschaden) stehen auf 9500 ms (fünf Zyklen sind
     immer 9,5–10,5 s statt eines Münzwurfs zwischen 10 und 12 s), ihre Erst-Abstände auf 13000/11000/15000/17000 (7/6/8/9 Zyklen,
     verschiedene Phasen; Invisible bleibt mit 13,3–14,7 s unter seinem 15-s-Fenster). Die neun `3-in-…`-Fenster 9000 → 12000
     (sechs Proben pro Fenster wie zuvor), `AntiInfiniteStamina` 6 → 5 Proben, Fahrzeug-Teleport > 600 → 800 m, Fahrzeug-NoClip > 3 → 4 m
     pro Probe, die Fahrzeug-Beschleunigung verwirft Proben ab 4 s Abstand, und die Teleport-Hülle deckelt den Zeitraum erst bei 5000 ms
     statt 3000 ms (sonst hätte ein Hänger von 1 s bei 2-s-Zyklus ein schnelles Fahrzeug über `Tempo × 3 s + 20 m` gebracht).
     `AntiSpectate` bleibt bei 3 Proben (≈ 4 s Spanne).
   * **Messung (Bench-Proxy, 4 Seeds, 600 s):** Client gewichtet 295.978 → 269.836 (−8,8 %); seit dem Morgen 357.435 → 269.836 (−24,5 %).
   * **Folgen und offen:** jede Probe dieser drei Worker ist bis zu 2,1–2,3 s alt, ein NoClip-Ban braucht etwa 6 s, die Waffen-Kette ist
     länger, die Sprung-Lane langsamer. Die Test-Mocks der Worker (`test-server-authority`, `test-weapon-ownership`) und die Relationen in
     `test-heading-ground`, `test-outfit-lane`, `test-legacy-detection-coverage` (Reihenfolge, Lücke, Fenster) folgen jetzt 1,7–2,3 s. Der
     Livetest-Punkt in TODO.md gilt auch hierfür.
     *(Überholt für `legacyMain`, `noClipV1V15` und `noClipLegacy` am 2026-10-25: sie laufen seit dem Slot-Raster unten auf einem 1-s-Raster,
     und alle in den Takt-Runden des 22.10. verschobenen gekoppelten Werte dieser drei Worker stehen wieder auf ihrem 1-s-Stand. Für
     `freeCam`, `internalCheat` und `aimBot` gelten die Werte der Runden weiter.)*

   **Slot-Raster und `legacyMain` in sechs Scheiben (2026-10-25, Owner-Auftrag nach Regel Nr. 2 mit Doppelbestätigung; nie auf einem
   FXServer, Client oder Luraph-Build gelaufen; nicht ausgerollt, kein Deploy).** `legacyMain`, `noClipV1V15` und `noClipLegacy` liefen
   mit derselben ~2-s-Periode und je eigenem, unabhängigem Jitter; ihre Phasen driften nur langsam auseinander, deshalb landeten sie
   minutenlang im selben Frame (die 2-s-Spitze).
   * **Raster (heute 1,5 s, zehn Slots à 150 ms).** `Trusted.GAMEPLAY_SLOTS` (client.lua, hinter `GAMEPLAY_SAMPLE_BATCH_MS`) und
     `Trusted.newSlotClock(slotMs)`: ein festes Raster (`periodMs` 1500), pro Worker ein Slot, Jitter (±25 ms) nur **innerhalb** des Slots,
     so dass er sich nicht aufsummiert; die Raster-Phase (`phaseMs`) ist pro Sitzung zufällig, die Abstände der Slots sind fest. Verlauf am
     25.10.: zuerst 2 s (acht Slots à 250 ms, Jitter ±100 ms), dann 1 s (zehn Slots à 100 ms, Owner „alles auf 1 s, alle 100 ms springt eine
     an“), abends 1,5 s (siehe „1,5-s-Raster“ unten). Slots in ms: `legacyMovement` 0, `noClipV1V15` 150, `legacyPed` 300,
     `noClipLegacy` 450, `legacyWeaponScan` 600, `noClipLegacyLate` 750 (die zweite Hälfte von `noClipLegacy`, siehe „Hänger-Diagnose und zwei
     weitere Teilungen“), `legacyWeaponHits` 900, `legacySession` 1050, `legacyVehicle` 1200; **1350 ist frei**. Der Abstand zweier Slots
     muss mindestens `2 * jitterMs + 50` betragen (der Test pinnt das).
     `clock.cycle()` liefert die Wartezeit bis zum nächsten Zyklus-Slot (`due += periodMs`, nicht „jetzt + Zufall“); verpasst ein Worker
     seinen Slot um mehr als `lateToleranceMs` (60, unter der halben Slot-Distanz), springt er auf den nächsten Slot statt Zyklen
     nachzuholen (ein 30-s-Hänger gibt keinen Burst); liefert der Timer 0, fällt die Wartezeit auf die Periode ± Jitter zurück.
     `clock.within(extra)` terminiert die Scheiben innerhalb desselben Zyklus. **Der Abstand zweier Proben eines Workers liegt damit in
     1,45–1,55 s**; die Tests leiten den Worst-Case aus `GAMEPLAY_SLOTS` ab (`scripts/gameplay-slots-helper.mjs`, `slotPoll`), nicht aus
     einem `math.random(a, b)`, und pinnen, dass das Raster die Hülle 1,425–1,575 s nicht verlässt. Ein neuer Worker im Raster bekommt
     einen Slot in der Tabelle, keinen eigenen Zufallstakt.
   * **Gekoppelte Werte am 1,5-s-Raster (Falle Nr. 5, nur diese drei Worker).** Geschwindigkeiten und Zeiträume bleiben, Probenzahlen
     sinken. Alles, was Zyklen zählt, ist so gewählt, dass die Zykluszahl mit mindestens 50 ms Abstand eindeutig ist (sonst würfelt der
     Jitter zwischen zwei Zykluszahlen). `legacyMain`: Waffen-Scan 2500 ms = genau zwei Zyklen (~3 s, wie am 1-s-Raster),
     `weaponBaselineLimits.confirmWindowMs` 15000 unverändert; Teleport-Hülle gedeckelt bei 4500 ms (deckt zwei ausgelassene Zyklen);
     die Gates von FreeCam-Legacy, `AntiInvincible`, `AntiNoCombatDamages` und `AntiPedModelChange` `+2250` = jeder zweite Zyklus (3 s statt
     2 s); die 10-s-Prüfungen laufen alle sieben Zyklen (10000 → 10,5 s), Erst-Abstände `Invisible` 13000 (9 Zyklen, bleibt unter seinem
     15-s-Fenster), Night Vision 11500 (8), AFK 16000 (11), Waffenschaden 14500 (10), vier verschiedene Phasen; alle neun Drei-Treffer-
     Fenster 9000 (`AntiNoCombatDamages`, `AntiHitboxModifier`, `AntiVehicleModifications` ×3, `AntiAttachVehicles`, `Magneto` ×2,
     `AntiVoiceExploits`); `AntiSpectate` 3 Proben (3 s), `AntiInfiniteStamina` 6 Proben (7,5 s); Fahrzeug-Beschleunigung verwirft Proben
     ab 3 s, Fahrzeug-Teleport > 600 m und Fahrzeug-NoClip > 3 m pro Probe. `noClipLegacy`: `LEGACY_NC_CONFIRM_WINDOW_MS` 6000,
     `FROZEN_FLIGHT_MIN_STEP` 3,0 m, Sprunglauf 4 Proben (4,5 s, die 4-s-Obergrenze bleibt), `STATE_RUN_MAX_GAP_MS` 4000 und Outfit-Lücke
     4000 (je ein ausgelassener Zyklus, nicht zwei), Outfit-Zeugenfenster 4000, `frozen-collision` > 22,5 m. `noClipV1V15`: Heading-
     `hitWindowMs` 4000 und `combatGraceMs` 5000 bleiben (beide über zwei Proben). Die Waffenkomponenten-Scheiben (fünf Zyklen, 7,5 s) und
     der Pickup-Warm-up (drei Zyklen, 4,5 s) zählen Zyklen. Unverändert (nicht im Raster): `freeCam`, `internalCheat`, `aimBot`,
     Selbstschutz-Fenster.
   * **Scheiben.** `legacyMain` bleibt **ein** Worker mit einem Fence-Zyklus und einem Commit; die 25 Abschnitte laufen in sechs
     Scheiben nach Thema, die Reihenfolge der Abschnitte ist die alte, nur `voice` zieht nach vorn: (1) Bewegung: `setup`, `movement`,
     `speedHack`, `freeCam`; (2) Ped: `invisible`, `invincible`, `health`, `animation`, `combatProofs`, `spectateJumpStamina`,
     `pedChecks`; (3) Waffen-Scan: `pickups`, `weaponScan` (die Waffen-Vorablesung läuft am Anfang dieser Scheibe); (4) Waffen-Treffer:
     `weaponHeld`, `weaponDamage`, `hitbox` (liest die gehaltene Waffe selbst, `selectedWeapon` ist nicht geteilt); (5) Executor/Session:
     `executorApi`, `nativeHookSpoof`, `eventBlock`, `soloSession`, `voice`; (6) Fahrzeug und Welt: `vehicleMods`, `inVehicle`,
     `vehiclePool` (mit dem Ped-/Objekt-Pool-Scan), `isolatedVehicle`. Zwischen den Scheiben stehen
     `resumeOnly`-Crossings **aus der Thread-Funktion** (der Fence bindet ein Resume an die Funktion, die das Ticket nahm, nie aus dem
     `pcall`). Scheibe 1 veröffentlicht `state`, `ped`, `playerId`, `dead`, `previousPed`, `transitionSettling` und `nativeTrigger` in
     `sliceSnapshot`; die Abschnittstexte selbst sind unverändert. **Jede weitere Scheibe beginnt mit `sliceReady()`:** Ped und
     Tot-Status wie in `setup`, kein neuer Spielerwechsel, keine neue Cutscene und kein neues Ein-/Ausblenden seit `setup`; sonst wird
     der Rest des Zyklus übersprungen (fail-open, nie ein Ban; der Tail setzt wie bei der frühen Rückkehr in `setup` zurück), und
     `inVehicle`, `vehicle` und `detectionNow` werden frisch gelesen. Ein `return` in Scheibe 1 beendet den Zyklus wie früher, ein Fehler
     in einer Scheibe beendet ihn und geht als `cycleOk = false` an den Commit. Die Zuordnung der Variablen wurde mit dem echten `luac`
     geprüft: die Upvalues der sechs Scheiben sind genau die des alten Körpers plus `sliceSnapshot`. **Seit 2026-10-25 sind die sechs
     Scheiben benannte Funktionen** (`sliceMovement`, `slicePed`, `sliceWeaponScan`, `sliceWeaponHits`, `sliceSession`, `sliceVehicle`),
     die einmal vor der Schleife gebaut werden; die Schleife ruft nur noch `Trusted.pcall(sliceX)` statt pro Zyklus sechs Closures mit
     ihrem großen Upvalue-Satz zu erzeugen. `weaponPrefetch` und die drei `next…Context` sind dafür Thread-Locals vor der Schleife: der
     Prefetch-Schritt setzt `weaponPrefetch` in jedem Zyklus zurück, bevor die Waffen-Scan-Scheibe es liest, die Schleife setzt die drei
     Kontexte zu Zyklusbeginn auf `nil` (früher frische Locals pro Durchlauf).
   * **Bench (nur Proxy, `bench:client -- --seconds 150 --compare HEAD`).** Größter `legacyMain`-Frame 50.580 → 33.180 Instruktionen,
     typische Scheibe ~16k; die schwere ist die Waffen-Scheibe in jedem zweiten Zyklus (Waffen-Scan alle ~4 s, mit etwa der Hälfte
     emulierter Natives). Virtualisierte Instruktionen gesamt +4,1 % (Prologe, `sliceReady`, vier zusätzliche Crossings pro Zyklus). Unter
     Luraph und im Spiel ungemessen; ob die 2-s-Spitze dort verschwindet, zeigt erst eine Aufnahme. **Zweiter Schnitt (Waffen in Scan und
     Treffer, am selben Tag):** größter `legacyMain`-Frame 33.160 → 29.740 (−10 %), virtualisiert +0,9 % gegenüber dem Fünf-Scheiben-
     Stand. Die verbleibende Spitze ist der Waffen-Scan selbst (Basislinien-Durchlauf in `weaponScan`, alle ~4 s, etwa zwei Drittel
     davon emulierte Natives): der Schnitt entlastet die Scheibe nur um `weaponHeld`/`weaponDamage`/`hitbox`. Weiter drücken ginge nur
     über einen geteilten Basislinien-Durchlauf, den Prefetch gibt es dafür schon. **Das 1-s-Raster kostet:** virtualisierte Instruktionen
     gesamt +26,3 % gegenüber dem 2-s-Stand desselben Tages (32.387 → 40.908/s), Eigenzeit 6,8 → 8,2 ms/s; der größte `legacyMain`-Frame
     sinkt dabei auf 24.060 Instruktionen, weil der Waffen-Scan nur noch ein Dreifaches des 1-s-Zyklus ist. Ein Teil dessen, was die Takt-
     Runden des 22.10. gespart hatten (gewichtet −24,5 % für den ganzen Client), ist damit zurück; wie viel, ist nicht gemessen. Unter
     Luraph ungemessen.
   * **Overhead der Scheiben und Watchdog-Ticks (2026-10-25, Owner: „verlustfrei“; Anlass: Luraph-Aufnahme, 63 s, in der `legacyMain`
     fast die Hälfte der Wails-Zeit trug und die Scheiben-Verwaltung allein etwa 1,6 ms/s; nie auf einem FXServer oder Luraph-Build
     gelaufen; nicht ausgerollt).** (a) Closures einmal bauen, siehe oben. (b) `sliceReady` löst seine neun Natives einmal beim
     Thread-Start auf (`SR`, gepinnt, kein Exec-Native; der Test verlangt das und dass jeder `SR.`-Zugriff in der Liste steht) und ruft
     sie als `pcall(ref, …)` mit demselben Fallback wie vorher. **`sliceReady(needsNow)` liest `GetGameTimer` nur für Scheiben, die
     `sliceSnapshot.now` benutzen** (alle außer `sliceSession`): die erste Fassung las die Zeit in jeder Scheibe und rief damit
     89 `GetGameTimer` mehr über 90 s auf als `HEAD`; `scripts/trace-natives-diff.mjs` hat es gezeigt, nicht die Tests. Der Test
     pinnt jetzt `sliceReady(true)` genau dort, wo die Scheibe `sliceSnapshot.now` liest. (c) Der Native-Exec-Watchdog läuft in 8
     statt 4 Ticks pro 10-s-Fenster (`SWEEP_WINDOW_STEPS` 8, Tick 1250 ms, Audit- und Cross-Check-Scheiben je ein Viertel statt ein
     Halb); Abdeckung, Puls und Tamper-Flush einmal pro Fenster sind unverändert. **Gemessen** (`bench:client -- --seconds 150
     --compare HEAD`, Proxy): größter Watchdog-Tick 28.500 → 18.500 Instruktionen (−35 %), dafür Watchdog-Last 8.185 → 10.963/s
     (+2,8k): jeder Tick zahlt unabhängig von der Scheibe `trustedLedger('count')`, das beide Ledger-Sequenzen validiert
     (`validateSequence`, ~6.800), dazu die Mehrheitsprüfung der Ledger-Referenzen und die Tick-Closure. Gewichtet (13,6/8/1,4) bleibt der
     Client bei ≈ 358,9k gegen ≈ 358,6k (neutral); `legacyMain` `PRESET(FAST)` −4,7 %, größter `legacyMain`-Frame 24.000 → 23.700
     (die Spitze ist der Waffen-Scan, siehe oben). Der größte Einzelframe des Clients bleibt der Heartbeat (`client.lua:6826`, 48.000,
     Config-Fingerprint). **Beweis der Gleichwertigkeit:** `node scripts/trace-natives-diff.mjs git:HEAD Wails/stuff/client/client.lua`
     meldet `IDENTICAL: 48533 native calls over 90s`, und die ganze Sicherheitskette ist grün. **Weiter senken ginge nur über den
     Fixanteil je Tick** (Ledger-Zählung seltener als jeder Tick), das ändert die Prüffrequenz und ist eine Owner-Entscheidung.
     Was der Trace nicht sieht: Fahrzeug, Kampf, Script-Kamera (ruhender Spieler zu Fuß), und alles unter Luraph.
   * **Hänger-Diagnose und zwei weitere Teilungen (2026-10-25 abends, von Claude; die zwei Teilungen sind Detection-Abläufe und vom Owner
     nach Regel Nr. 2 mit Doppelbestätigung autorisiert; nie auf einem FXServer, Client oder Luraph-Build gelaufen; nicht ausgerollt).**
     Anlass: die Luraph-Aufnahme vom selben Tag (50 s, 180 FPS) zeigt den bekannten Hänger erneut, diesmal sauber zugeordnet: die einzigen
     drei Frames über 12 ms (19,7 / 67,7 / 71,3 ms) bestehen fast ganz aus Wails-Ticks (17,7 / 65,5 / 68,0 ms), darin neun Blöcke von je
     16–19 ms (einer 31 ms) in völlig unterschiedlichen, winzigen Scopes (Fence, Resume, `aimBot`-Sample, `antiPlayerCrasher`-Body, Lücken
     zwischen Scopes); die Frames davor und danach sind normal. Ohne diese drei Frames kostet Wails 14,8 ms/s.
     (a) **Diagnose, nur DevMode** (`Trusted.diag*`, direkt vor den Stall-Helfern): `profilerScopeBegin/End` messen mit einer Wanduhr
     (`os.nanotime`, sonst `os.microtime`, sonst `os.clock`; **FiveMs Client-Lua hatte in der ersten Aufnahme damit keine**, siehe (d)) die Zeit
     im Profiler-Native und die Lücke seit dem letzten Scope-Aufruf, `native()` und `legacyNcNative()` messen jeden Native. Pro Aufruf läuft
     nur ein Schnellpfad (zwei Uhr-Lesungen, `collectgarbage('count')`, drei Vergleiche); nur wenn etwas auffällt, schreibt `diagSlow`
     Marker-Scopes der Länge null in die Aufnahme: `diag:gap <ms> heap A->B` (Lücke innerhalb eines Frames ab 4 ms), `diag:profiler-block`
     (Profiler-Native ab 2 ms), `diag:slow-native <Name>` (ab 2 ms), `diag:heap-drop` (ab 256 KB zwischen zwei Aufrufen), `diag:gc-cycle`
     (Ende eines GC-Zyklus über einen sich selbst neu armierenden `__gc`-Sentinel), `diag:heap` alle 250 ms, höchstens 40 Marker pro Sekunde,
     dazu alle 10 s eine Dev-Log-Zeile `diag: gaps=… gc-cycles=…`. `diag:calibration` prüft einmal, ob `GetGameTimer` innerhalb eines Frames
     stillsteht (3 ms Spin mit `os.clock`); nur dann gilt „gleicher Timer = gleicher Frame“, sonst zählen erst Lücken ab 50 ms. Die
     Stall-Helfer messen jetzt mit `os.clock` (`Trusted.stallNow`). Alle DevMode-Messhelfer tragen `PRESET(FAST)`, auch die alten
     (`profilerScopeBegin/End`, `stall*`, `legacySection`): voll virtualisiert hätten sie die Aufnahme selbst verfälscht. **Gemessen
     (Bench mit `BENCH_DEVMODE=1`, Proxy):** die erste, label-führende Fassung brachte im DevMode 37.300 virtualisierte Instruktionen/s
     (HEAD im DevMode 9.000, ohne DevMode 3.000), die jetzige 3.400; gewichtet liegt der neue DevMode etwa 22 % über dem alten. Die nächste
     DevMode-Aufnahme zeigt Wails deshalb etwas teurer als die letzte, allein durch die Messung. Ohne DevMode läuft davon nichts (der
     Produktionspfad der Native-Wrapper ist unverändert, `test-hitch-diagnostic.mjs` vergleicht beide Zweige auf identische Rückgaben).
     Neue Scopes: `wails-commit:<Worker>` (Ticket-Prüfung und Completion-Fence von `commitFn`, vorher ungescopt; `commitFn` wird nicht
     gewrappt, die Aufruferprüfung `debug.getinfo(2)` bleibt), `noclip:frozenFlight|movementState|outfit|legacy`,
     `liveness:injection|stop|hijackOwn|exportResources`, `v1v15:variants|extras`. Auswertung: `scripts/analyze-profile.mjs` (lädt
     `localhost:29200/profileData.json` oder eine Datei, gibt Worker, Abschnitte, Spitzen, jeden langen Frame mit den Markern darum und ein
     Urteil aus: Profiler-Artefakt, blockierender Native, GC-Pass oder Lua-/Engine-Zeit ohne GC-Spur).
     (b) **B, `noClipLegacy` in zwei Hälften:** die vier Prüfungen sind einmal gebaute Funktionen (Upvalues mit `luac` gegen die alten
     Closures verglichen: identisch); frozen flight, Bewegungszustände und Outfit laufen am Slot `noClipLegacy`, der Legacy-Block zwei Slots
     später am Slot `noClipLegacyLate`, getrennt durch ein `resumeOnly`-Crossing aus dem Thread-Rumpf. Jede Prüfung misst einmal pro Zyklus.
     (c) **A, `resourceLiveness` verteilt:** der Resource-Scan quert den Fence nach je 25 Resources, die Wails-Export-Probes laufen über einen
     vorab kopierten Namenssnapshot (nie `pairs()` über einen Yield) in Fünfergruppen und brechen wie `judgeOwn` beim ersten Treffer ab
     (`judgeOwnOne`, `judgeOwn` ist jetzt eine Schleife darüber). **Gemessen** (`bench:client -- --seconds 150 --compare HEAD`, Proxy, größter
     Resume): `resourceLiveness` 36.500 → 12.500, `noClipLegacy` 18.000 → 11.900, dafür deren Last +3 % bzw. +4 % (zusätzliche Crossings),
     virtualisiert gesamt +0,5 %. **Beweis:** mit Slot-Jitter 0 in beiden Ständen (sonst verschiebt der Jitter des neuen `within()` die
     gemeinsame Zufallsfolge) macht jeder Thread dieselben Native-Aufrufe in derselben Reihenfolge mit denselben Argumenten wie HEAD; einzig
     `noClipLegacy` hat einen Timer-Read pro Zyklus mehr (`within()`), `resourceLiveness` zusätzliche Timer-Reads und um zwei Ziffern
     längere Funktionsreferenz-IDs in den Probe-Payloads.
     (d) **Erste Luraph-Aufnahme mit diesem Stand (2026-10-25 abends, 110 s, 181 FPS, DevMode):** kein einziger `diag:`-Marker, obwohl
     alle neuen Scopes da sind. Die Diagnose hing an `os.clock` und blieb ohne Uhr stumm; FiveMs Client-`os` hat `clock` offenbar nicht
     (nur aus dem Ausbleiben geschlossen). Seitdem wählt sie die Uhr selbst, meldet beim ersten Scope immer `diag:clock source=… os=…
     nanotime=… microtime=… clock=… time=…` und schreibt Heap-, Heap-Drop- und GC-Zyklus-Marker auch ohne Uhr (die Aufnahme stempelt sie;
     Heap-Marker tragen `t=<GetGameTimer>`); nur Lücke, Profiler-Block und langsamer Native brauchen eine Uhr. Zahlen der Aufnahme: Wails
     18,1 ms/s, ohne Stall-Frames 14,1 (vorher 14,8); `noClipLegacy` taucht nicht mehr unter den Ticks über 1,4 ms auf (vorher 32),
     größter `resourceLiveness`-Tick 2,4 ms (vorher 3,7). **Der Hänger kommt periodisch:** drei Cluster bei 11,2 s, 60,0 s und 108,2 s, also
     etwa alle 48–49 s, zusammen 465 ms in acht Frames (≈ 4 ms/s). In jedem Frame steckt die Zeit fast ganz in Wails-Ticks (Blöcke von
     16–49 ms in beliebigen Scopes: Fence, Resume, `noclip:legacy`, `legacy:prefetchSlice`, `nativeExec:records`), die Ticks der anderen
     Resources in denselben Frames sind normal, und kurz vor zwei Clustern laufen einzelne Abschnitte 3- bis 6-mal langsamer als sonst
     (`legacy:pickups` 1,5 ms bei 11,08 s, `spectateJumpStamina` 0,85 ms bei 59,88 s). Das spricht für einen Vorgang im eigenen Lua-Zustand
     von Wails, am ehesten die Speicherbereinigung (GC mit Pause 600); bewiesen ist es nicht, das zeigen erst die Heap- und GC-Marker der
     nächsten Aufnahme.
     (e) **Zweite Aufnahme (165 s, 122 FPS, DevMode, Marker vorhanden): der Hänger ist die GC von Wails.** Der Lua-Heap von Wails wächst
     als Sägezahn von ~16,5 MB auf ~98 MB (das Sechsfache, genau Pause 600) und fällt in einem GC-Zyklus alle 40,6–42,0 s auf ~16,4 MB
     zurück. Das Zyklusende kostet 150–165 ms Wails-Zeit: einmal verteilt auf drei Frames (Heap-Drops von 17, 9, 10, 19, 20 MB im Abstand
     von ~17 ms, dann `diag:gc-cycle`), zweimal in einem einzigen Tick (153 ms und 164 ms, ein Drop von 81–82 MB). Wails ruft die GC nirgends
     selbst auf; der Takt kommt allein aus ~2 MB/s Allokation (im echten Client, im Bench nur ~30 KB/s). **Mechanismus:** in der Sweep-Phase
     zahlt jede Allokation GC-Arbeit ab (Schrittgröße 2^13 × `stepmul` 100), ein Schritt dieses Heaps kostet ~16 ms, und weil Wails nur ~24-mal
     pro Sekunde tickt und dann ~85 KB auf einmal allokiert, landen mehrere Schritte in einem Tick. Ein Offline-Modell (echtes Lua 5.4.7,
     ~16,5 MB Live-Heap, 2 MB/s Müll in Bursts zu 24 Ticks/s, mit mittellebigen Objekten) bildet das nach: `incremental 600/100/13` 79–84 ms
     pro Tick, `200` 26–27 ms, `175` 21–23 ms, `150` 17–21 ms (dafür mehr Frames über 5 ms und +15–45 % GC-Zeit gesamt); `generational` 2–4 ms,
     solange der Müll kurzlebig ist, 44–68 ms mit mittellebigen Objekten (große Sammlungen laufen dort nicht inkrementell). **Offen und
     Owner-Entscheidung** (die Pause 600 hat der Owner am 2026-10-10 gewählt): welche Einstellung, gemessen mit einer DevMode-Aufnahme;
     dauerhaft hilft nur weniger Allokation (die Allokation pro Abschnitt misst die Diagnose seit dem späten Abend, siehe „1,5-s-Raster“).
     Das Modell liegt nicht im Repo.
     Der Owner hat sich am selben Abend für Pause 200 entschieden (stepmul 100, stepsize 13 unverändert); die Messung in FiveM steht aus.
     **Offen:** der Livetest (ein Resource-Start oder -Stopp mitten im Scan wird
     eventuell einen Scan später bewertet), und ob die Diagnose den Hänger klärt, zeigt erst die nächste DevMode-Aufnahme. Tests:
     `test-hitch-diagnostic.mjs` (echte Lua-VM, 53 Fälle, 7 Mutationen), `test-gameplay-slots.mjs` (zweite Hälfte als `within()`-Schritt in
     der Simulation), `test-stall-diagnostic.mjs` (Hänger innerhalb eines Frames bei stehendem Frame-Timer).
   * **1,5-s-Raster, Closures einmal bauen, Allokation pro Abschnitt (2026-10-25 spät, von Claude; das Raster ist Detection-Verhalten und
     vom Owner nach Regel Nr. 2 mit Doppelbestätigung autorisiert: „Jede Prüfung misst dann alle 1,5 s statt jede Sekunde, Bans kommen bis zu
     ~50 % später“; nie auf einem FXServer, Client oder Luraph-Build gelaufen; nicht ausgerollt).** (a) Raster und gekoppelte Werte siehe die
     zwei Punkte oben. (b) **Closures:** `aimBot` (Probe, beim Zielen alle 75–135 ms), `antiPlayerCrasher` (Zyklus) und die Varianten von
     `noClipV1V15` bauten pro Lauf eine neue Closure; sie sind jetzt einmal gebaute Funktionen (`aimSample(aimIntervalFast)`,
     `crasherCycle(antiPlayerCrasherActive)`, `variantsCheck`). Die eine Schleifen-Variable, die sie lesen, geht als Argument hinein;
     `luac -l -l` zeigt sonst dieselben Upvalues wie die alten Closures, die globalen Namen der Datei sind dieselben, und
     `trace-natives-diff` meldet `IDENTICAL` (ruhender Spieler, `aimBot` zielt dort nie). `luaMenu` (alle ~10 s) blieb, wie es ist.
     (c) **Allokation pro Abschnitt, nur DevMode:** `profilerScopeBegin/End` führen pro Coroutine einen Namensstapel; `diagObserve` schreibt
     die Heap-Zunahme seit dem letzten Scope-Aufruf dem Scope gut, der dazwischen offen war, solange dieselbe Coroutine im selben Frame beide
     Aufrufe gemacht hat (sonst `(between)`, ein Schrumpfen zählt als GC-Sweep und wird nicht verbucht; die eigene Arbeit der Probe wird aus
     dem nächsten Abschnitt herausgerechnet). Alle 10 s Marker `diag:alloc <Scope> <x>KB/s` für die acht größten, `diag:alloc-total` und eine
     Dev-Log-Zeile `diag: alloc …`; `analyze-profile.mjs` mittelt sie über die Aufnahme. Grenzen: `(between)` enthält alles ohne Scope (auch
     Event-Handler), eine GC-Sweep-Phase drückt die Summe nach unten, und die Uhr der Probe ist im Bench Echtzeit (dort erscheint der
     Bericht nicht, der Lua-Test deckt ihn ab). **Gemessen (Bench-Proxy, `--compare HEAD`, HEAD = 1-s-Raster ohne die Teilungen vom Abend):**
     virtualisierte Instruktionen 41.344 → 36.377/s (−12 %), gewichtet (13,6/8/1,4) etwa −11 %; `legacyMain` −22 % (Waffen-Scan, 10-s-Prüfungen
     und Pickups laufen nach Zeit, nicht nach Zyklus), `noClipLegacy` −31 %, `noClipV1V15` −33 %; der Native-Exec-Watchdog trägt +2,8k aus
     den 8 Ticks (Owner: so lassen). Lua-Aufrufe im unobfuskierten Client nur ~800/s (`BENCH_CALLS=1`, neu im Harness), das erklärt die
     ~2 MB/s Müll im echten Client allein nicht; wo er entsteht, zeigt erst die nächste DevMode-Aufnahme mit `diag:alloc`.
     (d) **Erste Aufnahme mit `diag:alloc` (Luraph, DevMode, 196 s):** 1,73 MB/s, davon `(between)` 219, `legacy:pickups` 98,
     `wails-body:legacyMain` 89, `nativeExec:records` 77, `legacy:weaponComponents` 71, `noclip:legacy` 68 KB/s, der Rest (~1 MB/s) in
     kleinen Mengen über fast alle Scopes. Der Pickup-Pfad legt im Code keine Tabelle an und erzeugt trotzdem ~5 KB pro Toggle: Luraph legt
     offenbar bei jedem virtualisierten Aufruf Speicher an (Schluss aus den Zahlen, nicht belegt). DevMode verdoppelt die virtualisierten
     Aufrufe (`BENCH_CALLS=1`: 1488 statt 756 pro Sekunde), ein Kunde ohne DevMode erzeugt also vermutlich etwa halb so viel Müll. FiveMs
     Client hat keine Uhr (keine `diag:clock`-/`diag:gap`-Marker); seitdem rufen `native()` und `legacyNcNative()` `diagTimedCall` nur
     noch, wenn `Trusted.osClock` existiert, sonst wäre es ein zusätzlicher virtualisierter Aufruf pro Native ohne Nutzen.
   * **Offen.** (1) Späte Scheiben arbeiten mit einem Zustand, der bis zu ~1,2 s jünger ist als `setup`; `sliceReady` fängt Ped-,
     Tod- und Übergangswechsel, nicht jeden anderen Zustand. (2) Nicht im Raster: `freeCam`, `internalCheat`, `aimBot`,
     `antiPlayerCrasher`, `resourceLiveness` und die Watchdogs (alle anders getaktet) sowie die Server-Schleifen (Heartbeat-Monitor,
     Live-State-Broadcast bei 17–32 Spielern, je 2 s). (3) Die Scheiben haben nach Zeilen sehr unterschiedliche Größe; die
     Waffen-Scan-Scheibe (Scan alle ~4 s) und die Fahrzeug-Scheibe sind die schwersten, gemessen wurde nur der Proxy. (4) Die Phase springt einmalig, wenn `GetGameTimer` überläuft (harmlos). Tests: `scripts/test-gameplay-slots.mjs`
     (Slot-Tabelle, die ausgelieferte Uhr in einer echten Lua-VM inkl. Timer-Überlauf, 3,5-s- und 30-s-Hänger und Timer-Ausfall mit fünf
     abgelehnten Mutationen, Scheiben-Struktur), `scripts/legacy-main-harness.mjs` (Harness-Kopf für die Abschnitts-Vektoren in
     `test-server-authority` und `test-weapon-ownership`).

   **Livetest offen (alles):** ein Spieler, der im Normalbetrieb nichts auslöst (Fahrzeug, Schießen, Heilen, Munition, Outfit), ein
   Freecam/Noclip-Menü, das weiter gemeldet wird (jetzt bis zu ~1,5 s später je Probe), die Server-Lanes Telekinese und Blink mit einem
   echten Menü, und die Frage, ob die Server-Spielerschleife mit 500 ms eine der Lanes unerreichbar gemacht hat, die ihre Schwelle
   in Proben zählt.

4. **fengari ist nicht bitgenau Lua 5.4.** Als Test-Orakel meldet es für nativ implementierte
   Funktionen `debug.getinfo(fn,'S').what == 'J'` statt `'C'`. Runtime-Tests deshalb gegen
   `~= 'Lua'` schreiben, nicht gegen exakt `== 'C'`.

   **fengari hat keinen echten 64-Bit-Integer-Subtyp — und das begrenzt, was in Lua-Krypto
   überhaupt shippbar ist.** `local a = 11783960160246919` ergibt dort `math.type(a) == 'float'`; alles
   über 2⁵³ verliert still Präzision. Poly1305 auf 26-Bit-Integer-Limbs (5 statt 10 Limbs, 25 statt 100
   Teilprodukte pro Block) war gegen eine BigInt-RFC-8439-Referenz korrekt und wurde trotzdem
   zurückgerollt: `polyBlock`s gefalteter Akkumulator erreicht ~2⁵³·⁴, das Repo könnte die
   Client/Server-Übereinstimmung also nicht mehr prüfen, und ein Fehler dort bricht jeden Heartbeat der
   gesamten Flotte gleichzeitig. **Die 13-Bit-Float-Limbs bleiben** — Begründung ist „das Orakel kann es
   nicht nachrechnen“, nicht „Lua kann das nicht“. Wer den Faktor 4 will, braucht zuerst ein zweites,
   integer-exaktes Lua-Orakel; ohne das nicht erneut versuchen. Das echte Lua 5.4, das
   `npm run bench:client` baut, ist so ein Orakel, aber nur lokal und nicht in CI; für etwas, das bei
   einem Fehler jeden Heartbeat der Flotte bricht, reicht ein optionaler lokaler Check nicht.
   **fengaris Integer sind 32 Bit und laufen über** (`2147483646 * 131` ergibt dort `2147483386`), und
   `-0.0` formatiert es als `0.000000`. Deshalb blieb ein Closed-Form-Fold des alten
   `detectionConfigFingerprint` verworfen: er hätte äquivalent zur per-Byte-Schleife sein müssen, und
   genau das kann fengari nicht prüfen. Gelöst ist der Fingerprint seit 2026-10-01 anders: ein **neuer**
   Algorithmus (jeder String und jede Zahl wird als eigener Digest gefaltet, der Client cached ihn pro
   Wert), den Client und Server mit **textgleicher** Arithmetik rechnen. `test-wails-security.mjs`
   vergleicht `digestBytes` beider Seiten wörtlich, damit stimmen sie in jeder VM überein; die
   Signed-Zero-Ausnahme des Caches ist textuell gepinnt, und `test-heartbeat-crypto.mjs` prüft sie
   zusätzlich im echten Lua 5.4, wenn der Bench-Cache existiert. Wer die Arithmetik einer Seite ändert,
   ändert beide gleich.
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

## Build & Obfuscation

- Unter Linux startet `./dist/build-wails-resource.sh` denselben Produktionsbuild wie die
  Windows-`.bat`. Nach `npm ci` im Repo-Root genügt der Aufruf aus einem beliebigen
  Arbeitsverzeichnis. Fehlt ein natives Binary mit `--minify`, baut das Skript es mit Cargo
  aus dem Nachbar-Repo
  `Wails-Obfuscator`. `WAILS_OBFUSCATOR_BIN` kann auf ein vorhandenes Binary zeigen.
  Unterstützt es `--minify` noch nicht, erzeugt `--legacy-luraph` die Upload-Dateien für alle vier Lua-Chunks.

- Lua wird mit **Luraph** obfuskiert, JS mit **js-confuser** – beides immer vor Deploy/Test
  anwenden. **Ausnahme `stuff/shared/shared.lua` und `stuff/clientloader/clientloader.lua`**
  (shared.lua: Owner-Entscheidung 2026-11-02; clientloader.lua schloss sich 2026-11-05 aus demselben
  Grund an — Owner-Auftrag „clientloader auch mit unserem obf"; beides nicht ausgerollt, nie auf
  einem FXServer gelaufen): `npm run build:resource` obfuskiert beide mit dem Wails Obfuscator
(`../Wails-Obfuscator/target/release/WailsObfuscator` unter Linux, unter Windows mit `.exe`;
fehlt die Datei, bricht der Build ab). Grund-Flag-Kombination für beide `--target fivem --encstr
--volatile-consts --minify` (`scripts/shared-obfuscation.mjs`s `DEFAULT_OBFUSCATOR_FLAGS`,
Funktionen generisch: `obfuscateWithWailsObfuscator`, `inputForWailsObfuscator`); `clientloader.lua`
bekommt seit 2026-11-06 zusätzlich `--rename` (`CLIENTLOADER_OBFUSCATOR_FLAGS`, Begründung weiter
unten) — die beiden Dateien tragen seitdem **nicht mehr dieselben** Flags. Strings und
Konstanten werden bei jedem Zugriff neu entschlüsselt (kein Klartext im Laufzeit-Cache,
`--volatile-consts`), Kommentare werden vollständig entfernt (`passes/comments.rs`, immer an, kein
Flag), und die Ausgabe wird auf so wenig Zeilen wie der Lexer zulässt zusammengezogen (`--minify`,
`passes/minify.rs`): kein Zeilenumbruch wird entfernt, der nicht durch echtes Re-Lexen als
überflüssig bewiesen ist, jede Minify-Ausgabe wird vor der Rückgabe selbst noch einmal re-lext und
gegen die identische Token-Folge des Originals geprüft. (Am 2026-11-06 vorübergehend entfernt und am
selben Tag auf Owner-Wunsch wieder eingesetzt.) Grund für den eigenen Obfuscator statt
Luraph bei genau diesen zwei Dateien: beide laufen in jeder bzw. jeder migrierten Kundenresource
einzeln (`shared.lua` als Instrumentierung, `clientloader.lua` als Auto-Clientloader-Stub, siehe
unten), und der Luraph-Prolog kostet ~81 ms pro Resource beim Laden (v14.9, Lua 5.4; v15 laut
Bench-Messung noch mehr), der eigene Build ~3 ms (Quelltext ~1,7 ms). Der Preis: jeder
Wrapper-Aufruf (Native, lokales und Server-Event) kostet ~7× mehr (Lua 5.4: ~24 µs statt ~3,4 µs).
`--pack` bleibt draußen: der Selbst-Loader kostet ~4,3 s pro Resource-Laden. **Die Ausgabe trägt seit
2026-11-06 bewusst keinen Hinweis mehr darauf, dass der Wails Obfuscator das Werkzeug war (Owner-
Auftrag, nur dieses Repo).** Das Tool selbst wird immer mit `--no-header` aufgerufen (unterdrückt die
echte Signatur „Protected by Wails Obfusactor"); `scripts/shared-obfuscation.mjs` setzt davor
stattdessen eine eigene, wie Luraph aussehende Zeile (`WAILS_OBFUSCATOR_BANNER`,
„This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]" — bytegleich mit Luraphs
echter v15.1-Banner-Zeile). Das ändert nichts am `Wails-Obfuscator`-Repo selbst: `obf.wailsac.eu` und
jeder andere Kunde dieses Tools bekommen weiterhin die echte Signatur; nur dieser Build-Schritt
schreibt seine eigene Datei um. Das Release-Gate (`Panel/packages/types/src/lua-obfuscation.ts`)
akzeptiert diese Banner-Zeile nur für genau diese zwei Pfade (`WAILS_OBFUSCATED_PATHS`,
`isWailsObfuscatedLua`, reiner Literalvergleich) — **nicht** über `isLuraphObfuscatedLua`s
strengere, allgemeine Prüfung: die verlangt zusätzlich die echte Luraph-Körperform
(`return(`/`return setmetatable({` direkt nach der Banner-Zeile), die die Wails-Obfuscator-Ausgabe
nie hat. Die Banner-Zeile ist also reiner Text, keine gefälschte Luraph-Struktur; beide Prüfungen und
die echte Produktionsausgabe sind dafür in `test-shared-obfuscated.mjs` gepinnt. `--legacy-luraph`
hält beide Dateien im manuellen Luraph-Schritt
(CI hat keinen Obfuscator; `test-resource-artifact.mjs` baut so). `test-shared-obfuscated.mjs` prüft
den Produktionspfad für beide Dateien getrennt, wenn das Binary und der `bench:client`-Lua-5.4-Cache
da sind; seit 2026-11-05 für shared.lua **tatsächlich bestätigt** (vorher lief der Check nie
end-to-end, weil beide Voraussetzungen auf keiner Maschine gleichzeitig vorhanden waren und der Test
dann stillschweigend auf „nur statische Pins" zurückfällt), dass das Verhalten in beiden
Szenario-Matrizen (`diff-shared-real-lua.mjs`, client und server, je plain **und** hostile)
identisch zum Quelltext ist. Für `clientloader.lua` prüft dieselbe Erweiterung automatisch nur
**plain** (`diff-clientloader-real-lua.mjs`; die Datei hat keinen Client-/Server-Split). Den
hostile-Modus hat `diff-clientloader-real-lua.mjs` seit 2026-11-06 ebenfalls (`--mode plain|hostile`,
derselbe gebogene `debug.getinfo` wie bei shared.lua; die Datei selbst ruft nie `debug.getinfo`,
betrifft also nur den Anti-Hook-Check des obfuskierten Builds); von Hand gegen den frischen Build
geprüft, **nicht** in `test-shared-obfuscated.mjs` verdrahtet, genau wie shared.lua dort auch nur
„plain" automatisiert ist. Befund: 9 von 10 Szenarien weichen ab, jedes Mal derselbe Mechanismus wie
bei shared.lua — der Anti-Hook-Check des Obfuscators biegt die Entschlüsselung absichtlich, sobald er
das manipulierte `debug.getinfo` sieht, und jeder entschlüsselte Eventname wird zu Müll-Bytes statt
zum echten `__cfx_internal:wails:...`-String. Kein unerwartetes Verhalten, derselbe dokumentierte
Fail-Closed-Fall wie bei shared.lua, nur erstmals tatsächlich beobachtet statt nur angenommen.
**Nicht verwendet:** `--vm`/`--max`/`--pack`, **aus Kostengründen, nicht wegen eines Ladefehlers
(Korrektur 2026-11-06 abends).** Der frühere Befund „der VM-Build von `clientloader.lua` lädt nicht
(`attempt to call a nil value`)“ war ein Fehler des Test-Treibers: er hielt die FiveM-Natives in einer
privaten `_ENV`-Tabelle, die `load()` der VM-Runtime (Standard-Umgebung) nicht sieht; der unobfuskierte
Quelltext fand sie trotzdem. Der Treiber legt sie jetzt in `_G` (wie FiveM), und `--max`, `--vm` und
`--max --encstr --volatile-consts --rename` sind in der Matrix 10/10 identisch zum Quelltext. **Kosten**
(Lua 5.4 dieses Rechners, Laden plus erster Lauf des Stubs): ausgelieferter Build ~0,2 ms (8 KB), `--pack`
~345 ms (31 KB), `--vm` ~580 ms (48 KB), `--max` ~2,6 s (86 KB, so groß wie die Ausgabe der
Web-Version). Der Stub liegt in **jeder** konvertierten Resource und lädt bei jedem Client beim
Resource-Start, die Kosten multiplizieren sich also mit der Resource-Zahl (200 Resources mit `--max` wären
rund 9 Minuten Ladezeit, mit `--vm` rund 2 Minuten); `test-shared-obfuscated.mjs` hält VM und Pack aus beiden
Presets heraus. Ob LuaGLM in FiveM dieselbe Größenordnung hat, ist ungemessen. Für `shared.lua` ist die
Aussage „`--max` lädt nicht“ ungeprüft weitergeführt (derselbe Treiber-Typ, offen). Ohne `--bind`/`--shield`
warnt das Tool zudem, dass der VM-Schlüssel rekonstruierbar ist; `--bind` geht für eine ausgelieferte Datei
nicht (das Secret läge beim Kunden). Bekannte Kante: ersetzt eine Kundenresource `debug.getinfo` vor
dem Laden, scheitert der Anti-Hook-Check des Tools an den Strings, und die Wächter laufen in dieser
Resource nicht.
  **Testfalle beim Bauen eines eigenen Verhaltens-Treibers:** ein Treiber, der `print` überschreibt,
  um dessen Ausgabe mitzuschneiden, löst genau diesen Anti-Hook-Check aus (er prüft u. a.
  `debug.getinfo(print,'S').what == 'C'`) und korrumpiert den Entschlüsselungs-Key — das sah beim Bau
  von `diff-clientloader-real-lua-driver.lua` zunächst wie ein echter Obfuscator-Bug aus (jeder
  entschlüsselte String wurde Müll), war aber ein Fehler im Test selbst. Ergebnis: `print` bleibt in
  beiden Treibern komplett unberührt, seine Ausgabe wird nicht mitgeschnitten.
  **`--rename` ist absichtlich NICHT im `shared.lua`-Preset** (entfernt 2026-11-05, Owner-Auftrag nach
  dem ersten echten End-to-End-Lauf der shared.lua-Szenario-Matrix). `passes/rename.rs` benennt lokale
  Variablen rein nach Namen um, **ohne** Scope-Analyse — sein eigener Kopfkommentar sagt das:
  *"there is still no full lexical scope analysis ... That is why this pass stays opt-in"*. Das
  änderte 82 von 321 Server-Szenarien von shared.lua, und zwar nicht kosmetisch: ein Cheat, der ein
  Server-Event im Klartext ohne gültige Signatur sendet (genau der `plaintext_route`-Köder, den
  `AntiTriggerServerEvent` fangen soll), wurde nicht mehr gemeldet und kam stattdessen beim Handler
  an; ein korrekt signiertes, legitimes Event wurde dagegen lautlos verschluckt statt zugestellt;
  Replay-, Stale- und fehlende/kaputte Signaturen wurden nicht mehr gemeldet. Lokale Variablennamen
  bleiben deshalb bei `shared.lua` vorerst lesbar. `--rename` nicht wieder für `shared.lua`
  einschalten, bevor `rename.rs` eine echte lexikalische Scope-Analyse hat und die Szenario-Matrix
  damit erneut grün ist.
  **`clientloader.lua` bekommt `--rename` seit 2026-11-06 (Owner-Nachfrage, nachdem im Build noch
  lesbare lokale Namen wie `wailsReady`/`started`/`resourceName` aufgefallen waren; nicht ausgerollt,
  nie auf einem FXServer gelaufen).** Nicht blind von `shared.lua` übernommen, sondern für diese
  eine Datei separat durch dieselbe echte Lua-Matrix gefahren (`diff-clientloader-real-lua.mjs`,
  plain **und** hostile): plain bleibt 10/10 Szenarien identisch zur Quelle (68 Calls, unverändert);
  hostile zeigt dieselbe 9/10-Abweichung wie ohne `--rename` — die bereits bekannte, akzeptierte
  `--encstr`-Anti-Hook-Fail-Closed-Signatur, keine neue, von `--rename` verursachte. Grund, warum
  `clientloader.lua` den Scope-Analyse-Bug von `rename.rs` nicht trifft, den `shared.lua` trifft: die
  Datei ist klein genug (eine Datei, keine Closures/Dispatch-Tabellen mit demselben Namen in
  überlappenden Scopes), dass die fehlende Scope-Analyse nie zwei verschiedene Bindungen
  verwechseln kann — die Bugklasse, die `shared.lua` strukturell getroffen hat, hat dort keine
  Gelegenheit. `test-shared-obfuscated.mjs` pinnt `CLIENTLOADER_OBFUSCATOR_FLAGS` (`DEFAULT_
  OBFUSCATOR_FLAGS` plus `--rename`) und beide Matrix-Ergebnisse. **Vor jeder Erweiterung dieser
  Freigabe auf `shared.lua` selbst** (oder jeder größeren Änderung an `clientloader.lua`) **die
  321/277-Szenarien-Prüfung für `shared.lua` erneut laufen lassen** — diese Freigabe gilt nur für
  `clientloader.lua`, nicht automatisch für den Rest.
  **Offen, nicht weiter verfolgt:** String-Literal-Umschreibung (sowohl der schwache `\ddd`-Escape
  als auch `--encstr` allein) ändert bei shared.lua 165 von 277 Client-Szenarien, aber nur unter dem
  simulierten „hostile"-Modus (manipulierte/fehlende `debug.getinfo`-Felder vor dem Laden) —
  `test-shared-obfuscated.mjs` prüft deshalb nur „plain". Für `--encstr` ist das zumindest teilweise
  erwartetes Verhalten (der eigene Anti-Hook-Check des Tools korrumpiert dann absichtlich den
  Entschlüsselungs-Key, „fail-closed" gegen eine manipulierte Debug-Umgebung); dass der reine,
  kryptofreie `\ddd`-Escape identisch abweicht, ist damit nicht erklärt und nicht root-caused.
  `--minify` ist davon nachweislich unabhängig (isoliert geprüft: 321/321 Server- und 277/277
  Client-Szenarien von shared.lua, beide Modi). Für `clientloader.lua` ist genau diese isolierte
  String-Umschreibungs-Frage nie separat gelaufen; der allgemeine hostile-Vergleich (9/10 Szenarien,
  siehe oben) beantwortet dieselbe Grundfrage aber bereits sinngemäß gleich.
- `npm run build:resource` bettet zuerst die exakt gelockte Pure-JS-Implementierung von `ws`
  per esbuild direkt in `ingress.js` ein und obfuskiert danach alle drei JS-Runtimes (`ingress.js`,
  `stuff/shared/shared.js` und `ui.js` – enthält seit 2026-07-22 auch den Secure-Transport-
  Browser-Code, vorher eine eigene `secure-transport.js`) in `dist/Wails`; nur noch die zwei
  Lua-Dateien `client.lua` und `server.lua` bleiben für den manuellen Luraph-Schritt markiert
  (`LURAPH_FILES_REL` in `scripts/build-resource.mjs`; mit `--legacy-luraph` kommen `shared.lua` und
  `clientloader.lua` dazu). Optionale lose `bufferutil`/`utf-8-validate`-Module sind im Bundle
  fest deaktiviert und der Build bricht ab, falls irgendeine andere externe Nicht-Node-
  Runtime-Abhängigkeit übrig bleibt. Das Auslieferungsartefakt enthält deshalb bewusst kein
  ausführbares `node_modules` neben `ingress.js`; die MIT-Attribution bleibt separat in
  `THIRD-PARTY-NOTICES.txt` erhalten. `npm run build:resource:dev` bündelt denselben Runtime-Code,
  lässt ihn aber bewusst unobfuskiert. **Mehrzeilige Skripttexte in `ingress.js` (2026-11-06, nicht
  ausgerollt):** js-confuser lässt mehrzeilige Template-Strings unberührt, die Worker-Probe und die beiden
  Reparaturskripte (`WORKER_PERMISSION_PROBE_SOURCE`, `WINDOWS_`/`POSIX_WORKER_PERMISSION_REPAIR_SCRIPT`) blieben
  deshalb als rund 100 lesbare Zeilen im Build. `foldScriptLiterals` (`build-resource.mjs`, nur Prod) macht sie vor
  der Obfuskation zu normalen String-Literalen und beweist den identischen Wert per Auswertung vor und nach dem
  Umbau; Interpolation, ein Template mit Escapes oder eine fehlende Konstante brechen den Build ab. Eine neue
  mehrzeilige Skript-Konstante gehört in `FOLDED_SCRIPT_CONSTANTS`, sonst bleibt sie lesbar
  (`test-resource-artifact.mjs` prüft: keine eingerückte Zeile, keine Zeilenumbrüche, kein
  `ErrorActionPreference` im Klartext). Die gebaute `ingress.js` ist dadurch einzeilig, rund 0,8 MB (vorher 0,6 MB).
- **`stuff/clientloader/clientloader.lua`: von Luraph zum Wails Obfuscator (Historie).** Bis
  2026-09-23 blieb der Stub absichtlich außerhalb jeder Obfuskation (eine pro Zielresource
  vervielfachte VM konnte den ersten Broker-Request verzögern oder verschlucken und
  `Awaiting scripts` verursachen); am 2026-09-26 (Owner-Korrektur) wurde er wie die anderen drei
  Lua-Dateien auf Luraph gestellt; seit 2026-11-05 läuft er wie `shared.lua` stattdessen durch den
  Wails Obfuscator (siehe oben) — aus demselben Per-Resource-Ladekostengrund. Panel und Release-API
  prüfen den Datei-Obfuskationsstatus für alle Lua-Dateien außer `fxmanifest.lua`
  (`Panel/packages/types/src/lua-obfuscation.ts`: `requiresLuaObfuscation`, `WAILS_OBFUSCATED_PATHS`).
  Unverändert bleibt: der Stub enthält kein eigenes Protokoll — keine Server-Events, keine Tokens,
  keine Prüfsummen, keine Protokoll-Kommentare (`test-shared-installer.mjs`/
  `test-resource-artifact.mjs` pinnen das); die Logik steht im obfuskierten `client.lua` bzw.
  `server.lua`. Wer dem Stub wieder Logik gibt, verletzt diese Vorgabe. Der Stub hat seit 2026-09-26
  zusätzlich seine eigene bounded Bereitschaftsprüfung, siehe „Resource-Interlock" weiter unten.
- Der Boot-Updater aktiviert ein signiertes Bundle in zwei Phasen: exakte Snapshots der aktiven
  Dateien, bytegenau gelesene `*.wails-update-stage`-Siblings, danach einzeln byteverifizierte
  Aktivierung mit Rückwärts-Rollback bei jedem Fehler und abschließender Vollsatz-Prüfung.
  `fxmanifest.lua` (und damit die sichtbare Zielversion) wird absichtlich zuletzt geschrieben,
  damit ein Host-Abbruch vor dem Commit beim nächsten Boot erneut ein Update anfordert. Die
  Stage-Dateien sind nicht ausführbar und werden weder committed noch in `dist/` kopiert.
  **Lokale Fehler nach dem Download sind normale Konsolenwarnungen (2026-10-27).** Snapshot, Staging,
  Stage-Readback, Aktivierung und Endprüfung schreiben `Update … failed for <Datei> (<Grund>)` per
  `logWarn`, nicht mehr nur ins DevMode-Log. Vorher sah ein Kunde nur „signed update preflight
  unavailable“ in einer Schleife (Ticket 2026-10-27: 0.5.00 lud, wurde aber nie geschrieben, Grund nur mit
  DevMode sichtbar). Abgelehnte Server-Antworten (Format, Version) bleiben `logDev`. Test: Updater-Vektor in
  `test-resource-artifact.mjs` (alle fünf Stellen, je eine Mutation zurück auf `logDev` abgelehnt).
  **Schreibprobe und Pause statt Download-Schleife (2026-10-27, nie auf einem FXServer gelaufen).** Ein
  lokaler Fehler galt als `signed update preflight unavailable`, der Recovery-Backoff (250 ms bis 15 s)
  lud das ganze Bundle sofort neu; das Panel-Budget `getUpdate` (2/min pro Socket) trennte beim dritten
  Mal mit 1008, und jeder Download hielt den Server-Thread 0,7–1,5 s an. Jetzt prüft
  `updateDownloadAllowed` vor `getUpdate`: (1) Nach einem lokalen Fehler nach dem Download (Snapshot,
  Staging, Readback, Aktivierung, Endprüfung) lädt der Server 5 min lang nichts (`updateWriteState.backoffMs`,
  nur im Speicher, ein Neustart hebt sie auf; die Version kennt er erst nach dem Download, die Pause gilt
  deshalb für jedes Update). (2) Die Schreibprobe schreibt einen kurzen Text in alle neun
  `*.wails-update-stage`-Pfade (die liegen nach jedem Update ohnehin herum, nur das Staging liest sie) und
  liest ihn zurück, Ergebnis 15 s gecacht. Scheitert sie in einer `update_only`-Session, wird nicht geladen;
  in einer vollen Session läuft `getUpdate` wie bisher (ein aktueller Server mit schreibgeschütztem Ordner
  bootet weiter), es gibt nur die Warnung, dass Updates und gespeicherte Bans scheitern. Beide Wege geben
  `(false, false)` zurück, also denselben Gate-Pfad wie ein gescheitertes Staging; einzige Abweichung: eine
  `update_only`-Session ohne signiertes Bundle landet bei nicht beschreibbarem Ordner in
  `enterOfflineModeOrLockGate` statt im harten Lock (Gate in beiden Fällen zu). Konsole und Panel-Notiz
  (Kategorie `Resource update`) höchstens einmal pro Art und 5 min. **Panel-Seite:** In einer
  `update_only`-Session lehnte der Ingress alles außer `getUpdate` ab, also kam keine Notiz an. Jetzt lässt
  `isUpdateOnlyNotice` (`ws-protocol.ts`) genau eine `logs`-Zeile mit Severity `warning` und Kategorie
  `UPDATE_ONLY_NOTICE_CATEGORY` durch; `test-resource-artifact.mjs` vergleicht sie mit `server.lua`s
  `UPDATE_NOTICE_CATEGORY`. Reihenfolge egal: ein altes Panel lehnt die Zeile ab wie bisher. Tests:
  Updater-Vektor (Probe, Cache, Drosselung, Pause, zwei Mutationen abgelehnt), `ws-protocol.test.ts`.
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
