# PoCs für Commit `07aaf7a`

Diese PoCs reproduzieren ausschließlich lokal die wichtigsten Fehler- und Bypass-Klassen, die im
Commit `07aaf7a` behoben wurden. Sie injizieren nichts in FiveM, verbinden sich mit keinem Server
und verändern keine Resource. Jeder PoC zeigt zuerst das alte Fehlverhalten als kleines Modell und
prüft anschließend den gehärteten Vertrag im aktuellen Quellcode.

Ausführen:

```powershell
node pocs/run-all.mjs
```

Enthalten:

- `01-native-exec-and-join-id.mjs`: Clean-client-Fehlkick durch source-losen Protected-Native-
  Callstack und temporäre Join-ID `65536`.
- `02-installed-event-replay-and-bootstrap.mjs`: Same-tick-Replay mit nur einem Intent sowie der
  frühere unauthentifizierte `pending`-Passthrough.
- `03-teleport-and-grant-races.mjs`: Weltursprungs-/Speed-Envelope-Bypass, zu frühe Grant-
  Konsumption, beide Report-Carrier und das 2-in-8-s-Serverfenster.
- `04-detection-state-bypasses.mjs`: unerreichbare Native-Invariant-Cadence, Report-Starvation,
  AntiSpoofedBullets-Inversion/Challenge, sparse StateBag-Payloads und mutable Native-Projektion.

Das sind reproduzierbare Regression-PoCs, keine Behauptung eines echten FXServer-Livetests.
