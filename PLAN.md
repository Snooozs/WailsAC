# Wails Anticheat — Ausbauplan

> Handoff-Dokument für einen Opus-Lauf. Stand: 2026-07-15.
> **Historischer Stand:** Die hier aufgeführten Batches wurden inzwischen weitgehend umgesetzt.
> Diese Datei ist kein aktueller Backlog; für Architektur und geltende Entscheidungen ist
> ausschließlich die Root-`CLAUDE.md` maßgeblich.
> Scope: **Infrastruktur / Architektur / Security-Härtung / Panel / Ingress** — **keine Detections**
> (Regel Nr. 2, die schreibt der User selbst). Reihenfolge unten einhalten.

## Verbindlicher Rahmen

- **Keine Detection-Logik bauen** (Teleport/Speed/Health/Weapon/Godmode/etc.) — das ist Sache des
  Users. Bypass-/Exploit-Analyse des bestehenden Codes ist erwünscht.
- **Nach JEDER Änderung an `Wails/`** sofort nach
  `C:\Users\Admin\Desktop\FVM\txData\FiveMBasicServerCFXDefault_52D040.base\resources\Wails\`
  synchen (`fxmanifest.lua` + `stuff/`). Reine Kopie, kein Symlink. Server nicht selbst neu
  starten — nur Dateien bereitstellen und sagen, was auszuführen ist.
- **Zu erhaltende Invarianten** (nicht ohne Rückfrage ändern):
  - Kein dauerhaftes Ingress-Secret (Session-Token + WebSocket-Modell bleibt).
  - `License.serverIp` bleibt `@unique`; IP-Pinning strikt, kein Auto-Bind.
  - `trust proxy` in `apps/ingress-api` **nicht** auf `true`.
  - Session-Token single-use (Redis-Delete beim WS-Connect-Versuch).
  - better-auth-Handler vor `express.json()` mounten.
  - Ingress-Result-Delivery über `requestId` + `TriggerEvent('wails:internal:result', …)`, nicht
    über zurückgegebene JS-Promises.

---

## Batch 1 — jetzt bauen (hoher Wert, klarer Scope, in sich testbar)

### 1. Live-State-Trusted-Fields ins Panel durchschleifen (gebaut-aber-tot)
`stuff/server/server.lua`s `readPlayerState` liest bereits `speed/weapon/ammo/vehicle` server-
autoritativ via OneSync und exportiert `Wails.GetTrustedPlayerState` — aber die Werte werden
aktuell von Zod stillschweigend rausgefiltert und nie angezeigt.

- `livePlayerSchema` in `Panel/apps/ingress-api/src/handlers.ts` (~Z. 89) um `speed/weapon/ammo/
  vehicle` erweitern (optional, da nativ-abhängig — nicht `.strict()` erzwingen, das würde bei
  fehlenden Feldern brechen).
- `LivePlayerState`-Typ in `Panel/apps/web/lib/types.ts` (und ggf. `packages/types`) ergänzen.
- Anzeige im Players-„Live"-Tab und im Map-Tooltip (`apps/web`).
- **Acceptance:** `npm run simulate --workspace=@wails/ingress-api -- <licenseKey>` mit den neuen
  Feldern → im Panel sichtbar.

### 2. ingress-api-Abuse-Schutz
- Per-IP-Rate-Limit auf `POST /auth` (unauthentifiziert by design, macht pro Call einen
  DB-Lookup über die Absender-IP).
- Cap auf gleichzeitige WS-Verbindungen pro Lizenz (heute unbegrenzt → eine Lizenz kann beliebig
  viele Sockets öffnen).
- `req.ip`-Handling weiterhin ohne `trust proxy: true`.
- **Acceptance:** `/auth`-Flood wird gedrosselt; N+1-ter Socket derselben Lizenz wird abgelehnt.

### 3. Test-Suite für die ingress-api-Handler
Sperrt die gerade gefixten Security-Properties gegen Regression.
- Vitest gegen `Panel/apps/ingress-api/src/handlers.ts`: Zod-Validierung aller Schemas,
  Envelope-Nesting (`data.*` statt top-level bei WebRTC), Forgery-Versuche (`type`/`streamId` im
  client-kontrollierten `data`), Bucket-/Rate-Verhalten. Redis/DB gemockt.
- **Acceptance:** `npm test` grün; ein Test schlägt **fehl**, falls jemand
  `handleWebrtcClientEvent` je wieder auf Top-Level-Spread umstellt.

---

## Batch 2 — Härtung / Rezidiv-Schutz

### 4. Geteilte WebRTC-Event-Typen
Die WebRTC-Event-Union in `Panel/packages/types` definieren und von **beiden** Seiten importieren
(`apps/ingress-api/src/handlers.ts` **und** `apps/web/lib/use-live-channel.ts`). Verhindert
strukturell den Producer/Consumer-Drift, der zuletzt Multistream gebrochen hat.

### 5. `publishLicenseEvent` strukturell absichern
Signatur → `publishLicenseEvent(licenseId, type, data)`; die Funktion baut den Envelope selbst
(`{ type, data }`). Macht Envelope-Forgery an **jeder** aktuellen und künftigen Call-Site
unmöglich (heute nur per Call-Site-Disziplin abgesichert). Betrifft alle Call-Sites in
`handlers.ts` + den Browser-Consumer (`use-live-channel.ts`).

### 6. Obfuscation-Build-Pipeline
`build:resource`-Skript: `client.lua`/`server.lua` → **Luraph**, `ingress.js` → **js-confuser**,
Ausgabe nach `dist/`. Dev-vs-Prod-Toggle, damit der FVM-Sync optional den obfuskierten Stand
nimmt. Hinweis: Luraph ist ein bezahlter Online-Dienst — evtl. deren API/CLI nötig; Scope vorab
prüfen. **Voraussetzung für Batch 3.**

---

## Batch 3 — nach der Obfuscation-Pipeline (#6)

### 7. Auto-Updater — Update beim Boot ziehen *(entschieden)*
Self-Hot-Swap ist möglich: eine Lua-Resource darf ihre **eigenen** Dateien schreiben und sich
selbst neu starten (nur die eigene, keine fremde).

- Beim Resource-Start: aktuelle Version aus `fxmanifest.lua` (`GetResourceMetadata`) an den
  bestehenden authentifizierten Ingress-Kanal. Panel vergleicht mit der neuesten Version.
- Bei Mismatch liefert das Panel das neue Bundle über **denselben authentifizierten Kanal**
  (nicht ungeprüft per HTTP).
- **Sicherheitskritisch, nicht optional:** Bundle vor dem Schreiben per **HMAC/Signatur
  verifizieren**. Ein ungeprüfter Update-Kanal ist ein Remote-Code-Execution-Vektor auf **jedem**
  Kundenserver. Erst verifizieren → dann `SaveResourceFile(resourceName, file, data, -1)` → dann
  Selbst-Restart via `ExecuteCommand('ensure '..resourceName)` nach kurzem `SetTimeout` (damit der
  laufende Tick sauber endet).
- **Acceptance:** veralteter Client zieht beim Boot das Update, verifiziert die Signatur, schreibt
  die eigenen Dateien, startet sich neu und läuft in der neuen Version. Ein manipuliertes/unsigniertes
  Bundle wird verworfen (kein Schreiben).

### 8. Anti-Crack: Auth-/Ingress-Manipulation → sofort Lizenz-Ban *(entschieden)*
Anti-Crack = Schutz des Auth-/Ingress-Pfads gegen License-Check-Bypass (nicht Gameplay-Tamper).

- **Fail-closed:** Ein gestubbter `connect()` oder gefälschte `ingress.js`-Exports dürfen den AC
  nie in einen „scheinbar lizenziert"-Zustand bringen. Einziger Trust-Anker ist der
  server-autoritative Ingress-Socket; der Client nimmt Lizenz-Gültigkeit nie lokal an. (Ein
  gecrackter Client ohne gültige Auth bekommt schlicht keine gültige Session → Produkt
  funktioniert nicht — das ist die primäre Anti-Crack-Leverage.)
- **Direkter `handleBlacklist`-Ban der Lizenz** bei jeder am vertrauenswürdigen Backend-Rand
  erkannten Auth-/Ingress-Manipulation (gefälschter/replayter Handshake, manipulierte
  Auth-Payload, Signatur-/Protokollverstoß). Kein Schwellenwert — sofort.
- **Harte Constraint (Griefing-Schutz):** Der Blacklist-Trigger darf **ausschließlich
  server-autoritativ** feuern (erkannt vom ingress-api bzw. über den unfälschbaren Ingress-Socket),
  **niemals** über ein game-client-meldbares Event. Sonst könnte ein Cheater auf dem Server eines
  Kunden ein „Manipulation"-Signal fälschen und damit die Lizenz **des Kunden** bricken. Die
  Entscheidung „sofort bannen" verlagert die gesamte Last auf die Unfälschbarkeit des Signals.
- Hängt an #6 (Obfuscation erhöht die Hürde, den License-Check überhaupt zu finden).
- **Acceptance:** ein gefälschter Auth-Handshake am ingress-api → Lizenz sofort `isBanned`; ein
  normaler Reconnect/Resource-Restart löst **nichts** aus.

---

## Reihenfolge

1. **Batch 1** (Live-State-Felder · ingress-Abuse-Schutz · Test-Suite)
2. **Batch 2** (geteilte WebRTC-Typen · `publishLicenseEvent` härten · Obfuscation-Pipeline)
3. **#8 Anti-Crack**, dann **#7 Updater** — beide setzen #6 voraus.

## Erledigt (Kontext, nicht Teil dieses Plans)

Vorheriger Code-Review-Durchlauf (2026-07-15) hat 10 Findings der Client/Server-Fusion behoben:
Stream-Viewer liest `detail.data.*`; Tamper-Signale umgehen den Rate-Limiter + `dropIfOffline`;
getrennte Rate-Buckets pro Event-Klasse; dynamische `detectionType`-Validierung gegen
`detectionConfig`; Reason-Clamp (Länge + UTF-8) am Choke-Point `reportAndBanPlayer`; Table-Guard
beim JSON-Decode; `detections/*.lua`-Glob im fxmanifest wiederhergestellt; CLAUDE.md-Struktur +
Security-Pfade dokumentiert.
