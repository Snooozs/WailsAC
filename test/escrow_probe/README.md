# escrow_probe

Reine Messresource: was meldet FiveM aus einer escrowten Lua-Datei heraus? Keine Detection, kein
Wails-Bezug, kein Code für den Produktivbetrieb.

## Ablauf

1. `probe.lua` wie jedes andere Script escrowen (Keymaster/Tebex-Upload), `plain.lua` bleibt über
   `escrow_ignore` lesbar. `fxmanifest.lua` unverändert lassen.
2. Resource auf einem **Testserver** starten (`ensure escrow_probe`), Client verbinden.
3. Ausgabe sammeln: Serverkonsole und F8-Konsole, jede Zeile beginnt mit `[escrow-probe:server]`
   bzw. `[escrow-probe:client]`. Beim Start läuft die Messung automatisch (Server nach 2 s, Client nach
   8 s), mit `escrowprobe` im Chat/F8 jederzeit erneut.
4. Beide Konsolen komplett an Claude schicken.

## Optional, zweiter Lauf

Dieselbe Resource mit installiertem Wails (aktueller `main`-Stand, Dev-Build). Zusätzlich zur Messung
zeigt das, ob `TriggerServerEvent`/`TriggerEvent` aus Escrow-Code verworfen werden (Zeile
`net event received from client` fehlt dann, und Wails meldet `injected`/`local-trigger-no-caller`).
Nur auf einem Testserver, nie gegen Produktion.

## Was gemessen wird

`source`, `short_src`, `currentline`, `linedefined`, `what`, `name` für: Hauptchunk, eine Funktion,
Thread-Funktion, Event-Handler, Net-Event-Handler, dazu die Frames unterhalb einer lesbaren Funktion
(`plain.lua`), Fehlerposition, `debug.traceback`, `LoadResourceFile` (Typ, Länge, erste 12 Bytes) für
`probe.lua`/`plain.lua`/`fxmanifest.lua`, die Wails-Marker-Metadaten und eine Kontroll-`load()`-Chunk.
