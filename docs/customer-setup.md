# Wails Anticheat — Einrichtung (Kunden)

Diese Anleitung richtet sich an Kunden, die das fertige, obfuskierte Wails-Anticheat-Paket
(`Wails`-Ordner als ZIP) erhalten haben. Es gibt **keine Convars** und keine Config-Dateien zu
bearbeiten — alles Nötige wird im Web-Dashboard eingestellt.

## Voraussetzungen

- Ein FiveM-Server (FXServer, Artefakt-Version **14317 oder neuer**).
- **OneSync aktiviert** (`set onesync on` in der `server.cfg`). Der Anticheat liest den Spielerzustand
  server-autoritativ über OneSync — ohne OneSync funktioniert er nicht.
- Ein Wails-Konto mit einer eingelösten Lizenz (siehe „Lizenz einlösen" unten).

## 1. Lizenz einlösen

1. Im Dashboard einloggen und unter **Einlösen** deinen Redemption-Code eingeben.
2. Es wird eine Lizenz für deinen Server erstellt.

## 2. Server-IP im Panel eintragen (wichtig!)

Der Anticheat authentifiziert sich **allein über die IP deines Servers** — kein Key, kein Secret.
Damit die Verbindung zustande kommt, muss die öffentliche IP deines FXServers exakt an der Lizenz
hinterlegt sein:

1. Im Dashboard zu deiner Lizenz → **Server-Details** → **Server-IP** die IP deines Servers
   eintragen (nur die IP, **ohne Port**).
2. Falls du die IP nicht kennst: Ressource einmal starten (Schritt 3). In der Server-Konsole
   druckt der Anticheat bei fehlender Zuordnung die erkannte IP mit — genau diese ins Panel
   eintragen.

> Solange keine Lizenz mit passender IP existiert, verbindet sich der Anticheat bewusst **nicht**
> (Schutz gegen Hijacking). Es gibt kein automatisches Binden.

## 3. Ressource installieren

1. Den `Wails`-Ordner nach `resources/` deines Servers kopieren.
2. In die `server.cfg` eintragen:
   ```
   ensure Wails
   ```
3. Server starten (oder `ensure Wails` in der Live-Konsole).

Bei Erfolg erscheint in der Konsole ein Banner:

```
==============================================
  WAILS ANTICHEAT   v1.0.0   * Protected
  Server:     Mein FiveM Server
  Detections: 17 active
==============================================
```

Sieht du stattdessen keine Verbindung, siehe **Fehlerbehebung** unten.

## Was danach automatisch läuft

- **Detections** werden zentral im Dashboard pro Lizenz an-/ausgeschaltet — keine lokale Config.
- **Bans:** Gebannte Spieler werden bereits beim Verbindungsaufbau abgewiesen und können nicht
  einfach rejoinen. Bans/Unbans verwaltest du im Dashboard.
- **Auto-Update:** Der Anticheat hält sich selbst aktuell. Sobald eine neue Version bereitsteht,
  lädt er sie beim Serverstart, überschreibt seine eigenen Dateien und startet sich neu — du musst
  nichts manuell aktualisieren.
- **Live-Status:** Verbundene Spieler, Positionen (Karte), Bans und Logs siehst du live im
  Dashboard. Der Server-Status (Version aktuell? Health-Checks bestanden?) erscheint ebenfalls im
  Dashboard.

## Fehlerbehebung

- **„no_license_for_ip" / keine Verbindung:** Die IP deines Servers ist nicht (korrekt) im Panel
  hinterlegt. Die in der Konsole gedruckte IP an der Lizenz unter **Server-Details** eintragen.
- **Kein Banner / „Could not reach the license server":** Der Server erreicht den Wails-Backend-
  Endpunkt nicht (Firewall/Netzwerk). Ausgehende Verbindungen zum Wails-Backend erlauben.
- **Anticheat verbindet, aber Spielerdaten/Karte bleiben leer:** OneSync ist nicht aktiviert
  (`set onesync on`).
- **Lizenz gesperrt:** Wird eine Manipulation am Auth-/Ingress-Pfad erkannt, wird die Lizenz
  automatisch gesperrt. Melde dich beim Support, wenn du das für einen Fehlalarm hältst (z. B.
  nach einem echten Server-IP-Wechsel — dann muss die neue IP neu hinterlegt und die Sperre
  aufgehoben werden).

## Hinweise

- Der Anticheat läuft **standalone** (kein ESX/QBCore nötig).
- Es ist **keine** manuelle Aktualisierung nötig; die Version im Panel und die laufende Version
  werden automatisch abgeglichen.
- Support & neue Redemption-Codes über das Dashboard bzw. deinen Wails-Ansprechpartner.
