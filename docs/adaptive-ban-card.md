# Adaptive Ban Card beim Join — Spec für Claude Code

> **Ticket für Claude Code.** Einbau einer FiveM Adaptive Card in den
> `playerConnecting`-Handler von `stuff/server/server.lua`, die ein gebannter
> Spieler beim Verbinden sieht — analog dem FiveSecurity-Vorbild, aber
> Wails-flavoured und ohne die Deficiencies des Vorbilds (keine Screenshot-URL,
> keine numerische Ban-ID im Ban-Cache).

---

## 1. Vorbild (nur Referenz, NICHT kopieren)

FiveSecurity zeigt beim Joinen eines Server-gebannten Spielers eine Adaptive Card
via `deferrals.presentCard`. Struktur:

```jsonc
{
  "type": "AdaptiveCard",
  "body": [
    {
      "type": "Container",
      "items": [
        { "type": "Image", "url": "<screen>", "height": "465px", "horizontalAlignment": "Center" },
        { "type": "TextBlock", "text": " [FiveSecurity.de] You have been banned by FiveSecurity. ", "size": "ExtraLarge", "weight": "Bolder" },
        { "type": "TextBlock", "text": "Reason: <...>", "size": "Large" },
        { "type": "TextBlock", "text": "Ban ID: <...>",  "size": "Large" },
        { "type": "TextBlock", "text": "Please do not contact FiveSecurity support...",    "size": "Small" }
      ]
    },
    {
      "type": "ActionSet",
      "actions": [
        { "type": "Action.OpenUrl", "title": "Anticheat discord",            "url": "https://discord.fivesecurity.de" },
        { "type": "Action.OpenUrl", "title": "Discord Invite of the Server", "url": "<config.Discord.Invite>" },
        { "type": "Action.ShowCard", "title": "Copy Ban ID to clipboard",
          "card": { "type": "AdaptiveCard",
            "body": [
              { "type": "TextBlock", "text": "Copy Ban ID to clipboard", "weight": "Bolder" },
              { "type": "Input.Text", "id": "clipboard", "value": "<ban id>" }
            ] } }
      ]
    }
  ],
  "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
  "version": "1.5",
  "fallbackText": "This card requires Adaptive Cards v1.2 support to be rendered properly."
}
```

- FiveM-Doku: <https://docs.fiveserver.com/docs/resources/server-manual/networking/deferrals#presentcard>
- Card-Format: Microsoft Adaptive Cards v1.5.

---

## 2. Datenlage bei Wails

- `bannedIdentifiers` ist eine `identifier → category` map (Luu-LeetCode).
- Eine numerische **Ban-ID** gibt es in `playerConnecting` nicht zur Hand.
- Ein **Screenshot-URL** gibt es im Ban-Cache ebenfalls nicht → Image-Feld
  weglassen.
- Der User hat entschieden: **Ban-Category statt Ban-ID anzeigen**.
  `text: "Category: " .. category` ersetzt das FiveSecurity „Ban ID:"
  TextBlock.

---

## 3. Adaptive Card — finale Felder für `buildBanCard(category, appealUrl)`

| Feld                                  | Wert                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Banner-TextBlock (ExtraLarge, Bolder) | `" [Wails Anticheat] You have been banned by Wails Anticheat. "`                                   |
| Category-TextBlock (Large)            | `"Category: " .. category`                                                                          |
| Small-TextBlock                       | `"Please do not contact Wails Anticheat support regarding this ban. Open an appeal on the offending server's Discord."` |
| Action.OpenUrl „Wails Anticheat“ a    | `https://discord.gg/wailsac` (fest)                                                                |
| Action.OpenUrl „Appeal on this server“ b | `appealUrl` (dynamisch; nur einblenden, wenn nicht nil/leer)                                     |
| Action.ShowCard „Copy ban category to clipboard“ | `card.body[1].Input.Text.value = category`                                             |
| Image                                 | **weglassen**                                                                                       |
| `$schema`, `version`, `fallbackText`  | wie Vorbild                                                                                         |

- Card-JSON via Lua-Table + `json.encode()` bauen — kein String-Concat mit `..`
  für das JSON selbst (weniger error-prone, lua-style-konform).
- Die Funktion ist lokal in `server.lua` — kein Global-Pollution.

---

## 4. Appeal-Discord-URL (per-Server) dynamisch

Feld im Panel: `License.appealDiscordUrl` (string, nullable).

**Bevorzugter Weg:**

1. In der Response des `wailsFetchBans`-Calls (Panel `getBans`-Handler) ein
   zusätzliches Top-Level-Feld `appealDiscordUrl` mitsenden.
2. `refreshBanList` caches den Wert zusammen mit `bannedIdentifiers`
   (`local appealDiscordUrl` auf File-Level, Aktualisierung pro Refresh).

**Fallback-Strategie:** Wenn `appealDiscordUrl` nil/leer → Appeal-Button in der
Card nich anzeigen, nur der generische Wails-Discord-Button (Button a) steht.

Wichtiger Punkt: **kein WS-Roundtrip bei jedem `playerConnecting`** — der
Appeal-Url wird zusammen mit Bans gecached und erst beim nächsten
`refreshBanList`-Tick aktualisiert.

Prüfe zuerst, ob das Panel dem Ingress-API die `appealDiscordUrl` in der
`getBans`-Response schon mitliefert. Falls ja → nur server.lua-cache ergänzen.
Falls nein → Panel-Handler minimal erweitern (nur das Feld additieren, sonst
nix).

---

## 5. Einbauort in `server.lua`

Aktuell (Zeilen-approx.): `playerConnecting`-Handler liegt um **1354-1376**.
Im Detail:

```lua
AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)
    local src = source
    deferrals.defer()
    Wait(0)

    if not protectionGateOpen or not ingress():wailsIsConnected() then
        deferrals.done('[Wails Anticheat] This server is temporarily unavailable because its protection service cannot be verified. Please try again shortly.')
        return
    end

    for _, id in ipairs(GetPlayerIdentifiers(src)) do
        local category = bannedIdentifiers[id]
        if category then
            deferrals.done(('[Wails Anticheat] You are banned from this server.\nReason: %s'):format(category))
            return
        end
    end

    deferrals.done() -- no matching ban → allow the connection
end)
```

**Neuer Ban-Match-Pfad:**

1. Ban matchet (Zeile `if category then ...`) →
   - `deferrals.presentCard(jsonString, function(data, rawData) end)`
   - danach `deferrals.done()` (sonst hängt der Spieler nach dem Schliessen
     der Card in der Luft).
2. Fail-open: bei nil `appealUrl` → Card ohne Appeal-Button. Bei present
   Card-Fehler → Fallback auf die bisherige plain-text
   `deferrals.done(„[Wails Anticheat] You are banned...")】.
3. `logDev('banned player presented Adaptive Card: src=' .. tostring(src) .. ' category=' .. tostring(category))`
   in der success-Branch.

`buildBanCard` sollte so aussehen:

```lua
local function buildBanCard(category, appealUrl)
    local card = {
        type = "AdaptiveCard",
        body = { {
            type = "Container",
            spacing = "None",
            horizontalAlignment = "Center",
            items = {
                { type = "TextBlock", text = " [Wails Anticheat] You have been banned by Wails Anticheat. ",
                  size = "ExtraLarge", weight = "Bolder", wrap = true,
                  horizontalAlignment = "Center", separator = true },
                { type = "TextBlock", text = "Category: " .. tostring(category or "unknown"),
                  size = "Large", wrap = true, horizontalAlignment = "Center", spacing = "Large" },
                { type = "TextBlock",
                  text = "Please do not contact Wails Anticheat support regarding this ban. Open an appeal on the offending server's Discord.",
                  size = "Small", wrap = true, horizontalAlignment = "Center", spacing = "Large" },
            }
        }, {
            type = "ActionSet",
            spacing = "Large",
            horizontalAlignment = "Center",
            actions = {
                { type = "Action.OpenUrl", title = "Wails Anticheat",
                  url = "https://discord.gg/wailsac" },
            }
        } },
        ["$schema"] = "http://adaptivecards.io/schemas/adaptive-card.json",
        version = "1.5",
        fallbackText = "This card requires Adaptive Cards v1.2 support to be rendered properly."
    }
    if appealUrl and appealUrl ~= "" then
        table.insert(card.body[2].actions, 2, {
            type = "Action.OpenUrl",
            title = "Appeal on this server",
            url = appealUrl
        })
    end
    -- Copy ban category to clipboard
    table.insert(card.body[2].actions, {
        type = "Action.ShowCard",
        title = "Copy ban category to clipboard",
        card = {
            type = "AdaptiveCard",
            body = {
                { type = "TextBlock", text = "Copy ban category to clipboard", weight = "Bolder" },
                { type = "Input.Text", id = "clipboard", value = tostring(category or "unknown") }
            }
        }
    })
    return json.encode(card)
end
```

---

## 6. Gegenstände NICHT anfassen

- `playerJoining`-Handler
- `wails:requestInit`
- `playerDropped`
- `reportAndBanPlayer`, `requestBanEvidence`, `ByeSQL`/DropPlayer — Ingame-Ban-Flow
  ist nicht Teil dieser Aufgabe.
- `protection gate closed`-Fall (Zeile 1359): beim Fail-open-Fall („protection
  service cannot be verified") plau `deferrals.done(text)` behalten — KEINE
  Adaptive Card dort, weil `appealUrl` evtl. nil ist und die Card inkonsistent
  wäre. Plain Text ok.

---

## 7. Edge-Cases / Graceful Degradation

| Situation                        | Verhalten                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `appealDiscordUrl` leer/not set  | Card zeigt nur den Wails-Discord-Button (Button a), kein Appeal-Button.                                                |
| protection gate closed           | plain `deferrals.done(text)`, KEINE Card.                                                                              |
| `presentCard` schlägt fehl       | plain `deferrals.done(text)` Fallback (bisherige Nachricht).                                                          |
| Spieler ist nicht gebannt       | kein `presentCard` Aufruf, normaler `deferrals.done()` join.                                                          |

---

## 8. Testing/Verification

- [ ] Ban eines Spielers via Panel (z.B. license-identifier mit
      `detectionType = "tamper"`), Spieler connected → Adaptive Card erscheint
      im FiveM-Connecting-Screen.
- [ ] Card geschlossen → Spieler wird rejected (kommt nicht auf den Server).
- [ ] Spieler connected ohne Ban → keine Card, normaler Join.
- [ ] Panel `appealDiscordUrl` leer → Card zeigt nur den Wails-Discord-Button,
      kein Appeal-Button.
- [ ] protection gate absichtlich geschlossen → plain text
      „server is temporarily unavailable“ (keine Card).
- [ ] Obfuscation-Pipeline läuft ohne Error durch. Adaptive Card JSON ist plain
      data und darf nicht von obfuscation beroht werden.

---

## 9. AGENTS.md-Regeln beachten

- Lies vor dem Coden die relevanten Teile von
  `C:\Users\Admin\Documents\GitHub\Wails_New\AGENTS.md` — insbesondere
  **Regel Nr. 2**: „Codex baut KEINE Detections.“
  Diese Aufgabe berührt **keine Detection-Logik** — keine Teleport/Speed/Health/
  Weapon/Godmode/Detection, kein Client-Code, kein Ingame-Ban-Flow.
  Der Scope ist strikt: **UI-Response (Adaptive Card JSON)** +
  **Ingress-Erweiterung (appealUrl mitschicken/abholen)** +
  **eine `buildBanCard`-helper-function**.
- AGENTS.md ist die Source of Truth — beierwarte nicht davon ab.
- Kein Unrelated Refactor. Keine Race-Condition-Prüfungen, die utesa nicht
  verlangt sind. Keine Spez-Update in AGENTS.md automatisch nutzen → bei
  Scope-Fragen: stattklar machen statt einfach mutmassen.
- Sprache der Code-Kommentare und Logs: **Englisch** (entsprechend dem
  bestehenden server.lua-Stil).

---

## 10. Akzeptanzkriterien

- [ ] Gebannter Spieler sieht beim Joinen eine Adaptive Card (Body-Text mit
      Banner + Category, 2 Discord-Buttons wenn appealUrl present, sonst nur 1).
- [ ] Card geschlossen → rejected (nicht auf dem Server).
- [ ] Nicht-gebannter Spieler → keine Card, normaler Join.
- [ ] appealUrl leer im Panel → Card zeigt nur Wails-Discord, kein
      Appeal-Button.
- [ ] protection gate closed → plain text fallback, keine Card.
- [ ] Keine Anpassung an Detection-Logik, playerJoining, requestInit,
      playerDropped, reportAndBanPlayer, requestEvidence, ByeSQL/DropPlayer.
- [ ] `stuff/server/ingress.js` + Panel `apps/ingress-api/src/handlers.ts`
      erhalten minimal die appealUrl-Durchleitung (falls nicht schon passiert;
      prüfe zuerst).
- [ ] `refreshBanList` caches `appealDiscordUrl` zusammen mit
      `bannedIdentifiers`.
- [ ] Build-Script (`npm run build` / Lua-Obfuscation-Pipeline) läuft ohne
      Error durch. Obfuskierter Output muss identisch funktionieren — Adaptive
      Card JSON darf nicht von obfuscation beroht sein, es ist plain data.

---

## 11. Implementations-Reihenfolge (Vorschlag)

1. `AGENTS.md` lesen — sicherstellen, dass Dein Scope regelkonform ist.
2. `stuff/server/server.lua` um Zeile 1354 (aller `playerConnecting`-Handler).
3. `stuff/server/ingress.js` → `wailsFetchBans`-Export und Panel-Request.
4. Prisma-Schema prüfen: ist `appealDiscordUrl` per License gespeichert?
   (`packages/database/prisma/schema.prisma`).
5. Panel `apps/ingress-api/src/handlers.ts` (getBans-Handler) — falls
   `appealDiscordUrl` noch nicht in der Response mitsommt, minimal additieren.
6. `refreshBanList` in server.lua erweitern — appealUrl cachen.
7. `buildBanCard(category, appealUrl)` als lokale helper-Funktion in server.lua.
8. `playerConnecting`-Handler: presentCard-Aufruf + fallback.
9. Lua-Obfuscation-Pipeline laufen lassen — sicherstellen, dass der Card JSON
   unangetastet bleibt (oder ggf. einen Obfuscation-Allowlist-Eintrag für die
   function anlegen, falls die Pipeline aggressiv vorgeht).
10. Manuelle Verifikation in lokaler FiveM-Instanz (Cell).

---

## 12. Prompt-Template für Claude Code

```
Task: Adaptive Card beim Ban-Join einbauen (Wails Anticheat)

Siehe spec: docs/adaptive-ban-card.md in diesem Repo.
Lies zuerst AGENTS.md (Regel Nr. 2 — Codex baut KEINE Detections) und
dann die Spec-Datei. Implementiere die Spec. Keine unrelated refactors.
Code-Kommentare + Logs auf Englisch.
```
